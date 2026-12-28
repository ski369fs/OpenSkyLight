import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { launchApp, newUserData, cleanupUserData } from './e2e-lib.mjs'

const userData = newUserData('osl-forecast-')
const { app, page } = await launchApp({ userData, packaged: process.argv.includes('--packaged') })
try {
  const timezone = 'Asia/Jerusalem'
  const start = DateTime.now().setZone(timezone).startOf('day')
  const dates = Array.from({ length: 7 }, (_, i) => start.plus({ days: i }).toISODate())
  const hours = Array.from({ length: 48 }, (_, i) => start.plus({ hours: i }))
  const fixture = {
    timezone,
    current: { temperature_2m: 19, apparent_temperature: 17, weather_code: 2, is_day: 1,
      relative_humidity_2m: 64, wind_speed_10m: 12 },
    hourly: {
      time: hours.map(h => h.toFormat("yyyy-MM-dd'T'HH:mm")),
      temperature_2m: hours.map(h => Math.round(16 - 5 * Math.cos(h.hour / 4))),
      weather_code: hours.map(h => h.hour < 9 ? 0 : 2),
      is_day: hours.map(h => Number(h.hour >= 7 && h.hour < 17)),
      precipitation_probability: hours.map(h => h.hour < 12 ? 10 : 25)
    },
    daily: {
      time: dates, weather_code: [2, 0, 3, 61, 80, 1, 0],
      temperature_2m_max: [21, 23, 19, 16, 17, 20, 22], temperature_2m_min: [12, 14, 11, 9, 8, 10, 13],
      precipitation_probability_max: [25, 0, 35, 85, 60, 10, 0],
      sunrise: dates.map(d => d + 'T06:37'), sunset: dates.map(d => d + 'T16:46')
    }
  }
  await app.evaluate((_, data) => {
    globalThis.weatherCount = 0
    globalThis.fetch = async url => {
      if (!String(url).startsWith('https://api.open-meteo.com/v1/forecast?')) throw Error('Offline')
      globalThis.weatherCount++
      return Response.json(data)
    }
  }, fixture)
  const result = await page.evaluate(() => window.osl.invoke('settings:set', { patch: {
    weather: { lat: 31.9, lon: 35, label: "Modi'in" }, temperatureUnit: 'c', timeFormat: '24h'
  } }))
  assert.ok(result.data)
  await page.reload()
  await page.setViewportSize({ width: 1920, height: 1080 })
  const widget = page.getByLabel('Weather forecast')
  await widget.waitFor()
  assert.match(await widget.innerText(), /Feels 17/)
  await widget.screenshot({ path: 'shots/compact.png', animations: 'disabled' })
  await widget.click()
  const sheet = page.locator('.osl-sheet')
  await sheet.getByText('Sunset 16:46').waitFor()
  assert.match(await sheet.innerText(), /Humidity 64%/)
  assert.equal(await sheet.locator('.tabular-nums').count(), 7)
  assert.equal(await sheet.locator('.overflow-x-auto > div').count(), 24)
  await sheet.screenshot({ path: 'shots/expanded.png', animations: 'disabled' })
  await page.setViewportSize({ width: 1280, height: 800 })
  await sheet.getByLabel('Later hours').click()
  assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth))
  await sheet.getByLabel('Close').click()
  assert.equal(await app.evaluate(() => globalThis.weatherCount), 1)
  console.log('PASS compact and expanded forecasts, hourly strip and shared request')
} finally {
  await app.close()
  cleanupUserData(userData)
}
