import { DateTime } from 'luxon'
import { z } from 'zod'

export const zone = 'Asia/Jerusalem'

// Comparison profile only. No automatic activation or provider polling.
export const modiin = {
  geonameid: 282926,
  tzid: zone,
  israel: true,
  candleMinutes: 22,
  havdalahMinutes: 33,
  elevation: false
}

export type Boundary = 'start' | 'end'
export interface HolyDay {
  date: string
  shabbat: boolean
  holiday?: string
  portion?: string
}

export interface Observance {
  tzid?: string
  geonameid: number
  days: HolyDay[]
  start: string
  end: string
  transitions: string[]
}

export function localDay(date: string, tzid = zone) {
  const day = DateTime.fromISO(date, { zone: tzid })
  if (!day.isValid || day.toISODate() !== date) throw new Error('Invalid local date: ' + date)
  return day
}

export function localInstant(value: string, tzid = zone) {
  const dt = DateTime.fromISO(value, { setZone: true })
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/.test(value) ||
      !dt.isValid || dt.setZone(tzid).toISO({ suppressMilliseconds: true }) !== value) {
    throw new Error('Invalid local timestamp: ' + value)
  }
  return dt.setZone(tzid)
}

function windowFor(first: string, last: string, tzid = zone) {
  const from = localDay(first, tzid)
  const to = localDay(last, tzid)
  if (from > to || to.diff(from, 'days').days > 366) throw new Error('Invalid calendar window')
  // Include the preceding evening and adjacent holy days across year boundaries.
  return { start: from.minus({ days: 4 }).toISODate()!, end: to.plus({ days: 4 }).toISODate()! }
}

export function hebcalUrl(first: string, last: string, profile = modiin) {
  const { geonameid, candleMinutes, havdalahMinutes, elevation } = profile
  if (!Number.isSafeInteger(geonameid) || geonameid <= 0 ||
      ![candleMinutes, havdalahMinutes].every(n => Number.isInteger(n) && n > 0 && n <= 120)) {
    throw new Error('Invalid calculation profile')
  }
  const query = new URLSearchParams({
    v: '1', cfg: 'json', maj: 'on', c: 'on', s: 'on', i: profile.israel ? 'on' : 'off', lg: 's',
    geo: 'geoname', geonameid: String(geonameid), ue: elevation ? 'on' : 'off',
    b: String(candleMinutes), m: String(havdalahMinutes), ...windowFor(first, last, profile.tzid)
  })
  return 'https://www.hebcal.com/hebcal?' + query
}

const response = z.object({
  location: z.object({
    cc: z.string().regex(/^[A-Z]{2}$/), tzid: z.string(), geonameid: z.number().int(),
    latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180)
  }),
  range: z.object({ start: z.string(), end: z.string() }),
  items: z.array(z.object({
    date: z.string().max(40), category: z.string().max(40),
    title: z.string().trim().min(1).max(256), yomtov: z.boolean().optional()
  })).min(1).max(1500)
})

// Independent completeness check. A missing holiday or an extra Diaspora day
// must not turn a continuous period into two separate intervals.
const israelDays = new Set(['1 Tishri', '2 Tishri', '10 Tishri', '15 Tishri', '22 Tishri',
  '15 Nisan', '21 Nisan', '6 Sivan'])

function put(map: Map<string, string>, key: string, value: string) {
  if (map.has(key)) throw new Error('Duplicate calendar entry on ' + key)
  map.set(key, value)
}

export function parseHebcal(input: unknown, first: string, last: string, profile = modiin): Observance[] {
  const { start, end } = windowFor(first, last, profile.tzid)
  const { location, items, range } = response.parse(input)
  const { tzid, israel } = profile
  if (location.tzid !== tzid || (location.cc === 'IL') !== israel) throw new Error('Unexpected calendar region or timezone')
  const hebrew = new Intl.DateTimeFormat('en-US-u-ca-hebrew', {
    timeZone: tzid, month: 'long', day: 'numeric'
  })
  const festivals = israel ? israelDays : new Set([...israelDays,
    '16 Tishri', '23 Tishri', '16 Nisan', '22 Nisan', '7 Sivan'])
  if (location.geonameid !== profile.geonameid) throw new Error('Unexpected Hebcal location')
  if (profile.geonameid === modiin.geonameid &&
      (Math.abs(location.latitude - 31.89385) > 0.1 || Math.abs(location.longitude - 35.01504) > 0.1)) {
    throw new Error('Unexpected coordinates for Modiin')
  }
  const candles = new Map<string, string>()
  const exits = new Map<string, string>()
  const holidays = new Map<string, string>()
  const portions = new Map<string, string>()
  // Hebcal reports the first and last event dates, not the requested window.
  const dates = items.map(item => {
    const date = item.date.slice(0, 10)
    const day = localDay(date, tzid)
    if (date < start || date > end) throw new Error('Event outside requested window')
    if (item.date !== date) localInstant(item.date, tzid)
    if (item.yomtov) {
      if (item.category !== 'holiday' || date !== item.date) throw new Error('Invalid Yom Tov event')
      put(holidays, date, item.title)
    } else if (item.category === 'parashat') {
      if (day.weekday !== 6 || date !== item.date) throw new Error('Invalid Torah reading date')
      put(portions, date, item.title)
    } else if (item.category === 'candles' || item.category === 'havdalah') {
      if (localInstant(item.date, tzid).hour < 12) throw new Error('Invalid evening boundary')
      put(item.category === 'candles' ? candles : exits, date, item.date)
    }
    return date
  }).sort()
  if (dates[0] !== range.start || dates.at(-1) !== range.end) throw new Error('Inconsistent event range')

  const periods: Observance[] = []
  let days: HolyDay[] = []
  for (let day = localDay(start, tzid); day.toISODate()! <= end; day = day.plus({ days: 1 })) {
    const date = day.toISODate()!
    const holiday = holidays.get(date)
    const shabbat = day.weekday === 6
    if (Boolean(holiday) !== festivals.has(hebrew.format(day.toJSDate()))) {
      throw new Error('Missing or non-Israeli holiday on ' + date)
    }
    const tomorrow = day.plus({ days: 1 })
    // Check tomorrow independently so a missing or extra holiday flag is
    // reported on the affected date rather than blaming today's valid exit.
    const nextHoly = tomorrow.weekday === 6 || festivals.has(hebrew.format(tomorrow.toJSDate()))
    if ((candles.has(date) && date < end && !nextHoly) ||
        (exits.has(date) && ((!shabbat && !holiday) || nextHoly))) {
      throw new Error('Unexpected calendar boundary on ' + date)
    }
    if (shabbat || holiday) {
      days.push({ date, shabbat, holiday, portion: portions.get(date) })
      continue
    }
    if (!days.length) continue
    if (days[0].date <= last && days.at(-1)!.date >= first) {
      const entryDate = localDay(days[0].date, tzid).minus({ days: 1 }).toISODate()!
      const entry = candles.get(entryDate)
      const exit = exits.get(days.at(-1)!.date)
      if (!entry || !exit) throw new Error('Incomplete observance beginning ' + entryDate)
      const transitions = days.slice(0, -1).map(({ date }) => {
        const lighting = candles.get(date)
        if (!lighting || exits.has(date)) throw new Error('Ambiguous internal transition on ' + date)
        return lighting
      })
      periods.push({ tzid, geonameid: location.geonameid, days, start: entry, end: exit, transitions })
    }
    days = []
  }
  return periods
}
