import { and, eq } from 'drizzle-orm'
import type { AppDb } from '../db/client'
import { events, syncOutbox as queue } from '../db/schema'
import { current, type Binding } from '../services/calendarPolicy'
import { collision } from './googleInstance'
import { gItemToMapped, rowToGResource, simpleSeries } from './googleMap'
import { httpStatus, type GoogleSync } from './googleSync'
import { differences, snapshot, version, type Job, type Version } from './pending'
import { retry } from './retry'

// Neither leg is an ordinary pending write. A read of both resources is the
// commit barrier, including after a lost response or a process restart.
export async function runSplit(db: AppDb, google: GoogleSync, cal: Binding, tail: Job, paused?: () => boolean) {
  const group = eq(queue.coordination, tail.coordination!)
  const jobs = db.select().from(queue).where(group).all()
  const cap = jobs.find(j => j.dependsOn === tail.id)
  if (!cap || jobs.length !== 2 || !tail.remoteId || !cap.remoteId || !cap.baseEtag ||
      !cal.googleAccountId || !cal.googleCalendarId) return
  const calendarId = cal.googleCalendarId
  if (cap.op !== 'update' || tail.op !== 'create' || cap.remoteId === tail.remoteId ||
      cap.id === tail.id || cap.entityId === tail.entityId) return
  const allowed = () => !paused?.() && current(db, cal, true) &&
    db.select().from(queue).where(and(group, eq(queue.state, 'split'))).all().length === 2 &&
    jobs.every(j => {
      const row = db.select().from(events).where(eq(events.id, j.entityId)).get()
      return j.accountId === cal.googleAccountId && j.remoteCalendar === calendarId && j.calendarId === cal.id &&
        row?.calendarId === cal.id && (j.id === tail.id ? !row.providerEventId : row.providerEventId === j.remoteId) &&
        row.dirty && !row.deletedAt && !row.blockedReason &&
        !collision(db, row, j.remoteId!) && !differences(snapshot(db, row), JSON.parse(j.payload)).length &&
        !db.select().from(events).where(eq(events.recurringEventId, row.id)).get()
    })
  const save = (values: Partial<Job>) => db.update(queue).set(values).where(group).run()
  let stage = tail.reason
  function mark(reason: string) {
    stage = reason
    save({ reason, lastError: 'Replacement pending verification. Both series may appear in Google. Sync again to recheck.' })
  }
  function hold() {
    if (paused?.() || !current(db, cal, true)) return
    save({ state: 'blocked', lastError: stage
      ? 'Split incomplete. Both series may exist. Compare them in Google before manual recovery. Do not repeat the edit.'
      : 'Series changed or unsupported. Split held before creation. Check the original in Google.' })
  }
  if (!allowed()) {
    if (!paused?.() && current(db, cal, true)) hold()
    return
  }
  const api = google.api(cal.googleAccountId, allowed).events
  const desired: Version = JSON.parse(tail.payload)
  const capped: Version = JSON.parse(cap.payload)
  const options = { retry: false, timeout: 15000 }
  async function read(eventId: string) {
    const { data } = await api.get({ calendarId, eventId }, options)
    return data
  }
  type Item = Awaited<ReturnType<typeof read>>
  function same(item: Item, j: Job, value: Version) {
    const mapped = item && gItemToMapped(item, cal.googleZone ?? value.tz)
    return !!mapped && item.id === j.remoteId && !!item.etag && item.status !== 'cancelled' &&
      !item.recurringEventId && item.organizer?.self === true &&
      item.recurrence?.length === 1 && !differences(version(mapped, mapped.personIds), value).length
  }
  async function noExceptions(id: string, replacementId?: string) {
    // Bounded, unfiltered scan includes moved and cancelled exceptions.
    let pageToken: string | undefined
    let found = false
    for (let n = 0; n < 40 && allowed(); n++) {
      const { data } = await api.list({ calendarId, singleEvents: false, showDeleted: true, maxResults: 2500, pageToken }, options)
      if (!data.items || data.items.some(i => i.recurringEventId === id || (!!replacementId && i.recurringEventId === replacementId))) return false
      found ||= data.items.some(i => i.id === id && i.etag === cap!.baseEtag)
      if (!data.nextPageToken) return found && !!data.nextSyncToken
      pageToken = data.nextPageToken
    }
    return false
  }
  try {
    let original = await read(cap.remoteId)
    if (!allowed()) return
    const unchanged = () => same(original, cap, JSON.parse(cap.baseline!)) &&
      original.etag === cap.baseEtag && simpleSeries(original) && !original.attendeesOmitted &&
      !original.guestsCanModify && original.guestsCanSeeOtherGuests !== false &&
      !original.source && !original.gadget && !original.privateCopy && !original.endTimeUnspecified
    let replacement: Item | undefined
    if (stage) {
      try { replacement = await read(tail.remoteId) }
      catch (e) {
        if (httpStatus(e) !== 404 || stage !== 'inserting') throw e
      }
    }
    if (!replacement && stage && stage !== 'inserting') return hold()
    if (!replacement) {
      if (!allowed()) return
      if (!unchanged() || !(await noExceptions(cap.remoteId))) return hold()
      if (!allowed()) return
      mark('inserting')
      await api.insert({ calendarId, sendUpdates: 'none', requestBody: { ...rowToGResource(desired),
        id: tail.remoteId, colorId: desired.googleColorId ?? undefined,
        extendedProperties: { private: { osl_operation: tail.id, osl_people: desired.personIds.join(',') } } } }, options)
      if (!allowed()) return
      mark('created')
      replacement = await read(tail.remoteId)
    }
    if (!allowed()) return
    const verified = (item: Item) => same(item, tail, desired) && simpleSeries(item) &&
      item.extendedProperties?.private?.osl_operation === tail.id
    if (!verified(replacement) || (tail.remote && tail.remote !== replacement.etag)) return hold()
    save({ remote: replacement.etag })
    if (stage === 'verify_only' && !same(original, cap, capped)) return hold()
    if ((stage !== 'shortening' && stage !== 'verify_only') || !same(original, cap, capped)) {
      if (!unchanged() || !(await noExceptions(cap.remoteId, tail.remoteId))) return hold()
      if (!allowed()) return
      const check = await read(tail.remoteId)
      if (!allowed()) return
      if (!verified(check) || check.etag !== replacement.etag) return hold()
      mark('shortening')
      await api.patch({ calendarId, eventId: cap.remoteId, sendUpdates: 'none',
        requestBody: { recurrence: ['RRULE:' + capped.rrule] } },
        { retry: false, headers: { 'If-Match': cap.baseEtag } })
      if (!allowed()) return
      original = await read(cap.remoteId)
    }
    if (!allowed()) return
    const final = await read(tail.remoteId)
    if (!allowed()) return
    if (!same(original, cap, capped) || !verified(final) || final.etag !== replacement.etag) return hold()
    db.transaction(tx => {
      for (const [job, item] of [[cap, original], [tail, final]] as const) {
        tx.update(events).set({ dirty: false, providerEventId: item.id, etag: item.etag, icalUid: item.iCalUID,
          remoteUpdatedAt: item.updated, seriesSafe: simpleSeries(item) }).where(eq(events.id, job.entityId)).run()
      }
      save({ state: 'done', reason: null, lastError: null, nextAttemptAt: null })
    })
  } catch (error) {
    if (!allowed()) return
    const status = httpStatus(error)
    if ([400, 404, 410, 422].includes(status ?? 0)) {
      if (status === 400 && stage === 'inserting') {
        save({ state: 'blocked', reason: null, lastError: 'Google rejected the replacement. Original unchanged. Review this series in Google.' })
        return
      }
      return hold()
    }
    if (status === 412 && stage === 'shortening') return hold()
    const { next, limited } = retry(error, tail.attempts)
    if (status === 403 && !limited) return hold()
    save({ attempts: tail.attempts + 1, nextAttemptAt: next, lastError: stage === 'shortening'
      ? 'Replacement created. Original still needs verification. Duplicates possible. Automatic recheck scheduled.'
      : 'Checking split after interruption. Automatic recheck scheduled. Do not repeat the edit.' })
  }
}
