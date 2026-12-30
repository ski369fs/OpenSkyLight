import { activeCalendar, current, editable } from '../services/calendarPolicy'
import { collision, matchesInstance, resolveInstance, type Block } from './googleInstance'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { DateTime } from 'luxon'
import type { AppDb } from '../db/client'
import { calendars, eventPeople, events } from '../db/schema'
import type { GoogleSync } from './googleSync'
import { httpStatus } from './googleSync'
import { rowToGResource, type GEventItem } from './googleMap'

type EventRow = typeof events.$inferSelect

/**
 * Push engine. The `dirty` flag on event rows IS the outbox: every local
 * mutation sets it; this worker drains dirty rows for Google-backed calendars.
 * The operation is derived from row state (tombstone / missing provider id / etc.).
 */
export function createOutboxWorker(deps: {
  db: AppDb
  sync: GoogleSync
  paused?: () => boolean
  onConflict: (title: string) => void
}) {
  const { db, sync } = deps
  // transient retry state, in memory only
  const retries = new Map<string, { attempts: number; nextAtMs: number }>()

  function personIdsFor(eventId: string): string[] {
    return db
      .select()
      .from(eventPeople)
      .where(eq(eventPeople.eventId, eventId))
      .all()
      .map((r) => r.personId)
  }

  /** Clear dirty only if the row wasn't touched again while we were pushing. */
  function finishRow(row: EventRow, patch: Partial<typeof events.$inferInsert>): void {
    db.update(events)
      .set({ ...patch, dirty: false })
      .where(and(eq(events.id, row.id), eq(events.updatedAt, row.updatedAt), isNull(events.blockedReason)))
      .run()
    retries.delete(row.id)
  }

  async function pushRow(cal: typeof calendars.$inferSelect, row: EventRow): Promise<void> {
    const master = row.recurringEventId ? db.select().from(events).where(eq(events.id, row.recurringEventId)).get() : undefined
    const valid = () => !deps.paused?.() && current(db, cal, true) && !!db.select({ id: events.id }).from(events)
      .where(and(eq(events.id, row.id), eq(events.dirty, true), eq(events.updatedAt, row.updatedAt), isNull(events.blockedReason))).get()
    const block = (blockedReason: Block) => {
      db.update(events).set({ blockedReason }).where(and(eq(events.id, row.id), eq(events.dirty, true),
        isNull(events.blockedReason))).run()
    }
    if (!valid()) return
    const client = sync.api(cal.googleAccountId!, valid)
    async function mutate<T>(request: () => Promise<T>) {
      try { return await request() } catch (error) {
        const status = httpStatus(error)
        if (master && (!valid() || !status || status >= 500)) block('remote_mutation_uncertain')
        throw error
      }
    }
    const calendarId = cal.googleCalendarId!
    const deleting = row.deletedAt || row.status === 'cancelled'
    let id = row.providerEventId
    if (row.recurringEventId) {
      if (!master) return block('remote_instance_unresolved')
      if (!master.providerEventId && master.dirty) return
      let match
      try {
        match = await resolveInstance(client, calendarId, master, row, valid)
      } catch (error) {
        const status = httpStatus(error)
        if (valid() && (status === 404 || status === 410)) return block('remote_instance_unresolved')
        throw error
      }
      if (!match || !valid()) return
      if ('reason' in match) return block(match.reason)
      const live = db.select().from(events).where(eq(events.id, master.id)).get()
      if (!live || live.deletedAt || live.blockedReason || live.updatedAt !== master.updatedAt ||
          live.providerEventId !== master.providerEventId || collision(db, master, master.providerEventId!)) {
        return block('remote_instance_identity_conflict')
      }
      id = match.id
    }
    if (id && collision(db, row, id)) return block('remote_instance_identity_conflict')
    if (!valid()) return
    if (deleting) {
      if (id) {
        try {
          const result = await mutate(() => client.events.delete({ calendarId, eventId: id! },
            { retry: false, headers: row.etag ? { 'If-Match': row.etag } : {} }))
          const body = result.data as unknown as GEventItem | undefined
          if (!valid() || (result.status !== 204 && !body?.id) || (body && Object.keys(body).length &&
            (body.id !== id || (master && !matchesInstance(master, row.originalStartAt!, body))))) {
            return block('remote_mutation_uncertain')
          }
        } catch (err) {
          const status = httpStatus(err)
          if (status !== 404 && status !== 410) throw err
          if (master) return block('remote_instance_unresolved')
        }
      }
      if (!valid() || (id && collision(db, row, id))) return block('remote_mutation_uncertain')
      finishRow(row, { providerEventId: id })
      return
    }
    const resource = rowToGResource({ ...row, personIds: personIdsFor(row.id) })
    if (master && id) {
      delete (resource as Record<string, unknown>).recurrence
      const result = await mutate(() => client.events.patch({ calendarId, eventId: id!, requestBody: resource },
        { retry: false, headers: row.etag ? { 'If-Match': row.etag } : {} }))
      if (!valid() || result.data?.id !== id || result.data.status === 'cancelled' ||
          !matchesInstance(master, row.originalStartAt!, result.data) || collision(db, row, id)) {
        return block('remote_mutation_uncertain')
      }
      finishRow(row, { providerEventId: id, etag: result.data.etag ?? null })
      return
    }

    // 3. Creates
    if (!row.providerEventId) {
      const res = await client.events.insert({ calendarId, requestBody: resource })
      if (!valid() || !res.data.id || collision(db, row, res.data.id)) return block('remote_mutation_uncertain')
      finishRow(row, {
        providerEventId: res.data.id ?? null,
        etag: res.data.etag ?? null,
        icalUid: res.data.iCalUID ?? null
      })
      return
    }

    // 4. Updates
    const res = await client.events.patch(
      { calendarId, eventId: row.providerEventId, requestBody: resource },
      row.etag ? { headers: { 'If-Match': row.etag } } : undefined
    )
    if (!valid() || res.data.id !== id) return block('remote_mutation_uncertain')
    finishRow(row, { etag: res.data.etag ?? null })
  }

  /** 412: someone changed the event remotely while we held a local edit. Last writer wins. */
  async function resolveConflict(cal: typeof calendars.$inferSelect, row: EventRow): Promise<void> {
    const client = sync.api(cal.googleAccountId!)
    const remote = await client.events.get({ calendarId: cal.googleCalendarId!, eventId: row.providerEventId! })
    if (!current(db, cal, true) || deps.paused?.()) return
    if (remote.data.status === 'cancelled' || remote.data.id !== row.providerEventId) {
      db.update(events).set({ blockedReason: 'remote_series_cancelled' }).where(eq(events.id, row.id)).run()
      return
    }
    const remoteUpdated = remote.data.updated ? DateTime.fromISO(remote.data.updated) : null
    const localUpdated = DateTime.fromISO(row.updatedAt)

    if (remoteUpdated && remoteUpdated > localUpdated) {
      // remote wins: drop the local edit, let the next pull apply the remote state
      finishRow(row, { etag: null })
      db.update(calendars).set({ syncToken: null }).where(eq(calendars.id, cal.id)).run()
      deps.onConflict(row.title)
    } else {
      // local wins: retry with the fresh etag
      db.update(events).set({ etag: remote.data.etag ?? null }).where(eq(events.id, row.id)).run()
    }
  }

  /** Returns true if any row was pushed (i.e. remote state changed). */
  async function drain(): Promise<boolean> {
    const googleCals = db
      .select()
      .from(calendars)
      .where(and(activeCalendar, eq(calendars.provider, 'google')))
      .all()
    if (googleCals.length === 0) return false

    let pushedAny = false
    const nowMs = DateTime.utc().toMillis()
    for (const cal of googleCals) {
      if (!editable(cal)) continue
      const dirtyRows = db
        .select()
        .from(events)
        .where(and(eq(events.calendarId, cal.id), eq(events.dirty, true), isNull(events.blockedReason)))
        .orderBy(asc(events.updatedAt))
        .all()
      // masters before exceptions so new series get provider ids first
      dirtyRows.sort((a, b) => Number(a.recurringEventId !== null) - Number(b.recurringEventId !== null))

      for (const row of dirtyRows) {
        if (deps.paused?.()) return pushedAny
        const retry = retries.get(row.id)
        if (retry && retry.nextAtMs > nowMs) continue
        try {
          await pushRow(cal, row)
          pushedAny = true
        } catch (err) {
          const status = httpStatus(err)
          if (deps.paused?.() || !current(db, cal, true)) return pushedAny
          if (status === 412 && row.recurringEventId) {
            db.update(events).set({ blockedReason: 'remote_instance_identity_conflict' }).where(eq(events.id, row.id)).run()
          } else if (status === 412) {
            if (deps.paused?.()) return pushedAny
            await resolveConflict(cal, row).catch(() => undefined)
            pushedAny = true
          } else {
            const attempts = (retry?.attempts ?? 0) + 1
            const backoffMs = Math.min(2 ** attempts * 30_000, 30 * 60_000)
            retries.set(row.id, { attempts, nextAtMs: nowMs + backoffMs })
            db.update(calendars)
              .set({ syncError: 'Google calendar write failed' })
              .where(eq(calendars.id, cal.id))
              .run()
            if (status === 401 || status === 403 || status === 429) break // stop hammering this calendar
          }
        }
      }
    }
    return pushedAny
  }

  return { drain }
}

export type OutboxWorker = ReturnType<typeof createOutboxWorker>
