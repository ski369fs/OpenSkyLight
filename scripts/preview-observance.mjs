import { strict as assert } from 'node:assert'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { DateTime } from 'luxon'
import { launchApp, newUserData, cleanupUserData } from './e2e-lib.mjs'

// Illustrative data only. Never use this fixture as a source of observance times.
const zone = 'Asia/Jerusalem'
const scenarios = {
  shabbat: ['2026-12-25', null, true],
  'shabbat-12h': ['2026-12-25', null, true],
  'shabbat-24h': ['2026-12-25', null, true],
  cached: ['2026-12-25', null, true],
  holiday: ['2026-04-01', 'Pesach', false],
  combined: ['2026-09-25', 'Sukkot', true],
  newyear: ['2026-09-11', 'Rosh Hashanah', true],
  kippur: ['2026-09-20', 'Yom Kippur', false],
  transition: ['2026-05-21', 'Shavuot', false],
  unavailable: ['2026-12-25', null, true],
  hold: ['2026-12-25', null, true],
  dimmed: ['2026-12-25', null, true]
}
const selected = process.argv[2]
if (selected && selected !== 'settings' && !Object.hasOwn(scenarios, selected)) throw new Error('Choose settings, ' + Object.keys(scenarios).join(', '))
const userData = newUserData('osl-shabbat-')
const filename = join(userData, 'openskylight.db')

async function size(page) {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.evaluate(() => document.fonts.ready.then(() => true))
}

async function shot(page, name) {
  await page.evaluate(() => document.fonts.ready.then(() => true))
  if (name !== 'settings') {
    const fits = () => page.evaluate(() => {
      const main = document.querySelector('[data-observance] main')
      const clock = main.querySelector('time')
      const suffix = clock.querySelector('small')
      if (suffix && parseFloat(getComputedStyle(suffix).fontSize) >= parseFloat(getComputedStyle(clock).fontSize)) return false
      const candles = main.querySelector('.candles').getBoundingClientRect()
      const bottom = main.querySelector('section').getBoundingClientRect().bottom
      return candles.top >= 0 && bottom <= innerHeight && main.scrollWidth <= innerWidth &&
        Math.abs(candles.left + candles.width / 2 - innerWidth / 2) < 1
    })
    await page.setViewportSize({ width: 1280, height: 800 })
    assert.ok(await fits(), name + ' must fit at 1280 × 800')
    if (name.startsWith('shabbat-')) {
      await page.screenshot({ path: 'shots/observance-' + name + '-1280.png', animations: 'disabled' })
    }
    await size(page)
    assert.ok(await fits(), name + ' must fit at 1920 × 1080')
  }
  const png = await page.screenshot({ path: 'shots/observance-' + name + '.png', animations: 'disabled' })
  assert.equal(png.readUInt32BE(16), 1920)
  assert.equal(png.readUInt32BE(20), 1080)
  console.log(name, '1920 × 1080')
}

async function initialize() {
  const { app, page } = await launchApp({ userData, env: { OSL_OBSERVANCE_TEST: '0' } })
  try {
    await size(page)
    await page.getByLabel('Settings').click()
    await page.getByRole('button', { name: 'Shabbat & Yom Tov' }).click()
    await page.getByText('Location, providers & timing').click()
    await page.getByText('Display & interaction').click()
    await page.getByText('Location, providers & timing').evaluate(el => el.scrollIntoView({ block: 'start' }))
    await shot(page, 'settings')
    if (selected === 'settings') return await app.waitForEvent('close', { timeout: 0 })
    assert.equal((await page.evaluate(() => window.osl.invoke('auth:setPin', { pin: '1234' }))).ok, true)
  } finally {
    if (!page.isClosed()) await app.close()
  }
}

function seed(name) {
  const [entry, holiday, shabbat] = scenarios[name]
  const now = DateTime.fromISO(entry + 'T20:18:00', { zone })
  const start = now.set({ hour: 16, minute: 15 })
  const multi = name === 'transition' || name === 'newyear'
  const end = now.plus({ days: multi ? 2 : 1 }).set({ hour: holiday ? 18 : 17, minute: 21 })
  const days = [{ date: now.plus({ days: 1 }).toISODate(), shabbat, holiday: holiday ?? undefined,
    portion: holiday ? undefined : 'Parashat Vayechi', begins: start.toISO() }]
  if (multi) days.push({ date: end.toISODate(), shabbat: name === 'transition',
    begins: (name === 'transition' ? now.plus({ seconds: 7 }) : start.plus({ days: 1 })).toISO(),
    holiday: name === 'newyear' ? 'Rosh Hashanah II' : undefined,
    portion: name === 'transition' ? 'Parashat Nasso' : undefined })
  const active = { entry, exit: end.toISODate(), tzid: zone, start: start.toISO(),
    end: name === 'hold' ? null : end.toISO(), days, endSource: 'ksym',
    publishedEnd: end.minus({ minutes: 5 }).toISO(), before: 5, after: 5 }
  const location = { lat: 31.89, lon: 35.01, unit: 'c' }
  const daily = [0, 1, 2, 3].map(i => ({
    date: now.plus({ days: i }).toISODate(), code: 1, high: 24 - i, low: 14 - i, precipProb: null
  }))
  const db = new Database(filename, { fileMustExist: true })
  try {
    const save = (key, value) => db.prepare('INSERT OR REPLACE INTO settings(key,value) VALUES(?,?)')
      .run(key, JSON.stringify(value))
    save('shabbat', { dimming: name === 'dimmed' ? 65 : 35 })
    save('timeFormat', name.endsWith('-12h') ? '12h' : '24h')
    save('weather', null)
    save('temperatureUnit', 'c')
    save('internal.observance.v1', { at: now.toMillis(), active, weather: location })
    if (name === 'unavailable') db.prepare('DELETE FROM settings WHERE key=?').run('internal.observance.weather.v1')
    else save('internal.observance.weather.v1', {
      ...location, entry, timezone: zone, validThrough: daily.at(-1).date, complete: true,
      data: { temperature: 19, label: 'Modi’in', unit: 'c', code: 1, isDay: false,
        fetchedAt: start.minus({ minutes: 12 }).toUTC().toISO(), daily }
    })
  } finally {
    db.close()
  }
  return { at: now.toISO(), daily, location }
}

async function preview(name) {
  const { at, daily, location } = seed(name)
  const { app, page } = await launchApp({ userData, env: { OSL_OBSERVANCE_TEST: '1', OSL_OBSERVANCE_PREVIEW_AT: at } })
  try {
    await size(page)
    await page.locator('[data-observance]').waitFor()
    const live = !name.startsWith('shabbat-') && !['cached', 'hold', 'unavailable'].includes(name)
    // Only expose a configured location after installing the isolated provider fixture.
    await app.evaluate((_, { daily, live }) => {
      globalThis.forecastCalls = 0
      globalThis.fetch = async url => {
        if (new URL(url).origin !== 'https://api.open-meteo.com') throw new Error('Unexpected request')
        globalThis.forecastCalls++
        if (!live) throw new Error('Simulated outage')
        return Response.json({
          current: { temperature_2m: 20, weather_code: 1, is_day: 0 },
          daily: { time: daily.map(d => d.date), weather_code: daily.map(d => d.code),
            temperature_2m_max: daily.map(d => d.high), temperature_2m_min: daily.map(d => d.low),
            precipitation_probability_max: daily.map(d => d.precipProb) }
        })
      }
    }, { daily, live })
    const db = new Database(filename, { fileMustExist: true })
    try {
      db.prepare("UPDATE settings SET value=? WHERE key='weather'").run(JSON.stringify({
        lat: location.lat, lon: location.lon, label: 'Modi’in'
      }))
    } finally {
      db.close()
    }
    await page.reload()
    if (name === 'unavailable') await page.getByText('Forecast unavailable').waitFor()
    else await page.locator(live ? '[data-weather="live"]' : '[data-weather="cached"]').waitFor()
    assert.equal(await app.evaluate(() => globalThis.forecastCalls), name === 'hold' ? 0 : 1)
    if (name.startsWith('shabbat-')) {
      const twelve = name.endsWith('-12h')
      assert.equal(await page.locator('time').innerText(), twelve ? '8:18 PM' : '20:18')
      assert.equal(await page.locator('.ending').innerText(), 'Shabbat ends Saturday at ' + (twelve ? '5:16 PM' : '17:16'))
      assert.ok((await page.locator('.weather-note').innerText()).endsWith(twelve ? '4:03 PM' : '16:03'))
    }
    await shot(page, name)
    if (name === 'transition') {
      await page.getByText('Shabbat Shalom').waitFor()
      await shot(page, 'transition-after')
    }
    if (selected) await app.waitForEvent('close', { timeout: 0 })
  } finally {
    if (!page.isClosed()) await app.close()
  }
}

try {
  await initialize()
  if (selected !== 'settings') {
    for (const name of selected ? [selected] : Object.keys(scenarios)) await preview(name)
  }
} finally {
  cleanupUserData(userData)
}
