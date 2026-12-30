import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library'
import { shell } from 'electron'
import { isGoogleAuthorizationUrl } from '../rendererSecurity'
import { invalid } from '../services/errors'

export const scopes = ['openid', 'email', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events']
export type Credentials = { clientId: string; clientSecret: string }
export type Grant = { subject: string; email: string; token: string }
const random = () => randomBytes(32).toString('base64url')
const cookie = '__Host-osl-google'
const callback = '/oauth/google/callback'
const start = '/oauth/google/start'
const expired = 'Google sign-in expired or cancelled. Start again in Settings.'

// Include implicit refresh and certificate fetches in the same network gate.
export function oauthClient(credentials: Credentials, signal: AbortSignal, valid: () => boolean,
  revoked?: () => void) {
  const client = new OAuth2Client(credentials)
  client.transporter.defaults.adapter = async (options, send) => {
    if (signal.aborted || !valid()) throw invalid(expired)
    options.signal = AbortSignal.any([signal, AbortSignal.timeout(30000), ...(options.signal ? [options.signal] : [])])
    const response = await send(options)
    if (signal.aborted || !valid()) throw invalid(expired)
    // Gaxios evaluates validateStatus after the adapter returns.
    if ((response.data as { error?: string } | undefined)?.error === 'invalid_grant') {
      revoked?.()
      throw invalid('Google access expired. Reconnect in Settings.')
    }
    return response
  }
  return client
}

export function googleOrigin(value: string | undefined) {
  if (value === undefined) return null
  const parsed = URL.parse(value)
  if (!parsed || parsed.protocol !== 'https:' || ![parsed.origin, parsed.origin + '/'].includes(value)) {
    throw invalid('Configure an HTTPS Google origin without a path, credentials or query.')
  }
  return parsed.origin
}

export function createGoogleFlow(origin: string | null, credentials: Credentials, signal: AbortSignal) {
  const id = random()
  const ticket = random()
  const state = random()
  const nonce = random()
  const verifier = random()
  let binding = ''
  let redirect = ''
  let consumed = false
  let closed = false
  let server: Server | undefined
  let grant: Grant | undefined
  let failure: string | undefined
  const expires = Date.now() + 300000
  const abort = new AbortController()
  const valid = () => !closed && !signal.aborted && Date.now() < expires
  const client = oauthClient(credentials, abort.signal, valid)
  const timer = setTimeout(cancel, 300000)
  timer.unref()
  signal.addEventListener('abort', cancel, { once: true })

  function cancel() {
    closed = true
    grant = undefined
    abort.abort()
    clearTimeout(timer)
    signal.removeEventListener('abort', cancel)
    server?.close()
  }

  function authUrl() {
    const url = new URL(client.generateAuthUrl({
      redirect_uri: redirect, access_type: 'offline', prompt: 'consent select_account', scope: scopes,
      state, code_challenge_method: CodeChallengeMethod.S256,
      code_challenge: createHash('sha256').update(verifier).digest('base64url')
    }))
    url.searchParams.set('nonce', nonce)
    if (!isGoogleAuthorizationUrl(url.href)) throw invalid('Unexpected sign-in address')
    return url.href
  }

  async function exchange(code: string) {
    const { tokens } = await client.getToken({ code, codeVerifier: verifier, redirect_uri: redirect })
    if (!valid() || !tokens.id_token || !tokens.refresh_token) throw invalid(expired)
    const allowed = tokens.scope?.split(' ') ?? []
    if (!scopes.slice(2).every(s => allowed.includes(s)) ||
      allowed.some(s => !scopes.includes(s) && s !== 'https://www.googleapis.com/auth/userinfo.email')) {
      throw invalid('Unexpected Google permissions')
    }
    const verified = await client.verifyIdToken({ idToken: tokens.id_token, audience: credentials.clientId })
    const payload = verified.getPayload()
    if (!valid() || !payload?.sub || !payload.email || !payload.email_verified ||
      (payload as { nonce?: string }).nonce !== nonce) throw invalid(expired)
    grant = { subject: payload.sub, email: payload.email, token: tokens.refresh_token }
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
    const text = { 'Content-Type': 'text/plain; charset=utf-8' }
    const reject = (reason: string) => {
      console.warn('[google-oauth] rejected reason=' + reason)
      return res.writeHead(403, text).end('Sign-in unavailable. Return to FamilyHub Settings.')
    }
    const raw = req.url ?? ''
    if (!valid() || !redirect) return reject('inactive')
    if (consumed) return reject('consumed')
    if (req.headers.host !== new URL(redirect).host) return reject('host_mismatch')
    if (raw.length > 8192) return reject('url_length')
    if (origin && raw === start && binding) return reject('already_bound')
    // The one-use invitation stays in the fragment. The browser binds it to a
    // secure host-only cookie before leaving the protected companion origin.
    if (origin && raw === start && !binding) {
      if (req.method === 'GET') {
        const script = random()
        // no-referrer would turn the native form POST's Origin into "null".
        res.setHeader('Referrer-Policy', 'same-origin')
        res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://accounts.google.com; script-src 'nonce-" + script + "'")
        return res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(
          '<meta name="viewport" content="width=device-width"><form method="post"><input type="hidden" name="ticket">' +
          '<button>Continue to Google</button></form><script nonce="' + script + '">' +
          'document.querySelector("input").value=location.hash.slice(1);history.replaceState(null,"",location.pathname)</script>')
      }
      if (req.method !== 'POST') return reject('method')
      if (!req.headers.origin) return reject('origin_missing')
      if (req.headers.origin === 'null') return reject('origin_null')
      if (req.headers.origin !== origin) return reject('origin_mismatch')
      if (req.headers['content-type'] !== 'application/x-www-form-urlencoded') return reject('content_type')
      const length = req.headers['content-length']
      if (length !== undefined && length !== String(ticket.length + 7)) return reject('body_length')
      req.setTimeout(10000, () => req.destroy())
      let body = ''
      for await (const chunk of req) {
        body += chunk
        if (body.length > 64) return reject('body_length')
      }
      if (!valid() || binding || body !== 'ticket=' + ticket) return reject('invalid_invitation')
      binding = random()
      res.setHeader('Set-Cookie', cookie + '=' + binding + '; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=300')
      return res.writeHead(303, { Location: authUrl() }).end()
    }
    const expected = origin ? callback : '/'
    if (req.method !== 'GET' || !raw.startsWith(expected + '?')) return reject('callback_request')
    const params = new URLSearchParams(raw.slice(expected.length + 1))
    if (params.getAll('state').length !== 1 || params.get('state') !== state) return reject('state_mismatch')
    if (origin && (!binding || !req.headers.cookie?.split(/;\s*/).includes(cookie + '=' + binding))) return reject('browser_binding')
    consumed = true
    server?.close()
    if (origin) res.setHeader('Set-Cookie', cookie + '=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0')
    try {
      if (params.has('error') || params.getAll('code').length !== 1 || !params.get('code')) throw invalid(expired)
      await exchange(params.get('code')!)
      return res.writeHead(200, text).end('Google sign-in verified. Confirm the account on the kitchen dashboard.')
    } catch {
      failure = 'Google sign-in failed. Check consent, scopes, client settings and connectivity, then retry.'
      return reject(params.has('error') ? 'consent_error' : 'exchange_failed')
    }
  }

  async function begin() {
    if (!valid()) throw invalid(expired)
    if (origin) {
      redirect = origin + callback
      return { id, link: origin + start + '#' + ticket }
    }
    await new Promise<void>((resolve, reject) => {
      server = createServer((req, res) => { void handle(req, res).catch(() => res.destroy()) })
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server?.address()
    if (!valid() || !address || typeof address === 'string') throw invalid(expired)
    redirect = 'http://127.0.0.1:' + address.port
    await shell.openExternal(authUrl())
    return { id, link: null }
  }

  function result() {
    if (!valid() || failure) throw invalid(failure ?? expired)
    return grant
  }
  return { begin, result, handle, cancel, id, valid, credentials }
}
