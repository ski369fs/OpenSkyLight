import { afterEach, expect, it, vi } from 'vitest'
import { createWeatherService, parseWeather, WEATHER_REFRESH_MS } from '../../src/main/services/weatherService'
import type { SettingsService } from '../../src/main/services/settingsService'

const now = Date.parse('2026-12-25T22:00Z')
const city = { label: 'Test', lat: 32, lon: 35 }
const body = {
  timezone: 'Asia/Jerusalem',
  current: { temperature_2m: 19.7, weather_code: 0, is_day: 0, apparent_temperature: 18.4 },
  hourly: { time: ['2026-12-26T00:00', '2026-12-26T08:00'], temperature_2m: [12, 16],
    weather_code: [0, 1], is_day: [0, 1], precipitation_probability: [0, null] },
  daily: { time: ['2026-12-26'], temperature_2m_max: [22], temperature_2m_min: [10],
    weather_code: [2], sunrise: ['2026-12-26T06:30'], sunset: ['2026-12-26T16:45'] }
}

afterEach(() => { vi.unstubAllGlobals() })

it('maps local midnight, day and night, solar times and missing probabilities', () => {
  const report = parseWeather(body, city.label, 'c', 'auto', now)
  expect(report).toMatchObject({ temperature: 20, feels: 18, isDay: false,
    daily: [{ date: '2026-12-26', sunrise: '2026-12-26T04:30:00.000Z', sunset: '2026-12-26T14:45:00.000Z',
      high: 22, low: 10, precipProb: null }],
    hourly: [{ isDay: false, time: '2026-12-25T22:00:00.000Z', precipProb: 0 },
      { isDay: true, temperature: 16, precipProb: null }] })
})

it('omits missing rows and rejects invalid current readings and timezones', () => {
  const partial = { ...body, daily: { ...body.daily, temperature_2m_min: [null] }, hourly: null }
  expect(parseWeather(partial, '', 'c', 'auto', now)).toMatchObject({ hourly: [], daily: [] })
  expect(() => parseWeather({ ...body, current: null }, '', 'c', 'auto', now)).toThrow()
  expect(() => parseWeather(body, '', 'c', 'Invalid/Zone', now)).toThrow()
})

function fixture() {
  const config = { weather: { ...city }, temperatureUnit: 'c' }
  const values = new Map<string, string>()
  const settings = { getAll: () => config, getRaw: values.get.bind(values),
    setRaw: values.set.bind(values) } as unknown as SettingsService
  const fetch = vi.fn().mockImplementation(async () => Response.json(body))
  vi.stubGlobal('fetch', fetch)
  return { fetch, config, boot: (age = 0) => createWeatherService(settings, () => now + age) }
}

it('coalesces requests, reuses persisted reports and bounds stale offline fallback', async () => {
  const { fetch, boot, config } = fixture()
  const service = boot()
  await Promise.all([service.get(), service.get()])
  expect(await boot(1000).get()).toMatchObject({ temperature: 20 })
  expect(fetch).toHaveBeenCalledOnce()
  fetch.mockRejectedValue(new Error('offline'))
  expect(await boot(WEATHER_REFRESH_MS).get()).toHaveProperty('cached')
  expect(await boot(25 * 3600_000).get()).toBeNull()
  config.weather.lon++
  expect(await boot().get()).toBeNull()
})

it('requests conversion from Open-Meteo for all readings and isolates units', async () => {
  const { fetch, boot, config } = fixture()
  const service = boot()
  await service.get()
  expect(fetch.mock.calls[0][0]).toContain('temperature_unit=celsius')
  config.temperatureUnit = 'f'
  fetch.mockResolvedValueOnce(Response.json({ ...body, current: { ...body.current,
    temperature_2m: 68, apparent_temperature: 64.4 } }))
  expect(await service.get()).toMatchObject({ unit: 'f', temperature: 68, feels: 64 })
  expect(fetch.mock.calls[1][0]).toContain('temperature_unit=fahrenheit')
})
