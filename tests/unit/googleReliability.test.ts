import { once } from 'node:events'
import { request } from 'node:http'
import { createWatches } from '../../src/main/sync/googleWatches'
import { moveEvent } from '../../src/main/sync/googleMove'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Database from 'better-sqlite3'
import { openDatabase, type DbHandle } from '../../src/main/db/client'
import { calendars, events, syncOutbox } from '../../src/main/db/schema'
import { createCalendarService } from '../../src/main/services/calendarService'
import { createEventService } from '../../src/main/services/eventService'
import { createGoogleSync } from '../../src/main/sync/googleSync'
import { createOutboxWorker } from '../../src/main/sync/outboxWorker'
import { createSyncManager } from '../../src/main/sync/scheduler'
import type { GoogleAuth } from '../../src/main/sync/googleAuth'
import type { IcsSync } from '../../src/main/sync/icsSync'

const api = vi.hoisted(() => ({ move: vi.fn(), watch: vi.fn(), list: vi.fn(), get: vi.fn(), insert: vi.fn(), patch: vi.fn(), delete: vi.fn() }))
vi.mock('@googleapis/calendar', () => ({ calendar: () => ({ events: api, calendarList: api }) }))
const auth = { getAuthedClient: vi.fn() } as unknown as GoogleAuth
let dir: string
let handle: DbHandle
let service: ReturnType<typeof createEventService>
let catalog: ReturnType<typeof createCalendarService>
let google: ReturnType<typeof createGoogleSync>
let worker: ReturnType<typeof createOutboxWorker>
let gate: AbortController
const paused = () => gate.signal.aborted
const calendar = () => handle.db.select().from(calendars).all().find(c => c.id === 'g')!
const job = () => handle.db.select().from(syncOutbox).get()!
const row = () => handle.db.select().from(events).get()!
const pull = () => google.pullCalendar(calendar())
const drain = () => worker.drain()
const fail = (status: number) => Object.assign(Error('sensitive transport detail'), { status })
const input = { calendarId: 'g', title: 'Dinner', start: '2027-02-01T12:00:00Z', end: '2027-02-01T13:00:00Z',
  tz: 'UTC', allDay: false, personIds: [] }
const original = { id: 'remote', summary: input.title, etag: 'v1', start: { dateTime: input.start, timeZone: input.tz },
  end: { dateTime: input.end, timeZone: input.tz } }
const incoming = { ...original, summary: 'Google', etag: 'v2' }
const change = () => service.update({ id: row().id, changes: { title: 'Local' }, scope: 'all' })
const remove = () => service.remove({ id: row().id, scope: 'all' })
const page = (items: unknown[] = [original], nextSyncToken = 'new') => ({ data: { items, nextSyncToken } })

function boot() {
  handle = openDatabase(join(dir, 'test.db'))
  service = createEventService(handle.db)
  catalog = createCalendarService(handle.db)
  google = createGoogleSync({ db: handle.db, auth, deviceTz: () => 'UTC', signal: () => gate.signal })
  worker = createOutboxWorker({ db: handle.db, sync: google, paused, onConflict: vi.fn() })
}
function restart() {
  handle.sqlite.close()
  boot()
}
beforeEach(() => {
  vi.resetAllMocks()
  dir = mkdtempSync(join(tmpdir(), 'sync-reliability-'))
  gate = new AbortController()
  boot()
  handle.sqlite.exec(`
    INSERT INTO google_accounts(id,email,is_primary) VALUES('a','owner@example.invalid',1),('b','other@example.invalid',0);
    INSERT INTO calendars(id,provider,name,google_account_id,google_calendar_id,access_role,allow_editing,sync_token)
      VALUES('g','google','Test','a','shared','writer',1,'cursor');
  `)
  api.list.mockResolvedValue(page())
  api.insert.mockImplementation(async ({ requestBody }) => ({ data: { ...requestBody, etag: 'new' } }))
  api.delete.mockResolvedValue({ status: 204 })
})
afterEach(() => {
  vi.useRealTimers()
  if (handle.sqlite.open) handle.sqlite.close()
  rmSync(dir, { recursive: true, force: true })
})

it('rolls back local changes when the queue write fails', () => {
  handle.sqlite.exec("CREATE TRIGGER reject BEFORE INSERT ON sync_outbox BEGIN SELECT RAISE(ABORT,'fixture'); END")
  expect(() => service.create(input)).toThrow()
  expect(row()).toBeUndefined()
  expect(job()).toBeUndefined()
})

it('coalesces offline edits and cancels an unsent create without a remote delete', async () => {
  service.create(input)
  const key = job().id
  change()
  restart()
  expect(job()).toMatchObject({ id: key, op: 'create', revision: 2, accountId: 'a', remoteCalendar: 'shared' })
  expect(JSON.parse(job().payload).title).toBe('Local')
  remove()
  await drain()
  expect(job().state).toBe('done')
  expect(api.insert).not.toHaveBeenCalled()
  expect(api.delete).not.toHaveBeenCalled()
})

it('records a conditional delete explicitly even following offline updates', async () => {
  await pull()
  change()
  const baseline = job().baseline
  remove()
  restart()
  expect(job()).toMatchObject({ op: 'delete', baseline, baseEtag: 'v1' })
  await drain()
  expect(api.delete.mock.calls[0][1].headers).toEqual({ 'If-Match': 'v1' })
  expect(api.patch).not.toHaveBeenCalled()
  expect(row().dirty).toBe(false)
})

it('reconciles a lost create acknowledgement across restart and pull without duplicating it', async () => {
  vi.useFakeTimers()
  service.create(input)
  api.insert.mockRejectedValueOnce(fail(503))
  await drain()
  const sent = api.insert.mock.calls[0][0].requestBody
  expect(sent.id).toMatch(/^[a-v0-9]{32}$/)
  expect(job()).toMatchObject({ state: 'uncertain', attempts: 1, remoteId: sent.id })
  restart()
  api.list.mockResolvedValueOnce(page([{ ...sent, etag: 'created' }]))
  await pull()
  expect(handle.db.select().from(events).all()).toHaveLength(1)
  api.get.mockResolvedValueOnce({ data: { ...sent, etag: 'created' } })
  vi.advanceTimersByTime(61000)
  await drain()
  expect(row()).toMatchObject({ dirty: false, providerEventId: sent.id })
  expect(api.insert).toHaveBeenCalledOnce()
})

it('reuses the same insert ID after a lost request and verified miss', async () => {
  vi.useFakeTimers()
  service.create(input)
  api.insert.mockRejectedValueOnce(fail(503))
  await drain()
  vi.advanceTimersByTime(61000)
  api.get.mockRejectedValueOnce(fail(404))
  await drain()
  expect(api.insert.mock.calls[0][0]).toEqual(api.insert.mock.calls[1][0])
  expect(row().dirty).toBe(false)
})

it.each([404, 410])('does not acknowledge an uncertain deletion on GET %s', async status => {
  vi.useFakeTimers()
  await pull()
  remove()
  api.delete.mockRejectedValueOnce(fail(503))
  await drain()
  api.get.mockRejectedValueOnce(fail(status))
  vi.advanceTimersByTime(61000)
  await drain()
  expect(api.delete).toHaveBeenCalledOnce()
  expect(job().state).toBe('blocked')
  expect(row().dirty).toBe(true)
})

it('acknowledges only the matching cancellation after a lost delete', async () => {
  vi.useFakeTimers()
  await pull()
  remove()
  api.delete.mockRejectedValueOnce(fail(503))
  await drain()
  api.get.mockResolvedValueOnce({ data: { id: original.id, status: 'cancelled' } })
  vi.advanceTimersByTime(61000)
  await drain()
  expect(api.delete).toHaveBeenCalledOnce()
  expect(row().dirty).toBe(false)
})

it('merges disjoint edits without writing unrelated properties', async () => {
  await pull()
  change()
  restart()
  const elsewhere = { ...original, location: 'Garden', etag: 'v2', attendees: [{ email: 'a@example.invalid' }] }
  api.patch.mockRejectedValueOnce(fail(412)).mockResolvedValueOnce({ data: { ...elsewhere, summary: 'Local', etag: 'v3' } })
  api.get.mockResolvedValueOnce({ data: elsewhere })
  await drain()
  await drain()
  expect(api.patch.mock.calls.map(call => call[1].headers['If-Match'])).toEqual(['v1','v2'])
  expect(api.patch.mock.calls[1][0].requestBody).toEqual({ summary: 'Local' })
  expect(row()).toMatchObject({ title: 'Local', location: 'Garden', dirty: false, etag: 'v3' })
})

async function conflict() {
  await pull()
  change()
  api.patch.mockRejectedValueOnce(fail(412))
  api.get.mockResolvedValue({ data: incoming })
  await drain()
  await drain()
  expect(job().reason).toBe('concurrent_change')
  restart()
  return catalog.manage()[0].review[0]
}
it.each(['local','google'] as const)('revalidates an explicit %s choice after restart', async choice => {
  const { id, revision } = await conflict()
  catalog.configure({ id: 'g', resume: true })
  await drain()
  expect(api.patch).toHaveBeenCalledOnce()
  catalog.resolve({ id, revision, choice })
  expect(() => catalog.resolve({ id, revision, choice })).toThrow()
  api.patch.mockResolvedValueOnce({ data: { ...incoming, summary: 'Local', etag: 'v3' } })
  await drain()
  expect(row()).toMatchObject({ title: choice === 'local' ? 'Local' : 'Google', dirty: false })
  expect(api.patch).toHaveBeenCalledTimes(choice === 'local' ? 2 : 1)
})
it('requires renewed review when Google changes after the owner decision', async () => {
  const { id, revision } = await conflict()
  catalog.resolve({ id, revision, choice: 'google' })
  api.get.mockResolvedValueOnce({ data: { ...incoming, etag: 'v3', summary: 'Again' } })
  await drain()
  expect(row().title).toBe('Local')
  expect(job().state).toBe('blocked')
  expect(catalog.manage()[0].review[0].google).toContain('Again')
})
it('blocks remote cancellations without discarding the local edit', async () => {
  await pull()
  change()
  api.list.mockResolvedValueOnce(page([{ id: original.id, status: 'cancelled' }]))
  await pull()
  await drain()
  expect(job().state).toBe('blocked')
  expect(row()).toMatchObject({ dirty: true, title: 'Local' })
  expect(api.patch).not.toHaveBeenCalled()
})

it.each(['missing token','partial','cycle','malformed','expired'])('retains the cache and token after %s', async failure => {
  await pull()
  const saved = row()
  if (failure === 'expired') api.list.mockRejectedValueOnce(fail(410))
  api.list.mockResolvedValueOnce({ data: { items: [incoming], nextPageToken: 'page' } })
  if (failure === 'cycle') api.list.mockResolvedValueOnce({ data: { items: [], nextPageToken: 'page' } })
  else if (failure === 'malformed') api.list.mockResolvedValueOnce(page([{ id: 'bad' }], 'invalid'))
  else if (failure === 'missing token') api.list.mockResolvedValueOnce({ data: { items: [] } })
  else api.list.mockRejectedValueOnce(fail(503))
  await expect(pull()).rejects.toThrow()
  expect(row()).toEqual(saved)
  expect(calendar().syncToken).toBe('new')
})

it('rolls back incoming events on failure to commit the cursor', async () => {
  handle.sqlite.exec("CREATE TRIGGER reject BEFORE UPDATE OF sync_token ON calendars BEGIN SELECT RAISE(ABORT,'fixture'); END")
  await expect(pull()).rejects.toThrow()
  expect(row()).toBeUndefined()
  expect(calendar().syncToken).toBe('cursor')
})

it('stages all replacement pages after invalidation and protects offline edits', async () => {
  await pull()
  change()
  api.list.mockRejectedValueOnce(fail(410))
    .mockResolvedValueOnce({ data: { items: [incoming], nextPageToken: 'two' } })
    .mockResolvedValueOnce(page([{ ...original, id: 'other' }], 'final'))
  await pull()
  expect(api.list.mock.calls.at(-1)![0].syncToken).toBeUndefined()
  expect(row().title).toBe('Local')
  expect(calendar().syncToken).toBe('final')
  expect(handle.db.select().from(events).all()).toHaveLength(2)
})

it('persists Retry-After without retaining the network error detail', async () => {
  vi.useFakeTimers()
  service.create(input)
  api.insert.mockRejectedValueOnce({ response: { status: 429, headers: { 'retry-after': '180' } }, message: 'secret' })
  await drain()
  restart()
  vi.advanceTimersByTime(170000)
  await drain()
  expect(job().lastError).toBe('Rate limited · retrying')
  expect(api.insert).toHaveBeenCalledOnce()
  vi.advanceTimersByTime(12000)
  await drain()
  expect(row().dirty).toBe(false)
})

it.each(['replace','disable','downgrade','hold'])('does not acknowledge interrupted writes on %s', async interruption => {
  await pull()
  change()
  api.patch.mockImplementationOnce(async () => {
    if (interruption === 'hold') gate.abort()
    if (interruption === 'disable') catalog.configure({ id: 'g', enabled: false })
    if (interruption === 'replace') handle.sqlite.exec("UPDATE google_accounts SET is_primary=0; UPDATE google_accounts SET is_primary=1 WHERE id='b'")
    if (interruption === 'downgrade') handle.sqlite.exec("UPDATE calendars SET access_role='reader' WHERE id='g'")
    return { data: { ...incoming, summary: 'Local' } }
  })
  await drain()
  restart()
  await drain()
  expect(row().dirty).toBe(true)
  expect(job().accountId).toBe('a')
  expect(api.patch).toHaveBeenCalledOnce()
})

function manager(broadcast = vi.fn()) {
  return createSyncManager({ db: handle.db, google, outbox: worker, auth, ics: {} as IcsSync, paused, broadcast })
}

it('bounds parallel calendars and coalesces repeated manual refreshes', async () => {
  for (const id of ['h','i']) handle.sqlite.prepare(`INSERT INTO calendars(id,provider,name,google_account_id,google_calendar_id,access_role)
    VALUES(?,'google','Other','a',?,'reader')`).run(id,id)
  let high = 0
  const live = new Set<string>()
  let overlap = false
  api.list.mockImplementation(async ({ calendarId }) => {
    if (live.has(calendarId)) overlap = true
    live.add(calendarId)
    high = Math.max(high, live.size)
    await new Promise(resolve => setImmediate(resolve))
    live.delete(calendarId)
    return page([])
  })
  const sync = manager()
  for (let i = 0; i < 10; i++) sync.syncNow()
  await vi.waitFor(() => expect(sync.getStatus().state).toBe('idle'))
  expect(api.list).toHaveBeenCalledTimes(6)
  expect(high).toBe(2)
  expect(overlap).toBe(false)
})

it('suppresses late broadcasts during a hold and resumes after exit', async () => {
  const send = vi.fn()
  const sync = manager(send)
  api.list.mockImplementationOnce(async () => { gate.abort(); send.mockClear(); return page() })
  sync.syncNow()
  await vi.waitFor(() => expect(sync.getStatus().state).toBe('idle'))
  expect(send).not.toHaveBeenCalled()
  expect(row()).toBeUndefined()
  gate = new AbortController()
  sync.syncNow()
  await vi.waitFor(() => expect(row()?.title).toBe('Dinner'))
})

it('preserves schema 5 blocked operations, ambiguous dirty records and old queue payloads offline', async () => {
  handle.sqlite.close()
  const file = join(dir, 'old.db')
  const old = new Database(file)
  const parts = readFileSync(new URL('../../src/main/db/migrations.ts', import.meta.url), 'utf8').split(String.fromCharCode(96))
  for (const i of [1,3,5,7,9]) old.transaction(() => old.exec(parts[i]))()
  old.pragma('user_version=5')
  old.exec(`
    INSERT INTO google_accounts(id,email,is_primary) VALUES('a','fixture@example.invalid',1);
    INSERT INTO calendars(id,provider,name,google_account_id,google_calendar_id,access_role,allow_editing)
      VALUES('g','google','Test','a','shared','writer',1);
    INSERT INTO events(id,calendar_id,dirty,blocked_reason,start_at,end_at,tz,created_at,updated_at) VALUES
      ('one','g',1,'remote_series_cancelled','x','y','UTC','x','x'),
      ('two','g',1,NULL,'x','y','UTC','x','x'),
      ('three','g',1,NULL,'x','y','UTC','x','x');
    INSERT INTO sync_outbox(id,entity_id,op,payload,created_at) VALUES('kept','three','update','legacy','x');
  `)
  old.close()
  handle = openDatabase(file)
  const items = handle.db.select().from(syncOutbox).all()
  expect(items).toHaveLength(3)
  expect(items.every(j => j.state === 'blocked')).toBe(true)
  expect(items.find(j => j.id === 'kept')).toMatchObject({ payload: 'legacy', op: 'update' })
  expect(items.find(j => j.entityId === 'one')?.reason).toBe('remote_series_cancelled')
  expect(items.find(j => j.entityId === 'two')?.op).toBe('unknown')
  expect(handle.sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
  expect(handle.sqlite.pragma('foreign_key_check')).toEqual([])
  expect(api.list).not.toHaveBeenCalled()
})

it('reconciles an offline update by reading the changed fields without submitting another patch', async () => {
  vi.useFakeTimers()
  await pull()
  change()
  api.patch.mockRejectedValueOnce(fail(503))
  await drain()
  restart()
  api.get.mockResolvedValueOnce({ data: { ...incoming, summary: 'Local', location: 'Gym' } })
  vi.advanceTimersByTime(61000)
  await drain()
  expect(api.patch).toHaveBeenCalledOnce()
  expect(row()).toMatchObject({ title: 'Local', location: 'Gym', dirty: false })
})

it('does not accept a matching title from another event after a lost response', async () => {
  vi.useFakeTimers()
  await pull()
  change()
  api.patch.mockRejectedValueOnce(fail(503))
  await drain()
  api.get.mockResolvedValueOnce({ data: { ...incoming, id: 'different', summary: 'Local' } })
  vi.advanceTimersByTime(61000)
  await drain()
  expect(api.patch).toHaveBeenCalledOnce()
  expect(row().dirty).toBe(true)
  expect(catalog.manage()[0].review).toHaveLength(0)
  expect(job().reason).toBe('remote_instance_identity_conflict')
})

it('pauses further writes after a permission refusal and requires confirmation', async () => {
  vi.useFakeTimers()
  service.create(input)
  api.insert.mockRejectedValueOnce(fail(403))
  await drain()
  expect(calendar().writesPaused).toBe(true)
  vi.advanceTimersByTime(61000)
  await drain()
  expect(api.insert).toHaveBeenCalledOnce()
  catalog.configure({ id: 'g', resume: true })
  await drain()
  expect(row().dirty).toBe(false)
})

it('keeps authorization errors distinct from permission refusals and network outages', async () => {
  service.create(input)
  api.insert.mockRejectedValueOnce(fail(401))
  await drain()
  expect(job().lastError).toBe('Sign-in required')
  expect(calendar().writesPaused).toBe(false)
  expect(row().dirty).toBe(true)
})

it('quarantines wrong-account operations even with identical Google calendar IDs', async () => {
  service.create(input)
  handle.sqlite.exec("UPDATE sync_outbox SET account_id='b'")
  await drain()
  expect(api.insert).not.toHaveBeenCalled()
  expect(job().state).toBe('blocked')
})

it('never resolves a changed calendar with a stale owner decision', async () => {
  const { id, revision } = await conflict()
  catalog.configure({ id: 'g', enabled: false })
  expect(() => catalog.resolve({ id, revision, choice: 'local' })).toThrow()
  expect(catalog.manage()[0].review).toHaveLength(0)
  expect(job().state).toBe('blocked')
})

it('retains a conditional delete conflict and can restore the Google version', async () => {
  await pull()
  remove()
  api.delete.mockRejectedValueOnce(fail(412))
  api.get.mockResolvedValue({ data: incoming })
  await drain()
  await drain()
  const { id, revision, deletion } = catalog.manage()[0].review[0]
  expect(deletion).toBe(true)
  catalog.resolve({ id, revision, choice: 'google' })
  await drain()
  expect(row()).toMatchObject({ deletedAt: null, title: 'Google', dirty: false })
  expect(api.delete).toHaveBeenCalledOnce()
})

it('does not shorten the Google series if creation of its replacement fails', async () => {
  const master = { ...original, organizer: { self: true }, recurrence: ['RRULE:FREQ=WEEKLY'] }
  api.list.mockResolvedValue(page([master]))
  api.get.mockImplementation(async ({ eventId }) => ({ data: eventId === master.id ? master :
    { ...api.insert.mock.calls[0][0].requestBody, organizer: { self: true }, etag: 'new' } }))
  await pull()
  service.update({ id: row().id, scope: 'following', occurrenceStart: '2027-02-08T12:00:00Z', changes: { title: 'Changed' } })
  restart()
  api.insert.mockRejectedValue(fail(400))
  api.patch.mockImplementation(async ({ requestBody }) => ({ data: { ...original, ...requestBody, etag: 'v2' } }))
  await drain()
  expect(api.patch).not.toHaveBeenCalled()
})

it('does not leave an untracked replacement after a split conflicts with Google', async () => {
  const master = { ...original, organizer: { self: true }, recurrence: ['RRULE:FREQ=WEEKLY'] }
  api.list.mockResolvedValue(page([master]))
  api.get.mockImplementation(async ({ eventId }) => ({ data: eventId === master.id ? master :
    { ...api.insert.mock.calls[0][0].requestBody, organizer: { self: true }, etag: 'new' } }))
  await pull()
  service.update({ id: row().id, scope: 'following', occurrenceStart: '2027-02-08T12:00:00Z', changes: { title: 'Changed' } })
  restart()
  api.patch.mockRejectedValue(fail(412))
  await drain()
  expect(api.patch).toHaveBeenCalledOnce()
  expect(job().state).toBe('blocked')
  expect(catalog.manage()[0].retryMessage).toContain('Both series')
  const completed = handle.db.select().from(syncOutbox).all().filter(j => j.op === 'create' && j.state === 'done')
  expect(completed).toHaveLength(0)
})

async function splitFixture() {
  let master = { ...original, organizer: { self: true }, recurrence: ['RRULE:FREQ=WEEKLY'] }
  let copy: typeof master | undefined
  api.list.mockImplementation(async () => page([master]))
  api.get.mockImplementation(async ({ eventId }) => {
    if (eventId !== master.id && !copy) throw fail(404)
    return { data: eventId === master.id ? master : copy }
  })
  api.insert.mockImplementation(async ({ requestBody }) => {
    copy = { ...requestBody, organizer: { self: true }, etag: 'copy' }
    throw fail(503)
  })
  api.patch.mockImplementation(async ({ requestBody }) => {
    master = { ...master, ...requestBody, etag: 'shorter' }
    throw fail(503)
  })
  await pull()
  service.update({ id: row().id, scope: 'following', occurrenceStart: '2027-02-08T12:00:00Z', changes: { title: 'Changed' } })
  await drain()
  return () => { master.etag = 'modified' }
}

it('recovers both lost split responses across restarts without replay or pruning', async () => {
  await splitFixture()
  expect(() => handle.sqlite.exec('DELETE FROM sync_outbox')).toThrow(/Incomplete/)
  expect(() => change()).toThrow()
  for (const stage of ['inserting', 'shortening']) {
    restart()
    expect(job().reason).toBe(stage)
    handle.sqlite.exec('UPDATE sync_outbox SET next_attempt_at=NULL')
    await drain()
  }
  expect(api.insert).toHaveBeenCalledOnce()
  expect(api.patch).toHaveBeenCalledOnce()
  expect(handle.db.select().from(syncOutbox).all().map(j => j.state)).toEqual(['done','done'])
})

it('holds a partial split after a remote edit and never compensates by deletion', async () => {
  const modify = await splitFixture()
  modify()
  handle.sqlite.exec('UPDATE sync_outbox SET next_attempt_at=NULL')
  await drain()
  expect(job().state).toBe('blocked')
  const split = catalog.manage()[0].splits[0]
  expect(() => catalog.resolve({ ...split, choice: 'local' })).toThrow()
  catalog.resolve({ ...split, choice: 'verify' })
  await drain()
  expect(job().state).toBe('blocked')
  expect(api.insert).toHaveBeenCalledOnce()
  expect(api.patch).not.toHaveBeenCalled()
  expect(api.delete).not.toHaveBeenCalled()
})

it.each(['enabled=0','allow_editing=0',"google_account_id='b'",'hold'])('isolates split recovery under %s', async change => {
  await splitFixture()
  if (change === 'hold') gate.abort()
  else handle.sqlite.exec('UPDATE calendars SET '+change)
  handle.sqlite.exec('UPDATE sync_outbox SET next_attempt_at=NULL')
  await drain()
  expect(api.patch).not.toHaveBeenCalled()
  expect(job().state).toBe('split')
})

it('rejects complex rules and preserves moved exceptions', async () => {
  api.list.mockResolvedValue(page([{ ...original, recurrence: ['RRULE:FREQ=WEEKLY;COUNT=6'] },
    { ...original, id: 'moved', recurringEventId: original.id, originalStartTime: { dateTime: '2027-02-08T12:00:00Z' } }]))
  await pull()
  expect(() => service.update({ id: row().id, scope: 'following', occurrenceStart: '2027-02-08T12:00:00Z', changes: { title: 'X' } })).toThrow()
  expect(handle.db.select().from(events).all().map(r => r.deletedAt)).toEqual([null,null])
})

it('validates dedicated webhook POSTs, handles early sync, restart and overlapping renewal', async () => {
  const wake = vi.fn()
  const watches = createWatches(handle.db, google, paused, wake, () => null, 'https://hooks.example.invalid')!
  const server = watches.listen(0, '127.0.0.1')
  await once(server,'listening')
  const port = (server.address() as { port: number }).port
  const post = (id: string, token: string, n = 1, resource = 'rid', path = '/webhooks/google-calendar',
    method = 'POST', host = 'hooks.example.invalid') => new Promise<number>((resolve, reject) => {
    const req = request({ hostname: '127.0.0.1', port, method, path, headers: {
      Host: host, 'X-Goog-Channel-ID': id, 'X-Goog-Channel-Token': token, 'X-Goog-Resource-ID': resource,
      'X-Goog-Message-Number': n, 'X-Goog-Resource-State': n === 1 ? 'sync' : 'exists'
    } }, res => { res.resume(); resolve(res.statusCode!) })
    req.on('error', reject)
    req.end()
  })
  try {
    api.watch.mockImplementation(async ({ requestBody: { id, token, expiration } }) => {
      expect(await post(id, token)).toBe(204)
      return { data: { id, resourceId: 'rid', expiration } }
    })
    const cal = calendar()
    await watches.maintain([cal])
    expect(api.watch).toHaveBeenCalledTimes(2)
    const { id, token } = api.watch.mock.calls[1][0].requestBody
    expect(watches.covered(cal)).toBe(true)
    expect(JSON.stringify(handle.sqlite.prepare('SELECT * FROM google_watches').all())).not.toContain(token)
    watches.ticket(cal)!()
    watches.ticket()!()
    expect(await post(id, 'bad')).toBe(403)
    expect(await post('unknown', token)).toBe(403)
    expect(await post(id, token, 2, 'wrong')).toBe(403)
    expect(await post(id, token, 2, 'rid', '/api/rpc')).toBe(404)
    expect(await post(id, token, 2, 'rid', undefined, 'GET')).toBe(404)
    expect(await post(id, token, 2, 'rid', undefined, 'POST', 'wrong.invalid')).toBe(404)
    wake.mockClear()
    expect(await post(id, token, 2)).toBe(204)
    expect(await post(id, token, 2)).toBe(204)
    expect(wake).toHaveBeenCalledOnce()
    watches.ticket(cal)!()
    gate.abort()
    expect(await post(id, token, 3)).toBe(204)
    await watches.maintain([cal])
    expect(wake).toHaveBeenCalledOnce()
    expect(api.watch).toHaveBeenCalledTimes(2)
    gate = new AbortController()
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61000)
    handle.sqlite.exec("UPDATE google_watches SET renew=0 WHERE target='g'")
    await watches.maintain([cal])
    expect(api.watch).toHaveBeenCalledTimes(3)
    expect(watches.ticket(cal)).toBeDefined()
    watches.ticket(cal)!()
    await watches.maintain([cal])
    expect(await post(id, token, 4)).toBe(403)
    const renewed = api.watch.mock.calls[2][0].requestBody
    handle.sqlite.exec("UPDATE calendars SET enabled=0 WHERE id='g'")
    expect(await post(renewed.id, renewed.token, 2)).toBe(403)
    handle.sqlite.exec("UPDATE calendars SET enabled=1 WHERE id='g'; UPDATE google_accounts SET is_primary=0")
    expect(await post(renewed.id, renewed.token, 2)).toBe(403)
    handle.sqlite.exec("UPDATE google_accounts SET is_primary=1 WHERE id='a'; UPDATE google_watches SET expires=1 WHERE target='g'")
    expect(await post(renewed.id, renewed.token, 2)).toBe(403)
    restart()
    const restored = createWatches(handle.db, google, paused, wake, () => null, 'https://hooks.example.invalid')!
    expect(restored.ticket(cal)).toBeUndefined()
    expect(handle.sqlite.prepare('SELECT count(*) FROM google_watches').pluck().get()).toBe(2)
  } finally { watches.close(); vi.restoreAllMocks() }
})

it('moves only organizer-owned events with a conditional native move', async () => {
  await pull()
  handle.sqlite.exec("INSERT INTO calendars(id,provider,name,google_account_id,google_calendar_id,access_role,allow_editing) VALUES('dest','google','Other','a','other','owner',1)")
  const args = { id: row().id, destination: 'dest', confirmed: true as const }
  api.get.mockResolvedValueOnce({data: original})
  await expect(moveEvent(handle.db, google, paused, args)).rejects.toThrow()
  expect(api.move).not.toHaveBeenCalled()
  const item = { ...original, status: 'confirmed', organizer: { self: true }, eventType: 'default' }
  const moved = { ...item, organizer: { self: true, email: 'other' }, etag: 'new' }
  api.get.mockResolvedValueOnce({ data: item }).mockRejectedValueOnce(fail(404)).mockResolvedValueOnce({data: moved})
  api.move.mockResolvedValue({ data: moved })
  await moveEvent(handle.db, google, paused, args)
  expect(row()).toMatchObject({ id: args.id, calendarId: 'dest', etag: 'new', dirty: false })
  expect(api.move.mock.calls[0][1].headers['If-Match']).toBe('v1')
  expect(api.delete).not.toHaveBeenCalled()
  expect(api.insert).not.toHaveBeenCalled()
})

it('upgrades schema 6 without guessing a split relationship or replaying an ambiguous leg', () => {
  handle.sqlite.close()
  const file = join(dir, 'schema6.db')
  const old = new Database(file)
  const parts = readFileSync(new URL('../../src/main/db/migrations.ts', import.meta.url), 'utf8').split(String.fromCharCode(96))
  for (const i of [1,3,5,7,9,11]) old.transaction(() => old.exec(parts[i]))()
  old.pragma('user_version=6')
  old.exec(`INSERT INTO sync_outbox(id,entity_id,op,payload,state,created_at)
    VALUES('split','x','create','{"rrule":"FREQ=DAILY"}','pending','x'),('normal','y','create','{}','pending','x')`)
  old.close()
  handle = openDatabase(file)
  const jobs = handle.db.select().from(syncOutbox).all()
  expect(jobs.find(j => j.id === 'split')).toMatchObject({state:'blocked',reason:'legacy_series_review',coordination:null})
  expect(jobs.find(j => j.id === 'normal')?.state).toBe('pending')
  expect(handle.sqlite.pragma('integrity_check', {simple:true})).toBe('ok')
  expect(handle.sqlite.pragma('foreign_key_check')).toEqual([])
})

it('keeps all-day split dates in Jerusalem across the spring clock change', async () => {
  handle.sqlite.exec("UPDATE calendars SET google_zone='Asia/Jerusalem'")
  api.list.mockResolvedValue(page([{ ...original, start: { date: '2027-03-21' }, end: { date: '2027-03-22' },
    recurrence: ['RRULE:FREQ=WEEKLY'] }]))
  await pull()
  service.update({ id: row().id, scope: 'following', occurrenceStart: '2027-03-27T21:00:00Z', changes: { title: 'Changed' } })
  const [first, second] = handle.db.select().from(events).all()
  expect(first.rrule).toBe('FREQ=WEEKLY;UNTIL=20270327')
  expect(Date.parse(second.startAt)).toBe(Date.parse('2027-03-27T21:00:00Z'))
  expect(Date.parse(second.endAt)).toBe(Date.parse('2027-03-28T21:00:00Z'))
})

it('patches event color independently of assignments, attendees and conference data', async () => {
  handle.sqlite.exec(`INSERT INTO settings(key,value) VALUES('google.eventPalette','{"2":{"foreground":"#ffffff","background":"#000000"}}')`)
  await pull()
  expect(() => service.update({ id: row().id, scope: 'all', changes: { googleColorId: '99' } })).toThrow()
  service.update({ id: row().id, scope: 'all', changes: { googleColorId: '2' } })
  restart()
  api.patch.mockResolvedValue({ data: { ...original, colorId: '2', etag: 'v2' } })
  await drain()
  expect(api.patch.mock.calls[0][0]).toMatchObject({ sendUpdates: 'none' })
  expect(api.patch.mock.calls[0][0].requestBody).toEqual({ colorId: '2' })
  expect(row()).toMatchObject({ googleColorId: '2', dirty: false })
})

it('coalesces live wakeups, pulls a notified calendar and falls back after loss of coverage', async () => {
  vi.useFakeTimers()
  const acknowledge = vi.fn()
  const watches = { ticket: vi.fn((): (() => void) | undefined => undefined), covered: vi.fn(() => true),
    healthy: () => true, maintain: vi.fn() }
  const sync = createSyncManager({ db: handle.db, google, outbox: worker, auth, ics: {} as IcsSync,
    paused, broadcast: vi.fn(), watches: watches as unknown as NonNullable<Parameters<typeof createSyncManager>[0]['watches']> })
  sync.start()
  await vi.advanceTimersByTimeAsync(60000)
  expect(api.list).toHaveBeenCalledOnce()
  watches.ticket.mockReturnValueOnce(undefined).mockReturnValueOnce(acknowledge)
  for (let i = 0; i < 20; i++) sync.wake()
  await vi.advanceTimersByTimeAsync(500)
  expect(api.list).toHaveBeenCalledTimes(2)
  expect(acknowledge).toHaveBeenCalledOnce()
  watches.covered.mockReturnValue(false)
  await vi.advanceTimersByTimeAsync(60000)
  expect(api.list).toHaveBeenCalledTimes(3)
  sync.stop()
})
