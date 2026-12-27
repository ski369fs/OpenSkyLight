import { z } from 'zod'
import type { DateTime } from 'luxon'

export function observanceTime(value: DateTime, clock24: boolean) {
  return value.setLocale('en').toFormat(clock24 ? 'HH:mm' : 'h:mm a')
}

export const displayDefaults = {
  suppressInteraction: true, suppressSounds: true, suppressAlerts: true, keepAwake: true,
  showWeather: true, liveWeather: true, showHebrew: true, showPortion: true, clock24: false, dimming: 35
}
export type DisplayPreferences = typeof displayDefaults

export const shabbatConfig = z.strictObject({
  suppressInteraction: z.boolean().default(true),
  suppressSounds: z.boolean().default(true),
  suppressAlerts: z.boolean().default(true),
  keepAwake: z.boolean().default(true),
  showWeather: z.boolean().default(true),
  liveWeather: z.boolean().default(displayDefaults.liveWeather),
  showHebrew: z.boolean().default(true),
  showPortion: z.boolean().default(true),
  clock24: z.boolean().nullable().default(null),
  dimming: z.int().min(0).max(85).default(35),
  automaticRequested: z.boolean(),
  geonameid: z.int().positive().max(999999999),
  tzid: z.string().max(64).regex(/^[A-Za-z_]+(?:\/[A-Za-z_+-]+)+$/).refine(value => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: value })
      return true
    } catch {
      return false
    }
  }, 'Enter a valid IANA timezone'),
  israel: z.boolean(),
  ksym: z.boolean(),
  automaticKsym: z.boolean().default(false),
  candleMinutes: z.int().min(1).max(120),
  havdalahMinutes: z.int().min(1).max(120),
  elevation: z.boolean(),
  before: z.int().min(0).max(120),
  after: z.int().min(0).max(120)
}).refine(c => !c.ksym || (c.geonameid === 282926 && c.tzid === 'Asia/Jerusalem' && c.israel),
  'KSYM is available only for Modi’in, Israel')
  .refine(c => c.geonameid !== 282926 || (c.israel && c.tzid === 'Asia/Jerusalem'),
    'Modi’in requires the Israeli calendar and Asia/Jerusalem')

export type ShabbatConfig = z.infer<typeof shabbatConfig>
export const shabbatDefaults: ShabbatConfig = {
  ...displayDefaults,
  clock24: null,
  automaticRequested: false, geonameid: 282926, tzid: 'Asia/Jerusalem', israel: true,
  ksym: false, automaticKsym: false, candleMinutes: 22, havdalahMinutes: 33, elevation: false, before: 5, after: 5
}

export const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use HH:mm in 24-hour time')
const year = z.int().min(2000).max(2100)
export const shabbatRequest = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('view'), year: year.optional() }),
  z.strictObject({ action: z.literal('validate'), year, provider: z.enum(['hebcal', 'ksym']) }),
  z.strictObject({ action: z.literal('edit'), year, entry: z.iso.date(), boundary: z.enum(['start', 'end']), time: clock.nullable() }),
  z.strictObject({ action: z.literal('export'), year }),
  z.strictObject({ action: z.literal('preview'), year, csv: z.string().min(1).max(16384), replace: z.boolean() }),
  z.strictObject({ action: z.literal('apply'), year, token: z.uuid() })
])
export type ShabbatRequest = z.infer<typeof shabbatRequest>

export const displayDay = z.object({
  date: z.iso.date(), shabbat: z.boolean(), holiday: z.string().optional(), portion: z.string().optional(),
  begins: z.iso.datetime({ offset: true })
})
export type DisplayDay = z.infer<typeof displayDay>

export interface ObservanceState {
  display?: DisplayPreferences
  day?: DisplayDay
  previewOffset?: number
  phase: 'disabled' | 'uncovered' | 'ready' | 'active' | 'hold'
  reason?: 'clock' | 'storage' | 'exit'
  interval?: {
    days?: DisplayDay[]
    publishedEnd?: string
    endSource?: string
    entry: string
    exit: string
    start: string
    end: string | null
    tzid: string
    before: number
    after: number
  }
}

export interface BoundaryView {
  hebcal: string
  ksym?: string
  publishedAt?: string
  selected?: string
  source?: 'manual' | 'imported' | 'ksym' | 'cached-ksym' | 'hebcal'
  effective?: string
  warnings: string[]
  disputed?: string[]
}
export interface PeriodView {
  entry: string
  exit: string
  title: string
  start: BoundaryView
  end: BoundaryView
  transitions: string[]
}
export interface ScheduleView {
  year: number
  today: string
  periods: PeriodView[]
  warnings: string[]
  status: Record<'hebcal' | 'ksym', { lastSuccess?: string; error?: string }>
  maintenance: { enabled: boolean; permitted: boolean; nextCheck?: string; entry?: string; complete: boolean }
  csv?: string
  exported?: boolean
  preview?: {
    token: string
    preserved: number
    changes: { date: string; boundary: 'start' | 'end'; from?: string; to: string }[]
  }
}
