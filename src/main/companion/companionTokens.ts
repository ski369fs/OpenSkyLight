import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import type { SettingsService } from '../services/settingsService'

const STORE_KEY = 'companion.tokens.v1'
const LIMIT_KEY = 'internal.companion.pairFailures.v1'
const LIFETIME = 5 * 60_000
const WINDOW = 10 * 60_000
const MAX_FAILURES = 10
const MAX_GUESSES = 5
/** Oldest pairings are pruned past this — a household has nowhere near 20 phones. */
const MAX_TOKENS = 20

export function pairingCode(value = randomInt(1_000_000)): string {
  return String(value).padStart(6, '0')
}

/** Only device credential hashes and failed attempt timestamps persist. */
export function createCompanionTokens(settings: Pick<SettingsService, 'getRaw' | 'setRaw' | 'deleteRaw'>) {
  let pending: { code: string; secret: string; expiresAt: number; attempts: number } | undefined
  let lastCode: string | undefined

  function invite() {
    let code = pairingCode()
    while (code === lastCode) code = pairingCode()
    lastCode = code
    const secret = randomBytes(32).toString('base64url')
    const expiresAt = Date.now() + LIFETIME
    pending = { code, secret, expiresAt, attempts: 0 }
    return { code, secret, expiresAt }
  }

  function cancel() {
    pending = undefined
  }

  // Single main-process owner. Never yield between checking and consuming either proof.
  function redeem(proof: unknown) {
    const now = Date.now()
    if (!pending || now >= pending.expiresAt || now < pending.expiresAt - LIFETIME) {
      cancel()
      return { status: 400 } as const
    }
    // One rolling budget for every client, independent of IP, proxy headers and regeneration.
    const stored: unknown = JSON.parse(settings.getRaw(LIMIT_KEY) ?? '[]')
    if (!Array.isArray(stored) || !stored.every(Number.isSafeInteger)) throw new Error('Invalid pairing budget')
    const failures = stored.filter(at => at > now - WINDOW)
    if (failures.length >= MAX_FAILURES || pending.attempts >= MAX_GUESSES) return { status: 429 } as const
    const expected = typeof proof === 'string' && proof.length === 6 ? pending.code : pending.secret
    if (typeof proof !== 'string' || Buffer.byteLength(proof) !== expected.length ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(expected))) {
      pending.attempts++
      failures.push(now)
      settings.setRaw(LIMIT_KEY, JSON.stringify(failures))
      return { status: failures.length >= MAX_FAILURES || pending.attempts >= MAX_GUESSES ? 429 : 400 } as const
    }
    cancel()
    return { status: 200, token: issue() } as const
  }

  function readHashes(): string[] {
    const raw = settings.getRaw(STORE_KEY)
    if (!raw) return []
    try {
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter((h) => typeof h === 'string') : []
    } catch {
      return []
    }
  }

  const hashOf = (token: string): string => createHash('sha256').update(token, 'utf8').digest('hex')

  /** Mint a new token; returns the plaintext exactly once. Older pairings stay valid. */
  function issue(): string {
    const token = randomBytes(32).toString('base64url')
    const hashes = [...readHashes(), hashOf(token)].slice(-MAX_TOKENS)
    settings.setRaw(STORE_KEY, JSON.stringify(hashes))
    return token
  }

  function verify(token: string): boolean {
    if (typeof token !== 'string' || token.length === 0 || token.length > 128) return false
    const candidate = Buffer.from(hashOf(token), 'hex')
    let valid = false
    for (const stored of readHashes()) {
      const buf = Buffer.from(stored, 'hex')
      if (buf.length === candidate.length && timingSafeEqual(buf, candidate)) valid = true
    }
    return valid
  }

  function revokeAll(): void {
    cancel()
    settings.deleteRaw(STORE_KEY)
  }

  function count(): number {
    return readHashes().length
  }

  return { invite, redeem, cancel, issue, verify, revokeAll, count }
}

export type CompanionTokens = ReturnType<typeof createCompanionTokens>
