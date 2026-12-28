// Boots the PACKAGED app (dist/win-unpacked, or dist/linux-unpacked on Linux) to verify asar paths and the
// rebuilt native module work outside the dev harness.
import { _electron as electron } from 'playwright-core'
import { strict as assert } from 'node:assert'
import Database from 'better-sqlite3'
import { DateTime } from 'luxon'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const userData = mkdtempSync(join(tmpdir(), 'osl-packaged-'))
mkdirSync('shots', { recursive: true })

const launch = (profile, env = {}) => electron.launch({
  executablePath: resolve(
    process.platform === 'linux'
      ? 'dist/linux-unpacked/openskylight'
      : 'dist/win-unpacked/OpenSkyLight.exe'
  ),
  args: ['--windowed'],
  env: { ...process.env, OSL_USER_DATA: profile, ...env }
})

const app = await launch(userData)
try {
  const page = await app.firstWindow()
  await page.waitForSelector('[data-tile-type="todayEvents"]', { timeout: 20000 }) // home is the boot view
  const info = await page.evaluate(() => window.osl.invoke('app:getInfo'))
  const { familyVersion } = createRequire(import.meta.url)('../package.json')
  if (!info.ok || info.data.version !== familyVersion) throw new Error('Unexpected packaged family version')
  await page.getByRole('button', { name: 'Week', exact: true }).click()
  // prove the database works in the packaged build
  await page.getByLabel('Add event').click()
  await page.getByPlaceholder("What's happening?").fill('Packaged smoke')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForSelector('text=Packaged smoke', { timeout: 5000 })
  await page.screenshot({ path: 'shots/packaged.png' })

  // companion: the static shell must serve from INSIDE app.asar
  const proof = await page.evaluate(async () => {
    await window.osl.invoke('settings:set', { patch: { companion: { enabled: true, port: 8425 } } })
    await new Promise((r) => setTimeout(r, 500))
    const issued = await window.osl.invoke('companion:issueToken', undefined)
    return issued.data.url.split('#t=')[1]
  })
  const exchanged = await fetch('http://127.0.0.1:8425/api/pair', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proof)
  })
  if (!exchanged.ok) throw new Error('Packaged companion invitation failed')
  const { token } = await exchanged.json()
  const health = await fetch('http://127.0.0.1:8425/api/health')
  if ((await health.json()).version !== familyVersion) throw new Error('Unexpected companion family version')
  const shell = await fetch('http://127.0.0.1:8425/')
  if (shell.status !== 200 || !(await shell.text()).includes('OpenSkyLight'))
    throw new Error(`companion shell not served from asar: ${shell.status}`)
  const rpcRes = await fetch('http://127.0.0.1:8425/api/rpc/lists:getAll', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` }
  })
  if (rpcRes.status !== 200) throw new Error(`companion rpc failed in packaged build: ${rpcRes.status}`)

  console.log('PACKAGED E2E PASS: installed build boots, persists events, serves companion from asar')
} finally {
  await app.close()
  rmSync(userData, { recursive: true, force: true })
}

// Real wall clock and a disposable synthetic period spanning today in Jerusalem.
// Even a profile named like the preview harness must ignore test flags when packaged.
const profile = mkdtempSync(join(tmpdir(), 'osl-shabbat-'))
try {
  const first = await launch(profile)
  let config
  try {
    const page = await first.firstWindow()
    await page.locator('[data-dashboard]').waitFor()
    config = await page.evaluate(async () => (await window.osl.invoke('settings:getAll')).data.shabbat)
    assert.equal(config.automaticRequested, false)
    assert.equal(config.before, 5)
    assert.equal(config.after, 0)
  } finally {
    await first.close()
  }
  const db = new Database(join(profile, 'openskylight.db'), { fileMustExist: true })
  const today = DateTime.now().setZone(config.tzid).startOf('day')
  const start = today.minus({ days: 1 }).plus({ hours: 16 }).toISO()
  const end = today.plus({ days: 1, hours: 17 }).toISO()
  const scope = JSON.stringify([282926, 'Asia/Jerusalem', true, 22, 33, false])
  const period = { start, end, days: [{ date: today.toISODate(), shabbat: true }], transitions: [] }
  const boundary = at => ({ selected: { at, source: 'hebcal' } })
  try {
    db.prepare('INSERT INTO shabbat_publications VALUES (?,?,?,?,?,?,?)')
      .run('fixture', scope, 'hebcal', start, null, JSON.stringify(config), '{}')
    db.prepare('INSERT INTO shabbat_periods VALUES (?,?,?,?,?,?)')
      .run(scope, start.slice(0, 10), 'fixture', null, JSON.stringify(period),
        JSON.stringify({ start: boundary(start), end: boundary(end) }))
  } finally {
    db.close()
  }
  for (const restart of [false, true]) {
    const instance = await launch(profile, restart
      ? { OSL_OBSERVANCE_TEST: '1', OSL_OBSERVANCE_PREVIEW_AT: '2099-01-01T00:00:00Z' } : {})
    try {
      const page = await instance.firstWindow()
      if (!restart) {
        await page.locator('[data-dashboard]').waitFor()
        const saved = await page.evaluate(shabbat => window.osl.invoke('settings:set', {
          patch: { shabbat: { ...shabbat, automaticRequested: true } }
        }), config)
        assert.equal(saved.ok, true)
      }
      await page.locator('[data-observance=active]').waitFor()
      const state = await page.evaluate(async () => (await window.osl.invoke('settings:observance')).data)
      assert.equal(state.interval.publishedEnd, end)
      assert.equal(state.previewOffset, undefined)
      assert.equal(await page.locator('[data-dashboard]').count(), 0)
    } finally {
      await instance.close()
    }
  }
  console.log('PACKAGED observance PASS: off by default, explicit opt-in, frozen restart, test clock ignored')
} finally {
  rmSync(profile, { recursive: true, force: true })
}
