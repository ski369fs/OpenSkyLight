import { parse, parseFragment, type DefaultTreeAdapterMap } from 'parse5'
import type { RecipeContent, RecipeGroup } from '@shared/recipes'

type Node = DefaultTreeAdapterMap['node']
type ObjectValue = Record<string, unknown>
const object = (v: unknown): v is ObjectValue => !!v && typeof v === 'object' && !Array.isArray(v)
const array = (v: unknown) => Array.isArray(v) ? v as unknown[] : v == null ? [] : [v]
const attr = (n: Node, key: string) => 'attrs' in n ? n.attrs.find(a => a.name === key)?.value ?? '' : ''
const tag = (n: Node) => 'tagName' in n ? n.tagName : ''
const children = (n: Node): Node[] => 'childNodes' in n ? n.childNodes : []
const hidden = (n: Node) => ['script', 'style', 'template', 'noscript', 'iframe'].includes(tag(n))
function text(n: Node): string {
  if (hidden(n)) return ''
  if ('value' in n) return n.value
  if (tag(n) === 'br') return '\n'
  return children(n).map(text).join('') + (['p', 'li', 'div'].includes(tag(n)) ? '\n' : '')
}
function clean(value: unknown) {
  if (typeof value !== 'string') return ''
  if (value.length > 16000) throw Error('Excessive field length')
  const s = /<[a-z/!]|&(#|\w+;)/i.test(value) ? text(parseFragment(value)) : value
  return s.trim()
}
function nodes(root: Node) {
  const all: Node[] = []
  function visit(n: Node, depth: number) {
    if (depth > 96 || all.length >= 30000) throw Error('Page too complex')
    all.push(n)
    if (!hidden(n)) children(n).forEach(c => visit(c, depth + 1))
  }
  visit(root, 0)
  return all
}
function groups(input: unknown, steps: boolean, depth = 0): RecipeGroup[] {
  if (depth > 8) throw Error('Too many sections')
  const result: RecipeGroup[] = []
  let current: RecipeGroup | undefined
  for (const part of array(input)) {
    if (object(part) && part.itemListElement) {
      const heading = clean(part.name)
      const nested = groups(part.itemListElement, steps, depth + 1)
      if (!nested.length) throw Error('Empty group')
      for (const group of nested) {
        result.push({ heading: [heading, group.heading].filter(Boolean).join(' · '), lines: group.lines })
      }
      current = undefined
      continue
    }
    // A separate numeric quantity or unit cannot safely be discarded or guessed.
    if (object(part) && !steps && Object.keys(part).some(key => !['name', 'text', '@type'].includes(key))) {
      throw Error('Unsupported compound ingredient')
    }
    const line = clean(object(part) ? part.text ?? (steps ? undefined : part.name) : part)
    if (!line || line.length > 8000) throw Error('Missing recipe text')
    if (!current) result.push(current = { lines: [] })
    current.lines.push(line)
  }
  return result
}
function structured(r: ObjectValue): RecipeContent {
  const title = clean(r.name)
  const ingredients = groups(r.recipeIngredient ?? r.ingredients, false)
  const instructions = groups(r.recipeInstructions, true)
  if (!title || !ingredients.length || !instructions.length || title.length > 512) throw Error('Incomplete recipe')
  const author = array(r.author).map(a => clean(object(a) ? a.name : a)).filter(Boolean).join(', ')
  const image = array(r.image)[0]
  const notes = array(r.recipeNotes ?? r.notes).map(note => clean(object(note) ? note.text : note))
  if (notes.some(note => !note) || r.isAccessibleForFree === false || r.isAccessibleForFree === 'False') {
    throw Error('Unclear or restricted content')
  }
  return { title, ingredients, instructions, author, notes,
    yield: array(r.recipeYield).map(y => typeof y === 'number' ? String(y) : clean(y)).join(' / '),
    prep: clean(r.prepTime), cook: clean(r.cookTime), total: clean(r.totalTime),
    image: clean(object(image) ? image.url ?? image.contentUrl : image) }
}

// Recognize explicit schema.org properties and the named WP Recipe Maker card only.
function card(root: Node): RecipeContent {
  const elements = nodes(root)
  const has = (n: Node, prop: string, suffix: string) =>
    attr(n, 'itemprop').split(' ').includes(prop) || attr(n, 'class').split(/\s+/).includes('wprm-recipe-' + suffix)
  const value = (n: Node) => attr(n, 'content') || attr(n, 'datetime') || text(n).trim()
  const first = (prop: string, suffix: string) => {
    const n = elements.find(e => has(e, prop, suffix))
    return n ? value(n) : ''
  }
  function rows(steps: boolean) {
    const prefix = steps ? 'instruction' : 'ingredient'
    const result: unknown[] = []
    let section: unknown[] = result
    for (const n of elements) {
      if (has(n, 'unused', prefix + '-group-name')) {
        section = []
        result.push({ name: value(n), itemListElement: section })
      } else if (has(n, steps ? 'recipeInstructions' : 'recipeIngredient', prefix)) {
        if (steps && /HowToSection/.test(attr(n, 'itemtype'))) throw Error('Ambiguous nested steps')
        section.push(value(n))
      }
    }
    if (steps && !result.length) return elements.filter(e => has(e, 'text', 'instruction-text')).map(value)
    return result
  }
  const img = elements.find(e => has(e, 'image', 'image') && tag(e) === 'img')
  return structured({ name: first('name', 'name'), recipeIngredient: rows(false), recipeInstructions: rows(true),
    author: first('author', 'author'), recipeYield: first('recipeYield', 'servings'),
    prepTime: first('prepTime', 'prep_time'), cookTime: first('cookTime', 'cook_time'),
    totalTime: first('totalTime', 'total_time'), notes: first('recipeNotes', 'notes') || undefined,
    image: img && attr(img, 'src') })
}

export function extractRecipe(html: string): RecipeContent | null {
  try {
    if (html.length > 2 * 1024 * 1024 || html.split('<', 30001).length > 30000) return null
    const elements = nodes(parse(html))
    const candidates: RecipeContent[] = []
    function find(v: unknown, depth = 0) {
      if (depth > 48 || candidates.length > 8) throw Error('Ambiguous document')
      if (object(v) && (v.isAccessibleForFree === false || v.isAccessibleForFree === 'False')) throw Error('Restricted')
      if (object(v) && array(v['@type']).some(t => typeof t === 'string' && /^(https?:\/\/schema\.org\/)?Recipe$/.test(t))) {
        candidates.push(structured(v))
      }
      if (object(v) || Array.isArray(v)) Object.values(v).forEach(child => find(child, depth + 1))
    }
    for (const n of elements) {
      if (tag(n) !== 'script' || attr(n, 'type').split(';')[0].trim().toLowerCase() !== 'application/ld+json') continue
      find(JSON.parse(children(n).map(text).join('')))
    }
    const roots = elements.filter(n => /schema\.org\/Recipe\/?$/.test(attr(n, 'itemtype')) ||
      attr(n, 'class').split(/\s+/).includes('wprm-recipe'))
    if (roots.length > 4) return null
    for (const root of roots) candidates.push(card(root))
    const best = candidates[0]
    if (!best) return null
    for (const other of candidates.slice(1)) {
      for (const key of ['title', 'ingredients', 'instructions', 'yield', 'prep', 'cook', 'total', 'notes'] as const) {
        const a = best[key]
        const b = other[key]
        if (a?.length && b?.length && JSON.stringify(a) !== JSON.stringify(b)) return null
      }
      if (!best.notes?.length) best.notes = other.notes
      for (const key of ['yield', 'prep', 'cook', 'total', 'image', 'author'] as const) best[key] ||= other[key]
    }
    return JSON.stringify(best).length <= 128000 ? best : null
  } catch {
    return null
  }
}
