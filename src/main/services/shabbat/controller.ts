import { and, between, eq } from 'drizzle-orm'
import { DateTime } from 'luxon'
import { z } from 'zod'
import type { ObservanceState, ShabbatConfig } from '@shared/shabbat'
import { displayDay, displayDefaults, type DisplayPreferences } from '@shared/shabbat'
import type { AppDb } from '../../db/client'
import { shabbatOverrides, shabbatPeriods } from '../../db/schema'
import type { AuthService } from '../authService'
import { invalid } from '../errors'
import type { SettingsService } from '../settingsService'
import { effectiveTime, scheduleScope } from './schedule'

const key = 'internal.observance.v1'
const minute = 60_000
const intervalSchema = z.object({
  days: z.array(displayDay).max(3).optional(),
  publishedEnd: z.iso.datetime({ offset: true }).optional(),
  endSource: z.string().optional(),
  entry: z.iso.date(), exit: z.iso.date(), tzid: z.string(),
  start: z.iso.datetime({ offset: true }), end: z.iso.datetime({ offset: true }).nullable(),
  before: z.int().min(0).max(120), after: z.int().min(0).max(120)
}).refine(i => {
  const start = DateTime.fromISO(i.start, { zone: i.tzid })
  if (!start.isValid || start.plus({ minutes: i.before }).toISODate() !== i.entry ||
      i.entry >= i.exit || i.exit > start.plus({ days: 3 }).toISODate()!) return false
  if (!i.end) return true
  const end = DateTime.fromISO(i.end, { zone: i.tzid })
  return end > start && end.minus({ minutes: i.after }).toISODate() === i.exit
})
type Interval = z.infer<typeof intervalSchema>
const checkpoint = z.object({
  at: z.int(), active: intervalSchema.optional(), dismissed: z.iso.date().optional(),
  weather: z.object({ lat: z.number(), lon: z.number(), unit: z.enum(['f', 'c']) }).optional(),
  fault: z.enum(['storage', 'clock']).optional()
})
type Checkpoint = z.infer<typeof checkpoint>

export function nextInterval(db: AppDb, profile: ShabbatConfig, ms: number, dismissed?: string): Interval | undefined {
  const scope = scheduleScope(profile)
  const now = DateTime.fromMillis(ms, { zone: profile.tzid })
  const first = now.minus({ days: 4 }).toISODate()!
  const last = now.plus({ days: 8 }).toISODate()!
  const rows = db.select().from(shabbatPeriods).where(and(eq(shabbatPeriods.scope, scope),
    between(shabbatPeriods.entry, first, last))).orderBy(shabbatPeriods.entry).all()
  const edits = db.select().from(shabbatOverrides).where(and(eq(shabbatOverrides.scope, scope),
    between(shabbatOverrides.entry, first, last))).all()
  for (const { entry, period, resolution } of rows) {
    if (entry === dismissed) continue
    const exit = period.end.slice(0, 10)
    function boundary(side: 'start' | 'end', date: string) {
      const at = edits.find(e => e.entry === entry && e.boundary === side)?.instant ?? resolution[side].selected?.at
      if (!at) return null
      if (!at.startsWith(date)) throw invalid('Mismatched boundary date')
      const time = effectiveTime(at, side, profile)
      if (!time) throw invalid('Invalid boundary')
      return time
    }
    const start = boundary('start', entry)
    const end = boundary('end', exit)
    if (end ? Date.parse(end) <= ms : exit < now.minus({ days: 1 }).toISODate()!) continue
    const override = edits.find(e => e.entry === entry && e.boundary === 'end')
    const days = period.days.map((day, i) => ({ ...day, begins: i ? period.transitions[i - 1] : start }))
    return intervalSchema.parse({ entry, exit, start, end, days, tzid: profile.tzid,
      publishedEnd: override?.instant ?? resolution.end.selected?.at,
      endSource: override?.source ?? resolution.end.selected?.source,
      before: profile.before, after: profile.after })
  }
}

export interface ControllerOptions {
  settings: SettingsService
  auth: AuthService
  find: (profile: ShabbatConfig, ms: number, dismissed?: string) => Interval | undefined
  publish: (state: ObservanceState) => void
  clock?: () => number
  previewOffset?: number
  monotonic?: () => number
}

export interface ObservanceController {
  evaluate(): ObservanceState
  paused(): boolean
  recoveryHold(action: 'start' | 'finish' | 'cancel'): 'pin' | 'confirm' | null
  authorizeRecovery(pin: string): boolean
  recover(request: { pin: string } | { confirm: true }): ObservanceState
  signal(): AbortSignal
  current(): ObservanceState
  weatherLocation(): Checkpoint['weather']
}

export function createObservanceController(options: ControllerOptions): ObservanceController {
  const { settings, auth, find, publish, clock = Date.now, monotonic = () => performance.now() } = options
  let state: ObservanceState = { phase: 'disabled' }
  let record: Checkpoint = { at: 0 }
  let previous: { wall: number; tick: number } | undefined
  let saved = ''
  let network = new AbortController()
  let recovery: { stage: 'holding' | 'pin' | 'repeat' | 'confirm'; since: number } | undefined
  const paused = () => state.phase === 'active' || state.phase === 'hold'
  try {
    const raw = settings.getRaw(key)
    if (raw) record = checkpoint.parse(JSON.parse(raw))
  } catch {
    record.fault = 'storage'
  }

  function update(next: ObservanceState) {
    if (next.phase === 'active' || next.phase === 'hold') {
      const display = { ...displayDefaults }
      try {
        const { shabbat: profile, timeFormat } = settings.getAll()
        for (const k of Object.keys(display) as (keyof DisplayPreferences)[]) {
          Object.assign(display, { [k]: profile[k] })
        }
        display.clock24 = profile.clock24 ?? (timeFormat === '24h')
      } catch {
        // A storage hold must still display with safe defaults.
      }
      next.display = display
      next.day = next.interval?.days?.filter(day => Date.parse(day.begins) <= clock()).at(-1)
      if (options.previewOffset) next.previewOffset = options.previewOffset
    }
    if (JSON.stringify(next) !== JSON.stringify(state)) {
      recovery = undefined
      const wasPaused = paused()
      state = next
      if (!wasPaused && paused()) network.abort()
      if (wasPaused && !paused()) network = new AbortController()
      publish(state)
    }
    return state
  }

  function persist(next: ObservanceState, ms: number) {
    const content = JSON.stringify([record.active, record.fault, record.dismissed, next.phase])
    if (content !== saved || ms - record.at >= 60 * minute) {
      if (!record.fault) record.at = ms
      settings.setRaw(key, JSON.stringify(record))
      saved = content
    }
    return update(next)
  }

  function evaluate(): ObservanceState {
    const ms = clock()
    const tick = monotonic()
    try {
      const { shabbat: profile, weather, temperatureUnit } = settings.getAll()
      // A frozen interval or pending recovery survives preference changes.
      if (!profile.automaticRequested && !record.active && !record.fault) {
        previous = undefined
        if (state.phase === 'disabled') return state
        return persist({ phase: 'disabled' }, 0)
      }
      // Wall time determines boundaries. Elapsed time detects clock corrections.
      const drift = previous ? ms - previous.wall - (tick - previous.tick) : 0
      // Across a cold boot no monotonic baseline can distinguish downtime from a forward jump.
      if (!previous && record.at && record.active?.end && ms >= Date.parse(record.active.end)) {
        record.fault ??= 'clock'
      }
      if (!Number.isFinite(ms) || ms < Date.UTC(2025, 0) || ms >= Date.UTC(2101, 0) ||
          ms < record.at - minute || Math.abs(drift) > minute ||
          (record.active && ms < Date.parse(record.active.start) - minute)) record.fault ??= 'clock'
      previous = { wall: ms, tick }
      if (record.fault) return persist({ phase: 'hold', reason: record.fault, interval: record.active }, ms)
      if (record.active) {
        const interval = record.active
        if (!interval.end) return persist({ phase: 'hold', reason: 'exit', interval }, ms)
        if (ms < Date.parse(interval.end)) return persist({ phase: 'active', interval }, ms)
        record.dismissed = interval.entry
        record.active = undefined
        record.weather = undefined
      }
      if (!profile.automaticRequested) return persist({ phase: 'disabled' }, ms)
      const interval = find(profile, ms, record.dismissed)
      if (!interval || interval.entry === record.dismissed) return persist({ phase: 'uncovered' }, ms)
      if (ms < Date.parse(interval.start)) return persist({ phase: 'ready', interval }, ms)
      record.active = intervalSchema.parse(interval)
      record.weather = weather ? { lat: weather.lat, lon: weather.lon, unit: temperatureUnit } : undefined
      return persist(interval.end ? { phase: 'active', interval } : { phase: 'hold', reason: 'exit', interval }, ms)
    } catch {
      record.fault = 'storage'
      return update({ phase: 'hold', reason: 'storage', interval: record.active })
    }
  }

  function pendingRecovery(stage: NonNullable<typeof recovery>['stage']) {
    if (!paused() || recovery?.stage !== stage) return false
    const elapsed = monotonic() - recovery.since
    return elapsed >= (stage === 'holding' ? 4000 : 0) && elapsed < 30_000
  }

  function recoveryHold(action: 'start' | 'finish' | 'cancel'): 'pin' | 'confirm' | null {
    if (action === 'cancel') {
      recovery = undefined
      return null
    }
    if (!paused()) throw invalid('Recovery unavailable')
    if (action === 'start') {
      recovery = { stage: 'holding', since: monotonic() }
      return null
    }
    if (!pendingRecovery('holding')) throw invalid('Recovery denied')
    const stage = auth.pinSet() ? 'pin' : 'confirm'
    recovery = { stage, since: monotonic() }
    return stage
  }

  function authorizeRecovery(pin: string) {
    if (!pendingRecovery('pin') || !auth.pinSet() || !auth.verifyPin(pin)) return false
    auth.lock()
    recovery = { stage: 'repeat', since: monotonic() }
    return true
  }

  function recover(request: { pin: string } | { confirm: true }) {
    const allowed = auth.pinSet()
      ? pendingRecovery('repeat') && 'pin' in request && auth.verifyPin(request.pin)
      : pendingRecovery('confirm') && 'confirm' in request && request.confirm === true
    if (!allowed) throw invalid('Recovery denied')
    recovery = undefined
    auth.lock()
    // A clock acknowledgement must never dismiss a still-active frozen interval.
    if (!record.fault && record.active) {
      record.dismissed = record.active.entry
      record.active = undefined
      record.weather = undefined
    }
    record.fault = undefined
    record.at = 0
    previous = undefined
    saved = ''
    return evaluate()
  }

  function signal() {
    evaluate()
    return network.signal
  }

  return { evaluate, paused, recoveryHold, authorizeRecovery, recover, signal, current: () => state, weatherLocation: () => record.weather }
}
