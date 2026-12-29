import type Database from 'better-sqlite3'
import type { Recipe, RecipeContent, RecipeNotice, RecipeSummary } from '@shared/recipes'
import { uuidv7 } from '@shared/uuid'
import { invalid, notFound } from './errors'
import { RecipeFailure, recipeFetch, recipeUrl } from './recipeFetch'
import { extractRecipe } from './recipeParser'

const columns = `SELECT r.id,r.title,d.url,d.opened,i.message,
  coalesce(i.status,'imported') status, (d.recipe_id IS NOT NULL AND d.opened IS NULL) unread
  FROM recipes r LEFT JOIN recipe_details d ON d.recipe_id=r.id
  LEFT JOIN recipe_imports i ON i.recipe_id=r.id WHERE r.deleted_at IS NULL`

// Never write a URL, response body, raw exception or token to the log.
function report(resource: 'image' | 'page', error: unknown) {
  const failure = error instanceof RecipeFailure ? error : new RecipeFailure('request', 'Unable to retrieve recipe.')
  console.warn('[recipes]', resource, failure.stage, failure.detail ?? '', failure.message)
  return failure.message
}

export async function loadRecipe(url: string, signal: AbortSignal) {
  const page = await recipeFetch(url, false, signal)
  signal.throwIfAborted()
  let html: string
  try { html = new TextDecoder('utf-8', { fatal: true }).decode(page.bytes) }
  catch { throw new RecipeFailure('charset', 'The page is not valid UTF-8.') }
  const content = extractRecipe(html)
  if (!content) return null
  const image = content.image
  delete content.image
  if (image) {
    try {
      const result = await recipeFetch(recipeUrl(image, page.url).href, true, signal)
      content.image = 'data:' + result.type + ';base64,' + result.bytes.toString('base64')
    } catch (error) {
      if (!signal.aborted) report('image', error)
      // A missing or blocked optional image never invalidates complete instructions.
    }
  }
  return content
}

export function createRecipeService(sql: Database.Database, signal: () => AbortSignal,
  notify: (event: RecipeNotice) => void, load = loadRecipe) {
  const running = new Map<string, AbortController>()
  const live = (row: unknown): RecipeSummary => {
    if (!row) throw notFound('Recipe')
    const item = row as RecipeSummary
    return { ...item, unread: !!item.unread }
  }
  const summary = (id: string) => live(sql.prepare(columns + ' AND r.id=?').get(id))
  const list = () => sql.prepare(columns + ' ORDER BY r.created_at DESC').all().map(live)
  const status = sql.prepare('UPDATE recipe_imports SET status=?,message=? WHERE recipe_id=?')
  function get(id: string): Recipe {
    const item = summary(id)
    const row = sql.prepare('SELECT content FROM recipe_details WHERE recipe_id=?').get(id) as { content: string } | undefined
    if (row) return { ...item, content: row.content ? JSON.parse(row.content) : null }
    const old = sql.prepare('SELECT ingredients,instructions FROM recipes WHERE id=?').get(id) as {
      ingredients: string | null; instructions: string | null
    }
    let lines = old.ingredients ? [old.ingredients] : []
    try {
      const array = JSON.parse(old.ingredients ?? '[]')
      if (Array.isArray(array) && array.every(x => typeof x === 'string')) lines = array
    } catch { /* retain the original text */ }
    return { ...item, content: { title: item.title, ingredients: [{ lines }],
      instructions: [{ lines: old.instructions ? [old.instructions] : [] }] } }
  }

  function submit(raw: string, requestId: string) {
    const parsed = recipeUrl(raw)
    const url = parsed.href
    const replay = sql.prepare(columns + ' AND i.request_id=?').get(requestId)
    if (replay) return live(replay)
    const existing = sql.prepare(columns + ' AND d.url=?').get(url)
    const retry = existing ? live(existing) : undefined
    if (retry && !['failed', 'link-only'].includes(retry.status)) return retry
    const count = sql.prepare("SELECT count(*) FROM recipe_imports WHERE status IN ('queued','importing')").pluck().get()
    if (Number(count) >= 25) throw invalid('Recipe queue full. Please try later.')
    const id = retry?.id ?? uuidv7()
    sql.transaction(() => {
      if (retry) {
        sql.prepare("UPDATE recipe_imports SET request_id=?,status='queued',message=NULL,attempts=0 WHERE recipe_id=?")
          .run(requestId, id)
        return
      }
      sql.prepare('INSERT INTO recipes(id,title,created_at) VALUES(?,?,?)').run(id, parsed.hostname, new Date().toISOString())
      sql.prepare('INSERT INTO recipe_details(recipe_id,url) VALUES(?,?)').run(id, url)
      sql.prepare("INSERT INTO recipe_imports(recipe_id,request_id,status) VALUES(?,?,'queued')").run(id, requestId)
    })()
    notify({ id, action: 'queued' })
    setImmediate(pump)
    return summary(id)
  }

  function finish(id: string, data: RecipeContent | null, message: string) {
    sql.transaction(() => {
      if (data) {
        sql.prepare('UPDATE recipes SET title=?, ingredients=?, instructions=? WHERE id=?')
          .run(data.title, JSON.stringify(data.ingredients.flatMap(g => g.lines)),
            data.instructions.flatMap(g => g.lines).join('\n'), id)
        sql.prepare('UPDATE recipe_details SET content=? WHERE recipe_id=?').run(JSON.stringify(data), id)
      }
      status.run(data ? 'imported' : 'link-only', data ? null : message, id)
    })()
    notify({ id, action: 'ready' })
  }

  async function processItem(id: string, url: string, controller: AbortController) {
    const pause = signal()
    try {
      let data: RecipeContent | null = null
      let message = 'Incomplete or conflicting instructions. Check the original recipe.'
      const timeout = AbortSignal.timeout(15000)
      try {
        data = await load(url, AbortSignal.any([pause, controller.signal, timeout]))
        if (!data && !pause.aborted && !controller.signal.aborted) console.warn('[recipes] page extraction', message)
      } catch (error) {
        if (!pause.aborted && !controller.signal.aborted) {
          message = report('page', timeout.aborted ? new RecipeFailure('timeout', 'Import timed out. Retry later.') : error)
        }
      }
      if (controller.signal.aborted) return
      if (pause.aborted || signal().aborted) {
        status.run('queued', null, id)
        sql.prepare('UPDATE recipe_imports SET attempts=attempts-1 WHERE recipe_id=?').run(id)
        return
      }
      finish(id, data, message)
    } catch {
      status.run('failed', 'Import failed. Check available storage.', id)
      if (!pause.aborted) notify({ id, action: 'changed' })
    } finally {
      running.delete(id)
      setImmediate(pump)
    }
  }

  function pump() {
    if (signal().aborted) return
    while (running.size < 2) {
      const next = sql.prepare(columns + " AND i.status='queued' ORDER BY r.created_at LIMIT 1").get() as RecipeSummary | undefined
      if (!next?.url) break
      const controller = new AbortController()
      running.set(next.id, controller)
      sql.prepare("UPDATE recipe_imports SET status='importing',attempts=attempts+1 WHERE recipe_id=?").run(next.id)
      notify({ id: next.id, action: 'changed' })
      void processItem(next.id, next.url, controller)
    }
  }

  function start() {
    sql.prepare("UPDATE recipe_imports SET status='failed',message='Repeated interruption' WHERE status='importing' AND attempts>=3").run()
    sql.prepare("UPDATE recipe_imports SET status='queued' WHERE status='importing'").run()
    pump()
  }

  function remove(id: string) {
    summary(id)
    running.get(id)?.abort()
    sql.transaction(() => {
      sql.prepare('DELETE FROM recipe_imports WHERE recipe_id=?').run(id)
      sql.prepare('DELETE FROM recipe_details WHERE recipe_id=?').run(id)
      sql.prepare('UPDATE recipes SET deleted_at=? WHERE id=?').run(new Date().toISOString(), id)
    })()
    notify({ id, action: 'changed' })
  }

  function read(id: string) {
    summary(id)
    sql.prepare('UPDATE recipe_details SET opened=? WHERE recipe_id=?').run(new Date().toISOString(), id)
    notify({ id, action: 'changed' })
  }

  function open(id: string) {
    const item = summary(id)
    if (['queued', 'importing'].includes(item.status)) throw invalid('Still importing')
    notify({ id, action: 'open' })
  }
  return { submit, list, get, open, remove, read, start, pump }
}
