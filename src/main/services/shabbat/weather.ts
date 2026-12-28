import { DateTime } from 'luxon'
import { z } from 'zod'
import type { SettingsService } from '../settingsService'
import { WEATHER_REFRESH_MS, type WeatherService } from '../weatherService'
import type { ObservanceController } from './controller'

const key = 'internal.observance.weather.v1'
const forecast = z.object({
  temperature: z.number(), code: z.int(), isDay: z.boolean(), unit: z.enum(['f', 'c']),
  label: z.string(), fetchedAt: z.iso.datetime(),
  daily: z.array(z.object({
    date: z.iso.date(), code: z.int(), high: z.number(), low: z.number(), precipProb: z.number().nullable()
  })).min(1).max(7)
})
const snapshot = z.object({
  entry: z.iso.date(), timezone: z.string(), lat: z.number(), lon: z.number(),
  data: forecast, validThrough: z.iso.date(), complete: z.boolean()
})

export function createObservanceWeather(settings: SettingsService, weather: WeatherService,
  controller: ObservanceController, clock = Date.now) {
  let lastAttempt = -Infinity
  let previous = ''
  let pending = false

  function read() {
    try {
      const raw = settings.getRaw(key)
      return raw ? snapshot.parse(JSON.parse(raw)) : undefined
    } catch {
      return undefined
    }
  }

  async function prepare() {
    const { phase, interval } = controller.current()
    if (pending || phase !== 'ready' || !interval?.end || !settings.getAll().shabbat.showWeather) return
    const { weather: location, temperatureUnit } = settings.getAll()
    const ms = clock()
    const until = Date.parse(interval.start) - ms
    if (!location || until <= 0 || until > 24 * 3600_000) return
    const identity = JSON.stringify([interval, location, temperatureUnit])
    if (identity === previous && ms - lastAttempt < 30 * 60_000) return
    previous = identity
    lastAttempt = ms
    pending = true
    try {
      const signal = controller.signal()
      if (signal.aborted) return
      const result = await weather.get(AbortSignal.any([signal, AbortSignal.timeout(12_000)]), interval.tzid)
      const data = forecast.parse(result)
      const latest = settings.getAll()
      if (signal.aborted || clock() >= Date.parse(interval.start) ||
          JSON.stringify([controller.current().interval, latest.weather, latest.temperatureUnit]) !== identity) return
      const first = DateTime.fromISO(data.fetchedAt, { zone: interval.tzid })
      if (first.toMillis() > clock() || data.unit !== temperatureUnit ||
          data.daily.some((day, i) => first.plus({ days: i }).toISODate() !== day.date)) return
      const validThrough = data.daily.at(-1)!.date
      const complete = validThrough >= interval.end.slice(0, 10)
      const old = read()
      if (old?.entry === interval.entry && old.timezone === interval.tzid &&
          old.lat === location.lat && old.lon === location.lon && old.data.unit === temperatureUnit &&
          old.validThrough > validThrough) return
      settings.setRaw(key, JSON.stringify({ entry: interval.entry, timezone: interval.tzid,
        lat: location.lat, lon: location.lon, data, validThrough, complete }))
    } catch {
      // Weather is optional. Retain any previous validated forecast and retry on the next opportunity.
    } finally {
      pending = false
    }
  }

  async function get() {
    const signal = controller.signal()
    if (!signal.aborted) return weather.get(signal)
    const cached = read()
    const { interval, display, phase } = controller.current()
    if (!display?.showWeather) return null
    const location = controller.weatherLocation()
    if (phase === 'active' && display.liveWeather && interval && location) {
      const current = settings.getAll()
      if (current.weather?.lat === location.lat && current.weather.lon === location.lon &&
          current.temperatureUnit === location.unit) {
        try {
          const live = forecast.parse(await weather.get(AbortSignal.timeout(10_000), interval.tzid))
          const age = clock() - Date.parse(live.fetchedAt)
          const today = DateTime.fromMillis(clock(), { zone: interval.tzid }).toISODate()
          if (age >= 0 && age < WEATHER_REFRESH_MS && live.unit === location.unit &&
              live.daily.some(day => day.date === today)) return live
        } catch {
          // The frozen forecast remains the fallback when a live check fails.
        }
      }
    }
    if (!cached || !interval || cached.entry !== interval.entry || cached.timezone !== interval.tzid) return null
    if (!location || location.lat !== cached.lat || location.lon !== cached.lon || location.unit !== cached.data.unit) return null
    const today = DateTime.fromMillis(clock(), { zone: cached.timezone }).toISODate()
    if (!today || !cached.data.daily.some(d => d.date === today)) return null
    return {
      ...cached.data, daily: cached.data.daily.filter(d => d.date >= today),
      cached: { timezone: cached.timezone, validThrough: cached.validThrough,
        complete: !!interval.end && cached.validThrough >= interval.end.slice(0, 10) }
    }
  }

  return { prepare, get }
}
