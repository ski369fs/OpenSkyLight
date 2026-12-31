import { createHash } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { promises as fs } from 'node:fs'
import { extname, join, normalize, sep } from 'node:path'
import type { IpcChannel, IpcResult } from '@shared/ipc/contract'
import { COMPANION_CHANNELS } from '@shared/ipc/companionChannels'
import type { SettingsService } from '../services/settingsService'
import type { CompanionTokens } from './companionTokens'
import { pickLanAddresses } from './lanAddress'
import { invalid } from '../services/errors'

const publicUrlError = 'Invalid COMPANION_PUBLIC_URL. Use HTTP or HTTPS without credentials, query or fragment.'

// Undefined preserves LAN discovery. Null blocks pairing rather than advertising a different destination.
function publicBase(value: string | undefined): string | null | undefined {
  if (!value) return undefined
  // Check raw input too. URL parsing tolerates missing slashes and empty userinfo or delimiters.
  const authority = /^https?:\/\/([^/]+)/i.exec(value)?.[1]
  if (!authority || authority.includes('@') || authority.endsWith(':') ||
      /[\s\\?#\x00-\x1f\x7f]|%(?![\da-f]{2})/i.test(value)) return null
  const url = URL.parse(value)
  if (!url || url.port === '0') return null
  return url.href.replace(/\/+$/, '') + '/'
}

const MAX_BODY_BYTES = 64 * 1024
const AUTH_FAIL_LIMIT = 30 // failures per IP per minute → 429
const AUTH_FAIL_WINDOW_MS = 60_000

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2'
}

export interface CompanionServerDeps {
  googleOAuth?: (req: IncomingMessage, res: ServerResponse) => Promise<void>
  settings: Pick<SettingsService, 'getAll'>
  tokens: CompanionTokens
  paused?: () => boolean
  /** The shared IPC pipeline with gate:'none' — the bearer token is the credential. */
  dispatch: (channel: IpcChannel, payload: unknown) => Promise<IpcResult<unknown>>
  version: string
  /** Directory holding the built companion web app (out/companion). */
  staticRoot: string
}

/**
 * LAN-facing HTTP server for the companion web app: serves the static mobile
 * UI and exposes an allowlisted slice of the IPC contract as POST /api/rpc/*.
 * A one-time dashboard invitation is exchanged for a device bearer credential.
 */
export function createCompanionServer(deps: CompanionServerDeps) {
  const publicUrl = publicBase(process.env.COMPANION_PUBLIC_URL)
  let server: Server | null = null
  let boundPort: number | null = null
  let lastError: string | null = null
  const authFails = new Map<string, { count: number; windowStart: number }>()

  function rateLimited(ip: string): boolean {
    const now = Date.now()
    const entry = authFails.get(ip)
    if (!entry || now - entry.windowStart > AUTH_FAIL_WINDOW_MS) return false
    return entry.count >= AUTH_FAIL_LIMIT
  }

  function recordAuthFail(ip: string): void {
    const now = Date.now()
    const entry = authFails.get(ip)
    if (!entry || now - entry.windowStart > AUTH_FAIL_WINDOW_MS) {
      authFails.set(ip, { count: 1, windowStart: now })
    } else {
      entry.count += 1
    }
    // keep the map from growing unboundedly on a hostile network
    if (authFails.size > 1000) authFails.clear()
  }

  function sendJson(res: ServerResponse, status: number, body: unknown): void {
    const payload = JSON.stringify(body)
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    res.end(payload)
  }

  function readBody(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<string | null> {
    return new Promise((resolve) => {
      let size = 0
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => {
        if (size > limit) return
        size += chunk.length
        if (size > limit) {
          // Stop buffering but leave the socket open long enough to send 413.
          chunks.length = 0
          resolve(null)
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', () => resolve(null))
    })
  }

  async function handlePair(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.method !== 'POST') return sendJson(res, 405, { ok: false })
    if (req.headers['content-type']?.split(';')[0].trim().toLowerCase() !== 'application/json') {
      return sendJson(res, 415, { ok: false })
    }
    const body = await readBody(req, 256)
    if (body === null) return sendJson(res, 413, { ok: false })
    let proof: unknown
    try {
      proof = JSON.parse(body)
    } catch {
      return sendJson(res, 400, { ok: false })
    }
    if (!server || deps.paused?.()) return sendJson(res, 403, { ok: false })
    const result = deps.tokens.redeem(proof)
    sendJson(res, result.status, result.status === 200 ? { token: result.token } : { ok: false })
  }

  let imports: { at: number; device: string }[] = []

  async function handleRpc(req: IncomingMessage, res: ServerResponse, channelRaw: string): Promise<void> {
    const ip = req.socket.remoteAddress ?? 'unknown'
    if (rateLimited(ip)) {
      sendJson(res, 429, { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many attempts — wait a minute' } })
      return
    }
    const auth = req.headers.authorization ?? ''
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : ''
    if (!deps.tokens.verify(token)) {
      recordAuthFail(ip)
      sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Not paired — request a code on the dashboard' } })
      return
    }
    let channel: IpcChannel
    try {
      channel = decodeURIComponent(channelRaw) as IpcChannel
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'INVALID', message: 'Invalid channel encoding' } })
      return
    }
    if (!COMPANION_CHANNELS.has(channel)) {
      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'Unknown channel' } })
      return
    }
    const recipe = channel === 'recipes:import' || channel === 'recipes:open' || channel === 'recipes:read'
    if (recipe) {
      const now = Date.now()
      const device = createHash('sha256').update(token).digest('hex')
      imports = imports.filter(entry => now - entry.at < 60_000)
      if (imports.length >= 30 || imports.filter(entry => entry.device === device).length >= 10) {
        sendJson(res, 429, { ok: false, error: { code: 'RATE_LIMITED', message: 'Wait a minute before retrying' } })
        return
      }
      imports.push({ at: now, device })
    }
    const body = await readBody(req, recipe ? 8192 : MAX_BODY_BYTES)
    if (body === null) {
      res.setHeader('Connection', 'close')
      sendJson(res, 413, { ok: false, error: { code: 'TOO_LARGE', message: 'Request too large' } })
      return
    }
    let payload: unknown
    try {
      payload = body.trim() === '' ? undefined : JSON.parse(body)
    } catch {
      sendJson(res, 400, { ok: false, error: { code: 'INVALID', message: 'Body must be JSON' } })
      return
    }
    if (channel.startsWith('recipes:') && (!server || !deps.tokens.verify(token))) {
      return sendJson(res, 401, { ok: false, error: { code: 'UNAUTHORIZED', message: 'Not paired' } })
    }
    const result = await deps.dispatch(channel, payload)
    sendJson(res, channel === 'recipes:import' && result.ok ? 202 : 200, result)
  }

  async function serveStatic(res: ServerResponse, urlPath: string): Promise<void> {
    // strip query, normalize, and refuse anything that escapes the root
    let decoded: string
    try {
      decoded = decodeURIComponent(urlPath.split('?')[0])
    } catch {
      res.writeHead(400).end('Invalid path encoding')
      return
    }
    const clean = normalize(decoded).replace(/^(\.\.[/\\])+/, '')
    let filePath = join(deps.staticRoot, clean)
    if (!filePath.startsWith(deps.staticRoot + sep) && filePath !== deps.staticRoot) {
      res.writeHead(403).end()
      return
    }
    if (urlPath === '/' || urlPath === '') filePath = join(deps.staticRoot, 'index.html')
    let data: Buffer
    try {
      data = await fs.readFile(filePath)
    } catch {
      // SPA fallback: unknown non-asset paths get the shell
      if (extname(filePath) === '') {
        try {
          data = await fs.readFile(join(deps.staticRoot, 'index.html'))
          filePath = 'index.html'
        } catch {
          res.writeHead(404).end('Not found')
          return
        }
      } else {
        res.writeHead(404).end('Not found')
        return
      }
    }
    const ext = extname(filePath) || '.html'
    const headers: Record<string, string> = { 'Content-Type': MIME[ext] ?? 'application/octet-stream' }
    if (ext === '.html') {
      headers['Cache-Control'] = 'no-store'
      headers['Content-Security-Policy'] =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'"
    } else if (clean.includes('assets')) {
      headers['Cache-Control'] = 'public, max-age=31536000, immutable' // vite hashes asset names
    } else {
      headers['Cache-Control'] = 'no-cache'
    }
    res.writeHead(200, headers)
    res.end(data)
  }

  const streams = new Map<ServerResponse, string>()
  function invalidateCalendars() {
    for (const [res, token] of streams) {
      if (!server || !deps.tokens.verify(token) || res.writableNeedDrain) res.end()
      else if (!deps.paused?.()) res.write('data: refresh\n\n')
    }
  }
  function disconnectStreams() {
    for (const res of streams.keys()) res.end()
    streams.clear()
  }

  function onRequest(req: IncomingMessage, res: ServerResponse): void {
    const url = req.url ?? '/'
    if (url === '/api/calendar-updates') {
      const ip = req.socket.remoteAddress ?? 'unknown'
      const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1]
      if (!server || req.method !== 'GET' || deps.paused?.()) { res.writeHead(403).end(); return }
      if (streams.size >= 32 || rateLimited(ip)) { res.writeHead(429).end(); return }
      if (!token || !deps.tokens.verify(token)) { recordAuthFail(ip); res.writeHead(401).end(); return }
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no' })
      streams.set(res, token)
      res.write('data: refresh\n\n')
      const timer = setInterval(() => {
        if (!server || deps.paused?.() || !deps.tokens.verify(token) || !res.write(': keepalive\n\n')) res.end()
      }, 25000)
      res.once('close', () => { clearInterval(timer); streams.delete(res) })
      return
    }
    if (url.startsWith('/oauth/google/')) {
      if (!deps.googleOAuth || deps.paused?.()) {
        console.warn('[google-oauth] rejected reason=unavailable')
        res.writeHead(403, {
          'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
          'X-Content-Type-Options': 'nosniff', 'Content-Type': 'text/plain; charset=utf-8'
        }).end('Sign-in unavailable. Return to FamilyHub Settings.')
        return
      }
      void deps.googleOAuth(req, res).catch(() => {
        console.warn('[google-oauth] rejected reason=request_failed')
        res.destroy()
      })
      return
    }
    if (url === '/api/pair') {
      void handlePair(req, res).catch(() => sendJson(res, 503, { ok: false }))
      return
    }
    if (url === '/api/health' && req.method === 'GET') {
      sendJson(res, 200, { app: 'openskylight', version: deps.version })
      return
    }
    const rpcMatch = url === '/api/recipes/import' ? ['', 'recipes:import'] : url.match(/^\/api\/rpc\/([^/?]+)$/)
    if (rpcMatch) {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: { code: 'METHOD', message: 'POST only' } })
        return
      }
      void handleRpc(req, res, rpcMatch[1])
      return
    }
    if (url.startsWith('/api/')) {
      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: 'Unknown endpoint' } })
      return
    }
    if (req.method !== 'GET') {
      res.writeHead(405).end()
      return
    }
    void serveStatic(res, url)
  }

  function start(port: number): void {
    if (server) return
    lastError = null
    const srv = createServer(onRequest)
    srv.on('error', (err: NodeJS.ErrnoException) => {
      lastError =
        err.code === 'EADDRINUSE' ? `Port ${port} is already in use — pick another port` : (err.message ?? 'Server error')
      console.error('[companion] server error:', err)
      srv.close()
      if (server === srv) {
        server = null
        boundPort = null
      }
    })
    srv.listen(port, '0.0.0.0', () => {
      const addr = srv.address()
      boundPort = typeof addr === 'object' && addr ? addr.port : port
      console.log(`[companion] serving on 0.0.0.0:${boundPort}`)
    })
    server = srv
  }

  function stop(): void {
    disconnectStreams()
    deps.tokens.cancel()
    server?.close()
    server = null
    boundPort = null
  }

  /** Reconcile the server with settings — called at boot and on every settings:set. */
  function applySettings(): void {
    const { enabled, port } = deps.settings.getAll().companion
    if (!enabled) {
      stop()
      return
    }
    if (server && boundPort === port) return
    stop()
    start(port)
  }

  function getStatus() {
    const { port } = deps.settings.getAll().companion
    const running = server !== null && boundPort !== null
    return {
      running,
      port,
      publicUrlConfigured: publicUrl !== undefined,
      urls: !running || publicUrl === null ? [] : publicUrl ? [publicUrl]
        : pickLanAddresses().map((ip) => `http://${ip}:${boundPort}/`),
      pairedCount: deps.tokens.count(),
      lastError: lastError ?? (publicUrl === null ? publicUrlError : null)
    }
  }

  /** Neither invitation proof is a device credential. */
  function issueToken() {
    if (publicUrl === null) throw invalid(publicUrlError)
    const { port } = deps.settings.getAll().companion
    const base = publicUrl ?? `http://${process.env.COMPANION_HOST || pickLanAddresses()[0] || 'localhost'}:${boundPort ?? port}/`
    const { code, secret, expiresAt } = deps.tokens.invite()
    return { url: base + '#t=' + secret, code, expiresAt }
  }

  function unpairAll(): void {
    disconnectStreams()
    deps.tokens.revokeAll()
  }

  return { invalidateCalendars, applySettings, getStatus, issueToken, unpairAll, stop, shutdown: stop }
}

export type CompanionServer = ReturnType<typeof createCompanionServer>
