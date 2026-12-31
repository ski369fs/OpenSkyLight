import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type os from 'node:os'
import { createCompanionTokens, pairingCode } from '../../src/main/companion/companionTokens'
import { pickLanAddresses } from '../../src/main/companion/lanAddress'
import { createCompanionServer, type CompanionServer } from '../../src/main/companion/companionServer'
import type { SettingsService } from '../../src/main/services/settingsService'
import type { IpcChannel, IpcResult } from '../../src/shared/ipc/contract'
import { buildChannelTable, dispatch, type Services } from '../../src/main/ipc/router'

function settingsStub(companion = { enabled: true, port: 0 }): SettingsService {
  const store = new Map<string, string>()
  return {
    getRaw: (key: string) => store.get(key) ?? null,
    setRaw: (key: string, value: string) => void store.set(key, value),
    deleteRaw: (key: string) => void store.delete(key),
    getAll: () => ({ companion }) as never,
    set: () => ({}) as never
  } as SettingsService
}

describe('companionTokens', () => {
  afterEach(() => { vi.useRealTimers() })

  it('keeps six digits including leading zeros and never accepts a number as a proof', () => {
    expect(pairingCode(7)).toBe('000007')
    const tokens = createCompanionTokens(settingsStub())
    const { code, secret } = tokens.invite()
    expect(/^\d{6}$/.test(code)).toBe(true)
    expect(tokens.verify(secret)).toBe(false)
    expect(tokens.redeem(Number(code)).status).toBe(400)
    expect(tokens.redeem('bad').status).toBe(400)
    expect(tokens.redeem(code).status).toBe(200)
    expect(tokens.redeem(secret).status).toBe(400)
    expect(tokens.redeem(code).status).toBe(400)
  })

  it('expires both proofs at exactly five minutes and cancels pending invitations on revocation', () => {
    vi.useFakeTimers()
    const tokens = createCompanionTokens(settingsStub())
    const first = tokens.invite()
    expect(first.expiresAt - Date.now()).toBe(300_000)
    vi.advanceTimersByTime(300_000)
    expect(tokens.redeem(first.code).status).toBe(400)
    expect(tokens.redeem(first.secret).status).toBe(400)
    const second = tokens.invite()
    tokens.revokeAll()
    expect(tokens.redeem(second.secret).status).toBe(400)
    expect(tokens.count()).toBe(0)
  })

  it('regenerates both proofs without revoking existing credentials and persists only successful devices', () => {
    const settings = settingsStub()
    const tokens = createCompanionTokens(settings)
    const existing = tokens.issue()
    const old = tokens.invite()
    const next = tokens.invite()
    expect(tokens.redeem(old.code).status).toBe(400)
    expect(tokens.redeem(old.secret).status).toBe(400)
    expect(tokens.count()).toBe(1)
    const result = tokens.redeem(next.secret)
    if (result.status !== 200) throw new Error('QR redemption failed')
    expect(tokens.redeem(next.code).status).toBe(400)
    expect(tokens.redeem(next.secret).status).toBe(400)
    const pending = tokens.invite()
    const restarted = createCompanionTokens(settings)
    expect(restarted.redeem(pending.code).status).toBe(400)
    expect(restarted.verify(existing)).toBe(true)
    expect(restarted.verify(result.token)).toBe(true)
    expect(restarted.verify(next.secret)).toBe(false)
    expect(settings.getRaw('companion.tokens.v1')?.includes(result.token)).toBe(false)
  })

  it('limits both proofs and preserves global throttling across regeneration, revocation and restart', () => {
    vi.useFakeTimers()
    const settings = settingsStub()
    const tokens = createCompanionTokens(settings)
    for (let i = 0; i < 2; i++) {
      const { code, secret } = tokens.invite()
      const wrong = code === '000000' ? '000001' : '000000'
      for (let n = 0; n < 5; n++) expect(tokens.redeem(wrong).status).toBe(n === 4 ? 429 : 400)
      expect(tokens.redeem(code).status).toBe(429)
      expect(tokens.redeem(secret).status).toBe(429)
    }
    tokens.revokeAll()
    const restarted = createCompanionTokens(settings)
    expect(restarted.redeem(restarted.invite().code).status).toBe(429)
    vi.advanceTimersByTime(600_000)
    expect(restarted.redeem(restarted.invite().code).status).toBe(200)
  })

  it('issues distinct tokens that all verify; unknown tokens fail', () => {
    const tokens = createCompanionTokens(settingsStub())
    const a = tokens.issue()
    const b = tokens.issue()
    expect(a).not.toBe(b)
    expect(tokens.verify(a)).toBe(true)
    expect(tokens.verify(b)).toBe(true)
    expect(tokens.verify('nope')).toBe(false)
    expect(tokens.verify('')).toBe(false)
    expect(tokens.count()).toBe(2)
  })

  it('revokeAll invalidates every issued token', () => {
    const tokens = createCompanionTokens(settingsStub())
    const a = tokens.issue()
    tokens.revokeAll()
    expect(tokens.verify(a)).toBe(false)
    expect(tokens.count()).toBe(0)
  })

  it('prunes the oldest tokens past the cap of 20', () => {
    const tokens = createCompanionTokens(settingsStub())
    const first = tokens.issue()
    for (let i = 0; i < 20; i++) tokens.issue()
    expect(tokens.count()).toBe(20)
    expect(tokens.verify(first)).toBe(false)
  })

  it('survives a corrupt store', () => {
    const settings = settingsStub()
    settings.setRaw('companion.tokens.v1', '{not json')
    const tokens = createCompanionTokens(settings)
    expect(tokens.count()).toBe(0)
    expect(tokens.verify('x')).toBe(false)
    expect(tokens.verify(tokens.issue())).toBe(true)
  })
})

describe('pickLanAddresses', () => {
  const iface = (
    address: string,
    internal = false,
    family: 'IPv4' | 'IPv6' = 'IPv4'
  ): os.NetworkInterfaceInfo => ({ address, internal, family, netmask: '', mac: '', cidr: null }) as os.NetworkInterfaceInfo

  it('ranks Linux bridges and tunnels below the real Wi-Fi/Ethernet NIC', () => {
    const result = pickLanAddresses({
      lo: [iface('127.0.0.1', true)],
      'br-3f2a9c1d': [iface('172.18.0.1')],
      docker0: [iface('172.17.0.1')],
      virbr0: [iface('192.168.122.1')],
      tun0: [iface('10.8.0.2')],
      wg0: [iface('10.66.0.2')],
      ztabcd1234: [iface('10.147.17.5')],
      wlp3s0: [iface('192.168.1.102')]
    })
    expect(result[0]).toBe('192.168.1.102')
    expect(result).toHaveLength(7)
  })

  it('treats Linux NIC names (enp*, eth*, wlan*) as real adapters', () => {
    for (const name of ['enp0s25', 'eth0', 'wlan0', 'eno1']) {
      const result = pickLanAddresses({ virbr0: [iface('192.168.122.1')], [name]: [iface('192.168.1.50')] })
      expect(result[0]).toBe('192.168.1.50')
    }
  })

  it('prefers real-NIC private addresses over virtual adapters and skips junk', () => {
    const result = pickLanAddresses({
      'Loopback Pseudo-Interface 1': [iface('127.0.0.1', true)],
      'vEthernet (WSL)': [iface('172.27.0.1')],
      'Wi-Fi': [iface('192.168.0.42'), iface('fe80::1', false, 'IPv6')],
      Ethernet: [iface('169.254.10.10')]
    })
    expect(result[0]).toBe('192.168.0.42')
    expect(result).toContain('172.27.0.1') // shown as an alternate
    expect(result).not.toContain('127.0.0.1')
    expect(result).not.toContain('169.254.10.10')
    expect(result).not.toContain('fe80::1')
  })

  it('returns empty for no usable interfaces', () => {
    expect(pickLanAddresses({})).toEqual([])
  })
})

describe('companionServer', () => {
  beforeEach(() => {
    vi.stubEnv('COMPANION_HOST', undefined)
    vi.stubEnv('COMPANION_PUBLIC_URL', undefined)
  })
  afterEach(() => vi.unstubAllEnvs())

  function pairingServer() {
    const settings = settingsStub({ enabled: true, port: 8420 })
    const tokens = createCompanionTokens(settings)
    const instance = createCompanionServer({
      settings, tokens, dispatch: async () => ({ ok: true, data: null }), version: 'test', staticRoot: ''
    })
    return { instance, tokens }
  }

  it('uses the preferred LAN address or localhost and preserves the legacy host override', () => {
    const address = pickLanAddresses()[0] ?? 'localhost'
    expect(pairingServer().instance.getStatus().publicUrlConfigured).toBe(false)
    expect(pairingServer().instance.issueToken().url).toMatch('http://' + address + ':8420/#t=')
    vi.stubEnv('COMPANION_HOST', 'lan.example')
    expect(pairingServer().instance.getStatus().publicUrlConfigured).toBe(false)
    expect(pairingServer().instance.issueToken().url).toMatch('http://lan.example:8420/#t=')
  })

  it.each([
    ['https://phone.example', 'https://phone.example/'],
    ['https://phone.example:8443///', 'https://phone.example:8443/'],
    ['http://phone.example:8080/app///', 'http://phone.example:8080/app/']
  ])('pairs using %s and keeps token verification and revocation', (input, base) => {
    vi.stubEnv('COMPANION_HOST', 'lan.example')
    vi.stubEnv('COMPANION_PUBLIC_URL', input)
    const { instance, tokens } = pairingServer()
    expect(instance.getStatus().publicUrlConfigured).toBe(true)
    const { url } = instance.issueToken()
    const token = url.split('#t=')[1]
    expect(url).toBe(base + '#t=' + token)
    expect(tokens.verify(token)).toBe(false)
    expect(tokens.redeem(token).status).toBe(200)
    instance.unpairAll()
    expect(tokens.count()).toBe(0)
  })

  it.each([
    'phone.example', 'ftp://phone.example', 'https:///missing', 'http://', 'https://bad host',
    'https://phone.example:99999', 'https://name:secret@phone.example', 'http://@phone.example',
    'https://phone.example/?q=1', 'https://phone.example?', 'https://phone.example/#t=x',
    'https://phone.example#', 'https://phone.example\\path', 'https://phone.example/%zz'
  ])('rejects invalid public URL %s before issuing a token', value => {
    vi.stubEnv('COMPANION_PUBLIC_URL', value)
    const { instance, tokens } = pairingServer()
    expect(instance.issueToken).toThrow('Invalid COMPANION_PUBLIC_URL')
    expect(instance.getStatus().lastError).toContain('Invalid COMPANION_PUBLIC_URL')
    expect(tokens.count()).toBe(0)
  })

  let server: CompanionServer | null = null
  let staticRoot: string | null = null
  afterEach(() => {
    server?.stop()
    server = null
    if (staticRoot) rmSync(staticRoot, { recursive: true, force: true })
    staticRoot = null
  })

  /** Boot a real server on an OS-assigned port with a stub dispatcher. */
  async function boot(dispatchImpl?: (channel: IpcChannel, payload: unknown) => Promise<IpcResult<unknown>>, paused?: () => boolean) {
    staticRoot = mkdtempSync(join(tmpdir(), 'osl-companion-'))
    writeFileSync(join(staticRoot, 'index.html'), '<!doctype html><title>companion</title>')
    mkdirSync(join(staticRoot, 'assets'))
    writeFileSync(join(staticRoot, 'assets', 'app-abc123.js'), 'console.log(1)')
    const settings = settingsStub({ enabled: true, port: 0 }) // port 0 = OS-assigned
    const tokens = createCompanionTokens(settings)
    server = createCompanionServer({
      settings,
      tokens,
      paused,
      dispatch: dispatchImpl ?? (async () => ({ ok: true, data: 'dispatched' })),
      version: '0.0.0-test',
      staticRoot
    })
    server.applySettings()
    // wait for listen
    for (let i = 0; i < 100 && !server.getStatus().running; i++) await new Promise((r) => setTimeout(r, 10))
    const invitation = server.issueToken()
    const redeemed = tokens.redeem(invitation.code)
    if (redeemed.status !== 200) throw new Error('Could not pair test device')
    const token = redeemed.token
    const status = server.getStatus()
    // port 0 was requested; recover the bound port from the issued URL
    const port = Number(new URL(invitation.url).port)
    expect(status.running).toBe(true)
    return { base: `http://127.0.0.1:${port}`, token }
  }

  it('streams only refresh signals to paired clients and disconnects revoked devices', async () => {
    let paused = false
    const { base, token } = await boot(undefined, () => paused)
    const url = base + '/api/calendar-updates'
    const connect = () => fetch(url, { headers: { Authorization: 'Bearer ' + token } })
    expect((await fetch(url)).status).toBe(401)
    const reader = (await connect()).body!.getReader()
    const next = async () => new TextDecoder().decode((await reader.read()).value)
    expect(await next()).toBe('data: refresh\n\n')
    paused = true
    server!.invalidateCalendars()
    expect((await connect()).status).toBe(403)
    paused = false
    server!.invalidateCalendars()
    expect(await next()).toBe('data: refresh\n\n')
    server!.unpairAll()
    expect((await reader.read()).done).toBe(true)
    expect((await connect()).status).toBe(401)
  })

  it('rejects non-JSON, oversized and paused pairing requests without consuming an invitation', async () => {
    let paused = true
    const { base } = await boot(undefined, () => paused)
    const { code } = server!.issueToken()
    const post = (value: string, type = 'application/json') => fetch(base + '/api/pair', {
      method: 'POST', headers: { 'Content-Type': type }, body: JSON.stringify(value)
    })
    expect((await post(code, 'text/plain')).status).toBe(415)
    expect((await post('x'.repeat(257))).status).toBe(413)
    expect((await post(code)).status).toBe(403)
    paused = false
    expect((await post(code)).status).toBe(200)
  })

  it('accepts only one concurrent redemption across QR and code, including through a proxy', async () => {
    const { base } = await boot()
    const { code, url } = server!.issueToken()
    const secret = url.split('#t=')[1]
    const post = (proof: string, ip: string) => fetch(base + '/api/pair', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip },
      body: JSON.stringify(proof)
    })
    const responses = await Promise.all([post(code, '192.0.2.1'), post(secret, '192.0.2.2')])
    expect(responses.map(r => r.status).sort()).toEqual([200, 400])
    expect(responses.every(r => r.headers.get('cache-control') === 'no-store')).toBe(true)
    expect(server!.getStatus().pairedCount).toBe(2)
    expect((await post(code, '192.0.2.3')).status).toBe(400)
    const next = server!.issueToken()
    for (let i = 1; i <= 5; i++) {
      expect((await post('invalid', '192.0.2.' + i)).status).toBe(i === 5 ? 429 : 400)
    }
    expect((await post(next.code, '192.0.2.6')).status).toBe(429)
  })

  it('health is open, rpc requires a valid bearer token', async () => {
    const { base, token } = await boot()
    const health = await fetch(`${base}/api/health`)
    expect(health.status).toBe(200)
    expect(((await health.json()) as { app: string }).app).toBe('openskylight')

    const noAuth = await fetch(`${base}/api/rpc/lists:getAll`, { method: 'POST' })
    expect(noAuth.status).toBe(401)

    const badAuth = await fetch(`${base}/api/rpc/lists:getAll`, {
      method: 'POST',
      headers: { Authorization: 'Bearer wrong' }
    })
    expect(badAuth.status).toBe(401)

    const ok = await fetch(`${base}/api/rpc/lists:getAll`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    })
    expect(ok.status).toBe(200)
    expect(await ok.json()).toEqual({ ok: true, data: 'dispatched' })
  })

  it('rejects channels outside the allowlist even with a valid token', async () => {
    const { base, token } = await boot()
    for (const channel of ['settings:set', 'auth:setPin', 'camera:add', 'app:installUpdate']) {
      const res = await fetch(`${base}/api/rpc/${channel}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: '{}'
      })
      expect(res.status, channel).toBe(404)
    }
  })

  it('returns structured errors for malformed requests without dispatching', async () => {
    let calls = 0
    const { base, token } = await boot(async () => {
      calls++
      return { ok: true, data: null }
    })
    const post = (channel: string, body: string) => fetch(`${base}/api/rpc/${channel}`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}` }, body
    })
    expect((await fetch(`${base}/bad%ZZ`)).status).toBe(400)
    expect((await post('bad%ZZ', '{}')).status).toBe(400)
    expect((await post('lists:create', '{')).status).toBe(400)
    const oversized = await post('lists:create', 'x'.repeat(65537))
    expect(oversized.status).toBe(413)
    expect(await oversized.json()).toMatchObject({ ok: false, error: { code: 'TOO_LARGE' } })
    expect(calls).toBe(0)
  })

  it('uses the IPC validator for authenticated RPC and rejects oversized recurrence arrays', async () => {
    const services = { observance: { signal: () => new AbortController().signal } } as unknown as Services
    const table = buildChannelTable(services)
    const { base, token } = await boot((channel, body) =>
      dispatch(services, table, channel, body, { gate: 'none' })
    )
    const result = await fetch(`${base}/api/rpc/chores:update`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: JSON.stringify({ id: 'test', recurrence: { freq: 'weekly', byWeekdays: Array(1000).fill(1) } })
    })
    expect(result.status).toBe(200)
    expect(await result.json()).toMatchObject({ ok: false, error: { code: 'INVALID' } })
  })

  it('passes the JSON body through to dispatch', async () => {
    let seen: { channel: string; payload: unknown } | null = null
    const { base, token } = await boot(async (channel, payload) => {
      seen = { channel, payload }
      return { ok: true, data: null }
    })
    await fetch(`${base}/api/rpc/listItems:add`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ listId: 'l1', text: 'Milk' })
    })
    expect(seen).toEqual({ channel: 'listItems:add', payload: { listId: 'l1', text: 'Milk' } })
  })

  it('serves the static shell with SPA fallback and blocks traversal', async () => {
    const { base } = await boot()
    const index = await fetch(`${base}/`)
    expect(index.status).toBe(200)
    expect(index.headers.get('content-security-policy')).toContain("default-src 'self'")
    const spa = await fetch(`${base}/lists`)
    expect(spa.status).toBe(200)
    expect(await spa.text()).toContain('companion')
    const asset = await fetch(`${base}/assets/app-abc123.js`)
    expect(asset.status).toBe(200)
    expect(asset.headers.get('cache-control')).toContain('immutable')
    const sneaky = await fetch(`${base}/..%2f..%2fpackage.json`)
    expect([403, 404]).toContain(sneaky.status)
  })

  it('rate limits repeated auth failures per IP', async () => {
    const { base } = await boot()
    let lastStatus = 0
    for (let i = 0; i < 35; i++) {
      const res = await fetch(`${base}/api/rpc/lists:getAll`, {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong' }
      })
      lastStatus = res.status
    }
    expect(lastStatus).toBe(429)
  })

  it('unpairAll revokes access', async () => {
    const { base, token } = await boot()
    server!.unpairAll()
    const res = await fetch(`${base}/api/rpc/lists:getAll`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` }
    })
    expect(res.status).toBe(401)
  })
})
