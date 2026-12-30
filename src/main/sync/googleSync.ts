import { calendar as createCalendarClient, type calendar_v3 } from '@googleapis/calendar'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { DateTime } from 'luxon'
import type { AppDb } from '../db/client'
import { calendars, eventPeople, events, people } from '../db/schema'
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
    const fullSync = !cal.syncToken

    const items: GEventItem[] = []
    let pageToken: string | undefined
    let nextSyncToken: string | undefined
    try {
      do {
        const signal = deps.signal?.()
        if (signal?.aborted) return false
        const res = await client.events.list({
          calendarId: cal.googleCalendarId,
          singleEvents: false,
          maxResults: 250,
          pageToken,
          ...(cal.syncToken
            ? { syncToken: cal.syncToken }
            : { timeMin: DateTime.utc().minus({ years: 1 }).toISO() })
        }, { signal })
        if (!permitted()) return false
        items.push(...((res.data.items ?? []) as GEventItem[]))
        pageToken = res.data.nextPageToken ?? undefined
        if (res.data.nextSyncToken) nextSyncToken = res.data.nextSyncToken
      } while (pageToken)
    } catch (err) {
      if (httpStatus(err) === 410) {
        if (!permitted() || fullSync) return false
        // sync token expired — full resync
        db.update(calendars).set({ syncToken: null }).where(eq(calendars.id, cal.id)).run()
        return pullCalendar({ ...cal, syncToken: null })
      }
      throw err
    }

    const changed = applyItems(cal, items, fullSync)
    db.update(calendars)
      .set({
        syncToken: nextSyncToken ?? cal.syncToken,
        lastSyncedAt: isoUtc(DateTime.utc()),
        syncError: null
      })
      .where(eq(calendars.id, cal.id))
      .run()
    return changed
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
    const masters = mapped.filter((m) => !m.recurringProviderId)
    const exceptions = mapped.filter((m) => m.recurringProviderId)

    db.transaction((tx) => {
      const seen = new Set<string>()

      const upsertOne = (m: MappedEvent, recurringLocalId: string | null): void => {
        seen.add(m.providerEventId)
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
          if (existing.etag && m.etag && existing.etag === m.etag && existing.status === m.status && existing.googleColorId === m.colorId && !existing.deletedAt) return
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
        if (!master || master.deletedAt || master.blockedReason) continue // master outside our window — orphan instance, skip
        upsertOne(m, master.id)
      }

      // Full sync: anything we did not see no longer exists remotely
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
