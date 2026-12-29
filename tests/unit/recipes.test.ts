import { it, expect, vi } from 'vitest'
import Database from 'better-sqlite3'
import { readFileSync } from 'node:fs'
import { runMigrations } from '../../src/main/db/migrations'
import { openDatabase } from '../../src/main/db/client'
import { extractRecipe } from '../../src/main/services/recipeParser'
import { publicAddress, recipeFetch, recipeUrl } from '../../src/main/services/recipeFetch'
import { createRecipeService } from '../../src/main/services/recipeService'

const schema = {
  '@type': 'Recipe', name: 'לחם · Bread', recipeIngredient: ['½ cup flour', 'מלח'],
  recipeInstructions: [{ '@type': 'HowToSection', name: 'Bake', itemListElement: [
    { '@type': 'HowToStep', text: 'Bake at 180°C for 12–14 minutes.' }
  ] }], recipeNotes: ['Cool completely.'], recipeYield: '2 loaves', prepTime: 'PT10M'
}
const script = (data: unknown) => '<script type="application/ld+json">' + JSON.stringify(data) + '</script>'
const signal = new AbortController().signal

it('preserves graph sections, Hebrew, quantities, temperatures and notes', () => {
  expect(extractRecipe(script({ '@graph': [{ mainEntity: schema }] }))).toMatchObject({
    title: schema.name, notes: schema.recipeNotes, prep: 'PT10M', yield: '2 loaves',
    ingredients: [{ lines: schema.recipeIngredient }],
    instructions: [{ heading: 'Bake', lines: ['Bake at 180°C for 12–14 minutes.'] }]
  })
})
it('rejects ambiguity, incomplete data, malformed scripts and visible conflicts', () => {
  for (const input of [[schema, { ...schema, name: 'Other' }], { ...schema, recipeInstructions: [] },
    { ...schema, recipeIngredient: ['flour', null] }, { ...schema, recipeInstructions: [{ name: 'Incomplete' }] }]) {
    expect(extractRecipe(script(input))).toBeNull()
  }
  expect(extractRecipe('<script type="application/ld+json">{bad</script>')).toBeNull()
  expect(extractRecipe(script(schema) + '<div class="wprm-recipe"><b class="wprm-recipe-name">Bread</b>' +
    '<li class="wprm-recipe-ingredient">3 cups</li><li class="wprm-recipe-instruction">Bake longer</li></div>')).toBeNull()
})
it('reads microdata as inert text without executing embedded markup', () => {
  expect(extractRecipe('<article itemscope itemtype="https://schema.org/Recipe"><h1 itemprop="name">Tea</h1>' +
    '<li itemprop="recipeIngredient">1 cup water</li><span itemprop="recipeInstructions">Boil' +
    '<script>throw Error()</script><img src="x" onerror="throw Error()"></span></article>'))
    .toMatchObject({ title: 'Tea', instructions: [{ lines: ['Boil'] }] })
})
it('reads groups only in a recognized card', () => {
  const data = '<div class="wprm-recipe"><h2 class="wprm-recipe-name">Toast</h2>' +
    '<h3 class="wprm-recipe-ingredient-group-name">Base</h3><li class="wprm-recipe-ingredient">Bread</li>' +
    '<li class="wprm-recipe-instruction">Toast.</li></div>'
  expect(extractRecipe(data)?.ingredients).toEqual([{ heading: 'Base', lines: ['Bread'] }])
  expect(extractRecipe(data.replace('wprm-recipe"', 'unknown"'))).toBeNull()
})
it.each(['localhost','127.1','2130706433','0x7f000001','[::ffff:7f00:1]','[::1]','[fe80::1]',
  '169.254.169.254','10.0.0.1','192.168.0.1','100.64.0.1','[fc00::1]','192.0.2.1','172.16.5.1',
  '224.0.0.1','[2001:db8::1]','[64:ff9b::7f00:1]','0.0.0.0','host.local','user@example.com','example.com:8443'
])('blocks nonpublic or unsafe address %s', host => expect(() => recipeUrl('https://' + host)).toThrow())
it('rejects non-HTTP and mixed DNS and pins the checked address across redirects', async () => {
  expect(() => recipeUrl('file:///etc/hosts')).toThrow()
  expect(publicAddress('2606:4700:4700::1111')).toBe(true)
  const resolve = vi.fn().mockResolvedValueOnce(['8.8.8.8']).mockResolvedValueOnce(['8.8.8.8', '::1'])
  const request = vi.fn().mockResolvedValue({ redirect: '/again' })
  await expect(recipeFetch('https://site.example', false, signal, resolve, request)).rejects.toThrow()
  expect(request).toHaveBeenCalledExactlyOnceWith(expect.any(URL), '8.8.8.8', false, signal)
  await expect(recipeFetch('https://site.example', true, signal, async () => ['8.8.8.8'],
    async () => ({ redirect: 'http://169.254.169.254/' }))).rejects.toThrow()
  await expect(recipeFetch('https://site.example', false, signal, async () => ['8.8.8.8'], request)).rejects.toThrow('redirects')
})
it('migrates a released schema 2 without changing original recipes or meal slots', () => {
  const sql = new Database(':memory:')
  const parts = readFileSync(new URL('../../src/main/db/migrations.ts', import.meta.url), 'utf8').split(String.fromCharCode(96))
  sql.exec(parts[1] + parts[3])
  sql.pragma('user_version = 2')
  sql.exec("INSERT INTO recipes(id,title,created_at) VALUES('a','Soup','2026-01-01');" +
    "INSERT INTO meal_slots VALUES('one','2026-01-02','lunch','a','Soup')")
  runMigrations(sql)
  runMigrations(sql)
  const api = createRecipeService(sql, () => signal, vi.fn())
  expect(api.get('a').title).toBe('Soup')
  expect(sql.pragma('user_version', { simple: true })).toBe(3)
  expect(sql.prepare('SELECT recipe_id FROM meal_slots').pluck().get()).toBe('a')
  expect(sql.pragma('integrity_check', { simple: true })).toBe('ok')
  expect(sql.pragma('foreign_key_check')).toEqual([])
  sql.close()
})
it('deduplicates, suspends on observance, restores the queue and preserves content until deletion', async () => {
  const { sqlite } = openDatabase(':memory:')
  const paused = AbortSignal.abort()
  const load = vi.fn().mockResolvedValue(extractRecipe(script(schema)))
  const notify = vi.fn()
  const api = createRecipeService(sqlite, () => paused, notify, load)
  const item = api.submit('https://site.example/tea', 'one')
  expect(api.submit(item.url!, 'two').id).toBe(item.id)
  api.pump()
  expect(load).not.toHaveBeenCalled()
  const restarted = createRecipeService(sqlite, () => signal, notify, load)
  restarted.start()
  await vi.waitFor(() => expect(api.list()[0]).toMatchObject({ status: 'imported', unread: true }))
  restarted.read(item.id)
  expect(api.get(item.id)).toMatchObject({ unread: false, content: { title: schema.name } })
  expect(load).toHaveBeenCalledOnce()
  api.remove(item.id)
  expect(api.list()).toEqual([])
  await new Promise(resolve => setImmediate(resolve))
  sqlite.close()
})

it('pauses in-flight work and retries only after the controller permits it', async () => {
  const { sqlite } = openDatabase(':memory:')
  let control = new AbortController()
  const notify = vi.fn()
  const load = vi.fn().mockImplementationOnce((_url, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('paused')))
  })).mockResolvedValue(null)
  const service = createRecipeService(sqlite, () => control.signal, notify, load)
  const item = service.submit('https://site.example/recipe', 'a')
  service.pump()
  notify.mockClear()
  control.abort()
  await vi.waitFor(() => expect(service.get(item.id).status).toBe('queued'))
  expect(notify).not.toHaveBeenCalled()
  control = new AbortController()
  service.pump()
  await vi.waitFor(() => expect(service.get(item.id).status).toBe('link-only'))
  expect(load).toHaveBeenCalledTimes(2)
  await new Promise(resolve => setImmediate(resolve))
  sqlite.close()
})

it('bounds queued work and concurrent fetches', async () => {
  const { sqlite } = openDatabase(':memory:')
  const control = new AbortController()
  const load = vi.fn().mockImplementation((_url, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('paused')))
  }))
  const service = createRecipeService(sqlite, () => control.signal, vi.fn(), load)
  for (let n = 0; n < 25; n++) service.submit('https://site.example/' + n, String(n))
  expect(() => service.submit('https://site.example/limit', 'limit')).toThrow('queue full')
  service.pump()
  expect(load).toHaveBeenCalledTimes(2)
  control.abort()
  await new Promise(resolve => setImmediate(resolve))
  sqlite.close()
})

it('reconciles display punctuation and explicit WP notes without changing recipe values', () => {
  const recipe = { '@type': 'Recipe', name: 'Toast', prepTime: 'PT5M',
    recipeIngredient: ['2 slices ((thick))'], recipeInstructions: ['Toast 2 - 3 minutes.'] }
  const card = '<article class="wprm-recipe"><h1 class="wprm-recipe-name">Toast</h1>' +
    '<p class="wprm-recipe-prep_time">5 minutes</p><h3 class="wprm-recipe-ingredient-group-name">Base</h3>' +
    '<li class="wprm-recipe-ingredient"><span class="wprm-checkbox-container">▢ </span>2 slices ' +
    '<span class="wprm-recipe-ingredient-notes">(thick)</span></li>' +
    '<p class="wprm-recipe-instruction">Toast 2 – 3 minutes.</p><aside class="wprm-recipe-notes">Cool.</aside></article>'
  expect(extractRecipe(script(recipe) + card)).toMatchObject({ ingredients: [{ heading: 'Base', lines: ['2 slices (thick)'] }],
    prep: 'PT5M', notes: ['Cool.'], instructions: [{ lines: recipe.recipeInstructions }] })
  for (const changed of [card.replace('2 slices', '3 slices'), card.replace('5 minutes', '6 minutes'),
    card.replace('3 minutes', '4 minutes'), card.replace('thick', 'thin')]) {
    expect(extractRecipe(script(recipe) + changed)).toBeNull()
  }
})

it.each(['link-only', 'failed'])('retries %s on the same record and deduplicates replays', async status => {
  const { sqlite } = openDatabase(':memory:')
  const load = vi.fn().mockResolvedValue(extractRecipe(script(schema)))
  const service = createRecipeService(sqlite, () => signal, vi.fn(), load)
  const url = 'https://site.example/original'
  const first = service.submit(url, 'first')
  sqlite.prepare('UPDATE recipe_imports SET status=?,attempts=3,message=?').run(status, 'Previous failure')
  service.read(first.id)
  expect(service.submit(url, 'first').status).toBe(status)
  const retry = service.submit(url, 'retry')
  expect(retry).toMatchObject({ id: first.id, unread: false, status: 'queued', message: null })
  expect(service.submit(url, 'parallel').id).toBe(first.id)
  await vi.waitFor(() => expect(service.get(first.id).status).toBe('imported'))
  expect(service.submit(url, 'another').status).toBe('imported')
  expect(service.list()).toHaveLength(1)
  expect(load).toHaveBeenCalledOnce()
  sqlite.close()
})
