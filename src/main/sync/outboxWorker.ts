import { runSplit } from './seriesSplit'
import { and, asc, eq, inArray, isNull, lte, or } from 'drizzle-orm'
import type { AppDb } from '../db/client'
import { calendars, events, syncOutbox as queue } from '../db/schema'
import { activeCalendar, current, editable, type Binding } from '../services/calendarPolicy'
import { collision, matchesInstance, resolveInstance } from './googleInstance'
import { simpleSeries, gItemToMapped, rowToGResource, type GEventItem } from './googleMap'
import { httpStatus, type GoogleSync } from './googleSync'
import { applyVersion, differences, patch, snapshot, version, type Field, type Job, type Version } from './pending'
import { retry } from './retry'

export function createOutboxWorker(deps: {
  db: AppDb
  sync: GoogleSync
  paused?: () => boolean
  onConflict: (title: string) => void
}) {
  const { db, sync } = deps

  async function push(cal: Binding, job: Job) {
    const where = eq(queue.id, job.id)
    const event = eq(events.id, job.entityId)
    const row = db.select().from(events).where(event).get()
    const operation = (values: Partial<Job>) => db.update(queue).set(values).where(where).run()
    const block = (reason: string, remote?: Version, etag?: string) => db.transaction(() => {
      operation({ state: 'blocked', reason, revision: job.revision + 1, remote: remote ? JSON.stringify({ value: remote, etag }) : null })
      if (reason === 'concurrent_change' && row && !deps.paused?.()) deps.onConflict(row.title)
      if (row && row.calendarId === cal.id) db.update(events).set({ blockedReason: reason }).where(event).run()
    })
    if (!current(db, cal, true) || deps.paused?.() || !db.select().from(queue).where(and(where,
        eq(queue.revision, job.revision), eq(queue.state, job.state))).get()) return
    if (!row || !row.dirty || job.accountId !== cal.googleAccountId || job.remoteCalendar !== cal.googleCalendarId ||
        row.calendarId !== cal.id || job.masterId !== row.recurringEventId || job.originalStart !== row.originalStartAt ||
        job.op === 'unknown' || (job.op !== 'create' && row.providerEventId && job.remoteId !== row.providerEventId)) {
      return block('remote_instance_identity_conflict')
    }
    const valid = () => !deps.paused?.() && current(db, cal, true) &&
      !!db.select({ id: queue.id }).from(queue).where(and(where, eq(queue.revision, job.revision),
        inArray(queue.state, ['pending', 'uncertain']))).get()
    if (!valid()) return
    const client = sync.api(job.accountId!, valid)
    const calendarId = job.remoteCalendar!
    const local: Version = JSON.parse(job.payload)
    const base: Version = job.baseline ? JSON.parse(job.baseline) : local
    const fields: Field[] = JSON.parse(job.fields!)
    const master = job.masterId ? db.select().from(events).where(eq(events.id, job.masterId)).get() : undefined
    const deleting = job.op === 'delete'
    const creating = job.op === 'create'
    let id = job.remoteId
    let etag = job.baseEtag
    let uncertain = job.state === 'uncertain'
    const deciding = job.reason === 'choose_google' || job.reason === 'choose_local'
    if (row.blockedReason && !(deciding && row.blockedReason === 'concurrent_change') && !(uncertain && row.blockedReason === 'remote_mutation_uncertain')) return block(row.blockedReason)
    if (!Object.hasOwn(local, 'googleColorId')) local.googleColorId = row.googleColorId
    if (!Object.hasOwn(base, 'googleColorId')) base.googleColorId = row.googleColorId
    if (differences(snapshot(db, row), local).length) return block('local_version_changed')
    if (job.masterId && !master) return block('remote_instance_unresolved')
    if (master && master.dirty && !master.blockedReason) return
    operation({ attempts: job.attempts + 1 })
    const identity = (item: GEventItem) => !!id && item?.id === id && !collision(db, row, id) &&
      (master ? matchesInstance(master, job.originalStart!, item) : !item.recurringEventId && !item.originalStartTime)
    const finish = (item?: GEventItem, data?: Version) => db.transaction(() => {
      if (data) applyVersion(db, row.id, data)
      db.update(events).set({ seriesSafe: item ? simpleSeries(item) : row.seriesSafe, dirty: false, blockedReason: null, providerEventId: id,
        etag: item?.etag ?? row.etag, icalUid: item?.iCalUID ?? row.icalUid,
        googleColorId: item ? item.colorId ?? null : row.googleColorId,
        remoteUpdatedAt: item?.updated ?? row.remoteUpdatedAt }).where(event).run()
      operation({ state: 'done', reason: null, lastError: null, nextAttemptAt: null })
    })
    const markUncertain = () => db.transaction(() => {
      operation({ state: 'uncertain', reason: 'remote_mutation_uncertain', remoteId: id })
      db.update(events).set({ blockedReason: 'remote_mutation_uncertain' }).where(event).run()
    })
    const mapped = (item: GEventItem) => {
      const m = gItemToMapped(item, cal.googleZone ?? row.tz)
      return m && version(m, !fields.includes('assignments') && item.extendedProperties?.private?.osl_people === undefined
        ? local.personIds : m.personIds)
    }
    let submitted = false
    try {
      let remote: GEventItem | undefined
      if (master) {
        const result = await resolveInstance(client, calendarId, master, row, valid)
        if (!result || !valid()) return
        if ('reason' in result) return block(result.reason)
        const live = db.select().from(events).where(eq(events.id, master.id)).get()
        if (!live || live.deletedAt || live.blockedReason || live.updatedAt !== master.updatedAt ||
          live.providerEventId !== master.providerEventId || collision(db, master, master.providerEventId!) ||
          (id && id !== result.id)) return block('remote_instance_identity_conflict')
        id = result.id
        remote = result.item
      }
      if (!id || collision(db, row, id)) return block('remote_instance_identity_conflict')
      const target = { calendarId, eventId: id }
      if (!master && (uncertain || (!creating && (!etag || job.reason === 'compare' || deciding)))) {
        try {
          remote = (await client.events.get(target, { retry: false })).data
          if (!remote && valid()) return block('remote_unavailable')
        } catch (error) {
          // Only a client-chosen insert ID can be submitted again after an authoritative miss.
          if (!valid()) return
          if (!creating || httpStatus(error) !== 404 || job.reason === 'inconsistent_response') throw error
          uncertain = false
          db.update(events).set({ blockedReason: null }).where(event).run()
        }
        if (!valid()) return
      }
      if (remote) {
        if (!identity(remote)) return block('remote_instance_identity_conflict')
        if (remote.status === 'cancelled') {
          if (deleting && uncertain && job.remoteId === id) return finish()
          return block('remote_series_cancelled')
        }
        const value = mapped(remote)
        if (!value || !remote.etag) return block('remote_instance_unresolved')
        if (deciding) {
          if (!job.remote || job.masterId || value.rrule || remote.etag !== JSON.parse(job.remote).etag) {
            return block('concurrent_change', value, remote.etag)
          }
          if (job.reason === 'choose_google') {
            db.transaction(() => {
              db.update(events).set({ deletedAt: null, status: 'confirmed' }).where(event).run()
              finish(remote, value)
            })
            return
          }
          db.transaction(() => {
            db.update(events).set({ blockedReason: null }).where(event).run()
            operation({ baseline: JSON.stringify(value), baseEtag: remote!.etag, reason: null })
          })
        }
        const outstanding = differences(value, local).filter(f => fields.includes(f))
        if (uncertain) {
          if (!deleting && !outstanding.length && (!creating || remote.extendedProperties?.private?.osl_operation === job.id)) {
            return finish(remote, value)
          }
          return block('remote_mutation_uncertain')
        }
        if (!deleting && !outstanding.length) return finish(remote, value)
        const changed = differences(base, value)
        if (!deciding && ((deleting && (changed.length || (etag && etag !== remote.etag))) ||
            (!deleting && outstanding.some(f => changed.includes(f))))) {
          return block('concurrent_change', value, remote.etag)
        }
        etag = remote.etag
      }
      if (!valid()) return
      if (!creating && !deleting && !fields.length && !uncertain) return finish()
      if (deciding && !remote) return block('remote_unavailable')
      if (!creating && !etag) return block('remote_instance_unresolved')
      const headers: Record<string, string> = etag && !creating ? { 'If-Match': etag } : {}
      const opts = { retry: false, headers }
      const body = creating ? { ...rowToGResource(local), id, ...(local.googleColorId ? { colorId: local.googleColorId } : {}),
        extendedProperties: { private: { osl_operation: job.id, osl_people: local.personIds.join(',') } } }
        : patch(local, fields, base, !!master)
      // Persist before crossing the network boundary. A process crash must lead to a read, never a blind replay.
      operation({ state: 'uncertain', reason: 'interrupted', remoteId: id })
      submitted = true
      if (deleting) {
        const response = await client.events.delete({ ...target, sendUpdates: 'none' }, opts)
        const data = response.data as unknown as GEventItem | undefined
        if (!valid() || collision(db, row, id) || response.status !== 204 || (data && Object.keys(data).length)) return markUncertain()
        return finish()
      }
      const response = creating
        ? await client.events.insert({ calendarId, sendUpdates: 'none', requestBody: body }, opts)
        : await client.events.patch({ ...target, sendUpdates: 'none', requestBody: body }, opts)
      const item = response.data
      const value = valid() && identity(item) && item.etag && item.status !== 'cancelled' && mapped(item)
      if (!value || differences(value, local).some(f => fields.includes(f)) ||
          (creating && item.extendedProperties?.private?.osl_operation !== job.id)) {
        markUncertain()
        operation({ reason: 'inconsistent_response' })
        return
      }
      finish(item, value)
    } catch (error) {
      const status = httpStatus(error)
      if (!valid()) {
        if (submitted) markUncertain()
        return
      }
      if (status === 404 || status === 410) return block(master ? 'remote_instance_unresolved' : 'remote_unavailable')
      if (status === 412 && submitted && !creating) {
        operation({ state: 'pending', reason: 'compare', nextAttemptAt: null })
        return
      }
      const { next, message, limited } = retry(error, job.attempts)
      if (submitted && (!status || status >= 500 || status === 409 || status === 408)) markUncertain()
      else if (status === 400 || status === 422) return block('invalid_request')
      else operation({ state: uncertain ? 'uncertain' : 'pending' })
      operation({ nextAttemptAt: next, lastError: message })
      if (status === 403 && !limited) {
        db.update(calendars).set({ writesPaused: true, generation: cal.generation + 1, syncError: message })
          .where(eq(calendars.id, cal.id)).run()
        return
      }
      if (limited || status === 401) db.update(calendars).set({ retryAt: next, syncError: message })
        .where(eq(calendars.id, cal.id)).run()
    }
  }

  const running = new Map<string, Promise<boolean>>()
  async function processCalendar(cal: Binding) {
    const now = new Date().toISOString()
    if (!editable(cal) || (cal.retryAt && cal.retryAt > now)) return false
    const jobs = db.select().from(queue).where(and(eq(queue.calendarId, cal.id), eq(queue.entity, 'event'),
      inArray(queue.state, ['pending', 'uncertain','split']), or(isNull(queue.nextAttemptAt), lte(queue.nextAttemptAt, now))))
      .orderBy(asc(queue.createdAt)).all()
    jobs.sort((a, b) => Number(!!a.masterId) - Number(!!b.masterId))
    for (const job of jobs) {
      if (deps.paused?.() || !current(db, cal, true)) break
      if ((db.select().from(calendars).where(eq(calendars.id, cal.id)).get()?.retryAt ?? '') > now) break
      if (job.coordination) {
        if (job.state === 'split' && !job.dependsOn) await runSplit(db, sync, cal, job, deps.paused)
        continue
      }
      await push(cal, job)
    }
    return jobs.length > 0
  }

  async function drain(only?: Binding) {
    const list = only ? [only] : db.select().from(calendars).where(and(activeCalendar, eq(calendars.provider, 'google'))).all()
    let changed = false
    for (const cal of list) {
      let work = running.get(cal.id)
      if (!work) {
        work = processCalendar(cal).finally(() => running.delete(cal.id))
        running.set(cal.id, work)
      }
      changed = await work || changed
    }
    return changed
  }
  return { drain }
}

export type OutboxWorker = ReturnType<typeof createOutboxWorker>
