import { and, eq, ne } from 'drizzle-orm'
import { DateTime } from 'luxon'
import type { AppDb } from '../db/client'
import { events } from '../db/schema'
import type { GEventItem } from './googleMap'
import type { GoogleSync } from './googleSync'

type Row = typeof events.$inferSelect
export type Block = 'remote_series_cancelled' | 'remote_instance_unresolved' | 'remote_instance_identity_conflict' | 'remote_mutation_uncertain'

export function collision(db: AppDb, row: Row, id: string) {
  return !!db.select({ id: events.id }).from(events).where(and(eq(events.calendarId, row.calendarId),
    eq(events.providerEventId, id), ne(events.id, row.id))).get()
}

export function matchesInstance(master: Row, original: string, item: GEventItem) {
  if (!master.providerEventId || item.recurringEventId !== master.providerEventId) return false
  const time = item.originalStartTime
  const instant = DateTime.fromISO(original, { zone: master.tz })
  if (!instant.isValid || !time) return false
  if (master.allDay) return !time.dateTime && time.date === instant.toISODate()
  if (!time.dateTime || time.date) return false
  return instant.toMillis() === DateTime.fromISO(time.dateTime, { zone: time.timeZone ?? master.tz }).toMillis()
}

// Never use the moved start or derive an opaque instance ID from a date.
export async function resolveInstance(client: ReturnType<GoogleSync['api']>, calendarId: string,
  master: Row, row: Row, valid: () => boolean): Promise<{ id: string; item: GEventItem } | { reason: Block } | null> {
  const original = row.originalStartAt
  if (!original || !master.providerEventId || master.blockedReason || master.calendarId !== row.calendarId ||
      !DateTime.fromISO(original, { zone: master.tz }).isValid) return { reason: 'remote_instance_unresolved' }
  if (master.deletedAt) return { reason: 'remote_series_cancelled' }
  const found: GEventItem[] = []
  let pageToken: string | undefined
  const seen = new Set<string>()
  for (let page = 0; page < 8; page++) {
    if (!valid()) return null
    const { data } = await client.events.instances({
      calendarId, eventId: master.providerEventId, originalStart: DateTime.fromISO(original, { zone: master.tz }).toISO()!,
      showDeleted: true, maxResults: 250, pageToken
    }, { timeout: 10000, retry: false })
    if (!valid()) return null
    if (!Array.isArray(data.items)) throw Error('Incomplete instance lookup')
    for (const item of data.items) {
      if (matchesInstance(master, original, item)) found.push(item)
    }
    if (!data.nextPageToken) {
      if (!found.length) return { reason: 'remote_instance_unresolved' }
      const item = found[0]
      if (found.length !== 1 || !item.id || (row.providerEventId && row.providerEventId !== item.id)) {
        return { reason: 'remote_instance_identity_conflict' }
      }
      if (item.status === 'cancelled') return { reason: 'remote_series_cancelled' }
      return { id: item.id, item }
    }
    pageToken = data.nextPageToken
    if (seen.has(pageToken)) throw Error('Repeated instance page')
    seen.add(pageToken)
  }
  throw Error('Incomplete instance lookup')
}
