import { calendar as createCalendarClient, type calendar_v3 } from '@googleapis/calendar'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { DateTime } from 'luxon'
import type { AppDb } from '../db/client'
import { calendars, eventPeople, events, people, syncOutbox } from '../db/schema'
import type { GoogleAuth } from './googleAuth'
import { gItemToMapped, type GEventItem, type MappedEvent } from './googleMap'
import { uuidv7 } from '@shared/uuid'
import { isoUtc } from '@shared/dates'
import { current } from '../services/calendarPolicy'
import { notFound } from '../services/errors'

type CalendarRow = typeof calendars.$inferSelect

export function httpStatus(err: unknown): number | null {
  const e = err as { status?: number; code?: number | string; response?: { status?: number } }
  if (typeof e?.status === 'number') return e.status
  if (typeof e?.response?.status === 'number') return e.response.status
  if (typeof e?.code === 'number') return e.code
  return null
}

export function createGoogleSync(deps: { db: AppDb; auth: GoogleAuth; deviceTz: () => string; signal?: () => AbortSignal }) {
  const { db, auth } = deps

  function api(accountId: string, permitted?: () => boolean): calendar_v3.Calendar {
    deps.signal?.().throwIfAborted()
    // cast: @googleapis/calendar bundles its own google-auth-library typings,
    // which are structurally identical but nominally incompatible
    const client = auth.getAuthedClient(accountId, permitted) as unknown as calendar_v3.Options['auth']
    return createCalendarClient({ version: 'v3', auth: client })
  }

  /** Pull changes for one Google calendar. Returns true if anything changed locally. */
  async function pullCalendar(cal: CalendarRow): Promise<boolean> {
    if (!cal.googleAccountId || !cal.googleCalendarId) throw notFound('Google calendar binding')
    const permitted = () => current(db, cal) && !deps.signal?.().aborted
    if (!permitted()) return false
    const client = api(cal.googleAccountId, permitted)
    const originalToken = cal.syncToken
    let fullSync = !originalToken

    const items: GEventItem[] = []
    for (;;) {
      const pages = new Set<string>()
      const ids = new Set<string>()
      let pageToken: string | undefined
      try {
        for (;;) {
          if (!permitted()) return false
          const { data } = await client.events.list({
            calendarId: cal.googleCalendarId, singleEvents: false, showDeleted: true, maxResults: 250,
            pageToken, ...(!fullSync && originalToken ? { syncToken: originalToken } : {})
          }, { signal: deps.signal?.(), retry: false })
          if (!permitted()) return false
          if (!Array.isArray(data.items)) throw Error('Incomplete Google event page')
          for (const item of data.items) {
            if (!item?.id || ids.has(item.id) || (item.recurringEventId && !item.originalStartTime)) {
              throw Error('Ambiguous Google event page')
            }
            ids.add(item.id)
            items.push(item)
          }
          if (data.nextPageToken) {
            pageToken = data.nextPageToken
            if (typeof pageToken !== 'string' || pages.has(pageToken) || data.nextSyncToken || pages.size >= 1000) {
              throw Error('Invalid Google pagination')
            }
            pages.add(pageToken)
            continue
          }
          const token = data.nextSyncToken
          if (typeof token !== 'string' || !token.trim()) throw Error('Missing Google sync token')
          return db.transaction(tx => {
            const live = tx.select().from(calendars).where(eq(calendars.id, cal.id)).get()
            if (!permitted() || live?.syncToken !== originalToken) return false
            const changed = applyItems(cal, items, fullSync)
            tx.update(calendars).set({ syncToken: token, lastSyncedAt: isoUtc(DateTime.utc()),
              syncError: null, retryAt: null, failures: 0 }).where(eq(calendars.id, cal.id)).run()
            return changed
          })
        }
      } catch (err) {
        if (!permitted()) return false
        if (fullSync || ![400, 410].includes(httpStatus(err) ?? 0)) throw err
        // Keep the old token and cache until every replacement page validates.
        items.length = 0
        fullSync = true
      }
    }
  }

  /** Apply pulled items to the local store. Masters first, then exception instances. */
  function applyItems(cal: CalendarRow, items: GEventItem[], fullSync: boolean): boolean {
    if (items.length === 0 && !fullSync) return false
    const deviceTz = cal.googleZone ?? deps.deviceTz()
    const knownPeople = new Set(db.select({ id: people.id }).from(people).all().map((p) => p.id))
    let changed = false

    const mapped = items
      .map((item) => gItemToMapped(item, deviceTz))
      .filter((m): m is MappedEvent => m !== null)
    if (mapped.length !== items.length || mapped.some(m => !DateTime.fromISO(m.startAt).isValid ||
      !DateTime.fromISO(m.endAt).isValid || (m.recurringProviderId && (!m.originalStartAt || !DateTime.fromISO(m.originalStartAt).isValid)))) {
      throw Error('Invalid Google event')
    }
    const masters = mapped.filter((m) => !m.recurringProviderId)
    const exceptions = mapped.filter((m) => m.recurringProviderId)

    db.transaction((tx) => {
      const seen = new Set<string>()
      const reserved = new Set(tx.select().from(syncOutbox).where(and(eq(syncOutbox.calendarId, cal.id),
        eq(syncOutbox.op, 'create'))).all().filter(j => j.state !== 'done').map(j => j.remoteId))

      for (const move of tx.select().from(syncOutbox).where(and(eq(syncOutbox.reason, 'move_uncertain'),
        eq(syncOutbox.remote, cal.id))).all()) reserved.add(move.remoteId)

      const upsertOne = (m: MappedEvent, recurringLocalId: string | null): void => {
        seen.add(m.providerEventId)
        if (reserved.has(m.providerEventId)) return
        const [stored] = tx
          .select()
          .from(events)
          .where(and(eq(events.calendarId, cal.id), eq(events.providerEventId, m.providerEventId)))
          .all()

        const slot = recurringLocalId && m.originalStartAt
          ? tx.select().from(events).where(and(eq(events.calendarId, cal.id), eq(events.recurringEventId, recurringLocalId),
            eq(events.originalStartAt, m.originalStartAt), isNull(events.deletedAt))).get() : undefined
        const existing = stored ?? slot
        if (existing?.blockedReason) return
        if ((stored && (stored.recurringEventId !== recurringLocalId ||
          (recurringLocalId && stored.originalStartAt !== m.originalStartAt))) ||
          (slot?.providerEventId && slot.providerEventId !== m.providerEventId) || (slot && stored && slot.id !== stored.id)) {
          for (const row of [slot, stored]) if (row) tx.update(events).set({ blockedReason: 'remote_instance_identity_conflict' })
            .where(eq(events.id, row.id)).run()
          changed = true
          return
        }
        if (m.status === 'cancelled' && existing) {
          const cancelled = [existing]
          if (!recurringLocalId) cancelled.push(...tx.select().from(events).where(and(eq(events.calendarId, cal.id),
            eq(events.recurringEventId, existing.id))).all())
          for (const row of cancelled) {
            if (row.blockedReason) continue
            if (row.dirty) {
              tx.update(events).set({ blockedReason: 'remote_series_cancelled' }).where(eq(events.id, row.id)).run()
            } else if (!recurringLocalId) {
              tx.update(events).set({ deletedAt: isoUtc(DateTime.utc()) }).where(eq(events.id, row.id)).run()
            }
          }
          changed = true
          if (!recurringLocalId || existing.dirty) return
        }
        if (existing?.dirty || (m.status === 'cancelled' && !recurringLocalId)) return

        const fields = {
          seriesSafe: m.seriesSafe,
          googleColorId: m.colorId,
          title: m.title,
          description: m.description,
          location: m.location,
          startAt: m.startAt,
          endAt: m.endAt,
          tz: m.tz,
          allDay: m.allDay,
          rrule: m.rrule,
          exdates: m.exdates,
          rdates: m.rdates,
          etag: m.etag,
          icalUid: m.icalUid,
          status: m.status,
          recurringEventId: recurringLocalId,
          originalStartAt: m.originalStartAt,
          remoteUpdatedAt: m.remoteUpdatedAt,
          deletedAt: null,
          updatedAt: isoUtc(DateTime.utc())
        }

        let localId: string
        if (existing) {
          if (existing.etag && m.etag && existing.etag === m.etag && existing.status === m.status && existing.seriesSafe === m.seriesSafe && existing.googleColorId === m.colorId && !existing.deletedAt) return
          tx.update(events).set(fields).where(eq(events.id, existing.id)).run()
          localId = existing.id
        } else {
          localId = uuidv7()
          tx.insert(events)
            .values({
              id: localId,
              calendarId: cal.id,
              providerEventId: m.providerEventId,
              dirty: false,
              createdAt: isoUtc(DateTime.utc()),
              ...fields
            })
            .run()
        }
        if (existing && !m.personIds.length) {
          changed = true
          return
        }
        const valid = m.personIds.filter((id) => knownPeople.has(id))
        tx.delete(eventPeople).where(eq(eventPeople.eventId, localId)).run()
        for (const personId of valid) tx.insert(eventPeople).values({ eventId: localId, personId }).run()
        changed = true
      }

      for (const m of masters) upsertOne(m, null)

      for (const m of exceptions) {
        const [master] = tx
          .select()
          .from(events)
          .where(and(eq(events.calendarId, cal.id), eq(events.providerEventId, m.recurringProviderId!)))
          .all()
        if (!master || master.deletedAt || master.blockedReason) { seen.add(m.providerEventId); continue }
        upsertOne(m, master.id)
      }

      // Only an unfiltered, completely staged snapshot can retire clean cached rows.
      if (fullSync) {
        const stale = tx
          .select()
          .from(events)
          .where(and(eq(events.calendarId, cal.id), isNull(events.deletedAt)))
          .all()
          .filter((row) => row.providerEventId && !seen.has(row.providerEventId) && !row.dirty && !row.blockedReason)
        if (stale.length > 0) {
          tx.update(events)
            .set({ deletedAt: isoUtc(DateTime.utc()) })
            .where(inArray(events.id, stale.map((r) => r.id)))
            .run()
          changed = true
        }
      }
    })
    return changed
  }

  return { pullCalendar, api }
}

export type GoogleSync = ReturnType<typeof createGoogleSync>
