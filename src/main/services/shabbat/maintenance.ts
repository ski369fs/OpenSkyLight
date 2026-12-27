import type { DateTime } from 'luxon'
import type { SettingsService } from '../settingsService'
import type { readHebcalPublication } from './providers'
import { refreshOpportunities } from './resolve'

const minute = 60_000
const prefix = 'internal.shabbat.retrieval.v1.'
type Transport = Parameters<typeof readHebcalPublication>[0]

interface Retrieval {
  attempted?: number
  success?: number
  retry?: number
  freshUntil?: number
  etag?: string
  lastModified?: string
  failures?: number
  window?: number
  attemptsInWindow?: number
}

export function retrieval(settings: SettingsService, provider: 'hebcal' | 'ksym', scope: string, target: string) {
  const key = prefix + provider + scope + target
  const limitKey = prefix + provider + '.blockedUntil'
  const state: Retrieval = JSON.parse(settings.getRaw(key) ?? '{}')
  const blockedUntil = Number(settings.getRaw(limitKey) ?? 0)
  const earliest = Math.max(blockedUntil, state.retry ?? 0, state.freshUntil ?? 0)
  const save = () => settings.setRaw(key, JSON.stringify(state))

  function begin(ms: number, entry?: string) {
    // Reserve before I/O so an interrupted process does not replay a burst on restart.
    state.attempted = ms
    if (entry) {
      const window = refreshOpportunities(entry, false).filter(t => Date.parse(t) <= ms).length
      state.attemptsInWindow = window === state.window ? (state.attemptsInWindow ?? 0) + 1 : 1
      state.window = window
    }
    state.retry = ms + 15 * minute
    save()
  }

  function headers(response: Response, ms: number) {
    const h = response.headers
    const retry = h.get('retry-after')?.trim()
    const until = retry && /^\d+$/.test(retry) ? ms + Number(retry) * 1000 : Date.parse(retry ?? '')
    const minimum = response.status === 429 ? ms + 60 * minute : 0
    const limit = Math.max(minimum, Number.isFinite(until) ? until : 0)
    if (limit > ms) settings.setRaw(limitKey, String(limit))
    const control = h.get('cache-control') ?? ''
    if (/\bno-store\b/i.test(control)) {
      delete state.etag
      delete state.lastModified
      delete state.freshUntil
      save()
      throw new Error('Provider does not allow persistent storage')
    }
    if (response.status !== 200 && response.status !== 304) return
    const age = Number(h.get('age') ?? 0)
    const max = control.match(/\bmax-age\s*=\s*"?(\d+)/i)
    const expires = max ? ms + (Number(max[1]) - age) * 1000 : Date.parse(h.get('expires') ?? '')
    state.freshUntil = !/\bno-cache\b/i.test(control) && Number.isFinite(expires) ? expires : undefined
  }

  async function run(request: Transport, signal: AbortSignal, now: () => DateTime, entry: string | undefined,
    validate: (transport: Transport) => Promise<void>) {
    begin(now().toMillis(), entry)
    let transient = true
    try {
      await validate(async (url, init) => {
        signal.throwIfAborted()
        const response = await request(url, { ...init,
          signal: init.signal ? AbortSignal.any([signal, init.signal]) : signal })
        transient = response.status === 429 || response.status >= 500
        headers(response, now().toMillis())
        return response
      })
      state.success = now().toMillis()
      state.failures = 0
      delete state.retry
    } catch (error) {
      state.failures = Math.min((state.failures ?? 0) + 1, 6)
      state.retry = now().toMillis() + 15 * minute * (provider === 'ksym' ? 1 : 2 ** (state.failures - 1))
      if (!transient) state.attemptsInWindow = 2
      throw error
    } finally {
      save()
    }
  }

  return { state, blockedUntil, earliest, run }
}

export function nextCheck(entry: string, complete: boolean, local: DateTime,
  record: ReturnType<typeof retrieval>, cutoff: number) {
  const windows = refreshOpportunities(entry, complete).map(t => Date.parse(t))
  const now = local.toMillis()
  const { attempted = 0, retry, attemptsInWindow = 0 } = record.state
  // Coalesce missed opportunities. Retry outages at a bounded rate within the window.
  const due = windows.filter(t => t <= now).length
  const consumed = record.state.window ?? 0
  const next = due > consumed || (due && due === consumed && retry && attemptsInWindow < 2)
    ? now : windows[Math.max(due, consumed)]
  if (!next) return
  const time = Math.max(next, record.earliest, attempted + 15 * minute)
  if (time < cutoff) return time
}
