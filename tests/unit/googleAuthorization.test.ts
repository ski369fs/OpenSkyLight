import { spawnSync } from 'node:child_process'
import { enqueue, snapshot } from '../../src/main/sync/pending'
import { events as eventRows } from '../../src/main/db/schema'
import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer, request, type Server } from 'node:http'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Database from 'better-sqlite3'
import { LoginTicket, OAuth2Client } from 'google-auth-library'
import { shell } from 'electron'
import { openDatabase, type DbHandle } from '../../src/main/db/client'
import { createSettingsService } from '../../src/main/services/settingsService'
import { createCalendarService } from '../../src/main/services/calendarService'
import { createEventService } from '../../src/main/services/eventService'
import { createGoogleAuth, type GoogleAuth } from '../../src/main/sync/googleAuth'
import { googleOrigin, scopes } from '../../src/main/sync/googleFlow'
import { googleVault } from '../../src/main/sync/googleSecrets'
import { COMPANION_CHANNELS } from '../../src/shared/ipc/companionChannels'
import { createGoogleSync } from '../../src/main/sync/googleSync'
import { createOutboxWorker } from '../../src/main/sync/outboxWorker'
import { createSyncManager } from '../../src/main/sync/scheduler'
import { createIcsSync } from '../../src/main/sync/icsSync'
import { createAuthService } from '../../src/main/services/authService'
import { createObservanceController, nextInterval } from '../../src/main/services/shabbat/controller'
import { createShabbatService } from '../../src/main/services/shabbat/schedule'
import { shabbatDefaults } from '../../src/shared/shabbat'
import { calendar } from '../fixtures/shabbat/data'
import { DateTime } from 'luxon'

vi.mock('electron', () => ({ shell: { openExternal: vi.fn() }, safeStorage: { isEncryptionAvailable: () => false } }))

const origin = 'https://calendar.example'
const credentials = { clientId: 'synthetic-client', clientSecret: 'synthetic-secret' }
let dir: string
let db: DbHandle
let auth: GoogleAuth
let server: Server
let controller: AbortController
let port: number
let identity: { sub: string; email: string; nonce: string }
let challenge: string

function boot(filename = 'synthetic.db') {
  db = openDatabase(join(dir, filename))
  auth = createGoogleAuth(db.db, createSettingsService(db.db), () => controller.signal)
}

beforeEach(async () => {
  controller = new AbortController()
  dir = mkdtempSync(join(tmpdir(), 'osl-oauth-'))
  const key = join(dir, 'key')
  writeFileSync(key, randomBytes(32), { mode: 0o600 })
  vi.stubEnv('OSL_GOOGLE_KEY_FILE', key)
  vi.stubEnv('OSL_GOOGLE_ORIGIN', origin)
  identity = { sub: 'owner-id', email: 'owner@example.com', nonce: '' }
  vi.spyOn(OAuth2Client.prototype, 'getToken').mockImplementation(async options => {
    if (typeof options !== 'object' || !options.codeVerifier ||
      createHash('sha256').update(options.codeVerifier).digest('base64url') !== challenge) throw Error('PKCE mismatch')
    const refresh = identity.sub === 'other' ? 'fixture-other' : 'fixture-refresh'
    return { tokens: { scope: scopes.join(' '), refresh_token: refresh, id_token: 'fixture-id' }, res: null }
  })
  vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockImplementation(async () =>
    new LoginTicket('synthetic', { ...identity, email_verified: true, aud: credentials.clientId,
      iss: 'https://accounts.google.com', iat: 1, exp: 2 }))
  boot()
  server = createServer((req, res) => { void auth.handleWeb(req, res).catch(() => res.destroy()) })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  port = (server.address() as { port: number }).port
})

afterEach(() => {
  auth.cancel()
  server.close()
  if (db.sqlite.open) db.sqlite.close()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  rmSync(dir, { recursive: true, force: true })
})

// The only HTTP destination in this suite is a disposable local listener.
function send(path: string, body = '', cookie = '', host = 'calendar.example', from: string | null = origin) {
  return new Promise<{ status: number; location: string; cookie: string; type?: string; policy?: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: body ? 'POST' : 'GET',
      headers: { host, ...(from === null ? {} : { origin: from }), cookie,
        'content-type': 'application/x-www-form-urlencoded', 'content-length': body.length }
    }, res => {
      res.resume()
      resolve({ status: res.statusCode!, location: res.headers.location ?? '',
        type: res.headers['content-type'], policy: String(res.headers['referrer-policy']),
        cookie: res.headers['set-cookie']?.[0].split(';')[0] ?? '' })
    })
    req.on('error', reject)
    req.end(body)
  })
}

function callback(url: URL) {
  const params = url.searchParams
  expect(url.origin).toBe('https://accounts.google.com')
  expect(params.get('code_challenge_method')).toBe('S256')
  expect(params.get('access_type')).toBe('offline')
  expect(params.get('scope')?.split(' ')).toEqual(scopes)
  challenge = params.get('code_challenge')!
  identity.nonce = params.get('nonce')!
  return '?code=fixture&state=' + params.get('state')
}

async function start() {
  const { link, id } = await auth.connect(credentials)
  const url = new URL(link!)
  const body = 'ticket=' + url.hash.slice(1)
  const result = await send(url.pathname, body)
  expect(result.status).toBe(303)
  const target = new URL(result.location)
  expect(target.searchParams.get('redirect_uri')).toBe(origin + '/oauth/google/callback')
  return { id, body, cookie: result.cookie, path: '/oauth/google/callback' + callback(target) }
}

async function signIn(replace = false) {
  const { id, cookie, path } = await start()
  expect((await send(path, '', cookie)).status).toBe(200)
  expect(auth.review(id)).toMatchObject({ email: identity.email, replacing: replace })
  auth.confirm(id, identity.email, replace)
  return auth.status().accounts[0].id
}

it('rejects missing, opaque and foreign origins without logging inputs or binding the invitation', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const url = new URL((await auth.connect(credentials)).link!)
  const body = 'ticket=' + url.hash.slice(1)
  for (const from of [null, 'null', 'https://other.example']) {
    expect(await send(url.pathname, body, '', url.host, from)).toMatchObject({
      status: 403, type: 'text/plain; charset=utf-8', policy: 'no-referrer', cookie: '', location: ''
    })
  }
  expect(warn.mock.calls).toEqual(['origin_missing', 'origin_null', 'origin_mismatch']
    .map(reason => ['[google-oauth] rejected reason=' + reason]))
  expect(await send(url.pathname, body)).toMatchObject({ status: 303, policy: 'no-referrer' })
})

it('binds one-use web authorization to the correct host, browser, state and owner decision', async () => {
  const { id, cookie, path, body } = await start()
  expect((await send('/oauth/google/start', body)).status).toBe(403)
  expect((await send(path, '', cookie, 'other.example')).status).toBe(403)
  expect((await send(path)).status).toBe(403)
  expect((await send(path + 'x', '', cookie)).status).toBe(403)
  expect((await send(path + '&state=x', '', cookie)).status).toBe(403)
  expect(OAuth2Client.prototype.getToken).not.toHaveBeenCalled()
  expect(await send(path, '', cookie)).toMatchObject({ status: 200, type: 'text/plain; charset=utf-8', policy: 'no-referrer' })
  expect((await send(path, '', cookie)).status).toBe(403)
  expect(auth.status().accounts).toEqual([])
  expect(() => auth.confirm(id, 'different@example.com', false)).toThrow()
  auth.confirm(id, identity.email, false)
  expect(() => auth.confirm(id, identity.email, false)).toThrow()
  expect([...COMPANION_CHANNELS].some(channel => channel.startsWith('google:'))).toBe(false)
})

it('retains the original binding on failed verification or unexpected account replacement', async () => {
  const original = await signIn()
  const first = await start()
  identity.nonce = 'wrong'
  expect((await send(first.path, '', first.cookie)).status).toBe(403)
  expect(auth.status().accounts[0].id).toBe(original)
  identity.email = 'renamed@example.com'
  expect(await signIn()).toBe(original)
  identity.sub = 'another-id'
  const next = await start()
  await send(next.path, '', next.cookie)
  expect(() => auth.confirm(next.id, identity.email, false)).toThrow()
  expect(auth.status().accounts[0].id).toBe(original)
  auth.confirm(next.id, identity.email, true)
  expect(auth.status().accounts[0].id).not.toBe(original)
  expect(() => auth.getAuthedClient(original)).toThrow()
})

it('keeps the encrypted refresh token across restart, rotation and key loss', async () => {
  const id = await signIn()
  auth.getAuthedClient(id).emit('tokens', { refresh_token: 'rotated' })
  const read = () => db.sqlite.prepare('SELECT refresh_token_enc FROM google_accounts').pluck().get() as Buffer
  const enc = read()
  expect(enc.includes('rotated')).toBe(false)
  expect(JSON.stringify(createSettingsService(db.db).getAll())).not.toContain('synthetic-secret')
  db.sqlite.close()
  boot()
  expect(auth.getAuthedClient(id).credentials.refresh_token).toBe('rotated')
  writeFileSync(join(dir, 'key'), randomBytes(32))
  expect(auth.status().configured).toBe(false)
  expect(() => auth.getAuthedClient(id)).toThrow()
  expect(read()).toEqual(enc)
})

it('rejects expired and cancelled transactions and freezes authorization across a safety hold', async () => {
  const { id, path, cookie } = await start()
  controller.abort()
  expect((await send(path, '', cookie)).status).toBe(403)
  await expect(auth.connect(credentials)).rejects.toThrow(/paused/)
  controller = new AbortController()
  expect(() => auth.review(id)).toThrow()
  expect((await send(path, '', cookie)).status).toBe(403)
  const next = await start()
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301000)
  expect((await send(next.path, '', next.cookie)).status).toBe(403)
  expect(OAuth2Client.prototype.getToken).not.toHaveBeenCalled()
})

it('preserves desktop loopback with one-time PKCE and state', async () => {
  vi.stubEnv('OSL_GOOGLE_ORIGIN', undefined)
  const desktop = createGoogleAuth(db.db, createSettingsService(db.db))
  const { id, link } = await desktop.connect(credentials)
  expect(link).toBeNull()
  const url = new URL(vi.mocked(shell.openExternal).mock.calls.at(-1)![0])
  const redirect = new URL(url.searchParams.get('redirect_uri')!)
  expect(redirect.hostname).toBe('127.0.0.1')
  const query = callback(url)
  expect((await fetch(redirect.origin + query + 'x')).status).toBe(403)
  expect((await fetch(redirect.origin + query)).status).toBe(200)
  desktop.confirm(id, identity.email, false)
  desktop.cancel()
})

it('requires a strong independent key and authenticated purpose-bound envelopes', () => {
  expect(() => googleVault('', true).check()).toThrow()
  expect(() => googleVault(join(dir, 'missing'), true).check()).toThrow()
  const vault = googleVault()
  const enc = vault.seal('fixture', 'a')
  expect(() => vault.open(enc, 'b')).toThrow()
  enc[enc.length - 1] ^= 1
  expect(() => vault.open(enc, 'a')).toThrow()
  expect(() => vault.open(Buffer.from('plain:fixture'), 'a')).toThrow()
  for (const bad of ['http://calendar.example', 'https://calendar.example/path', 'https://user@calendar.example']) {
    expect(() => googleOrigin(bad)).toThrow()
  }
})

it('blocks automatic refresh after revocation until a new verified sign-in', async () => {
  const id = await signIn()
  const client = auth.getAuthedClient(id)
  const transport = vi.fn(async () => Response.json({ error: 'invalid_grant' }, { status: 400 }))
  client.transporter.defaults.fetchImplementation = transport
  await expect(client.getAccessToken()).rejects.toThrow()
  expect(transport).toHaveBeenCalledOnce()
  expect(auth.status().accounts[0].error).toMatch(/expired/)
  expect(() => auth.getAuthedClient(id)).toThrow(/expired/)
  expect(await signIn()).toBe(id)
  expect(auth.status().accounts[0].error).toBeNull()
})

it('invalidates previous auth clients on restriction entry even after exit', async () => {
  const id = await signIn()
  const client = auth.getAuthedClient(id)
  const transport = vi.fn(async () => Response.json({ access_token: 'mock' }))
  client.transporter.defaults.fetchImplementation = transport
  controller.abort()
  expect(() => auth.disconnect(id)).toThrow(/paused/)
  controller = new AbortController()
  await expect(client.getAccessToken()).rejects.toThrow()
  expect(transport).not.toHaveBeenCalled()
  expect(auth.getAuthedClient(id).credentials.refresh_token).toBe('fixture-refresh')
})

it('rejects a partial grant before saving client or account credentials', async () => {
  const { path, cookie } = await start()
  vi.mocked(OAuth2Client.prototype.getToken).mockImplementationOnce(async () => ({
    tokens: { scope: 'openid email', refresh_token: 'fixture', id_token: 'fixture' }, res: null
  }))
  expect((await send(path, '', cookie)).status).toBe(403)
  expect(auth.status()).toMatchObject({ configured: false, accounts: [] })
})

function legacyDatabase() {
  db.sqlite.close()
  const path = join(dir, 'synthetic.db')
  rmSync(path)
  const old = new Database(path)
  const parts = readFileSync(new URL('../../src/main/db/migrations.ts', import.meta.url), 'utf8').split(String.fromCharCode(96))
  // Match runMigrations: commit each historical schema once, not each DDL statement.
  for (const i of [1,3,5]) old.transaction(() => old.exec(parts[i]))()
  old.pragma('user_version = 3')
  return old
}

it('rehearses a cold upgrade and restore without changing or printing the original profile', () => {
  const old = legacyDatabase()
  old.exec(`
    INSERT INTO settings VALUES('companion.tokens.v1','private-pairing-fixture');
    INSERT INTO people(id,name,color,created_at) VALUES('p','private-person-fixture','#abcdef','x');
    INSERT INTO calendars(id,name) VALUES('c','Home');
    INSERT INTO events(id,calendar_id,title,start_at,end_at,tz,created_at,updated_at)
      VALUES('e','c','private-event-fixture','x','y','UTC','x','x');
    INSERT INTO event_people VALUES('e','p');
    INSERT INTO chores(id,title,created_at) VALUES('task','Household','x');
    INSERT INTO recipes(id,title,created_at) VALUES('recipe','Dinner','x');
    INSERT INTO meal_slots(id,date,slot,recipe_id) VALUES('meal','2026-12-31','dinner','recipe');
    INSERT INTO sync_outbox(id,entity_id,op,payload,created_at) VALUES('job','e','update','{}','x');
  `)
  old.close()
  const path = join(dir, 'openskylight.db')
  copyFileSync(join(dir, 'synthetic.db'), path)
  const before = createHash('sha256').update(readFileSync(path)).digest('hex')
  for (const mode of ['check', 'migrate', 'restore']) {
    const result = spawnSync(process.execPath, ['--experimental-strip-types', 'docker/kitchen-rehearsal.mjs', mode, dir],
      { encoding: 'utf8', env: { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir } })
    expect(result.status).toBe(0)
    expect(result.stdout).toContain('PASS ' + mode)
    expect(result.stdout + result.stderr).not.toContain('private-')
    expect(createHash('sha256').update(readFileSync(path)).digest('hex')).toBe(before)
  }
})

it('migrates schema 3, preserving a legacy binding, selection and dirty pending edits across disconnect', async () => {
  const old = legacyDatabase()
  old.exec("INSERT INTO google_accounts(id,email) VALUES('owner','owner@example.com');" +
    "INSERT INTO calendars(id,provider,google_account_id,name,google_calendar_id) VALUES('cal','google','owner','Family','fixture');" +
    "INSERT INTO events(id,calendar_id,title,start_at,end_at,tz,dirty,created_at,updated_at) VALUES('e','cal','Test','2026-01-01','2026-01-02','UTC',1,'x','x')")
  old.close()
  boot()
  expect(await signIn()).toBe('owner')
  expect(createEventService(db.db).getEvent('e')).toBeNull()
  db.sqlite.exec("UPDATE calendars SET access_role='writer' WHERE id='cal'")
  expect(createEventService(db.db).getEvent('e')?.title).toBe('Test')
  auth.disconnect('owner')
  expect(createEventService(db.db).getEvent('e')).toBeNull()
  expect(createCalendarService(db.db).list()).toEqual([])
  expect(await signIn()).toBe('owner')
  expect(createCalendarService(db.db).list()[0].visible).toBe(true)
  expect(db.sqlite.prepare('SELECT dirty FROM events').pluck().get()).toBe(1)
  expect(db.sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
  expect(db.sqlite.pragma('foreign_key_check')).toEqual([])
})

const deviceTz = () => 'Asia/Jerusalem'
const pending = () => db.sqlite.prepare('SELECT id FROM events WHERE dirty=1 ORDER BY id').pluck().all()
function bind(id: string, account: string) {
  db.sqlite.prepare("INSERT INTO calendars(id,provider,google_account_id,google_calendar_id,name,sync_token,access_role,allow_editing) VALUES(?,'google',?,'shared','FamilyHub Test','cursor','writer',1)").run(id, account)
}
function queue(id: string, operation: string, cal = 'a') {
  const stamp = '2026-12-25T08:00:00Z'
  db.sqlite.prepare(`INSERT INTO events(id,calendar_id,title,provider_event_id,etag,start_at,end_at,tz,dirty,created_at,updated_at,deleted_at)
    VALUES(?,?,?,?,?,?,'2026-12-25T09:00:00Z','UTC',1,?,?,?)`)
    .run(id, cal, id, operation === 'POST' ? null : id, 'etag', stamp, stamp, stamp, operation === 'DELETE' ? stamp : null)
  const row = db.db.select().from(eventRows).all().find(r => r.id === id)!
  enqueue(db.db, id, operation === 'POST' ? 'create' : operation === 'DELETE' ? 'delete' : 'update',
    operation === 'POST' ? null : { ...snapshot(db.db, row), title: 'Previous' })
}

// Keep OAuth refresh, transport guards, calendar client and worker real. Replace only the network.
function pipeline(signal: () => AbortSignal, delay?: string) {
  const calls: string[] = []
  const used: string[] = []
  function latch() {
    let resolve!: () => void
    const promise = new Promise<void>(done => { resolve = done })
    return { promise, resolve }
  }
  const blocked = latch()
  const release = latch()
  const clientFor = auth.getAuthedClient
  const clients = { ...auth, getAuthedClient(account: string) {
    const client = clientFor(account)
    client.transporter.defaults.fetchImplementation = async (url, init) => {
      const refresh = String(url).startsWith('https://oauth2.googleapis.com/')
      const action = refresh ? 'refresh' : init?.method ?? 'GET'
      calls.push(account + ':' + action)
      if (action === delay) {
        blocked.resolve()
        await release.promise
      }
      if (refresh) {
        const other = client.credentials.refresh_token === 'fixture-other'
        return Response.json({ access_token: other ? 'synthetic-b' : 'synthetic-a', expires_in: 3600 })
      }
      const bearer = new Headers(init?.headers).get('authorization')
      used.push(bearer === 'Bearer synthetic-b' ? 'B' : bearer === 'Bearer synthetic-a' ? 'A' : 'unexpected')
      if (action === 'GET') return Response.json({ items: [], nextSyncToken: 'next' })
      expect(new URL(String(url)).searchParams.get('sendUpdates')).toBe('none')
      if (action === 'DELETE') return new Response(null, { status: 204 })
      const body = JSON.parse(String(init?.body))
      return Response.json({ start: { dateTime: '2026-12-25T08:00:00Z' }, end: { dateTime: '2026-12-25T09:00:00Z' },
        ...body, id: action === 'PATCH' ? new URL(String(url)).pathname.split('/').at(-1) : body.id, etag: 'updated' })
    }
    return client
  } }
  const paused = () => signal().aborted
  const google = createGoogleSync({ db: db.db, auth: clients, deviceTz, signal })
  const outbox = createOutboxWorker({ db: db.db, sync: google, paused, onConflict: vi.fn() })
  const ics = createIcsSync({ db: db.db, deviceTz, signal })
  ics.pullFeed = vi.fn(async () => false)
  const sync = createSyncManager({ db: db.db, auth: clients, google, outbox, ics, paused, broadcast: vi.fn() })
  async function tick() {
    sync.syncNow()
    await vi.waitFor(() => expect(sync.getStatus().state).not.toBe('syncing'))
  }
  return { calls, used, google, sync, tick, blocked, release }
}

it('rejects denied consent and callbacks from a previous process without disturbing the account', async () => {
  const a = await signIn()
  const first = await start()
  expect((await send(first.path.replace('code=fixture', 'error=access_denied'), '', first.cookie)).status).toBe(403)
  expect(() => auth.review(first.id)).toThrow()
  const second = await start()
  auth.cancel()
  db.sqlite.close()
  boot()
  expect((await send(second.path, '', second.cookie)).status).toBe(403)
  expect(auth.status().accounts[0].id).toBe(a)
  expect(OAuth2Client.prototype.getToken).toHaveBeenCalledOnce()
})

it('isolates pending edits on identical shared calendars across cancellation, replacement and reconnect', async () => {
  const a = await signIn()
  bind('a', a)
  queue('a-edit', 'PATCH')
  const stale = auth.getAuthedClient(a)
  identity.sub = 'other'
  identity.email = 'other@example.com'
  const cancelled = await start()
  await send(cancelled.path, '', cancelled.cookie)
  auth.cancel()
  expect(auth.status().accounts[0].id).toBe(a)
  const b = await signIn(true)
  bind('b', b)
  queue('b-add', 'POST', 'b')
  stale.emit('tokens', { refresh_token: 'late' })
  expect(auth.getAuthedClient(b).credentials.refresh_token).toBe('fixture-other')
  db.sqlite.close()
  boot()
  const p = pipeline(() => controller.signal)
  await p.tick()
  expect(p.calls).toEqual([b + ':refresh', b + ':POST', b + ':refresh', b + ':GET'])
  expect(pending()).toEqual(['a-edit'])
  queue('b-delete', 'DELETE', 'b')
  identity.sub = 'owner-id'
  identity.email = 'owner@example.com'
  expect(await signIn(true)).toBe(a)
  p.calls.length = 0
  await p.tick()
  expect(p.calls).toEqual([a + ':refresh', a + ':PATCH', a + ':refresh', a + ':GET'])
  expect(pending()).toEqual(['b-delete'])
  expect(p.used).toEqual(['B', 'B', 'A', 'A'])
})

it('rejects a late write response from an account replaced during upload', async () => {
  const a = await signIn()
  bind('a', a)
  queue('a-edit', 'PATCH')
  const p = pipeline(() => controller.signal, 'PATCH')
  p.sync.syncNow()
  await p.blocked.promise
  identity.sub = 'other'
  identity.email = 'other@example.com'
  await signIn(true)
  p.release.resolve()
  await vi.waitFor(() => expect(p.sync.getStatus().state).not.toBe('syncing'))
  expect(p.calls).toEqual([a + ':refresh', a + ':PATCH'])
  expect(pending()).toEqual(['a-edit'])
})

async function restrictedFixture() {
  let wall = Date.parse('2026-12-25T10:00:00+02:00')
  let elapsed = 0
  const settings = createSettingsService(db.db)
  settings.set({ shabbat: { ...shabbatDefaults, automaticRequested: true } })
  const schedule = createShabbatService(db.db, settings, async () => Response.json(calendar), () => DateTime.now())
  await schedule.run({ action: 'validate', year: 2026, provider: 'hebcal' })
  function wire() {
    const prefs = createSettingsService(db.db)
    const c = createObservanceController({
      settings: prefs, auth: createAuthService(prefs), clock: () => wall, monotonic: () => elapsed,
      publish: vi.fn(), find: (p, t, dismissed) => nextInterval(db.db, p, t, dismissed)
    })
    auth = createGoogleAuth(db.db, prefs, c.signal)
    return c
  }
  return { wire, move(hours: number, jump = false) {
    wall += hours * 3600000
    if (!jump) elapsed += hours * 3600000
  } }
}

it.each(['active', 'hold'])('blocks OAuth, refresh and queued work across a %s restart until legitimate exit', async phase => {
  const f = await restrictedFixture()
  let c = f.wire()
  const owner = await signIn()
  bind('a', owner)
  queue('add', 'POST')
  queue('edit', 'PATCH')
  queue('remove', 'DELETE')
  const invite = await start()
  const client = auth.getAuthedClient(owner)
  const refresh = vi.fn(async () => Response.json({ access_token: 'synthetic' }))
  client.transporter.defaults.fetchImplementation = refresh
  f.move(phase === 'hold' ? 1 : 10, phase === 'hold')
  expect(c.evaluate().phase).toBe(phase)
  await expect(client.getAccessToken()).rejects.toThrow()
  expect(refresh).not.toHaveBeenCalled()
  expect((await send(invite.path, '', invite.cookie)).status).toBe(403)
  await expect(auth.connect(credentials)).rejects.toThrow()
  auth.cancel()
  db.sqlite.close()
  boot()
  c = f.wire()
  expect(c.evaluate().phase).toBe(phase)
  const p = pipeline(c.signal)
  expect(() => p.google.api(owner)).toThrow()
  await p.tick()
  vi.useFakeTimers()
  try {
    p.sync.start()
    await vi.advanceTimersByTimeAsync(185000)
  } finally {
    p.sync.stop()
    vi.useRealTimers()
  }
  expect(p.calls).toEqual([])
  expect(pending()).toEqual(['add', 'edit', 'remove'])
  if (phase === 'hold') {
    c.recoveryHold('start')
    f.move(5 / 3600)
    expect(c.recoveryHold('finish')).toBe('confirm')
    c.recover({ confirm: true })
  } else f.move(26)
  expect(c.signal().aborted).toBe(false)
  await p.tick()
  expect(pending()).toEqual([])
  expect(p.calls.filter(call => !call.endsWith(':refresh')).sort()).toEqual(
    ['DELETE', 'GET', 'PATCH', 'POST'].map(action => owner + ':' + action))
})

it.each(['refresh', 'POST', 'PATCH', 'DELETE', 'GET'])('discards delayed %s at observance entry', async action => {
  const f = await restrictedFixture()
  const c = f.wire()
  const owner = await signIn()
  bind('a', owner)
  if (action !== 'GET') queue('first', action)
  const p = pipeline(c.signal, action)
  p.sync.syncNow()
  await p.blocked.promise
  f.move(10)
  expect(c.evaluate().phase).toBe('active')
  const before = [...p.calls]
  p.release.resolve()
  await vi.waitFor(() => expect(p.sync.getStatus().state).not.toBe('syncing'))
  expect(p.calls).toEqual(before)
  expect(pending()).toEqual(action === 'GET' ? [] : ['first'])
  expect(db.sqlite.prepare("SELECT sync_token FROM calendars WHERE id='a'").pluck().get()).toBe('cursor')
})

function verifyDatabase(version: number, sql = db.sqlite) {
  expect(sql.pragma('user_version', { simple: true })).toBe(version)
  expect(sql.pragma('integrity_check', { simple: true })).toBe('ok')
  expect(sql.pragma('foreign_key_check')).toEqual([])
}

it.each([false, true])('preserves schema 3 household, remote bindings and outbox on upgrade and rollback (multiple=%s)', async multiple => {
  const old = legacyDatabase()
  old.exec(`
    INSERT INTO google_accounts(id,email,refresh_token_enc) VALUES('owner','owner@example.com',X'0102');
    INSERT INTO calendars(id,provider,google_account_id,google_calendar_id,name,read_only,visible,sync_token) VALUES
      ('a','google','owner','shared','FamilyHub Test',0,1,'cursor'),
      ('hidden','google','owner','hidden-id','Hidden',0,0,'hidden-cursor'),
      ('readonly','google','owner','ro-id','Read only',1,1,'ro-cursor'),
      ('local','local',NULL,NULL,'Home',0,1,NULL);
    INSERT INTO calendars(id,provider,name,ics_url) VALUES('feed','ics','Feed','https://example.invalid/feed');
    INSERT INTO people(id,name,color,created_at) VALUES('person','Test','#112233','2026-01-01');
    INSERT INTO settings VALUES('timeFormat','"12h"');
    INSERT INTO recipes(id,title,created_at) VALUES('recipe','Soup','2026-01-01');
    INSERT INTO recipe_details(recipe_id,url) VALUES('recipe','https://example.invalid/soup');
  `)
  if (multiple) old.exec(`
    INSERT INTO google_accounts(id,email) VALUES('other','other@example.com');
    INSERT INTO calendars(id,provider,google_account_id,google_calendar_id,name)
      VALUES('b','google','other','shared','FamilyHub Test');
  `)
  const add = old.prepare(`INSERT INTO events(id,calendar_id,title,start_at,end_at,tz,created_at,updated_at,provider_event_id,dirty,etag)
    VALUES(?,?,?,'2026-01-01','2026-01-02','UTC','2026-01-01','2026-01-01',?,?,'v1')`)
  for (const id of ['create', 'edit', 'delete', 'master', 'exception']) {
    add.run(id, 'a', id, id === 'create' ? null : id, ['master', 'exception'].includes(id) ? 0 : 1)
  }
  if (multiple) add.run('other-edit', 'b', 'Other', 'other-event', 1)
  old.exec(`
    UPDATE events SET deleted_at='2026-01-02' WHERE id='delete';
    UPDATE events SET rrule='FREQ=WEEKLY' WHERE id='master';
    UPDATE events SET recurring_event_id='master',original_start_at='2026-01-01' WHERE id='exception';
    INSERT INTO event_people VALUES('master','person');
  `)
  const columns = (table: string) => (old.pragma('table_info(' + table + ')') as { name: string }[]).map(c => c.name).join(',')
  const fields = ['calendars', 'events', 'people', 'event_people', 'settings', 'recipes', 'recipe_details'].map(columns)
  function snapshot(sql: Database.Database) {
    return ['calendars', 'events', 'people', 'event_people', 'settings', 'recipes', 'recipe_details']
      .map((table, i) => sql.prepare('SELECT ' + fields[i] + ' FROM ' + table + ' ORDER BY rowid').all())
  }
  const before = snapshot(old)
  verifyDatabase(3, old)
  old.close()
  const backup = join(dir, 'schema3.db')
  copyFileSync(join(dir, 'synthetic.db'), backup)
  for (let i = 0; i < 2; i++) {
    boot()
    verifyDatabase(7)
    expect(snapshot(db.sqlite)).toEqual(before)
    expect(db.sqlite.prepare('SELECT id FROM google_accounts WHERE is_primary=1').pluck().all()).toEqual(multiple ? [] : ['owner'])
    if (i === 0) db.sqlite.close()
  }
  if (multiple) {
    const p = pipeline(() => controller.signal)
    await p.tick()
    expect(p.calls).toEqual([])
  }
  expect(await signIn()).toBe('owner')
  expect(snapshot(db.sqlite).slice(0, 4)).toEqual(before.slice(0, 4))
  const rollback = join(dir, 'rollback.db')
  copyFileSync(backup, rollback)
  const restored = new Database(rollback, { readonly: true })
  try {
    verifyDatabase(3, restored)
    expect(snapshot(restored)).toEqual(before)
  } finally { restored.close() }
})

const keyCases = ['correct', 'missing', 'wrong', 'short', 'tampered']
if (process.platform !== 'win32') keyCases.push('unsafe')
it.each(keyCases)('restores an independent backup with %s key or envelope and recovers safely', async scenario => {
  // Docker supplies disposable keys in a separate read-only mount. Never write to a mounted key.
  const mounted = process.env.FH_DISPOSABLE_KEYS === '1'
  const key = (name: string) => join(mounted ? '/fixture-keys' : dir, name)
  if (!mounted) {
    writeFileSync(key('wrong'), randomBytes(32), { mode: 0o600 })
    writeFileSync(key('short'), randomBytes(31), { mode: 0o600 })
    writeFileSync(key('unsafe'), randomBytes(32))
    if (process.platform !== 'win32') chmodSync(key('unsafe'), 0o644)
  }
  function useKey(name: string) {
    vi.stubEnv('OSL_GOOGLE_KEY_FILE', key(name))
    auth = createGoogleAuth(db.db, createSettingsService(db.db), () => controller.signal)
  }
  useKey('key')
  expect(auth.status().storage).toBe('key')
  const owner = await signIn()
  bind('a', owner)
  queue('pending', 'PATCH')
  const encrypted = () => ({
    token: db.sqlite.prepare('SELECT refresh_token_enc FROM google_accounts').pluck().get() as Buffer,
    secret: createSettingsService(db.db).getRaw('google.clientSecretEnc')
  })
  const original = encrypted()
  db.sqlite.close()
  const backup = join(dir, 'backup.db')
  const restored = join(dir, 'restored.db')
  copyFileSync(join(dir, 'synthetic.db'), backup)
  copyFileSync(backup, restored)
  boot('restored.db')
  if (scenario === 'tampered') {
    const broken = Buffer.from(original.token)
    broken[broken.length - 1] ^= 1
    db.sqlite.prepare('UPDATE google_accounts SET refresh_token_enc=?').run(broken)
  }
  const expected = encrypted()
  if (scenario !== 'correct') {
    useKey(scenario === 'tampered' ? 'key' : scenario)
    if (scenario !== 'tampered') {
      expect(auth.status().configured).toBe(false)
      expect(auth.status().storage).toBe('unavailable')
      expect(auth.status().notice).toBeTruthy()
      expect(JSON.stringify(auth.status())).not.toContain(key(scenario))
    }
    expect(() => auth.getAuthedClient(owner)).toThrow()
    const p = pipeline(() => controller.signal)
    await p.tick()
    expect(p.calls).toEqual([])
    expect(pending()).toEqual(['pending'])
    expect(encrypted()).toEqual(expected)
    verifyDatabase(7)
    db.sqlite.close()
    if (scenario === 'tampered') copyFileSync(backup, restored)
    boot('restored.db')
  }
  for (let i = 0; i < 2; i++) {
    useKey('key')
    expect(auth.status().storage).toBe('key')
    expect(auth.status().accounts[0].id).toBe(owner)
    const p = pipeline(() => controller.signal)
    await p.google.api(owner).calendarList.list({ showHidden: true })
    expect(p.calls).toEqual([owner + ':refresh', owner + ':GET'])
    expect(pending()).toEqual(['pending'])
    expect(encrypted()).toEqual(original)
    verifyDatabase(7)
    if (!i) {
      db.sqlite.close()
      boot('restored.db')
    }
  }
})
