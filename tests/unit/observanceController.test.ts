import { afterEach, expect, it, vi } from 'vitest'
import { DateTime } from 'luxon'
import { openDatabase, type AppDb } from '../../src/main/db/client'
import { calendars, googleAccounts, shabbatPeriods } from '../../src/main/db/schema'
import { createAuthService } from '../../src/main/services/authService'
import { createSettingsService } from '../../src/main/services/settingsService'
import { createObservanceController, nextInterval } from '../../src/main/services/shabbat/controller'
import { createShabbatService } from '../../src/main/services/shabbat/schedule'
import { createObservanceWeather } from '../../src/main/services/shabbat/weather'
import { createWeatherService } from '../../src/main/services/weatherService'
import { createIcsSync } from '../../src/main/sync/icsSync'
import { createSyncManager } from '../../src/main/sync/scheduler'
import { observanceTime, shabbatConfig, shabbatDefaults } from '../../src/shared/shabbat'
import { calendar } from '../fixtures/shabbat/data'

const zone = 'Asia/Jerusalem'
const ms = (iso: string) => DateTime.fromISO(iso, { zone }).toMillis()
const config = { ...shabbatDefaults, automaticRequested: true, before: 8, after: 11 }
const hour = 3600000
const handles: ReturnType<typeof openDatabase>[] = []
it('loads earlier profiles with conservative display defaults and validates persisted preferences', () => {
  const old = { automaticRequested: false, geonameid: 282926, tzid: zone, israel: true,
    ksym: false, candleMinutes: 22, havdalahMinutes: 33, elevation: false, before: 5, after: 5 }
  expect(shabbatConfig.parse(old)).toEqual({ ...shabbatDefaults, after: 5 })
  expect(shabbatConfig.parse(old)).toMatchObject({ suppressAlerts: true, suppressSounds: true,
    suppressInteraction: true, showWeather: true, liveWeather: true, keepAwake: true,
    showHebrew: true, showPortion: true, clock24: null, dimming: 35 })
  expect(shabbatConfig.safeParse({ ...old, dimming: 101 }).success).toBe(false)
})

it.each([
  ['12h', null, false], ['24h', null, true], ['12h', true, true], ['24h', false, false]
] as const)('resolves dashboard %s with saved clock override %s', async (timeFormat, clock24, expected) => {
  const f = await fixture('2026-12-25T20:18')
  f.settings.set({ timeFormat, shabbat: { ...config, clock24 } })
  expect(f.boot().evaluate().display?.clock24).toBe(expected)
  expect(f.settings.getAll().shabbat.clock24).toBe(clock24)
  f.settings.set({ timeFormat: timeFormat === '12h' ? '24h' : '12h' })
  expect(f.boot().evaluate().display?.clock24).toBe(clock24 ?? !expected)
})

it.each([
  ['00:00', '12:00 AM'], ['12:00', '12:00 PM'], ['20:18', '8:18 PM'], ['17:16', '5:16 PM']
])('formats observance time %s in both clock formats', (time, twelve) => {
  const value = DateTime.fromISO('2026-12-25T' + time, { zone })
  expect(observanceTime(value, false)).toBe(twelve)
  expect(observanceTime(value, true)).toBe(time)
})

it('defaults to live weather, respects saved opt-out and keeps the calendar gate closed', async () => {
  const f = await fixture('2026-12-25T19:00')
  const c = f.boot()
  const get = vi.fn(async () => ({
    temperature: 18, code: 1, isDay: false, unit: 'c' as const, label: 'Test',
    fetchedAt: new Date(f.clock()).toISOString(),
    daily: [{ date: '2026-12-25', code: 0, high: 20, low: 14, precipProb: null }]
  }))
  const cache = createObservanceWeather(f.settings, { get, searchCity: vi.fn() }, c, f.clock)
  expect(await cache.get()).toMatchObject({ temperature: 18 })
  expect(get).toHaveBeenCalledWith(expect.any(AbortSignal), zone)
  expect(c.signal().aborted).toBe(true)
  f.settings.set({ shabbat: { ...config, liveWeather: false } })
  const restarted = f.boot()
  expect(restarted.evaluate().display?.liveWeather).toBe(false)
  expect(await createObservanceWeather(f.settings, { get, searchCity: vi.fn() }, restarted, f.clock).get()).toBeNull()
  f.settings.set({ shabbat: { ...config, showWeather: false, liveWeather: true } })
  expect(await cache.get()).toBeNull()
  expect(get).toHaveBeenCalledOnce()
})
afterEach(() => {
  for (const h of handles.splice(0)) h.sqlite.close()
  vi.unstubAllGlobals()
})

async function fixture(at = '2026-12-25T10:00', enabled = true) {
  const h = openDatabase(':memory:')
  handles.push(h)
  const { db, sqlite } = h
  const settings = createSettingsService(db)
  const auth = createAuthService(settings)
  settings.set({ shabbat: enabled ? config : shabbatDefaults, weather: { label: 'Test', lat: 32, lon: 35 }, temperatureUnit: 'c' })
  let wall = ms(at)
  let elapsed = 0
  const clock = () => wall
  const provider = vi.fn(async () => Response.json(calendar))
  const service = createShabbatService(db, settings, provider, () => DateTime.now())
  const schedule = await service.run({ action: 'validate', year: 2026, provider: 'hebcal' })
  expect(schedule.periods.length).toBeGreaterThan(50)
  const publish = vi.fn()
  const boot = () => createObservanceController({
    settings, auth, clock, monotonic: () => elapsed, publish,
    find: (p, t, dismissed) => nextInterval(db, p, t, dismissed)
  })
  return { db, sqlite, auth, settings, boot, clock, provider, publish, service, schedule,
    move(to: number) { elapsed += to - wall; wall = to },
    jump(to: number) { wall = to } }
}

it.each([
  ['2026-12-25', '2026-12-26', 'Friday to Saturday'],
  ['2026-09-11', '2026-09-13', 'Rosh Hashanah'],
  ['2026-05-21', '2026-05-23', 'Shavuot and Shabbat'],
  ['2026-09-20', '2026-09-21', 'Yom Kippur'],
  ['2026-03-27', '2026-03-28', 'Israeli spring DST'],
  ['2026-10-23', '2026-10-24', 'weekend before Israeli autumn DST'],
  ['2026-10-30', '2026-10-31', 'weekend after Israeli autumn DST']
])('evaluates %s to %s continuously for %s', async (entry, exit) => {
  const f = await fixture(entry + 'T10:00')
  const c = f.boot()
  const { interval } = c.evaluate()
  const period = f.schedule.periods.find(p => p.entry === entry)!
  expect(interval?.exit).toBe(exit)
  expect(c.current().phase).toBe('ready')
  const start = ms(period.start.selected!) - 8 * 60000
  const end = ms(period.end.selected!) + 11 * 60000
  f.move(start - 1)
  expect(c.evaluate().phase).toBe('ready')
  f.move(start)
  expect(c.evaluate().phase).toBe('active')
  for (const transition of period.transitions) {
    f.move(ms(transition))
    expect(c.evaluate().phase).toBe('active')
  }
  f.move(end - 1)
  expect(c.evaluate().phase).toBe('active')
  const updates = f.publish.mock.calls.map(([s]) => s)
  expect(updates.map(s => s.phase)).toEqual(['ready', 'active', ...period.transitions.map(() => 'active')])
  expect(updates.slice(1).map(s => s.day.date)).toEqual(interval!.days!.map(day => day.date))
  for (const update of updates) expect(update.interval).toEqual(interval)
  f.move(end)
  expect(c.evaluate().phase).not.toBe('active')
  expect(c.paused()).toBe(false)
  expect(f.boot().evaluate().phase).not.toBe('active')
  expect(f.provider).toHaveBeenCalledTimes(1)
})

it.each([
  ['2025-04-11', '2025-04-13', 'Shabbat followed by Pesach'],
  ['2027-09-29', '2027-10-02', 'three-day synthetic interval'],
  ['2027-12-31', '2028-01-01', 'Gregorian year boundary']
])('keeps %s through %s active across restart for %s', async (entry, exit) => {
  const f = await fixture(entry + 'T19:00')
  const row = f.db.select().from(shabbatPeriods).get()!
  const stamp = (date: string, time: string) => DateTime.fromISO(date + time, { zone }).toISO({ suppressMilliseconds: true })!
  const start = stamp(entry, 'T18:00')
  const end = stamp(exit, 'T20:00')
  row.period.start = start
  row.period.end = end
  row.resolution.start.selected = { at: start, source: 'hebcal' }
  row.resolution.end.selected = { at: end, source: 'hebcal' }
  f.db.insert(shabbatPeriods).values({ ...row, entry }).run()
  expect(f.boot().evaluate().phase).toBe('active')
  f.move(ms(exit + 'T12:00'))
  expect(f.boot().evaluate().phase).toBe('active')
  f.move(ms(exit + 'T20:11'))
  expect(f.boot().evaluate().phase).not.toBe('active')
})

it.each([false, true])('freezes consecutive days and restores at zero margin with PIN configured = %s', async pinSet => {
  const f = await fixture('2026-05-21T10:00')
  if (pinSet) {
    f.auth.setPin('1234')
    f.auth.lock()
  }
  f.settings.setRaw('shabbat', JSON.stringify({ automaticRequested: true }))
  expect(f.settings.getAll().shabbat).toMatchObject({ before: 5, after: 0 })
  const period = f.schedule.periods.find(p => p.entry === '2026-05-21')!
  const entry = ms(period.start.selected!) - 5 * 60_000
  const exit = ms(period.end.selected!)
  const c = f.boot()
  f.move(entry - 1)
  expect(c.evaluate().phase).toBe('ready')
  f.move(entry)
  expect(c.evaluate()).toMatchObject({ phase: 'active', interval: {
    after: 0, end: period.end.selected, publishedEnd: period.end.selected
  } })
  f.settings.set({ shabbat: { ...shabbatDefaults, automaticRequested: true, after: 5 } })
  f.move(ms(period.transitions[0]))
  const restarted = f.boot()
  expect(restarted.evaluate()).toMatchObject({ phase: 'active', day: { shabbat: true }, interval: { after: 0 } })
  f.move(exit - 1)
  expect(restarted.signal().aborted).toBe(true)
  f.move(exit)
  expect(restarted.signal().aborted).toBe(false)
  expect(f.settings.getAll().shabbat.after).toBe(5)
  expect(f.auth.pinSet()).toBe(pinSet)
  expect(f.auth.isUnlocked()).toBe(!pinSet)
})

it('freezes the accepted interval through edits, loss of schedule, changed settings and restart', async () => {
  const f = await fixture('2026-05-21T21:00')
  const state = f.boot().evaluate()
  expect(state.phase).toBe('active')
  await f.service.run({ action: 'edit', entry: '2026-05-21', year: 2026, boundary: 'end', time: '17:00' })
  f.settings.set({ shabbat: { ...config, after: 0, automaticRequested: false } })
  f.sqlite.exec('DELETE FROM shabbat_overrides; DELETE FROM shabbat_periods')
  f.move(ms('2026-05-23T17:30'))
  const restarted = f.boot()
  expect(state.day?.holiday).toBe('Shavuot')
  expect(restarted.evaluate()).toEqual({ ...state, day: state.interval!.days![1] })
  expect(restarted.current().day?.shabbat).toBe(true)
  f.move(ms(state.interval!.end!))
  expect(restarted.evaluate().phase).toBe('disabled')
})

it('stays off without opt-in, then enters on save and recovers on restart without test controls', async () => {
  const f = await fixture('2026-12-25T20:00', false)
  const c = f.boot()
  expect(c.evaluate()).toEqual({ phase: 'disabled' })
  expect(c.signal().aborted).toBe(false)
  expect(f.settings.getRaw('internal.observance.v1')).toBeNull()
  f.settings.set({ shabbat: { ...shabbatDefaults, automaticRequested: true } })
  const active = c.evaluate()
  expect(active).toMatchObject({ phase: 'active', interval: { before: 5, after: 0 } })
  expect(f.boot().evaluate()).toEqual(active)
})

function hold(f: Awaited<ReturnType<typeof fixture>>, c: ReturnType<typeof f.boot>) {
  c.recoveryHold('start')
  f.move(f.clock() + 4000)
  return c.recoveryHold('finish')
}

it('requires a complete hold and a fresh explicit confirmation without a PIN', async () => {
  const f = await fixture('2026-12-25T20:00')
  const c = f.boot()
  expect(c.evaluate().phase).toBe('active')
  const confirm = () => c.recover({ confirm: true })
  expect(confirm).toThrow()
  c.recoveryHold('start')
  f.move(f.clock() + 3999)
  expect(() => c.recoveryHold('finish')).toThrow()
  c.recoveryHold('cancel')
  expect(confirm).toThrow()
  expect(hold(f, c)).toBe('confirm')
  expect(() => c.recover({ pin: '1234' })).toThrow()
  f.move(f.clock() + 30000)
  expect(confirm).toThrow()
  expect(hold(f, c)).toBe('confirm')
  c.recoveryHold('cancel')
  expect(confirm).toThrow()
  expect(hold(f, c)).toBe('confirm')
  expect(confirm().phase).not.toBe('active')
  expect(confirm).toThrow()
  expect(f.auth.pinSet()).toBe(false)
})

it('rejects an outdated PIN-free confirmation when a PIN has since been set', async () => {
  const f = await fixture('2026-12-25T20:00')
  const c = f.boot()
  c.evaluate()
  expect(hold(f, c)).toBe('confirm')
  f.auth.setPin('1234')
  f.auth.lock()
  expect(() => c.recover({ confirm: true })).toThrow()
  expect(c.paused()).toBe(true)
})

it('rechecks a clock hold without dismissing an active interval when no PIN is set', async () => {
  const f = await fixture('2026-12-25T20:00')
  const c = f.boot()
  const active = c.evaluate()
  f.jump(f.clock() + hour)
  expect(c.evaluate().reason).toBe('clock')
  expect(hold(f, c)).toBe('confirm')
  expect(c.recover({ confirm: true })).toEqual(active)
  expect(c.paused()).toBe(true)
})

it('requires both PIN entries for release from an unresolved exit when configured', async () => {
  const f = await fixture('2026-12-25T20:00')
  f.sqlite.exec("UPDATE shabbat_periods SET resolution=json_remove(resolution,'$.end.selected') WHERE entry='2026-12-25'")
  const c = f.boot()
  expect(c.evaluate()).toMatchObject({ phase: 'hold', reason: 'exit' })
  const signal = c.signal()
  expect(signal.aborted).toBe(true)
  expect(() => c.recover({ pin: '1234' })).toThrow()
  f.auth.setPin('1234')
  f.move(ms('2026-12-27T23:00'))
  const restarted = f.boot()
  expect(restarted.evaluate().phase).toBe('hold')
  expect(hold(f, restarted)).toBe('pin')
  expect(() => restarted.recover({ confirm: true })).toThrow()
  expect(() => restarted.recover({ pin: '1234' })).toThrow()
  expect(restarted.authorizeRecovery('9876')).toBe(false)
  expect(restarted.authorizeRecovery('1234')).toBe(true)
  expect(f.auth.isUnlocked()).toBe(false)
  expect(() => restarted.recover({ pin: '9876' })).toThrow()
  expect(restarted.recover({ pin: '1234' }).phase).toBe('uncovered')
  expect(restarted.signal().aborted).toBe(false)
  expect(f.auth.isUnlocked()).toBe(false)
})

it.each([-4, 48])('holds on an unexpected %i hour jump until PIN reconciliation', async hours => {
  const f = await fixture('2026-12-25T21:00')
  f.auth.setPin('1234')
  const c = f.boot()
  const active = c.evaluate()
  f.jump(f.clock() + hours * hour)
  expect(c.evaluate()).toMatchObject({ phase: 'hold', reason: 'clock', interval: active.interval })
  f.jump(ms('2026-12-26T12:00'))
  const restored = f.boot()
  expect(restored.evaluate().phase).toBe('hold')
  expect(hold(f, restored)).toBe('pin')
  expect(restored.authorizeRecovery('1234')).toBe(true)
  expect(restored.recover({ pin: '1234' })).toEqual(active)
})

it('rejects an invalid post-outage clock and damaged snapshots', async () => {
  const f = await fixture()
  f.jump(0)
  expect(f.boot().evaluate()).toMatchObject({ phase: 'hold', reason: 'clock' })
  f.settings.setRaw('internal.observance.v1', '{')
  expect(f.boot().evaluate()).toMatchObject({ phase: 'hold', reason: 'storage' })
})

it('retains an active checkpoint when the clock rolls back across restart', async () => {
  const f = await fixture('2026-12-25T20:00')
  const active = f.boot().evaluate()
  f.jump(ms('2026-12-24T10:00'))
  expect(f.boot().evaluate()).toMatchObject({ phase: 'hold', reason: 'clock', interval: active.interval })
})

it('requires the current PIN when a cold boot appears to have crossed a frozen exit', async () => {
  const f = await fixture('2026-12-25T20:00')
  f.auth.setPin('1234')
  const active = f.boot().evaluate()
  f.jump(ms('2026-12-27T10:00'))
  expect(f.boot().evaluate()).toMatchObject({ phase: 'hold', reason: 'clock', interval: active.interval })
  f.auth.setPin('5678')
  const restarted = f.boot()
  expect(restarted.evaluate().phase).toBe('hold')
  expect(hold(f, restarted)).toBe('pin')
  expect(restarted.authorizeRecovery('1234')).toBe(false)
  expect(restarted.authorizeRecovery('5678')).toBe(true)
  expect(() => restarted.recover({ pin: '1234' })).toThrow()
  expect(restarted.recover({ pin: '5678' }).phase).toBe('uncovered')
})

function bindGoogle(db: AppDb) {
  db.insert(googleAccounts).values({ id: 'owner', email: 'owner@example.invalid', primary: true }).run()
  db.insert(calendars).values({ id: 'g', provider: 'google', name: 'Test', googleAccountId: 'owner',
    googleCalendarId: 'test', accessRole: 'writer', allowEditing: true }).run()
}

it('does not pull a calendar when an in-flight outbox drain completes after entry', async () => {
  const f = await fixture()
  const controller = f.boot()
  const ics = createIcsSync({ db: f.db, deviceTz: () => zone })
  ics.addFeed({ url: 'https://example.invalid/feed', name: 'Fixture', color: '#123456' })
  const pull = vi.spyOn(ics, 'pullFeed').mockResolvedValue(false)
  bindGoogle(f.db)
  const drain = vi.fn(async () => {
    f.move(ms('2026-12-25T20:00'))
    controller.evaluate()
    return true
  })
  const sync = createSyncManager({ db: f.db, ics, auth: {} as never, google: { pullCalendar: vi.fn(async () => false) } as never,
    outbox: { drain }, broadcast: vi.fn(), paused: () => controller.signal().aborted })
  sync.syncNow()
  await vi.waitFor(() => expect(sync.getStatus().state).toBe('idle'))
  expect(drain).toHaveBeenCalledOnce()
  expect(pull).not.toHaveBeenCalled()
  expect(sync.getStatus().state).toBe('idle')
})

it('interrupts pending reads and restores a fresh request signal after normal exit', async () => {
  const f = await fixture()
  const c = f.boot()
  const before = c.signal()
  expect(before.aborted).toBe(false)
  f.move(ms('2026-12-25T21:00'))
  expect(c.signal().aborted).toBe(true)
  expect(before.aborted).toBe(true)
  f.move(ms('2026-12-26T23:00'))
  expect(c.signal().aborted).toBe(false)
  expect(c.signal()).not.toBe(before)
  expect(f.settings.getAll().shabbat).toEqual(config)
})

it('labels partial coverage and never serves an expired day or a different weather location', async () => {
  const f = await fixture()
  f.settings.set({ shabbat: { ...config, liveWeather: false } })
  const c = f.boot()
  c.evaluate()
  const get = vi.fn(async () => ({
    temperature: 17, code: 0, isDay: true, unit: 'c' as const, label: 'Test',
    fetchedAt: new Date(f.clock()).toISOString(),
    daily: [{ date: '2026-12-25', code: 0, high: 20, low: 14, precipProb: null }]
  }))
  const cache = createObservanceWeather(f.settings, { get, searchCity: vi.fn() }, c, f.clock)
  await cache.prepare()
  f.move(ms('2026-12-25T19:00'))
  expect(await cache.get()).toMatchObject({ cached: { complete: false, validThrough: '2026-12-25' } })
  f.settings.set({ weather: { label: 'Other', lat: 51, lon: 0 } })
  expect(await cache.get()).toMatchObject({ label: 'Test' })
  f.move(ms('2026-12-26T12:00'))
  expect(await cache.get()).toBeNull()
  expect(get).toHaveBeenCalledOnce()
})

it('reuses fresh Open-Meteo readings and labels the saved fallback after an HTTP failure', async () => {
  const f = await fixture()
  const c = f.boot()
  c.evaluate()
  const response = (temperature: number) => Response.json({
    current: { temperature_2m: temperature, weather_code: 1, is_day: 1 },
    daily: { time: ['2026-12-25'], weather_code: [1], temperature_2m_max: [21],
      temperature_2m_min: [14], precipitation_probability_max: [0] }
  })
  const request = vi.fn().mockResolvedValueOnce(response(17)).mockResolvedValueOnce(response(19))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
  vi.stubGlobal('fetch', request)
  const cache = createObservanceWeather(f.settings, createWeatherService(f.settings, f.clock), c, f.clock)
  await cache.prepare()
  f.move(ms('2026-12-25T19:00'))
  expect(await cache.get()).toMatchObject({ temperature: 19 })
  f.move(f.clock() + 599_999)
  expect(await cache.get()).not.toHaveProperty('cached')
  expect(request).toHaveBeenCalledTimes(2)
  f.move(f.clock() + 1)
  expect(await cache.get()).toMatchObject({ temperature: 17, cached: { timezone: zone } })
  expect(request).toHaveBeenCalledTimes(3)
})

it('keeps a local five-day snapshot for a multi-day observance despite outages and restart', async () => {
  const f = await fixture('2026-05-21T11:00')
  const c = f.boot()
  c.evaluate()
  const weather = createWeatherService(f.settings)
  const data = {
    code: 1, temperature: 26, isDay: true, unit: 'c' as const, label: 'Test',
    fetchedAt: new Date(f.clock()).toISOString(),
    daily: [21, 22, 23, 24, 25].map(day => ({ date: '2026-05-' + day, code: 1, high: 28, low: 20, precipProb: null }))
  }
  const get = vi.spyOn(weather, 'get').mockResolvedValueOnce(data).mockRejectedValue(new Error('offline'))
  const cache = createObservanceWeather(f.settings, weather, c, f.clock)
  await cache.prepare()
  f.move(f.clock() + hour)
  await cache.prepare()
  f.move(ms('2026-05-22T12:00'))
  const restart = f.boot()
  expect(restart.evaluate().phase).toBe('active')
  const stored = createObservanceWeather(f.settings, weather, restart, f.clock)
  await stored.prepare()
  const result = await stored.get()
  expect(result).toMatchObject({ temperature: 26, cached: { complete: true, timezone: zone, validThrough: '2026-05-25' } })
  expect(result?.daily[0].date).toBe('2026-05-22')
  expect(get).toHaveBeenCalledTimes(3)
  f.move(ms('2026-05-24T08:00'))
  await expect(stored.get()).rejects.toThrow('offline')
})

it('does not request a missing forecast or run calendar sync while active, then resumes', async () => {
  const f = await fixture('2026-12-25T20:00')
  f.settings.set({ shabbat: { ...config, liveWeather: false } })
  const c = f.boot()
  const get = vi.fn()
  const cache = createObservanceWeather(f.settings, { get, searchCity: vi.fn() }, c, f.clock)
  expect(await cache.get()).toBeNull()
  expect(get).not.toHaveBeenCalled()
  const ics = createIcsSync({ db: f.db, deviceTz: () => zone, signal: c.signal })
  const feed = ics.addFeed({ url: 'https://example.invalid/test.ics', name: 'Fixture', color: '#123456' })
  const request = vi.fn(async () => new Response(null, { status: 304 }))
  vi.stubGlobal('fetch', request)
  bindGoogle(f.db)
  const drain = vi.fn(async () => false)
  const sync = createSyncManager({
    db: f.db, ics, auth: {} as never, google: { pullCalendar: vi.fn(async () => false) } as never, outbox: { drain },
    broadcast: vi.fn(), paused: () => c.signal().aborted
  })
  sync.syncNow()
  expect(await ics.pullFeed(feed)).toBe(false)
  expect(drain).not.toHaveBeenCalled()
  expect(request).not.toHaveBeenCalled()
  f.move(ms('2026-12-26T22:00'))
  sync.syncNow()
  await vi.waitFor(() => expect(request).toHaveBeenCalledOnce())
  expect(drain).toHaveBeenCalledOnce()
})
