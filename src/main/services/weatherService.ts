import { DateTime } from 'luxon'
import { z } from 'zod'
import { weatherReport, type WeatherDto } from '@shared/weather'
import type { SettingsService } from './settingsService'

const numbers = z.array(z.number().nullish()).optional()
const times = z.array(z.string().nullish()).optional()
const response = z.object({
  timezone: z.string().optional(),
  current: z.object({
    temperature_2m: z.number(), weather_code: z.int(), is_day: z.union([z.literal(0), z.literal(1)]),
    apparent_temperature: z.number().nullish(), relative_humidity_2m: z.number().nullish(),
    wind_speed_10m: z.number().nullish()
  }),
  hourly: z.object({
    time: times, temperature_2m: numbers, weather_code: numbers, is_day: numbers,
    precipitation_probability: numbers
  }).nullish(),
  daily: z.object({
    time: times, temperature_2m_max: numbers, temperature_2m_min: numbers,
    weather_code: numbers, precipitation_probability_max: numbers, sunrise: times, sunset: times
  }).nullish()
})

export function parseWeather(raw: unknown, label: string, unit: WeatherDto['unit'], timezone: string, now: number) {
  const { current, hourly, daily, timezone: returnedZone } = response.parse(raw)
  const zone = timezone === 'auto' ? returnedZone : timezone
  if (!zone || !DateTime.fromMillis(now, { zone }).isValid) throw new Error('Invalid weather timezone')
  const instant = (time?: string | null) =>
    time ? DateTime.fromISO(time, { zone }).toUTC().toISO() ?? undefined : undefined
  const seen = new Set<string>()
  const feels = current.apparent_temperature
  return weatherReport.parse({
    label, unit, timezone: zone, fetchedAt: new Date(now).toISOString(),
    temperature: Math.round(current.temperature_2m), code: current.weather_code, isDay: current.is_day === 1,
    feels: feels == null ? undefined : Math.round(feels),
    humidity: current.relative_humidity_2m ?? undefined, wind: current.wind_speed_10m ?? undefined,
    hourly: (hourly?.time ?? []).flatMap((stamp, i) => {
      const time = instant(stamp)
      const temp = hourly?.temperature_2m?.[i]
      const code = hourly?.weather_code?.[i]
      const day = hourly?.is_day?.[i]
      if (!time || temp == null || code == null || (day !== 0 && day !== 1)) return []
      if (seen.has(time)) return []
      seen.add(time)
      return [{ time, temperature: Math.round(temp), code, isDay: day === 1,
        precipProb: hourly?.precipitation_probability?.[i] ?? null }]
    }),
    daily: (daily?.time ?? []).flatMap((date, i) => {
      const high = daily?.temperature_2m_max?.[i]
      const low = daily?.temperature_2m_min?.[i]
      const code = daily?.weather_code?.[i]
      if (!date || high == null || low == null || low > high || code == null) return []
      return [{ date, high: Math.round(high), low: Math.round(low), code,
        precipProb: daily?.precipitation_probability_max?.[i] ?? null,
        sunrise: instant(daily?.sunrise?.[i]), sunset: instant(daily?.sunset?.[i]) }]
    })
  })
}

export interface CityResult {
  label: string
  lat: number
  lon: number
}

export const WEATHER_REFRESH_MS = 10 * 60 * 1000
const storage = 'internal.weather.dashboard.v1'
const saved = z.object({ key: z.string(), data: weatherReport })

export function createWeatherService(settings: SettingsService, clock = Date.now) {
  // Use the same internal settings storage as the observance snapshot. Never
  // overwrite the frozen pre-entry copy with a later dashboard reading.
  let dashboard: z.infer<typeof saved> | undefined
  let observance: typeof dashboard
  try {
    const raw = settings.getRaw(storage)
    if (raw) dashboard = saved.parse(JSON.parse(raw))
  } catch {
    // First boot or unreadable cache.
  }
  const pending = new Map<string, Promise<WeatherDto | null>>()

  async function get(signal?: AbortSignal, timezone = 'auto'): Promise<WeatherDto | null> {
    const { weather, temperatureUnit: unit } = settings.getAll()
    if (!weather || signal?.aborted) return null
    const { lat, lon, label } = weather
    const key = [lat, lon, unit, timezone].join(',')
    const cache = timezone === 'auto' ? dashboard : observance
    const prior = cache?.key === key ? cache.data : undefined
    const age = prior ? clock() - Date.parse(prior.fetchedAt) : Infinity
    if (prior && age >= 0 && age < WEATHER_REFRESH_MS) return prior
    const active = pending.get(key)
    if (active) return active

    async function refresh() {
      const query = new URLSearchParams({
        latitude: String(lat), longitude: String(lon), timezone, forecast_days: '7',
        temperature_unit: unit === 'f' ? 'fahrenheit' : 'celsius',
        current: 'temperature_2m,weather_code,is_day,apparent_temperature,relative_humidity_2m,wind_speed_10m',
        hourly: 'temperature_2m,weather_code,is_day,precipitation_probability',
        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset'
      })
      const timeout = AbortSignal.timeout(10_000)
      try {
        const res = await fetch('https://api.open-meteo.com/v1/forecast?' + query, {
          redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout
        })
        if (!res.ok) throw new Error('Forecast unavailable')
        const data = parseWeather(await res.json(), label, unit, timezone, clock())
        if (signal?.aborted) return null
        if (timezone === 'auto') {
          dashboard = { key, data }
          try {
            settings.setRaw(storage, JSON.stringify(dashboard))
          } catch {
            console.warn('Unable to persist dashboard weather')
          }
        } else {
          observance = { key, data }
        }
        return data
      } catch {
        if (!prior || age < 0 || age > 24 * 3600_000 || signal?.aborted) return null
        return { ...prior, cached: { timezone: prior.timezone ?? timezone,
          validThrough: prior.daily.at(-1)?.date ?? '', complete: false } }
      }
    }

    const request = refresh().finally(() => pending.delete(key))
    pending.set(key, request)
    return request
  }

  async function searchCity(query: string): Promise<CityResult[]> {
    const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=8&language=en&format=json`
    const res = await fetch(url)
    if (!res.ok) throw new Error(`Geocoding returned HTTP ${res.status}`)
    const body = (await res.json()) as {
      results?: { name: string; admin1?: string; country?: string; latitude: number; longitude: number }[]
    }
    return (body.results ?? []).map((r) => ({
      label: [r.name, r.admin1 ?? r.country].filter(Boolean).join(', '),
      lat: r.latitude,
      lon: r.longitude
    }))
  }

  return { get, searchCity }
}

export type WeatherService = ReturnType<typeof createWeatherService>
