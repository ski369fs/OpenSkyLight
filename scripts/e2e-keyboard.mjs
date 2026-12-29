import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { launchApp, newUserData, cleanupUserData, waitForBoot } from './e2e-lib.mjs'

const userData = newUserData('osl-keyboard-')
const { app, page } = await launchApp({ userData })
try {
  page.setDefaultTimeout(6000)
  const button = name => page.getByRole('button', { name, exact: true }).click()
  const tray = page.locator('.osl-osk-tray')
  const press = async (...keys) => {
    for (const key of keys) await tray.locator(`[data-skbtn="${key}"]`).click()
  }
  const hidden = () => tray.waitFor({ state: 'hidden' })
  async function visible(field) {
    await tray.waitFor()
    const rect = await field.boundingBox()
    assert.ok(rect.y >= 0 && rect.y + rect.height <= (await tray.boundingBox()).y)
    assert.ok(await field.evaluate(el => el === document.activeElement))
  }

  await button('Lists')
  await button('New list')
  const name = page.getByPlaceholder('e.g. Groceries')
  // New dialogs open the tray without a second tap. Refocusing after Done must not.
  await visible(name)
  // Mouse events here match the remote Electron side of a VNC connection.
  async function down(key) {
    const b = await tray.locator(`[data-skbtn="${key}"]`).boundingBox()
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.mouse.down()
  }
  await down('z')
  await page.waitForTimeout(1250) // exceeds several library repeat intervals
  assert.equal(await name.inputValue(), 'z')
  await page.mouse.up()
  const rapid = 'zzxzzxzzxzzxzzxzzxzzxzzx'
  for (const key of rapid) {
    await down(key)
    await page.mouse.up()
  }
  assert.equal(await name.inputValue(), 'z' + rapid)
  await down('{bksp}')
  await page.waitForTimeout(950)
  await page.mouse.up()
  const expected = 'z' + rapid.slice(0, -1)
  assert.equal(await name.inputValue(), expected)
  await down('x')
  await tray.locator('[data-skbtn="x"]').evaluate(el => {
    for (const type of ['pointercancel', 'lostpointercapture']) {
      el.dispatchEvent(new PointerEvent(type, { bubbles: true }))
    }
    window.dispatchEvent(new Event('blur'))
  })
  await page.waitForTimeout(900)
  assert.equal(await name.inputValue(), expected + 'x')
  await page.mouse.up()
  await down('z')
  await page.keyboard.press('Escape')
  await hidden()
  await page.waitForTimeout(900)
  await page.mouse.up()
  assert.equal(await name.inputValue(), expected + 'xz')
  await name.fill('')
  await name.click()
  await visible(name)
  await press('{done}')
  await name.evaluate(el => { el.blur(); el.focus() })
  await hidden()
  await name.click()
  await visible(name)
  await press('{hebrew}', ...'שלום')
  assert.equal(await name.inputValue(), 'שלום')
  assert.equal(await name.evaluate(el => getComputedStyle(el).direction), 'rtl')
  await press('{space}', '{abc}', '{shift}', 'A', 'b')
  await name.evaluate(el => el.setSelectionRange(5, 7))
  await press('x')
  assert.equal(await name.inputValue(), 'שלום x')
  await press('{bksp}')
  await page.keyboard.type('list')
  await hidden()
  assert.equal(await name.inputValue(), 'שלום list')
  await name.click()
  await press('{done}')
  await hidden()
  await button('Save')
  const item = page.getByPlaceholder('Add item…')
  await item.click()
  await visible(item)
  await press('a', '{numbers}', '1', '{abc}', '{enter}')
  await hidden()
  assert.equal(await item.inputValue(), 'a1')

  // Exercise Chromium touch events as well as the mouse path used by VNC.
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  async function tap(locator) {
    const { x, y, width, height } = await locator.boundingBox()
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x: x + width / 2, y: y + height / 2 }]
    })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  }
  await tap(item)
  await visible(item)
  await tap(tray.locator('[data-skbtn="z"]'))
  await page.waitForFunction(() => document.activeElement?.value === 'a1z')
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await page.keyboard.press('Escape')
  await hidden()

  await page.getByLabel('Settings').click()
  await button('Shabbat & Yom Tov')
  await page.getByText('Location, providers & timing').click()
  const margin = page.getByLabel('Activate before entry (min)')
  await margin.click()
  await visible(margin)
  assert.equal(await tray.locator('[data-skbtn="q"]').count(), 0)
  await margin.selectText()
  await press('1', '2', '{bksp}')
  assert.equal(await margin.inputValue(), '1')
  await page.keyboard.press('Escape')
  await hidden()
  await button('General')
  const search = page.getByPlaceholder('Search city…')
  const mode = async (label, value) => {
    await button(label)
    await page.waitForFunction(async expected =>
      (await window.osl.invoke('settings:getAll')).data.keyboardMode === expected, value)
  }
  await mode('Always', 'always')
  await search.focus()
  await visible(search)
  await page.keyboard.type('xy')
  await search.evaluate(el => el.setSelectionRange(1, 1))
  await press('a')
  assert.equal(await search.inputValue(), 'xay')
  await mode('Off', 'off')
  await search.click()
  await hidden()
  await page.reload()
  await waitForBoot(page)
  assert.equal(await page.evaluate(async () => (await window.osl.invoke('settings:getAll')).data.keyboardMode), 'off')
  await page.getByLabel('Settings').click()
  await button('General')
  await mode('Automatic', 'auto')
  await page.getByLabel('Close').click()

  await button('Week')
  await page.getByLabel('Add event').click()
  const title = page.getByPlaceholder("What's happening?")
  await visible(title)
  await press('a')
  const location = page.getByPlaceholder('Location (optional)')
  await location.click()
  await visible(location)
  await press('b', '{done}')
  assert.equal(await title.inputValue(), 'a')
  assert.equal(await location.inputValue(), 'b')
  await button('Cancel')
  await page.getByRole('button', { name: '+ Meals' }).first().click()
  const dinner = page.getByPlaceholder("What's for dinner?")
  await dinner.click()
  await visible(dinner)
  await press('m')
  await button('Cancel')
  await hidden()

  // Synthetic controls cover future multiline fields without adding dashboard features.
  await page.evaluate(() => {
    const box = document.createElement('div')
    box.className = 'fixed top-0 left-0 z-50 bg-white'
    box.innerHTML = '<textarea id="notes" dir="auto"></textarea><input readonly><input disabled><input type="checkbox"><select><option>One</option></select>'
    document.querySelector('[data-dashboard]').append(box)
  })
  const notes = page.locator('#notes')
  await notes.click()
  await press('a', '{enter}', 'b')
  assert.equal(await notes.inputValue(), 'a\nb')
  for (const selector of ['input[readonly]', 'input[disabled]', 'input[type=checkbox]', 'select']) {
    await page.locator(selector).first().evaluate(el => { el.focus(); el.click() })
    await hidden()
  }

  // Render the actual stylesheets against isolated noVNC DOM fixtures.
  const styles = ['kiosk', 'desktop'].map(n => readFileSync('docker/' + n + '.css', 'utf8'))
  const cursors = await page.evaluate(styles => styles.map(css => {
    const host = document.body.appendChild(document.createElement('div'))
    const root = host.attachShadow({ mode: 'open' })
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    root.adoptedStyleSheets = [sheet]
    const body = root.appendChild(document.createElement('body'))
    body.innerHTML = '<div id="noVNC_container"><canvas></canvas></div><div id="noVNC_control_bar"></div>'
    const canvas = body.querySelector('canvas')
    canvas.style.cursor = 'none'
    const fallback = body.appendChild(document.createElement('canvas'))
    fallback.style.pointerEvents = 'none'
    fallback.style.visibility = 'visible'
    return [getComputedStyle(canvas).cursor, getComputedStyle(canvas).visibility,
      getComputedStyle(fallback).visibility, getComputedStyle(body.querySelector('#noVNC_control_bar')).display]
  }), styles)
  assert.deepEqual(cursors, [['none', 'visible', 'hidden', 'none'], ['default', 'visible', 'hidden', 'block']])
  console.log('PASS keyboard, mixed text, numeric, selection, modes, physical typing, noVNC cursor styles')
} finally {
  await app.close()
  cleanupUserData(userData)
}
