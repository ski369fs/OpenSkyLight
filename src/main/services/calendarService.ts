import { activeCalendar, editable, paint, pending, readable, writable } from './calendarPolicy'
import { createSettingsService } from './settingsService'
import { currentBinding } from './calendarBinding'
import { and, sql, asc, eq, isNull } from 'drizzle-orm'
import { DateTime } from 'luxon'
import type { AppDb } from '../db/client'
import { calendars, events } from '../db/schema'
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
      .map(toDto)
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

  function manage() {
    return db.select().from(calendars).where(and(currentBinding, eq(calendars.provider, 'google'), isNull(calendars.deletedAt)))
      .orderBy(asc(calendars.name)).all().map(c => ({
        ...toDto(c), ...pending(db, c.id), enabled: c.enabled, allowEditing: c.allowEditing, accessRole: c.accessRole,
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

  return { manage, configure, preferences, setDefault, list, create, update, remove }
}

export type CalendarService = ReturnType<typeof createCalendarService>
