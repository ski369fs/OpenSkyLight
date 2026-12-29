import assert from 'node:assert/strict'
import { launchApp, newUserData, cleanupUserData } from './e2e-lib.mjs'

// Stand in for the RFB transport only. The actual kiosk adapter emits events
// on the canvas and Playwright replays them against the real Electron UI.
const userData = newUserData('osl-gestures-')
const { app, page } = await launchApp({ userData })
try {
  page.setDefaultTimeout(5000)
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.addScriptTag({ path: 'docker/kiosk-touch.js' })
  await page.evaluate(() => {
    const container = document.createElement('div')
    container.id = 'noVNC_container'
    container.style.cssText = 'position:fixed;top:0;left:0;pointer-events:none;opacity:0'
    const canvas = document.createElement('canvas')
    canvas.width = 1280
    canvas.height = 800
    container.append(canvas)
    document.body.append(container)
    window.events = []
    for (const type of ['wheel', 'mousemove', 'mousedown', 'mouseup']) {
      canvas.addEventListener(type, e => {
        window.events.push({ type, x: e.clientX, y: e.clientY, dx: e.deltaX, dy: e.deltaY })
      })
    }
    window.touch = (type, x, y, fingers) => {
      const point = new Touch({ identifier: 1, target: canvas, clientX: x, clientY: y })
      const event = new TouchEvent(type, { bubbles: true, cancelable: true,
        touches: Array(fingers).fill(point), changedTouches: [point] })
      if (canvas.dispatchEvent(event)) throw Error('Native gesture leaked through')
    }
  })
  async function touch(type, x, y, count = type === 'touchend' ? 0 : 1) {
    await page.evaluate(args => window.touch(...args), [type, x, y, count])
  }
  const events = () => page.evaluate(() => window.events.splice(0))
  async function replay() {
    for (const e of await events()) {
      await page.mouse.move(e.x, e.y)
      if (e.type === 'mousedown') await page.mouse.down()
      if (e.type === 'mouseup') await page.mouse.up()
      if (e.type === 'wheel') await page.mouse.wheel(e.dx, e.dy)
    }
  }
  async function drag(x, y, endX, endY) {
    await touch('touchstart', x, y)
    await page.waitForFunction(() => window.events.some(e => e.type === 'mousedown'))
    await touch('touchmove', endX, endY)
    await touch('touchend', endX, endY)
    await replay()
  }
  for (const [x, y, axis] of [[500, 200, 'dy'], [300, 400, 'dx']]) {
    await touch('touchstart', 500, 400)
    await touch('touchmove', x, y)
    await touch('touchend', x, y)
    const result = await events()
    assert.ok(result.length && result.every(e => e.type === 'wheel' && e[axis] > 0))
  }
  // Fast taps never wait for the drag timer or send redundant hover packets.
  await page.evaluate(() => {
    for (let i = 0; i < 25; i++) {
      window.touch('touchstart', 400, 400, 1)
      window.touch('touchend', 400, 400, 0)
    }
  })
  assert.deepEqual((await events()).map(e => e.type), Array(25).fill(['mousedown', 'mouseup']).flat())
  await touch('touchstart', 400, 400)
  await touch('touchcancel', 400, 400, 0)
  await page.waitForTimeout(450)
  assert.deepEqual(await events(), [])
  for (const type of ['blur', 'offline', 'pagehide', 'disconnect', 'touchcancel']) {
    await page.evaluate(() => document.documentElement.classList.add('noVNC_connected'))
    await touch('touchstart', 400, 400)
    await page.waitForFunction(() => window.events.some(e => e.type === 'mousedown'))
    if (type === 'touchcancel') await touch(type, 400, 400, 0)
    else await page.evaluate(type => {
      if (type === 'disconnect') document.documentElement.classList.remove('noVNC_connected')
      else window.dispatchEvent(new Event(type))
    }, type)
    await touch('touchend', 400, 400)
    assert.deepEqual((await events()).map(e => e.type), ['mousemove', 'mousedown', 'mouseup'])
  }
  await touch('touchstart', 25, 25)
  await touch('touchstart', 400, 400)
  await touch('touchend', 400, 400)
  assert.deepEqual((await events()).map(e => e.type), ['mousemove', 'mousedown', 'mouseup', 'mousedown', 'mouseup'])
  await touch('touchstart', 300, 300)
  await touch('touchstart', 300, 300, 2)
  await touch('touchend', 300, 300)
  assert.deepEqual(await events(), [])
  await touch('touchstart', 25, 25)
  assert.deepEqual((await events()).map(e => e.type), ['mousemove', 'mousedown'])
  await page.waitForTimeout(4000)
  assert.deepEqual(await events(), [])
  await touch('touchend', 25, 25)
  assert.equal((await events()).at(-1).type, 'mouseup')

  await page.getByLabel('Customize home screen').click()
  await page.getByLabel('Remove Meals today').click()
  await page.getByLabel('Remove Chores progress').click()
  const tile = page.locator('[data-tile-id="default-starBalances"]')
  const b = await tile.boundingBox()
  const grid = await page.locator('[data-home-grid]').boundingBox()
  await drag(b.x + b.width / 2, b.y + b.height / 2, b.x + b.width / 2, grid.y + b.height / 2)
  await page.waitForFunction(y => document.querySelector('[data-tile-id="default-starBalances"]').getBoundingClientRect().top < y, b.y - 100)
  await page.getByRole('button', { name: 'Done', exact: true }).click()
  const week = await page.getByRole('button', { name: 'Week', exact: true }).boundingBox()
  await touch('touchstart', week.x + 8, week.y + 10)
  await touch('touchend', week.x + 8, week.y + 10)
  await replay()
  await page.getByLabel('Add event').waitFor()
  await page.getByLabel('Add event').click()
  const title = page.getByPlaceholder("What's happening?")
  const z = await page.locator('[data-skbtn="z"]').boundingBox()
  for (let i = 0; i < 8; i++) {
    await touch('touchstart', z.x + 12, z.y + 12)
    await touch('touchend', z.x + 12, z.y + 12)
  }
  await replay()
  assert.equal(await title.inputValue(), 'zzzzzzzz')
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()

  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'range'
    input.style.cssText = 'position:fixed;left:200px;top:200px;width:400px;height:40px;z-index:999'
    document.body.append(input)
  })
  await drag(400, 220, 560, 220)
  assert.ok(Number(await page.locator('input[type=range]').last().inputValue()) > 80)
  console.log('PASS kiosk canvas taps, two scroll axes, pinch suppression, corner hold, home drag, calendar and slider')
} finally {
  await app.close()
  cleanupUserData(userData)
}
