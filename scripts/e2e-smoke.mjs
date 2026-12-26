// End-to-end smoke test: launch the built app with an isolated data dir,
// create an event through the real UI, and verify it appears in the week grid.
import { _electron as electron } from 'playwright-core'
import assert from 'node:assert/strict'
import { waitForBoot } from './e2e-lib.mjs'
import { createRequire } from 'node:module'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const userData = mkdtempSync(join(tmpdir(), 'osl-smoke-'))
mkdirSync('shots', { recursive: true })

// Install the observer before the first document loads, in the disposable profile only.
function observeZoom(contents) {
  const setLimits = contents.setVisualZoomLevelLimits.bind(contents)
  const calls = []
  let documentId = 0
  contents.on('did-navigate', () => { documentId++ })
  contents.setVisualZoomLevelLimits = (...limits) => {
    const id = documentId
    const frame = contents.mainFrame
    const url = contents.getURL()
    const result = setLimits(...limits)
    calls.push(async () => {
      await result
      return { url, limits, active: id === documentId && frame === contents.mainFrame }
    })
    return result
  }
  contents.readZoomChecks = () => Promise.all(calls.splice(0).map(check => check()))
}

const entry = join(userData, 'smoke.cjs')
writeFileSync(entry, `
  require('electron').app.once('browser-window-created', (_, win) => {
    (${observeZoom})(win.webContents)
  })
  require(${JSON.stringify(require.resolve('../out/main/index.js'))})
`)

const app = await electron.launch({
  executablePath: electronPath,
  args: [entry, '--windowed'],
  env: { ...process.env, OSL_USER_DATA: userData }
})

try {
  let stderr = ''
  app.process().stderr.on('data', (chunk) => { stderr += chunk })
  const page = await app.firstWindow()
  await waitForBoot(page)
  const info = await page.evaluate(() => window.osl.invoke('app:getInfo'))
  assert.equal(info.data.version, require('../package.json').familyVersion)
  const dashboard = page.url()
  const cdp = await page.context().newCDPSession(page)
  await checkPinchZoom()
  assert.equal(await page.evaluate(() => typeof window.require), 'undefined')
  assert.equal(await page.evaluate(() => window.open('about:blank') === null), true)
  const blocked = await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Missing navigation event')), 5000)
      contents.once('will-frame-navigate', (event) => {
        clearTimeout(timer)
        resolve(event.defaultPrevented)
      })
      void contents.executeJavaScript("location.href = 'http://127.0.0.1:1/'").catch(reject)
    })
  })
  assert.equal(blocked, true)
  assert.equal(page.url(), dashboard)
  const recovered = page.waitForEvent('framenavigated', frame => frame === page.mainFrame() && frame.url() === dashboard)
  await page.evaluate(() => { window.location.href = 'about:blank' })
  await recovered
  await waitForBoot(page)
  assert.equal(page.url(), dashboard)
  assert.equal(app.windows().length, 1)
  async function checkPinchZoom() {
    const calls = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].webContents.readZoomChecks()
    )
    assert.deepEqual(calls, [
      { url: dashboard, limits: [1, 1], active: true }
    ])
    await cdp.send('Input.synthesizePinchGesture', {
      x: 320, y: 240, scaleFactor: 1.5, gestureSourceType: 'touch'
    })
    assert.equal(await page.evaluate(() => window.visualViewport.scale), 1)
    assert.doesNotMatch(stderr, /Render frame was disposed|Failed to lock pinch zoom/)
  }
  await checkPinchZoom()
  await page.reload()
  await waitForBoot(page)
  await checkPinchZoom()
  await cdp.detach()
  // the app boots to Home; event creation lives on the calendar views
  await page.getByRole('button', { name: 'Week', exact: true }).click()

  // Open the editor via the FAB and create an event
  await page.getByLabel('Add event').click()
  await page.getByPlaceholder("What's happening?").fill('Soccer practice')
  await page.getByRole('button', { name: 'Save', exact: true }).click()

  // The card should appear in the week grid
  await page.waitForSelector('text=Soccer practice', { timeout: 5000 })
  await page.screenshot({ path: 'shots/smoke-created.png' })

  // Reopen it and verify the editor loads the event
  await page.getByText('Soccer practice').first().click()
  await page.waitForSelector('text=Edit event', { timeout: 5000 })

  console.log('SMOKE PASS: event created and visible in week view')
} finally {
  await app.close()
  rmSync(userData, { recursive: true, force: true })
}
