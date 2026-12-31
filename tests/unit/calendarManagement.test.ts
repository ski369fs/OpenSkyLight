import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { DateTime } from 'luxon'
import { openDatabase, type DbHandle } from '../../src/main/db/client'
import { calendars } from '../../src/main/db/schema'
import { createCalendarService } from '../../src/main/services/calendarService'
import { createEventService } from '../../src/main/services/eventService'
import { createAuthService } from '../../src/main/services/authService'
import { createSettingsService } from '../../src/main/services/settingsService'
import { createDiscovery } from '../../src/main/sync/googleDiscovery'
import { createGoogleSync } from '../../src/main/sync/googleSync'
import { createOutboxWorker } from '../../src/main/sync/outboxWorker'
import type { GoogleAuth } from '../../src/main/sync/googleAuth'
import { buildChannelTable, dispatch, type Services } from '../../src/main/ipc/router'
import { COMPANION_CHANNELS } from '../../src/shared/ipc/companionChannels'

const mocks = vi.hoisted(() => ({
  events: { list: vi.fn(), instances: vi.fn(), patch: vi.fn(), insert: vi.fn(), delete: vi.fn() },
  calendarList: { list: vi.fn() }, colors: { get: vi.fn() }
}))
vi.mock('@googleapis/calendar', () => ({ calendar: () => mocks }))
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => [] } }))
const remote = mocks.events
const item = { id: 'shared', summary: 'Shared', accessRole: 'writer', backgroundColor: '#224466', foregroundColor: '#ffffff' }
let handle: DbHandle
let dir: string
let gate: AbortController
let account: string
let auth: GoogleAuth
let sync: ReturnType<typeof createGoogleSync>
let catalog: ReturnType<typeof createCalendarService>
let events: ReturnType<typeof createEventService>
let discovery: ReturnType<typeof createDiscovery>
const signal = () => gate.signal
const cal = () => handle.db.select().from(calendars).all().find(c => c.id === 'g')!
const drain = () => createOutboxWorker({ db: handle.db, sync, paused: () => signal().aborted, onConflict: vi.fn() }).drain()
function boot() {
  handle = openDatabase(join(dir, 'fixture.db'))
  auth = { status: () => ({ accounts: [{ id: account }] }), getAuthedClient: vi.fn(), connect: vi.fn(),
    disconnect: vi.fn(), confirm: vi.fn() } as unknown as GoogleAuth
  sync = createGoogleSync({ db: handle.db, auth, deviceTz: () => 'UTC', signal })
  catalog = createCalendarService(handle.db)
  events = createEventService(handle.db)
  discovery = createDiscovery(handle.db, auth, sync, signal)
}
beforeEach(() => {
  vi.resetAllMocks()
  gate = new AbortController()
  account = 'a'
  dir = mkdtempSync(join(tmpdir(), 'fh-catalog-'))
  boot()
  handle.sqlite.exec(`
    INSERT INTO google_accounts(id,email,is_primary) VALUES('a','a@example.invalid',1),('b','b@example.invalid',0);
    INSERT INTO calendars(id,provider,name,google_account_id,google_calendar_id,access_role,allow_editing,sync_token)
      VALUES('g','google','Shared','a','shared','writer',1,'initial');
  `)
  mocks.calendarList.list.mockResolvedValue({ data: { items: [item] } })
  mocks.colors.get.mockResolvedValue({ data: { calendar: {}, event: { '3': { background: '#442244', foreground: '#ffffff' } } } })
})
afterEach(() => {
  vi.useRealTimers()
  if (handle.sqlite.open) handle.sqlite.close()
  rmSync(dir, { recursive: true, force: true })
})

async function pull(...items: unknown[]) {
  remote.list.mockResolvedValueOnce({ data: { items, nextSyncToken: 'next' } })
  await sync.pullCalendar(cal())
}
const master = { id: 'series', summary: 'Daily', recurrence: ['RRULE:FREQ=DAILY;COUNT=7'],
  start: { date: '2026-12-28' }, end: { date: '2026-12-29' } }
const instance = { id: 'opaque', recurringEventId: 'series', originalStartTime: { date: '2026-12-30' },
  start: { date: '2027-01-10' }, end: { date: '2027-01-11' }, summary: 'Moved', etag: 'old' }
const range = { start: '2026-12-25T00:00:00Z', end: '2027-01-15T00:00:00Z' }
const exception = () => handle.sqlite.prepare('SELECT * FROM events WHERE recurring_event_id IS NOT NULL').get() as Record<string, unknown>
async function edit(moved = false, remove = false, zone = 'Asia/Jerusalem') {
  handle.sqlite.prepare("UPDATE calendars SET google_zone=? WHERE id='g'").run(zone)
  await pull(master, ...(moved ? [instance] : []))
  const occ = events.getOccurrences(range).find(o => DateTime.fromISO(o.occurrenceStart, { zone }).toISODate() === '2026-12-30')!
  const req = { id: occ.eventId, scope: 'this' as const, occurrenceStart: occ.occurrenceStart }
  if (remove) events.remove(req)
  else events.update({ ...req, changes: { title: 'Local edit' } })
  const target = moved ? instance : { ...instance, summary: master.summary, start: instance.originalStartTime, end: { date: '2026-12-31' } }
  remote.instances.mockResolvedValue({ data: { items: [target] } })
  remote.patch.mockResolvedValue({ data: { ...target, summary: 'Local edit', etag: 'new' } })
  remote.delete.mockResolvedValue({ status: 204 })
}
function noWrites() {
  expect(remote.insert).not.toHaveBeenCalled()
  expect(remote.delete).not.toHaveBeenCalled()
  expect(remote.patch).not.toHaveBeenCalled()
}

it.each(['Asia/Jerusalem', 'Pacific/Auckland', 'America/Los_Angeles'])('uses original calendar date in %s, with pagination', async zone => {
  await edit(false, false, zone)
  remote.instances.mockResolvedValueOnce({ data: { items: [], nextPageToken: 'second' } })
  await drain()
  expect(remote.instances).toHaveBeenCalledTimes(2)
  expect(remote.instances.mock.calls[0][0].originalStart).toMatch(/^2026-12-30T00:00/)
  expect(remote.patch.mock.calls[0][0].eventId).toBe('opaque')
  expect(exception()).toMatchObject({ dirty: 0, provider_event_id: 'opaque', title: 'Local edit' })
})

it.each(['2026-03-27T10:00:00+03:00', '2026-10-25T10:00:00+02:00', '2027-01-01T00:00:00+02:00'])('matches moved timed occurrences by instant %s', async dt => {
  const time = DateTime.fromISO(dt)
  const start = { dateTime: dt, timeZone: 'Asia/Jerusalem' }
  await pull({ ...master, start, end: { dateTime: time.plus({ hours: 1 }).toISO() } })
  const row = handle.sqlite.prepare("SELECT id FROM events WHERE provider_event_id='series'").pluck().get() as string
  events.update({ id: row, scope: 'this', occurrenceStart: dt, changes: { title: 'Local edit' } })
  const moved = { ...instance, summary: master.summary, originalStartTime: { dateTime: time.toUTC().toISO() } }
  remote.instances.mockResolvedValue({ data: { items: [moved] } })
  remote.patch.mockResolvedValue({ data: { ...moved, summary: 'Local edit', etag: 'new' } })
  await drain()
  expect(exception()).toMatchObject({ dirty: 0, provider_event_id: 'opaque' })
})

it.each([true, false])('validates original identity before intentional deletion (moved=%s)', async moved => {
  await edit(moved, true)
  await drain()
  expect(remote.delete.mock.calls[0][0]).toEqual({ calendarId: 'shared', eventId: 'opaque', sendUpdates: 'none' })
  expect(remote.patch).not.toHaveBeenCalled()
  expect(exception()).toMatchObject({ dirty: 0, status: 'cancelled' })
})

it.each(['missing', 'wrong master', 'wrong date', 'ambiguous', 'collision', 'cancelled', 'wrong id'])('does not mutate an uncertain target: %s', async scenario => {
  await edit(true, true)
  if (scenario === 'collision') handle.sqlite.exec("UPDATE events SET provider_event_id=NULL WHERE recurring_event_id IS NOT NULL; INSERT INTO events(id,calendar_id,provider_event_id,start_at,end_at,tz,dirty,created_at,updated_at) VALUES('unrelated','g','opaque','a','b','UTC',0,'x','x')")
  const result = scenario === 'wrong master' ? { ...instance, recurringEventId: 'other' }
    : scenario === 'wrong date' ? { ...instance, originalStartTime: { date: '2026-12-31' } }
    : scenario === 'wrong id' ? { ...instance, id: 'other' }
    : scenario === 'cancelled' ? { ...instance, status: 'cancelled' } : instance
  remote.instances.mockResolvedValue({ data: { items: scenario === 'missing' ? [] : scenario === 'ambiguous' ? [result, result] : [result] } })
  await drain()
  noWrites()
  expect(exception()).toMatchObject({ dirty: 1, blocked_reason: expect.stringMatching(/^remote_/) })
})

it.each(['disable', 'replace', 'hold'])('rejects an interrupted lookup on %s', async action => {
  await edit()
  remote.instances.mockImplementationOnce(async () => {
    if (action === 'disable') catalog.configure({ id: 'g', enabled: false })
    if (action === 'replace') handle.sqlite.exec('UPDATE google_accounts SET is_primary=0')
    if (action === 'hold') gate.abort()
    return { data: { items: [instance] } }
  })
  await drain()
  noWrites()
  expect(exception().dirty).toBe(1)
})

it('retries temporary lookup failure with backoff and no premature mutation', async () => {
  await edit()
  vi.useFakeTimers()
  const worker = createOutboxWorker({ db: handle.db, sync, onConflict: vi.fn() })
  remote.instances.mockRejectedValueOnce(Object.assign(Error('offline'), { status: 503 }))
  await worker.drain()
  await worker.drain()
  noWrites()
  expect(remote.instances).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(61000)
  await worker.drain()
  expect(remote.patch).toHaveBeenCalledOnce()
  expect(exception().dirty).toBe(0)
})

it.each([true, false])('quarantines inconsistent responses across restart and resume (delete=%s)', async remove => {
  await edit(true, remove)
  const mutation = remove ? remote.delete : remote.patch
  mutation.mockResolvedValueOnce({ data: { ...instance, id: 'wrong' } })
  const before = exception()
  await drain()
  expect(exception()).toEqual({ ...before, blocked_reason: 'remote_mutation_uncertain' })
  handle.sqlite.close()
  boot()
  catalog.configure({ id: 'g', enabled: false })
  catalog.configure({ id: 'g', enabled: true })
  catalog.configure({ id: 'g', resume: true })
  await drain()
  expect(mutation).toHaveBeenCalledOnce()
  expect(catalog.manage()[0].conflicts).toBe(1)
})

it.each(['edit', 'create', 'single', 'delete'])('preserves pending %s on remote cancellation', async kind => {
  await edit(kind !== 'create', kind === 'delete')
  const before = exception()
  if (kind === 'edit') {
    remote.instances.mockRejectedValueOnce(Object.assign(Error('temporary'), { status: 503 }))
    await drain()
    noWrites()
  }
  await pull(kind === 'single' ? { ...instance, status: 'cancelled' } : { id: 'series', status: 'cancelled' })
  expect(exception()).toEqual({ ...before, blocked_reason: 'remote_series_cancelled' })
  handle.sqlite.close()
  boot()
  handle.sqlite.exec("UPDATE google_accounts SET is_primary=0; UPDATE google_accounts SET is_primary=1 WHERE id='b'")
  expect(catalog.manage()).toEqual([])
  handle.sqlite.exec("UPDATE google_accounts SET is_primary=0; UPDATE google_accounts SET is_primary=1 WHERE id='a'")
  catalog.configure({ id: 'g', allowEditing: false })
  catalog.configure({ id: 'g', allowEditing: true })
  catalog.configure({ id: 'g', resume: true })
  await drain()
  noWrites()
  expect(exception()).toEqual({ ...before, blocked_reason: 'remote_series_cancelled' })
})

it('applies clean individual and series cancellations normally', async () => {
  await pull(master, instance)
  await pull({ ...instance, status: 'cancelled' })
  expect(exception().status).toBe('cancelled')
  await pull({ id: 'series', status: 'cancelled' })
  expect(events.getOccurrences(range)).toEqual([])
  await drain()
  noWrites()
})

it('coalesces full hidden and shared discovery, defaults new rows off and preserves local selection', async () => {
  const list = mocks.calendarList.list
  list.mockResolvedValueOnce({ data: { items: Array.from({ length: 250 }, (_, i) => ({
    ...item, id: 'new-' + i, hidden: true, accessRole: 'reader'
  })), nextPageToken: 'more' } })
  await Promise.all([discovery.refresh(), discovery.refresh(true)])
  expect(list).toHaveBeenCalledTimes(2)
  expect(list.mock.calls[1][0]).toMatchObject({ showHidden: true, pageToken: 'more' })
  expect(catalog.manage().filter(c => c.isNew && !c.enabled && !c.visible && !c.allowEditing && c.googleHidden)).toHaveLength(250)
  expect(catalog.list().filter(c => c.provider === 'google')).toHaveLength(1)
  await discovery.refresh()
  expect(list).toHaveBeenCalledTimes(2)
  catalog.preferences({ id: 'g', visible: false })
  list.mockResolvedValueOnce({ data: { items: [{ ...item, summary: 'Changed', hidden: false }] } })
  await discovery.refresh(true)
  expect(cal()).toMatchObject({ name: 'Changed', visible: false, enabled: true, allowEditing: true })
  expect(remote.list).not.toHaveBeenCalled()
})

it.each(['partial', 'repeated', 'duplicate', 'invalid', 'replaced'])('discards %s metadata snapshots atomically', async failure => {
  const original = cal()
  const list = mocks.calendarList.list
  const page = { data: { items: [{ ...item, id: 'other' }], nextPageToken: 'token' } }
  list.mockResolvedValueOnce(page)
  if (failure === 'partial') list.mockRejectedValueOnce(Error('network'))
  if (failure === 'duplicate') list.mockResolvedValueOnce(page)
  if (failure === 'invalid') list.mockResolvedValueOnce({ data: { items: [{}] } })
  if (failure === 'repeated') list.mockResolvedValueOnce({ data: { items: [], nextPageToken: 'token' } })
  if (failure === 'replaced') list.mockImplementationOnce(async () => {
    account = 'b'
    return { data: { items: [] } }
  })
  await expect(discovery.refresh()).rejects.toThrow()
  expect(cal()).toEqual(original)
  expect(catalog.manage()).toHaveLength(1)
})

it('preserves assignments and provider color precedence while allowing local reset', async () => {
  await discovery.refresh()
  handle.sqlite.exec("INSERT INTO people(id,name,color,created_at) VALUES('p','Person','#333333','now')")
  await pull({ ...master, colorId: '3', extendedProperties: { private: { osl_people: 'p' } } })
  catalog.preferences({ id: 'g', color: '#111111' })
  expect(events.getOccurrences(range)[0]).toMatchObject({ calendarColor: '#442244', foreground: '#ffffff', personIds: ['p'] })
  await pull(master)
  expect(events.getOccurrences(range)[0].calendarColor).toBe('#111111')
  catalog.preferences({ id: 'g', color: null })
  expect(events.getOccurrences(range)[0].calendarColor).toBe('#224466')
})

it.each(['reader', 'freeBusyReader', 'missing', 'unknown'])('enforces %s downgrade and explicit resumption', async role => {
  await edit()
  mocks.calendarList.list.mockResolvedValueOnce({ data: { items: role === 'missing' ? [] : [{ ...item, accessRole: role }] } })
  await discovery.refresh()
  expect(catalog.manage()[0]).toMatchObject({ pending: 1, writesPaused: true, readOnly: true })
  expect(events.getOccurrences(range).length > 0).toBe(role === 'reader')
  expect(() => catalog.setDefault('g')).toThrow()
  await drain()
  noWrites()
  await discovery.refresh(true)
  await drain()
  noWrites()
  catalog.configure({ id: 'g', resume: true })
  await drain()
  expect(remote.patch).toHaveBeenCalledOnce()
})

it('ignores late pull, pauses pending changes and preserves cached rows on disable', async () => {
  await edit()
  const before = exception()
  remote.list.mockImplementationOnce(async () => {
    catalog.configure({ id: 'g', enabled: false })
    return { data: { items: [{ ...master, summary: 'stale' }], nextSyncToken: 'bad' } }
  })
  await sync.pullCalendar(cal())
  expect(cal().syncToken).toBe('next')
  expect(exception()).toEqual(before)
  expect(events.getEvent(String(before.id))).toBeNull()
  expect(events.getOccurrences(range)).toEqual([])
  catalog.configure({ id: 'g', enabled: true })
  await drain()
  noWrites()
  expect(exception()).toEqual(before)
})

it.each([false, true])('uses optional PIN for administration only, rejects companion administration (PIN=%s)', async pin => {
  const settings = createSettingsService(handle.db)
  const parent = createAuthService(settings)
  if (pin) { parent.setPin('1234'); parent.lock() }
  const services = { auth: parent, settings, events, calendars: catalog, googleAuth: auth,
    observance: { signal }, syncManager: { syncNow: vi.fn(), refreshCalendars: async () => {} } } as unknown as Services
  const table = buildChannelTable(services)
  const dash = { gate: 'pin' } as const
  const phone = { gate: 'none' } as const
  const resolve = vi.spyOn(catalog, 'resolve').mockImplementation(() => {})
  const choice = { id: '0194d162-1234-7def-8012-000000000010', revision: 1, choice: 'google' } as const
  expect(COMPANION_CHANNELS.has('google:resolve')).toBe(false)
  expect((await dispatch(services, table, 'google:resolve', choice, phone)).ok).toBe(false)
  expect((await dispatch(services, table, 'google:resolve', choice, dash)).ok).toBe(!pin)
  expect(resolve).toHaveBeenCalledTimes(pin ? 0 : 1)
  const pref = { id: 'g', visible: true }
  expect((await dispatch(services, table, 'calendars:preferences', pref, dash)).ok).toBe(true)
  expect((await dispatch(services, table, 'calendars:preferences', { id: 'g', color: '#123456' }, dash)).ok).toBe(true)
  expect((await dispatch(services, table, 'calendars:default', { id: 'g' }, dash)).ok).toBe(true)
  expect(settings.getAll().defaultCalendarId).toBe('g')
  await pull(master)
  const occurrence = events.getOccurrences(range)[0]
  const patch = { id: occurrence.eventId, scope: 'all', changes: { title: 'Permitted' } }
  expect((await dispatch(services, table, 'events:update', patch, dash)).ok).toBe(true)
  for (const [channel, request] of [
    ['google:connect', undefined], ['google:confirm', { id: 'x'.repeat(43), email: 'test', replace: true }],
    ['google:disconnect', { accountId: 'a' }], ['google:configure', { id: 'g', allowEditing: false }],
    ['google:configure', { id: 'g', enabled: false }]
  ] as const) {
    expect(COMPANION_CHANNELS.has(channel)).toBe(false)
    expect((await dispatch(services, table, channel, request, phone)).ok).toBe(false)
    expect((await dispatch(services, table, channel, request, dash)).ok).toBe(!pin)
  }
  if (pin) {
    expect(parent.verifyPin('1234')).toBe(true)
    expect((await dispatch(services, table, 'google:configure', { id: 'g', enabled: false }, dash)).ok).toBe(true)
  }
  expect((await dispatch(services, table, 'google:configure', { id: 'g', enabled: true, accessRole: 'owner' }, dash)).ok).toBe(false)
  expect(await dispatch(services, table, 'events:getOccurrences', range, phone)).toMatchObject({ ok: true, data: [] })
  expect((await dispatch(services, table, 'events:get', { id: occurrence.eventId }, phone)).ok).toBe(false)
  expect((await dispatch(services, table, 'events:update', patch, dash)).ok).toBe(false)
  expect((await dispatch(services, table, 'events:create', { calendarId: 'g', title: 'Stale', ...range, allDay: false, tz: 'UTC', personIds: [] }, dash)).ok).toBe(false)
  gate.abort()
  expect((await dispatch(services, table, 'google:resolve', choice, dash)).ok).toBe(false)
  expect((await dispatch(services, table, 'calendars:preferences', pref, dash)).ok).toBe(false)
})

it('upgrades schema 4 without merging calendar or event collisions and preserves ambiguous colors', async () => {
  handle.sqlite.close()
  const old = new Database(join(dir, 'v4.db'))
  const parts = readFileSync(new URL('../../src/main/db/migrations.ts', import.meta.url), 'utf8').split(String.fromCharCode(96))
  for (const i of [1, 3, 5, 7]) old.exec(parts[i])
  old.pragma('user_version=4')
  old.exec(`
    INSERT INTO google_accounts(id,email,is_primary) VALUES('a','a@example.invalid',1);
    INSERT INTO calendars(id,provider,name,google_account_id,google_calendar_id,color) VALUES
      ('g','google','Live','a','shared','#ff0000'),('dup1','google','X','a','dup','#222222'),('dup2','google','Y','a','dup','#111111');
    INSERT INTO events(id,calendar_id,provider_event_id,start_at,end_at,tz,dirty,created_at,updated_at)
      VALUES('e1','g','collision','a','b','UTC',1,'x','y'),('e2','g','collision','a','b','UTC',0,'x','y');
  `)
  old.close()
  handle = openDatabase(join(dir, 'v4.db'))
  const service = createCalendarService(handle.db)
  expect(handle.sqlite.pragma('user_version', { simple: true })).toBe(7)
  expect(service.manage().filter(c => c.quarantined)).toHaveLength(2)
  expect(service.manage().find(c => c.id === 'g')).toMatchObject({ conflicts: 1, pending: 1, enabled: true })
  await createDiscovery(handle.db, auth, sync, signal).refresh()
  expect(cal().colorOverride).toBe('#ff0000')
  expect(handle.sqlite.pragma('foreign_key_check')).toEqual([])
  expect(handle.sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
})

it('never replays an instance mutation after an ambiguous server failure', async () => {
  await edit(true)
  remote.patch.mockRejectedValueOnce(Object.assign(Error('lost acknowledgement'), { status: 503 }))
  await drain()
  await drain()
  expect(remote.patch).toHaveBeenCalledOnce()
  expect(exception()).toMatchObject({ dirty: 1, blocked_reason: 'remote_mutation_uncertain' })
})

it.each([404, 410])('preserves an unavailable occurrence after lookup status %s and restart', async status => {
  await edit(true, true)
  const before = exception()
  remote.instances.mockRejectedValueOnce(Object.assign(Error('unavailable'), { status }))
  await drain()
  handle.sqlite.close()
  boot()
  await drain()
  expect(exception()).toEqual({ ...before, blocked_reason: 'remote_instance_unresolved' })
  noWrites()
})

it('requires a valid deletion acknowledgement before clearing a pending operation', async () => {
  await edit(true, true)
  remote.delete.mockResolvedValueOnce({ status: 200, data: {} })
  await drain()
  await drain()
  expect(remote.delete).toHaveBeenCalledOnce()
  expect(exception()).toMatchObject({ dirty: 1, blocked_reason: 'remote_mutation_uncertain' })
})
