import { and, eq, ne, inArray } from 'drizzle-orm'
import { uuidv7 } from '@shared/uuid'
import type { AppDb } from '../db/client'
import { calendars, events, eventPeople, people, syncOutbox as queue } from '../db/schema'
import { invalid } from '../services/errors'
import { rowToGResource } from './googleMap'

export type Job = typeof queue.$inferSelect
export type Row = typeof events.$inferSelect
type Snapshot = { googleColorId?: string | null; colorId?: string | null } & Pick<Row, 'title' | 'description' | 'location' | 'startAt' | 'endAt' | 'allDay' | 'tz' | 'rrule' | 'rdates' | 'exdates'>
export type Version = Snapshot & { personIds: string[] }

export function version(row: Snapshot, ids: string[]): Version {
  const { title, description, location, startAt, endAt, allDay, tz, rrule, rdates, exdates } = row
  return { googleColorId: row.googleColorId ?? row.colorId ?? null, title, description, location, startAt, endAt, allDay, tz, rrule, rdates, exdates, personIds: [...ids].sort() }
}

export function snapshot(db: AppDb, row: Row) {
  return version(row, db.select().from(eventPeople).where(eq(eventPeople.eventId, row.id)).all().map(p => p.personId))
}

// Dates, zones and recurrence form one unit. Never combine incompatible time edits.
const groups = {
  color: ['googleColorId'], title: ['title'], description: ['description'], location: ['location'], assignments: ['personIds'],
  time: ['startAt', 'endAt', 'allDay', 'tz', 'rrule', 'rdates', 'exdates']
} as const
export type Field = keyof typeof groups
export function differences(a: Version | null, b: Version) {
  return (Object.keys(groups) as Field[]).filter(key =>
    !a || groups[key].some(k => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null)))
}

export function merge(local: Version, remote: Version, fields: Field[]) {
  const result = { ...remote }
  for (const name of fields) for (const key of groups[name]) Object.assign(result, { [key]: local[key] })
  return result
}

export function patch(local: Version, fields: Field[], base: Version, instance: boolean) {
  const full = rowToGResource(local)
  const body: Record<string, unknown> = {}
  for (const f of fields) {
    if (f === 'time') {
      body.start = full.start
      body.end = full.end
      if (!instance && ['rrule','exdates','rdates'].some(k => local[k as keyof Version] !== base[k as keyof Version])) {
        body.recurrence = full.recurrence
      }
    } else if (f === 'assignments') body.extendedProperties = full.extendedProperties
    else if (f === 'color') body.colorId = local.googleColorId
    else if (f === 'title') body.summary = local.title
    else body[f] = local[f]
  }
  return body
}

export function applyVersion(db: AppDb, id: string, value: Version) {
  const { personIds, ...data } = value
  db.update(events).set(data).where(eq(events.id, id)).run()
  db.delete(eventPeople).where(eq(eventPeople.eventId, id)).run()
  if (personIds.length) {
    for (const person of db.select().from(people).where(inArray(people.id, personIds)).all()) {
      db.insert(eventPeople).values({ eventId: id, personId: person.id }).run()
    }
  }
}

// Called inside the local edit transaction, after assignment changes.
export function enqueue(db: AppDb, id: string, action: 'create' | 'update' | 'delete', before: Version | null) {
  const row = db.select().from(events).where(eq(events.id, id)).get()!
  const cal = db.select().from(calendars).where(eq(calendars.id, row.calendarId)).get()!
  if (cal.provider !== 'google') return
  const jobs = db.select().from(queue).where(and(eq(queue.entityId, id), eq(queue.entity, 'event'), ne(queue.state, 'done'))).all()
  const old = jobs[0]
  if (old && (old.coordination || jobs.length !== 1 || old.state !== 'pending' || old.accountId !== cal.googleAccountId ||
    old.remoteCalendar !== cal.googleCalendarId || old.calendarId !== cal.id || old.masterId !== row.recurringEventId ||
    old.originalStart !== row.originalStartAt || old.op === 'unknown')) throw invalid('Wait for synchronization or review this change')
  if (old?.op === 'create' && action === 'delete') {
    db.update(queue).set({ state: 'done', reason: 'cancelled_locally' }).where(eq(queue.id, old.id)).run()
    db.update(events).set({ dirty: false }).where(eq(events.id, id)).run()
    return
  }
  const op = old?.op === 'create' ? 'create' : action
  const baseline = old ? old.baseline : before && JSON.stringify(before)
  const local = snapshot(db, row)
  const key = old?.id ?? uuidv7()
  const values = {
    op, payload: JSON.stringify(local), fields: JSON.stringify(differences(baseline && JSON.parse(baseline), local)),
    revision: (old?.revision ?? 0) + 1
  }
  if (old) db.update(queue).set(values).where(eq(queue.id, key)).run()
  else db.insert(queue).values({
    ...values, id: key, entityId: id, accountId: cal.googleAccountId, calendarId: cal.id,
    remoteCalendar: cal.googleCalendarId, remoteId: op === 'create' ? key.replaceAll('-', '') : row.providerEventId,
    masterId: row.recurringEventId, originalStart: row.originalStartAt, baseline, baseEtag: row.etag,
    state: 'pending', reason: null, createdAt: new Date().toISOString()
  }).run()
}
