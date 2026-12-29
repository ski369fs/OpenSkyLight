import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { launchApp, newUserData, cleanupUserData, waitForBoot } from './e2e-lib.mjs'

const userData = newUserData('osl-recipes-')
const { app, page } = await launchApp({ userData, packaged: process.argv.includes('--packaged') })
try {
  page.setDefaultTimeout(8000)
  await page.setViewportSize({ width: 1920, height: 1080 })
  const invoke = async (name, arg) => {
    const result = await page.evaluate(([name, arg]) => window.osl.invoke(name, arg), [name, arg])
    if (!result.ok) throw Error(result.error.message)
    return result.data
  }
  const fixture = {
    '@type': 'Recipe', name: 'Roasted tomato & basil soup', author: { name: 'Family kitchen' },
    recipeYield: '4 bowls', prepTime: '15 min', cookTime: '35 min',
    recipeIngredient: [
      { name: 'For the roasting tray', itemListElement: ['1 kg ripe tomatoes, halved', '1 red onion, quartered',
        '4 garlic cloves, peeled', '2 tbsp olive oil', '½ tsp sea salt', '¼ tsp ground black pepper'] },
      { name: 'To finish', itemListElement: ['2 cups vegetable stock', '1 handful fresh basil', '1 tsp lemon juice', 'עלי בזיליקום להגשה'] }
    ],
    recipeInstructions: [
      { '@type': 'HowToSection', name: 'Roast the vegetables', itemListElement: [
        'Heat the oven to 200°C. Arrange the tomatoes cut-side up on a rimmed tray.',
        'Tuck the onion and garlic between the tomatoes. Drizzle with olive oil and season with salt and pepper.',
        'Roast for 30 minutes, until the edges begin to caramelize.' ] },
      { '@type': 'HowToSection', name: 'Blend and serve', itemListElement: [
        'Transfer the vegetables and tray juices to a saucepan. Add the stock.',
        'Simmer for 5 minutes, then remove from the heat.',
        'Add the basil and blend with an immersion blender until smooth.',
        'Stir in the lemon juice and serve with fresh basil.' ] }
    ], recipeNotes: ['Keep the immersion blender submerged while blending.']
  }
  // No external DNS or sockets. Exercise the real main-process parser and worker.
  await app.evaluate((_, data) => {
    const dns = process.getBuiltinModule('node:dns/promises')
    dns.Resolver.prototype.resolve4 = async () => ['8.8.8.8']
    dns.Resolver.prototype.resolve6 = async () => []
    const { Readable } = process.getBuiltinModule('node:stream')
    const https = process.getBuiltinModule('node:https')
    let firstMissing = true
    https.request = (options, respond) => {
      const missing = options.path.startsWith('/missing')
      const html = missing && firstMissing ? '<p>Missing</p>' :
        '<script type="application/ld+json">' + JSON.stringify(missing ? { ...data, name: 'Recovered recipe' } : data) + '</script>'
      if (missing) firstMissing = false
      const stream = Readable.from([Buffer.from(html)])
      Object.assign(stream, { socket: { remoteAddress: options.hostname }, complete: true,
        statusCode: 200, headers: { 'content-type': 'text/html' } })
      return { on() {}, end() { respond(stream) } }
    }
  }, fixture)
  const port = 8426
  await invoke('settings:set', { patch: { companion: { enabled: true, port }, theme: 'light' } })
  await page.waitForFunction(async () => (await window.osl.invoke('companion:getStatus')).data.running)
  const invite = await invoke('companion:issueToken')
  const base = 'http://127.0.0.1:' + port
  const original = 'https://kitchen.example/soup?lang=en&serves=4'
  const link = base + '/recipes/import#url=' + encodeURIComponent(original)
  const opened = app.waitForEvent('window')
  await app.evaluate(({ BrowserWindow }, url) => {
    const win = new BrowserWindow({ width: 400, height: 830, webPreferences: { partition: 'recipes' } })
    void win.loadURL(url)
  }, link)
  const phone = await opened
  phone.setDefaultTimeout(8000)
  await phone.getByLabel('Six-digit code').fill(invite.code)
  await phone.getByRole('button', { name: 'Pair this device' }).click()
  const send = phone.getByRole('button', { name: 'Send to FamilyHub' })
  await send.waitFor()
  assert.equal(new URL(phone.url()).hash, '')
  assert.equal((await invoke('recipes:list')).length, 0)
  assert.equal(await phone.locator('input[type=url]').inputValue(), original)
  await phone.screenshot({ path: 'shots/recipe-phone.png', animations: 'disabled' })
  await send.click()
  await phone.getByText(/FamilyHub received/).waitFor()
  const cooking = page.locator('[data-cooking]')
  await cooking.waitFor()
  await cooking.getByText(fixture.name).waitFor()
  await page.getByRole('checkbox').first().check()
  const click = name => page.getByRole('button', { name, exact: true }).click()
  await click('Next step')
  await page.waitForFunction(() => document.querySelector('[aria-current="step"]')?.textContent.includes('Tuck'))
  await page.screenshot({ path: 'shots/recipe-cooking.png', animations: 'disabled' })
  const id = (await invoke('recipes:list'))[0].id
  const saved = (await invoke('recipes:get', { id })).content
  assert.equal(await cooking.getByRole('button', { name: '1×' }).getAttribute('aria-pressed'), 'true')
  await click('½×')
  await cooking.getByText('½ kg ripe tomatoes, halved').waitFor()
  await cooking.getByText(/Yield 2 bowls/).waitFor()
  await page.screenshot({ path: 'shots/recipe-half.png', animations: 'disabled' })
  await page.setViewportSize({ width: 1280, height: 800 })
  await click('2×')
  await cooking.getByText('2 kg ripe tomatoes, halved').waitFor()
  await cooking.getByText(/Yield 8 bowls/).waitFor()
  await page.screenshot({ path: 'shots/recipe-double.png', animations: 'disabled' })
  const pane = page.getByLabel('Ingredients', { exact: true })
  const top = await pane.evaluate(el => { el.scrollTop = 110; return el.scrollTop })
  assert.ok(top > 0)
  await click('Minimize')
  await invoke('recipes:import', { url: 'https://kitchen.example/missing', requestId: randomUUID() })
  await page.waitForFunction(async () => (await window.osl.invoke('recipes:list')).data.some(i => i.status === 'link-only'))
  await page.getByRole('button', { name: /Resume Recipe/ }).click()
  assert.ok(await page.getByRole('checkbox').first().isChecked())
  assert.equal(await pane.evaluate(el => el.scrollTop), top)
  assert.equal(await cooking.getByRole('button', { name: '2×' }).getAttribute('aria-pressed'), 'true')
  assert.deepEqual((await invoke('recipes:get', { id })).content, saved)
  await click('1×')
  await cooking.getByText('1 kg ripe tomatoes, halved').waitFor()
  assert.match(await cooking.locator('[aria-current="step"]').innerText(), /Tuck/)
  await click('Close')
  await page.getByRole('button', { name: /^Recipes/ }).click()
  await click('All Recipes')
  await page.getByText(fixture.name).waitFor()
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.screenshot({ path: 'shots/recipe-library.png', animations: 'disabled' })
  await page.getByText(/Incomplete or conflicting/).click()
  await cooking.getByRole('img').waitFor()
  await click('Close')
  assert.ok((await invoke('recipes:list')).every(r => !r.unread))
  const previous = (await invoke('recipes:list')).find(r => r.status === 'link-only')
  await click('Retry import')
  await cooking.getByText('Recovered recipe').waitFor()
  await click('Close')
  assert.equal((await invoke('recipes:get', { id: previous.id })).status, 'imported')
  await phone.goto(link)
  await send.click()
  await phone.getByText(/FamilyHub received/).waitFor()
  assert.equal((await invoke('recipes:list')).length, 2)
  await page.reload()
  await waitForBoot(page)
  await page.getByRole('button', { name: /^Recipes/ }).click()
  await click('Recent')
  await page.getByText(fixture.name).waitFor()
  await page.getByRole('button', { name: 'Delete', exact: true }).first().click()
  await click('Confirm delete')
  await page.waitForFunction(async () => (await window.osl.invoke('recipes:list')).data.length === 1)
  // Existing edits and an explicit opt-out must both survive incoming recipes.
  await click('Import URL')
  const input = page.getByPlaceholder('https://…')
  await input.fill('https://kitchen.example/unsaved')
  await invoke('recipes:import', { url: 'https://kitchen.example/second', requestId: randomUUID() })
  await page.waitForFunction(async () => (await window.osl.invoke('recipes:list')).data.some(r => r.url.endsWith('/second') && r.status === 'imported'))
  await page.waitForTimeout(2400)
  assert.equal(await input.inputValue(), 'https://kitchen.example/unsaved')
  assert.equal(await cooking.isVisible(), false)
  await page.keyboard.press('Escape')
  await page.mouse.click(12, 12)
  await cooking.waitFor()
  await click('Close')
  await invoke('settings:set', { patch: { recipeAutoOpen: false } })
  await page.reload()
  await waitForBoot(page)
  const third = await invoke('recipes:import', { url: 'https://kitchen.example/third', requestId: randomUUID() })
  await page.waitForFunction(async id => (await window.osl.invoke('recipes:get', { id })).data.status === 'imported', third.id)
  await page.waitForTimeout(2400)
  assert.equal(await cooking.isVisible(), false)
  await invoke('recipes:open', { id: third.id })
  await cooking.waitFor()
  await click('Close')
  const post = () => phone.evaluate(async () => (await fetch('/api/recipes/import', {
    method: 'POST', headers: { Authorization: 'Bearer ' + localStorage.getItem('osl.companionToken') }, body: '{}'
  })).status)
  for (let n = 0; n < 10; n++) await post()
  assert.equal(await post(), 429)
  await invoke('companion:unpairAll')
  assert.equal(await post(), 401)
  console.log('PASS recipe sharing, confirmation, Inbox, link-only, progress, reload, deduplication, limits and revocation')
} finally {
  await app.close()
  cleanupUserData(userData)
}
