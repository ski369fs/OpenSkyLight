import { and, eq } from 'drizzle-orm'
import { uuidv7 } from '@shared/uuid'
import { calendars, events, syncOutbox } from '../db/schema'
import type { AppDb } from '../db/client'
import { current } from '../services/calendarPolicy'
import { invalid } from '../services/errors'
import { snapshot } from './pending'
import { httpStatus, type GoogleSync } from './googleSync'

export async function moveEvent(db: AppDb, sync: GoogleSync, paused: () => boolean,
  input: { id: string; destination: string; confirmed: true }) {
  const key = eq(events.id, input.id)
  const row = db.select().from(events).where(key).get()
  const binding = (id: string) => db.select().from(calendars).where(eq(calendars.id, id)).get()
  const src = row && binding(row.calendarId)
  const dst = binding(input.destination)
  if (!input.confirmed || !row?.providerEventId || !row.etag || row.rrule || row.recurringEventId ||
      !src?.googleAccountId || !src.googleCalendarId || !dst?.googleCalendarId || src.provider !== 'google' ||
      dst.provider !== 'google' || dst.googleAccountId !== src.googleAccountId || dst.googleCalendarId === src.googleCalendarId ||
      (row.allDay && (src.googleZone !== dst.googleZone || !src.googleZone))) throw invalid('Move unavailable for this event')
  const eventId = row.providerEventId
  const calendarId = src.googleCalendarId
  const destination = dst.googleCalendarId
  const id = uuidv7()
  let submitted = false
  const allowed = () => {
    if (paused() || !current(db, src, true) || !current(db, dst, true)) return false
    const live = db.select().from(events).where(key).get()
    return live?.etag === row.etag && live.calendarId === src.id && !live.deletedAt && live.status === 'confirmed' &&
      live.dirty === submitted && live.blockedReason === (submitted ? 'move_uncertain' : null) &&
      db.select().from(events).where(and(eq(events.calendarId, src.id), eq(events.providerEventId, eventId))).all().length === 1 &&
      !db.select().from(events).where(and(eq(events.calendarId, dst.id), eq(events.providerEventId, eventId))).get()
  }
  if (!allowed()) throw invalid('Refresh this event before moving it')
  const api = sync.api(src.googleAccountId, allowed).events
  try {
    const { data } = await api.get({ calendarId, eventId }, { retry: false })
    if (!allowed() || data.id !== eventId || data.etag !== row.etag || data.organizer?.self !== true ||
        data.status !== 'confirmed' || data.locked || data.eventType !== 'default' || data.recurrence?.length ||
        data.recurringEventId || data.attendees?.length || data.attendeesOmitted) throw Error()
    try {
      await api.get({ calendarId: destination, eventId }, { retry: false })
      throw Error()
    } catch (e) { if (httpStatus(e) !== 404) throw e }
    if (!allowed()) throw Error()
    db.transaction(tx => {
      tx.insert(syncOutbox).values({ id, entityId: row.id, op: 'unknown', state: 'blocked', coordination: id,
        reason: 'move_uncertain', accountId: src.googleAccountId, remoteId: eventId, remoteCalendar: calendarId,
        calendarId: src.id, baseEtag: row.etag, payload: JSON.stringify(snapshot(db, row)), remote: dst.id,
        lastError: 'Move unconfirmed. Check both calendars in Google before further changes.', createdAt: new Date().toISOString() }).run()
      tx.update(events).set({ dirty: true, blockedReason: 'move_uncertain' }).where(key).run()
    })
    submitted = true
    const moved = (await api.move({ calendarId, eventId, destination, sendUpdates: 'none' },
      { retry: false, headers: { 'If-Match': row.etag } })).data
    if (!allowed() || moved.id !== eventId || !moved.etag || moved.organizer?.email !== destination ||
        moved.status !== 'confirmed' || moved.iCalUID !== data.iCalUID) throw Error()
    const check = (await api.get({ calendarId: destination, eventId }, { retry: false })).data
    if (!allowed() || check.id !== eventId || check.etag !== moved.etag || check.organizer?.self !== true) throw Error()
    db.transaction(tx => {
      tx.update(events).set({ calendarId: dst.id, etag: moved.etag, remoteUpdatedAt: moved.updated,
        googleColorId: moved.colorId ?? null, dirty: false, blockedReason: null }).where(key).run()
      tx.update(syncOutbox).set({ state: 'done', reason: null, lastError: null }).where(eq(syncOutbox.id, id)).run()
    })
  } catch {
    throw invalid(submitted ? 'Move unconfirmed. Check both calendars in Google.' :
      'Move needs connectivity, an unchanged organizer-owned event without guests and a writable destination.')
  }
}
