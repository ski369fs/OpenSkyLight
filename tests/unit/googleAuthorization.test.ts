import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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

function boot() {
  db = openDatabase(join(dir, 'synthetic.db'))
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
    return { tokens: { scope: scopes.join(' '), refresh_token: 'fixture-refresh', id_token: 'fixture-id' }, res: null }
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
  db.sqlite.close()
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

it('migrates schema 3, preserving a legacy binding, selection and dirty pending edits across disconnect', async () => {
  db.sqlite.close()
  const path = join(dir, 'synthetic.db')
  rmSync(path)
  const old = new Database(path)
  const parts = readFileSync(new URL('../../src/main/db/migrations.ts', import.meta.url), 'utf8').split(String.fromCharCode(96))
  old.exec(parts[1] + parts[3] + parts[5])
  old.pragma('user_version = 3')
  old.exec("INSERT INTO google_accounts(id,email) VALUES('owner','owner@example.com');" +
    "INSERT INTO calendars(id,provider,google_account_id,name) VALUES('cal','google','owner','Family');" +
    "INSERT INTO events(id,calendar_id,title,start_at,end_at,tz,dirty,created_at,updated_at) VALUES('e','cal','Test','2026-01-01','2026-01-02','UTC',1,'x','x')")
  old.close()
  boot()
  expect(await signIn()).toBe('owner')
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
