import type { IncomingMessage, ServerResponse } from 'node:http'
import { eq } from 'drizzle-orm'
import type { AppDb } from '../db/client'
import { googleAccounts } from '../db/schema'
import type { SettingsService } from '../services/settingsService'
import { uuidv7 } from '@shared/uuid'
import { AppError, invalid, notFound } from '../services/errors'
import { createGoogleFlow, googleOrigin, oauthClient, scopes, type Credentials } from './googleFlow'
import { googleVault } from './googleSecrets'

const KEY_CLIENT_ID = 'google.clientId'
const KEY_CLIENT_SECRET = 'google.clientSecretEnc'
const expired = 'Google access expired. Reconnect in Settings.'
const lost = 'Cannot read saved Google credentials. Restore the original key or reconnect this account.'

export function createGoogleAuth(db: AppDb, settings: SettingsService,
  signal: () => AbortSignal = () => new AbortController().signal) {
  const origin = process.env.OSL_GOOGLE_ORIGIN
  const vault = googleVault()
  let flow: ReturnType<typeof createGoogleFlow> | undefined
  let session = new AbortController()

  function guard() {
    if (signal().aborted) throw invalid('Google authorization is paused')
  }

  function getCredentials(): Credentials | null {
    const clientId = settings.getRaw(KEY_CLIENT_ID)
    const secret = settings.getRaw(KEY_CLIENT_SECRET)
    if (!clientId || !secret) return null
    try {
      return { clientId, clientSecret: vault.open(Buffer.from(secret, 'base64'), 'client:' + clientId) }
    } catch {
      throw new AppError('STORAGE', lost)
    }
  }

  function primary() {
    return db.select().from(googleAccounts).where(eq(googleAccounts.primary, true)).get()
  }

  function status() {
    guard()
    const active = primary()
    const accounts = active ? [{ id: active.id, email: active.email, error: active.lastRefreshError }] : []
    let notice: string | null = null
    let configured = false
    let storage: 'key' | 'system' | 'unavailable' = 'unavailable'
    try {
      googleOrigin(origin)
      const backend = vault.check()
      configured = !!getCredentials()
      storage = backend
      if (!active && db.select({ id: googleAccounts.id }).from(googleAccounts).get()) {
        notice = 'Previous calendars are paused. Sign in with the account you want to use.'
      }
    } catch (err) {
      notice = err instanceof AppError ? err.message : lost
    }
    return { accounts, notice, configured, storage, web: origin !== undefined }
  }

  function cancel() {
    flow?.cancel()
    flow = undefined
  }

  async function connect(input?: Credentials) {
    guard()
    const base = googleOrigin(origin)
    vault.check()
    const creds = input ?? getCredentials()
    if (!creds) throw invalid('Enter Google client credentials first')
    cancel()
    const pending = createGoogleFlow(base, creds, signal())
    flow = pending
    try {
      return await pending.begin()
    } catch {
      pending.cancel()
      throw invalid('Unable to start Google sign-in. Check the browser and OAuth configuration.')
    }
  }

  async function handleWeb(req: IncomingMessage, res: ServerResponse) {
    if (!origin || !flow?.valid() || signal().aborted) {
      console.warn('[google-oauth] rejected reason=inactive')
      res.writeHead(403, {
        'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer',
        'X-Content-Type-Options': 'nosniff', 'Content-Type': 'text/plain; charset=utf-8'
      }).end('Sign-in unavailable. Return to FamilyHub Settings.')
      return
    }
    await flow.handle(req, res)
  }

  function review(id: string) {
    guard()
    if (!flow || id !== flow.id) throw invalid('Start a new sign-in')
    const grant = flow.result()
    if (!grant) return null
    const active = primary()
    const accounts = db.select().from(googleAccounts).all()
    const exact = accounts.find(a => a.subject === grant.subject)
    const legacy = accounts.filter(a => !a.subject && a.email.toLowerCase() === grant.email.toLowerCase())
    if (!exact && legacy.length > 1) throw invalid('Multiple legacy bindings need owner review')
    const match = exact ?? legacy[0]
    return { email: grant.email, replacing: !!active && active.id !== match?.id, accountId: match?.id }
  }

  function confirm(id: string, email: string, replace: boolean) {
    const change = review(id)
    const grant = flow?.result()
    if (!change || !flow || !grant || change.email !== email || change.replacing !== replace) {
      throw invalid('Review and approve the Google identity first')
    }
    const accountId = change.accountId ?? uuidv7()
    const { clientId, clientSecret } = flow.credentials
    const secret = vault.seal(clientSecret, 'client:' + clientId)
    const token = vault.seal(grant.token, 'refresh:' + accountId)
    const record = {
      primary: true, subject: grant.subject, email, refreshTokenEnc: token,
      scopes: scopes.join(' '), lastRefreshError: null, connectedAt: new Date().toISOString()
    }
    guard()
    db.transaction(tx => {
      // Never transfer another account's calendars or pending edits.
      tx.update(googleAccounts).set({ primary: false, refreshTokenEnc: null })
        .where(eq(googleAccounts.primary, true)).run()
      if (change.accountId) tx.update(googleAccounts).set(record).where(eq(googleAccounts.id, accountId)).run()
      else tx.insert(googleAccounts).values({ ...record, id: accountId }).run()
      settings.setRaw(KEY_CLIENT_ID, clientId)
      settings.setRaw(KEY_CLIENT_SECRET, secret.toString('base64'))
      settings.deleteRaw('google.secretNotice')
    })
    endSession()
  }

  function endSession() {
    cancel()
    session.abort()
    session = new AbortController()
  }

  function markAuthError(accountId: string, message: string | null) {
    if (signal().aborted || primary()?.id !== accountId) return
    if (primary()?.lastRefreshError === expired) return
    db.update(googleAccounts).set({ lastRefreshError: message }).where(eq(googleAccounts.id, accountId)).run()
  }

  function getAuthedClient(accountId: string, permitted = () => true) {
    guard()
    const account = primary()
    if (!account || account.id !== accountId) throw notFound('Google account')
    if (!account.refreshTokenEnc || account.lastRefreshError === expired) throw invalid(expired)
    const creds = getCredentials()
    if (!creds) throw invalid('Google credentials missing')
    const purpose = 'refresh:' + accountId
    let refresh: string
    try {
      refresh = vault.open(Buffer.from(account.refreshTokenEnc), purpose)
    } catch {
      markAuthError(accountId, lost)
      throw invalid(lost)
    }
    const lease = AbortSignal.any([signal(), session.signal])
    const valid = () => {
      const current = primary()
      return !lease.aborted && permitted() && current?.id === accountId && current.lastRefreshError !== expired
    }
    const client = oauthClient(creds, lease, valid, () => markAuthError(accountId, expired))
    client.setCredentials({ refresh_token: refresh })
    client.on('tokens', tokens => {
      if (!valid()) return
      if (tokens.refresh_token) {
        const updated = vault.seal(tokens.refresh_token, purpose)
        db.update(googleAccounts).set({ refreshTokenEnc: updated }).where(eq(googleAccounts.id, accountId)).run()
      }
      markAuthError(accountId, null)
    })
    return client
  }

  function disconnect(accountId: string) {
    guard()
    if (primary()?.id !== accountId) throw notFound('Google account')
    db.update(googleAccounts).set({ primary: false, refreshTokenEnc: null }).where(eq(googleAccounts.id, accountId)).run()
    endSession()
  }

  return { status, connect, handleWeb, review, confirm, cancel, getAuthedClient, markAuthError, disconnect }
}

export type GoogleAuth = ReturnType<typeof createGoogleAuth>

export function assertHttpsUrl(url: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw invalid('Not a valid URL')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw invalid('Feed URLs must be http(s)')
  }
}
