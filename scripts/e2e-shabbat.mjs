import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { launchApp, newUserData, cleanupUserData, waitForBoot } from './e2e-lib.mjs'
import Database from 'better-sqlite3'
import { DateTime } from 'luxon'

const userData = newUserData('osl-shabbat-')
const calendar = JSON.parse(readFileSync('tests/fixtures/shabbat/hebcal-2026.json', 'utf8'))
const html = readFileSync('tests/fixtures/shabbat/vayechi.html', 'utf8')

async function check(restart) {
  const { app, page } = await launchApp({ userData })
  try {
    page.setDefaultTimeout(7000)
    await app.evaluate((_, { calendar, html, restart }) => {
      Date.now = () => Date.parse('2026-12-25T10:00:00+02:00')
      globalThis.fetch = async (url, init) => {
        if (restart || init?.redirect !== 'error') throw new Error('Unexpected network call')
        if (String(url).startsWith('https://www.hebcal.com/hebcal?')) return Response.json(calendar)
        if (url === 'https://ksym.org.il/en/zmanim') return new Response(html, { headers: { 'content-type': 'text/html' } })
        throw new Error('Unexpected destination')
      }
    }, { calendar, html, restart })
    const click = name => page.getByRole('button', { name, exact: true }).click()
    await page.getByLabel('Settings').click()
    await click('Shabbat & Yom Tov')
    const sheet = page.locator('.animate-sheet-up')
    const shot = async (name) => {
      await sheet.evaluate((el, name) => {
        if (name === 'preferences') el.querySelectorAll('details')[0].scrollIntoView()
        else el.scrollTop = name === 'import' ? el.scrollHeight : 0
      }, name)
      await sheet.screenshot({ path: 'shots/shabbat-' + name + '.png', animations: 'disabled' })
    }
    if (restart) {
      await page.getByText('Entry · manual').waitFor()
      await page.getByText('Exit · imported').waitFor()
      await page.getByText('Compare providers & edit times').click()
      await click('Reset end')
      await page.getByText('Exit · ksym').waitFor()
      await page.getByText('Entry · manual').waitFor()
      return
    }
    await page.getByText('Location, providers & timing').click()
    assert.equal(await page.getByLabel('Activate before entry (min)').inputValue(), '5')
    const margin = page.getByLabel('Resume after exit (min)')
    assert.equal(await margin.inputValue(), '0')
    await margin.fill('5')
    await margin.fill('0')
    await page.getByRole('switch', { name: /Prefer KSYM/ }).click()
    const automatic = page.getByRole('switch', { name: 'Automatic KSYM retrieval' })
    assert.equal(await automatic.getAttribute('aria-checked'), 'false')
    await automatic.click()
    await shot('preferences')
    await click('Save preferences')
    await page.getByText('Check next KSYM').waitFor()
    await page.getByText(/Paused pending site permission/).waitFor()
    await click('Validate Hebcal')
    await page.getByLabel('Observance', { exact: true }).waitFor()
    await click('Check next KSYM')
    await page.getByText('Exit · ksym').waitFor()
    await shot('schedule')
    await page.getByText('Compare providers & edit times').click()
    await page.getByLabel('start', { exact: true }).fill('16:13')
    await click('Set start')
    await page.getByText('Entry · manual').waitFor()
    await shot('comparison')
    await page.getByText('Annual CSV import & export').click()
    const path = join(userData, 'schedule.csv')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, path)
    await click('Export CSV')
    await page.getByText('CSV saved').waitFor()
    const csv = readFileSync(path, 'utf8')
    assert.ok(csv.includes('2026-12-25,16:13,2026-12-26,17:16'))
    await page.locator('input[type=file]').setInputFiles({
      name: 'preview.csv', mimeType: 'text/csv',
      buffer: Buffer.from(csv.replace('16:13,2026-12-26,17:16', '16:11,2026-12-26,17:23'))
    })
    await page.getByText(/Changes · 1 · Protected overrides · 1/).waitFor()
    await shot('import')
    await click('Apply import')
    await page.getByText('Exit · imported').waitFor()
  } catch (e) {
    console.error(await page.locator('.animate-sheet-up').innerText({ timeout: 1000 }).catch(() => 'No settings sheet'))
    throw e
  } finally {
    await app.close()
  }
}

async function checkRecovery(withPin) {
  // Simulate a power interruption by seeding only the disposable profile while Electron is closed.
  const now = DateTime.now().setZone('Asia/Jerusalem')
  const start = now.minus({ days: 1 }).set({ hour: 17, minute: 0 }).startOf('minute')
  const end = now.plus({ days: 1 }).set({ hour: 19, minute: 0 }).startOf('minute')
  const active = {
    entry: start.toISODate(), exit: end.toISODate(), tzid: now.zoneName,
    start: start.toISO(), end: end.toISO(), before: 5, after: 5
  }
  const db = new Database(join(userData, 'openskylight.db'), { fileMustExist: true })
  try {
    db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)')
      .run('internal.observance.v1', JSON.stringify({ at: now.toMillis(), active }))
  } finally {
    db.close()
  }
  const { app, page } = await launchApp({ userData, env: { OSL_OBSERVANCE_TEST: '1' } })
  try {
    const invoke = (channel, payload) => page.evaluate(([name, arg]) => window.osl.invoke(name, arg), [channel, payload])
    const initial = await invoke('settings:observance')
    assert.equal(initial.data.phase, 'active')
    assert.deepEqual(initial.data.interval, active)
    assert.equal(initial.data.display.suppressInteraction, true)
    assert.equal(await page.locator('[data-dashboard]').count(), 0)
    await page.addInitScript(() => {
      localStorage.setItem('osl-timers', JSON.stringify({ version: 0, state: { timers: [
        { id: 'expired', endsAt: Date.now() - 1000, durationSec: 60 },
        { id: 'future', endsAt: Date.now() + 600000, durationSec: 600 }
      ] } }))
      window.dashboardSeen = false
      new MutationObserver(records => {
        for (const record of records) for (const node of record.addedNodes) {
          if (node.matches?.('[data-dashboard]') || node.querySelector?.('[data-dashboard]')) window.dashboardSeen = true
        }
      }).observe(document, { subtree: true, childList: true })
    })
    await page.reload()
    await waitForBoot(page)
    await page.locator('[data-observance=active]').waitFor()
    assert.equal(await page.evaluate(() => window.dashboardSeen), false)
    await app.evaluate(({ BrowserWindow }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents
      contents.send('push:syncConflict', { title: 'Suppressed fixture' })
      contents.send('push:updateReady', { version: 'fixture' })
      contents.send('push:sleepState', { sleeping: true })
      contents.send('push:kioskIdle', { state: 'screensaver' })
    })
    assert.equal(await page.getByText(/Suppressed fixture|Timer finished|Application update available/).count(), 0)
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isAudioMuted()), true)
    assert.deepEqual(await invoke('settings:observance'), initial)
    await app.evaluate(({ powerMonitor }) => { powerMonitor.emit('resume') })
    assert.deepEqual(await invoke('settings:observance'), initial)
    await app.evaluate(() => {
      globalThis.providerCalls = 0
      globalThis.fetch = async () => { globalThis.providerCalls++; throw new Error('offline') }
    })
    for (const provider of ['hebcal', 'ksym']) {
      const result = await invoke('settings:shabbat', { action: 'validate', year: 2026, provider })
      assert.equal(result.error.code, 'LOCKED')
    }
    assert.equal(await app.evaluate(() => globalThis.providerCalls), 0)
    for (const channel of ['recipes:import', 'recipes:get', 'recipes:open', 'recipes:cooking', 'auth:setPin', 'settings:set', 'events:create', 'chores:complete', 'app:installUpdate',
      'rss:getFeed', 'kiosk:previewScreensaver', 'kiosk:activity', 'companion:issueToken', 'sync:now']) {
      assert.equal((await invoke(channel, {})).error.code, 'LOCKED', channel)
    }
    await page.mouse.click(20, 20)
    await page.mouse.click(410, 230)
    await page.keyboard.press('Tab')
    await page.keyboard.press('Control+r')
    await page.keyboard.press('Escape')
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 300, y: 260 }] })
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    assert.equal(await page.getByText('Parent PIN').count(), 0)
    assert.equal(await page.locator('[data-dashboard]').count(), 0)
    assert.equal((await invoke('settings:recoverObservance', { pin: '4321' })).ok, false)
    assert.equal((await invoke('settings:recoverObservance', { confirm: true })).ok, false)
    if (!withPin) {
      for (const name of ['Cancel', 'Confirm']) {
        await page.mouse.move(25, 25)
        await page.mouse.down()
        await page.getByText('End this observance early?').waitFor({ timeout: 8000 })
        await page.mouse.up()
        assert.equal(await page.getByText('Parent PIN').count(), 0)
        assert.equal((await invoke('settings:recoverObservance', { confirm: false })).ok, false)
        assert.equal((await invoke('settings:set', {})).error.code, 'LOCKED')
        await page.getByRole('button', { name, exact: true }).click()
        await page.getByText('End this observance early?').waitFor({ state: 'hidden' })
        if (name === 'Cancel') {
          assert.equal((await invoke('settings:observance')).data.phase, 'active')
          assert.equal((await invoke('settings:recoverObservance', { confirm: true })).ok, false)
        }
      }
      await page.locator('[data-dashboard]').waitFor()
      assert.equal((await invoke('auth:getStatus')).data.pinSet, false)
      // Configure only this disposable profile for the second, PIN-protected run.
      assert.equal((await invoke('auth:setPin', { pin: '1234' })).ok, true)
      console.log('PIN-free restrictions, cancellation and explicit recovery passed')
      return
    }
    await page.mouse.move(25, 25)
    await page.mouse.down()
    await page.getByText('Parent PIN').waitFor({ timeout: 8000 })
    await page.mouse.up()
    assert.equal((await invoke('settings:recoverObservance', { confirm: true })).ok, false)
    assert.equal((await invoke('settings:recoverObservance', { pin: '1234' })).ok, false)
    const enter = async pin => {
      for (const name of [...pin, 'OK']) await page.getByRole('button', { name, exact: true }).click()
    }
    await enter('4321')
    await page.getByText('Current parent PIN required').waitFor()
    assert.equal(await page.getByText(/End this observance/).count(), 0)
    await enter('1234')
    await page.getByText(/End this observance/).waitFor()
    await enter('1234')
    await page.locator('[data-dashboard]').waitFor()
    assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('osl-timers')).state.timers.map(t => t.id)), ['future'])
    assert.equal(await page.getByText(/Suppressed fixture|Timer finished|Application update available/).count(), 0)
    assert.equal((await invoke('settings:observance')).data.phase, 'disabled')
    assert.equal(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.isAudioMuted()), false)
    console.log('Frozen startup, renderer reload, resume, provider gate and PIN recovery passed')
  } finally {
    await app.close()
  }
}

async function checkBoundaries() {
  // Reuse the isolated schedule edited above. Move only the test process close to each boundary.
  const db = new Database(join(userData, 'openskylight.db'), { fileMustExist: true })
  try {
    db.prepare('DELETE FROM settings WHERE key=?').run('internal.observance.v1')
    db.prepare("UPDATE settings SET value=json_set(value,'$.automaticRequested',json('true')) WHERE key='shabbat'").run()
  } finally {
    db.close()
  }
  for (const [at, from, to] of [
    ['2026-12-25T16:07:52+02:00', '[data-dashboard]', '[data-observance=active]'],
    ['2026-12-26T17:15:52+02:00', '[data-observance=active]', '[data-dashboard]']
  ]) {
    const { app, page } = await launchApp({ userData, env: { OSL_OBSERVANCE_TEST: '1', OSL_OBSERVANCE_PREVIEW_AT: at } })
    try {
      await page.locator(from).waitFor({ timeout: 6000 })
      await page.locator(to).waitFor({ timeout: 15000 })
      assert.equal(await page.locator(from).count(), 0)
      if (to === '[data-dashboard]') {
        const settings = await page.evaluate(() => window.osl.invoke('settings:getAll'))
        assert.equal(settings.data.shabbat.automaticRequested, true)
        assert.equal(settings.data.shabbat.before, 5)
        assert.equal(settings.data.shabbat.after, 0)
      } else {
        await page.getByText('Shabbat Shalom').waitFor()
        assert.equal(await page.locator('.ending').innerText(), 'Shabbat ends Saturday at 5:16 PM')
        assert.equal(await page.getByText(/Resume|17:21|5:21 PM/).count(), 0)
        const state = await page.evaluate(() => window.osl.invoke('settings:observance'))
        assert.equal(state.data.interval.end.slice(11, 16), '17:16')
        assert.equal(state.data.interval.end, state.data.interval.publishedEnd)
      }
    } finally {
      await app.close()
    }
  }
  console.log('Timed entry and effective exit restored the dashboard with preferences intact')
}

try {
  await check(false)
  await check(true)
  await checkRecovery(false)
  await checkRecovery(true)
  await checkBoundaries()
  console.log('Shabbat settings, provider comparison, CSV, restart and independent reset passed')
} finally {
  cleanupUserData(userData)
}
