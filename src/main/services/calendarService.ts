import { collision } from '../sync/googleInstance'
import { differences, snapshot, type Job, type Version } from '../sync/pending'
import { activeCalendar, editable, paint, palette, pending, readable, writable } from './calendarPolicy'
import { createSettingsService } from './settingsService'
import { currentBinding } from './calendarBinding'
import { and, sql, asc, eq, isNull } from 'drizzle-orm'
import { DateTime } from 'luxon'
import type { AppDb } from '../db/client'
import { calendars, events, syncOutbox as queue, people } from '../db/schema'
import { uuidv7 } from '@shared/uuid'
import { isoUtc } from '@shared/dates'
import type { CalendarCreateInput, CalendarDto, CalendarUpdateInput } from '@shared/types'
import { invalid, notFound } from './errors'

function toDto(row: typeof calendars.$inferSelect): CalendarDto {
  return {
    id: row.id,
    provider: row.provider,
    name: row.name,
    color: paint(row).background,
    primary: row.googlePrimary,
    foreground: paint(row).foreground,
    override: row.colorOverride,
    readOnly: !editable(row),
    visible: row.visible
  }
}

export function createCalendarService(db: AppDb) {
  function list(): CalendarDto[] {
    return db
      .select()
      .from(calendars)
      .where(activeCalendar)
      .orderBy(asc(calendars.name))
      .all()
      .map(c => c.provider === 'google' ? { ...toDto(c), zone: c.googleZone, palette: palette(db) } : toDto(c))
  }

  function create(input: CalendarCreateInput): CalendarDto {
    const row: typeof calendars.$inferInsert = {
      id: uuidv7(),
      provider: 'local',
      name: input.name,
      color: input.color,
      readOnly: false,
      visible: true
    }
    db.insert(calendars).values(row).run()
    const [created] = db.select().from(calendars).where(eq(calendars.id, row.id!)).all()
    return toDto(created)
  }

  function conflict(job: Job) {
    if (job.coordination || job.state !== 'blocked' || job.reason !== 'concurrent_change' || !job.remote || !job.remoteId ||
        job.masterId || !['update','delete'].includes(job.op)) return
    const row = db.select().from(events).where(eq(events.id, job.entityId)).get()
    if (!row?.dirty || row.blockedReason !== job.reason || row.calendarId !== job.calendarId ||
        row.providerEventId !== job.remoteId || row.rrule || row.recurringEventId || collision(db, row, job.remoteId)) return
    const local: Version = JSON.parse(job.payload)
    const { value, etag }: { value: Version; etag: string } = JSON.parse(job.remote)
    if (!etag || value.rrule || differences(local, snapshot(db, row)).length) return
    return { local, value, etag }
  }

  function resolve(input: { id: string; revision: number; choice: 'local' | 'google' | 'verify' }) {
    db.transaction(tx => {
      const job = tx.select().from(queue).where(eq(queue.id, input.id)).get()
      const c = job?.calendarId && tx.select().from(calendars).where(and(activeCalendar, eq(calendars.id, job.calendarId))).get()
      if (!job || !c || !editable(c) || c.googleAccountId !== job.accountId || c.googleCalendarId !== job.remoteCalendar ||
          job.revision !== input.revision) throw invalid('Refresh this calendar before reviewing changes')
      if (input.choice === 'verify') {
        if (!job.coordination || job.state !== 'blocked' || job.op !== 'create' || !job.reason) throw invalid('No split to verify')
        const pair = tx.select().from(queue).where(eq(queue.coordination, job.coordination)).all()
        if (pair.length !== 2 || !pair.some(j => j.dependsOn === job.id) ||
            pair.some(j => j.state !== 'blocked' || j.calendarId !== c.id || j.accountId !== job.accountId ||
              j.remoteCalendar !== c.googleCalendarId)) throw invalid('Split unavailable')
        tx.update(queue).set({ state: 'split', reason: 'verify_only', revision: job.revision + 1,
          nextAttemptAt: null, lastError: 'Rechecking both series without writing to Google.' })
          .where(eq(queue.coordination, job.coordination)).run()
        return
      }
      if (!conflict(job)) throw invalid('Refresh this calendar before reviewing changes')
      // Re-read the remote version in the worker before applying either decision.
      tx.update(queue).set({ state: 'pending', reason: 'choose_' + input.choice, revision: job.revision + 1,
        nextAttemptAt: null, lastError: null }).where(eq(queue.id, job.id)).run()
    })
  }

  function describe(v: Version) {
    const names = db.select().from(people).all().filter(p => v.personIds.includes(p.id)).map(p => p.name)
    const date = (iso: string) => DateTime.fromISO(iso, { zone: v.tz }).toFormat(v.allDay ? 'MMM d, yyyy' : 'MMM d, yyyy HH:mm')
    return [v.title, date(v.startAt) + ' – ' + date(v.endAt) + ' ' + v.tz, v.location, v.description, names.join(', ')].filter(Boolean).join('\n')
  }

  function status(c: typeof calendars.$inferSelect) {
    const jobs = db.select().from(queue).where(and(eq(queue.calendarId, c.id), eq(queue.entity, 'event'),
      sql`${queue.state} <> 'done'`)).all()
    const review = editable(c) ? jobs.flatMap(job => {
      if (job.accountId !== c.googleAccountId || job.remoteCalendar !== c.googleCalendarId) return []
      const pair = conflict(job)
      if (!pair) return []
      return [{ id: job.id, revision: job.revision, title: pair.local.title, deletion: job.op === 'delete',
        local: describe(pair.local), google: describe(pair.value) }]
    }) : []
    const warning = jobs.find(j => j.coordination && j.lastError)?.lastError ??
      (jobs.some(j => j.reason === 'legacy_series_review') ? 'Older recurring change held. Compare both series in Google before recovery.' : null)
    const splits = editable(c) ? jobs.filter(j => j.coordination && j.op === 'create' && j.reason && j.state === 'blocked')
      .map(j => ({ id: j.id, revision: j.revision, title: (JSON.parse(j.payload) as Version).title })) : []
    return { splits, review, retryMessage: warning ?? jobs.find(j => j.lastError && j.state !== 'blocked')?.lastError ?? null }
  }

  function manage() {
    return db.select().from(calendars).where(and(currentBinding, eq(calendars.provider, 'google'), isNull(calendars.deletedAt)))
      .orderBy(asc(calendars.name)).all().map(c => ({
        ...toDto(c), ...status(c), ...pending(db, c.id), enabled: c.enabled, allowEditing: c.allowEditing, accessRole: c.accessRole,
        available: readable(c.accessRole) && !c.quarantined, quarantined: c.quarantined, googleHidden: c.googleHidden,
        isNew: c.isNew, writesPaused: c.writesPaused, metadataAt: c.metadataAt, lastSyncedAt: c.lastSyncedAt, syncError: c.syncError
      }))
  }

  function configure(input: { id: string; enabled?: boolean; allowEditing?: boolean; resume?: true; reviewed?: true }) {
    const c = db.select().from(calendars).where(and(currentBinding, eq(calendars.id, input.id),
      eq(calendars.provider, 'google'), isNull(calendars.deletedAt))).get()
    if (!c || c.quarantined) throw notFound('Calendar')
    if (input.enabled && !readable(c.accessRole)) throw invalid('Calendar unavailable')
    if (input.allowEditing && !writable(c.accessRole)) throw invalid('Google does not allow editing')
    const enabled = input.enabled ?? c.enabled
    const allowEditing = input.allowEditing ?? c.allowEditing
    if (input.resume && (!enabled || !allowEditing || !writable(c.accessRole))) throw invalid('Editing unavailable')
    const writesPaused = !input.resume && (c.writesPaused || ((!enabled || !allowEditing) && pending(db, c.id).resumable > 0))
    db.update(calendars).set({ enabled, allowEditing, writesPaused, isNew: false,
      generation: c.generation + Number(enabled !== c.enabled || allowEditing !== c.allowEditing || writesPaused !== c.writesPaused) }).where(eq(calendars.id, c.id)).run()
  }

  function preferences(input: { id: string; visible?: boolean; color?: string | null }) {
    const c = db.select().from(calendars).where(and(activeCalendar, eq(calendars.id, input.id))).get()
    if (!c) throw notFound('Calendar')
    db.update(calendars).set({ visible: input.visible, ...(c.provider === 'google'
      ? { colorOverride: input.color, legacyColor: input.color === undefined ? c.legacyColor : false } : { color: input.color ?? c.color }) }).where(eq(calendars.id, c.id)).run()
  }

  function setDefault(id: string | null) {
    if (id && !list().some(c => c.id === id && !c.readOnly)) throw invalid('Choose an enabled writable calendar')
    createSettingsService(db).set({ defaultCalendarId: id })
  }

  function update(input: CalendarUpdateInput): CalendarDto {
    const patch: Partial<typeof calendars.$inferInsert> = {}
    if (input.name !== undefined) patch.name = input.name
    if (input.color !== undefined) patch.color = input.color
    if (input.visible !== undefined) patch.visible = input.visible
    const result = db
      .update(calendars)
      .set(patch)
      .where(and(activeCalendar, eq(calendars.id, input.id), sql`${calendars.provider} <> 'google'`))
      .run()
    if (result.changes === 0) throw notFound('Calendar')
    const [row] = db.select().from(calendars).where(eq(calendars.id, input.id)).all()
    return toDto(row)
  }

  function remove(id: string): void {
    const visible = db
      .select()
      .from(calendars)
      .where(activeCalendar)
      .all()
    if (visible.length <= 1) throw invalid('Cannot delete the last calendar')
    const now = isoUtc(DateTime.utc())
    db.transaction((tx) => {
      const result = tx
        .update(calendars)
        .set({ deletedAt: now })
        .where(and(activeCalendar, eq(calendars.id, id), sql`${calendars.provider} <> 'google'`))
        .run()
      if (result.changes === 0) throw notFound('Calendar')
      tx.update(events).set({ deletedAt: now }).where(and(eq(events.calendarId, id), isNull(events.deletedAt))).run()
    })
  }

  return { resolve, manage, configure, preferences, setDefault, list, create, update, remove }
}

export type CalendarService = ReturnType<typeof createCalendarService>
