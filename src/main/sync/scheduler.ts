import { retry } from './retry'
import { activeCalendar, current } from '../services/calendarPolicy'
import type { createDiscovery } from './googleDiscovery'
import { and, eq, isNull } from 'drizzle-orm'
import type { AppDb } from '../db/client'
import { calendars } from '../db/schema'
import type { GoogleAuth } from './googleAuth'
import type { GoogleSync } from './googleSync'
import { httpStatus } from './googleSync'
import type { IcsSync } from './icsSync'
import type { OutboxWorker } from './outboxWorker'

const GOOGLE_INTERVAL_MS = 60_000
const ICS_EVERY_N_TICKS = 30 // ≈ every 30 minutes

export interface SyncStatus {
  state: 'idle' | 'syncing' | 'error'
  lastError: string | null
  calendars: { id: string; name: string; provider: string; lastSyncedAt: string | null; syncError: string | null }[]
}

export function createSyncManager(deps: {
  db: AppDb
  discovery?: ReturnType<typeof createDiscovery>
  paused?: () => boolean
  auth: GoogleAuth
  google: GoogleSync
  outbox: OutboxWorker
  ics: IcsSync
  broadcast: (channel: string, payload: unknown) => void
}) {
  const { db, auth, google, outbox, ics, broadcast } = deps
  let running = false
  let queued = false
  let includeFeeds = false
  let stopped = false
  let boot: NodeJS.Timeout | null = null
  let state: SyncStatus['state'] = 'idle'
  let lastError: string | null = null
  let tickCount = 0
  let timer: NodeJS.Timeout | null = null

  function setState(next: SyncStatus['state'], message?: string): void {
    state = next
    if (next === 'error') lastError = message ?? lastError
    if (next === 'idle') lastError = null
    broadcast('push:syncStatus', { state, message: lastError ?? undefined })
  }

  async function tick(opts: { ics: boolean }): Promise<void> {
    if (deps.paused?.() || stopped) return
    if (running) {
      queued = true
      includeFeeds ||= opts.ics
      return
    }
    running = true
    let anyChange = false
    let anyError: string | null = null
    setState('syncing')
    try {
      const refresh = deps.discovery?.refresh()
      if (refresh) {
        try {
          await refresh
          if (!deps.paused?.()) broadcast('push:dataChanged', { domain: 'calendars' })
        } catch {
          anyError = 'Calendar refresh failed. Previous metadata retained.'
        }
      }
      if (deps.paused?.()) return
      // Two independent calendars at most. Each owns a serial push/pull lane.
      const waiting = db.select().from(calendars)
        .where(and(activeCalendar, eq(calendars.provider, 'google'))).all()
      async function lane() {
        while (!deps.paused?.() && !stopped) {
          const cal = waiting.shift()
          if (!cal) return
          if (!current(db, cal) || (cal.retryAt && cal.retryAt > new Date().toISOString())) continue
          try {
            anyChange = (await outbox.drain(cal)) || anyChange
            if (deps.paused?.() || stopped || !current(db, cal)) continue
            const live = db.select().from(calendars).where(eq(calendars.id, cal.id)).get()!
            if (live.retryAt && live.retryAt > new Date().toISOString()) continue
            anyChange = (await google.pullCalendar(cal)) || anyChange
          } catch (err) {
            if (deps.paused?.() || !current(db, cal)) continue
            const { next, message } = retry(err, cal.failures)
            anyError = message
            db.update(calendars).set({ syncError: message, failures: cal.failures + 1, retryAt: next })
              .where(eq(calendars.id, cal.id)).run()
            if (httpStatus(err) === 401 && cal.googleAccountId) {
              auth.markAuthError(cal.googleAccountId, 'Sign-in expired — reconnect this account')
            }
          }
        }
      }
      await Promise.all([lane(), lane()])
      // 3. ICS feeds on the slow cadence
      if (opts.ics) {
        const icsCals = db
          .select()
          .from(calendars)
          .where(and(eq(calendars.provider, 'ics'), isNull(calendars.deletedAt)))
          .all()
        for (const cal of icsCals) {
          if (deps.paused?.()) return
          try {
            anyChange = (await ics.pullFeed(cal)) || anyChange
          } catch (err) {
            if (deps.paused?.()) return
            const message = err instanceof Error ? err.message : 'feed failed'
            anyError = message
            db.update(calendars).set({ syncError: message }).where(eq(calendars.id, cal.id)).run()
          }
        }
      }
    } finally {
      running = false
      const again = queued
      const ics = includeFeeds
      queued = includeFeeds = false
      if (deps.paused?.() || stopped) state = 'idle'
      else {
        if (anyChange) broadcast('push:dataChanged', { domain: 'events' })
        broadcast('push:dataChanged', { domain: 'calendars' })
        setState(anyError ? 'error' : 'idle', anyError ?? undefined)
        if (again) void tick({ ics })
      }
    }
  }

  function start(): void {
    if (timer) return
    // first run shortly after boot, with ICS included
    stopped = false
    boot = setTimeout(() => void tick({ ics: true }), 3_000)
    timer = setInterval(() => {
      tickCount += 1
      void tick({ ics: tickCount % ICS_EVERY_N_TICKS === 0 })
    }, GOOGLE_INTERVAL_MS)
  }

  function stop(): void {
    stopped = true
    if (boot) clearTimeout(boot)
    if (timer) clearInterval(timer)
    timer = null
  }

  /** Manual "Sync now" — also used right after connecting/selecting calendars. */
  function syncNow(): void {
    stopped = false
    void tick({ ics: true })
  }

  function getStatus(): SyncStatus {
    const rows = db
      .select()
      .from(calendars)
      .where(and(activeCalendar, isNull(calendars.deletedAt)))
      .all()
      .filter((c) => c.provider !== 'local')
    return {
      state,
      lastError,
      calendars: rows.map((c) => ({
        id: c.id,
        name: c.name,
        provider: c.provider,
        lastSyncedAt: c.lastSyncedAt,
        syncError: c.syncError
      }))
    }
  }

  async function refreshCalendars(reset = false) {
    if (reset) deps.discovery?.reset()
    await deps.discovery?.refresh(true)
    if (!deps.paused?.()) {
      broadcast('push:dataChanged', { domain: 'calendars' })
      syncNow()
    }
  }

  return { start, stop, syncNow, getStatus, refreshCalendars }
}

export type SyncManager = ReturnType<typeof createSyncManager>
