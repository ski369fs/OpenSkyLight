import { and, eq, isNull, sql } from 'drizzle-orm'
import type { AppDb } from '../db/client'
import { calendars, events, settings, syncOutbox } from '../db/schema'
import { currentBinding } from './calendarBinding'

export type Binding = typeof calendars.$inferSelect
export const activeCalendar = and(currentBinding, isNull(calendars.deletedAt), eq(calendars.enabled, true),
  eq(calendars.quarantined, false), sql`(${calendars.provider} <> 'google' OR ${calendars.accessRole} IN ('owner','writer','reader'))`)

export function readable(role: string | null) {
  return role === 'reader' || writable(role)
}

export function writable(role: string | null) {
  return role === 'writer' || role === 'owner'
}

export function editable(c: Binding) {
  return c.enabled && !c.deletedAt && !c.quarantined && !c.readOnly &&
    (c.provider === 'local' || (c.provider === 'google' && writable(c.accessRole) && c.allowEditing && !c.writesPaused))
}

export function current(db: AppDb, c: Binding, write = false) {
  const live = db.select().from(calendars).where(and(activeCalendar, eq(calendars.id, c.id))).get()
  return !!live && live.generation === c.generation && live.googleAccountId === c.googleAccountId &&
    live.googleCalendarId === c.googleCalendarId && (!write || editable(live))
}

export function pending(db: AppDb, id: string) {
  const rows = db.select({ id: events.id, reason: events.blockedReason }).from(events)
    .where(and(eq(events.calendarId, id), eq(events.dirty, true))).all()
  const held = new Set(db.select().from(syncOutbox).where(and(eq(syncOutbox.calendarId, id),
    eq(syncOutbox.entity, 'event'))).all().filter(j => ['blocked','uncertain'].includes(j.state)).map(j => j.entityId))
  const conflicts = rows.filter(r => r.reason || held.has(r.id)).length
  return { pending: rows.length, conflicts, resumable: rows.length - conflicts }
}

export type Paint = { background: string; foreground: string }
export function palette(db: AppDb): Record<string, Paint> {
  const row = db.select().from(settings).where(eq(settings.key, 'google.eventPalette')).get()
  try { return JSON.parse(row?.value ?? '{}') ?? {} } catch { return {} }
}

export function paint(c: Binding, event?: Paint) {
  const background = event?.background ?? c.colorOverride ?? c.googleBg ?? c.color
  const fg = event?.foreground ?? (c.colorOverride ? null : c.googleFg)
  function lum(hex: string) {
    return [0.2126, 0.7152, 0.0722].reduce((sum, weight, i) => {
      const x = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16) / 255
      return sum + weight * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
    }, 0)
  }
  const l = lum(background) + 0.05
  const f = fg ? lum(fg) + 0.05 : l
  return { background, foreground: fg && Math.max(f / l, l / f) >= 4.5 ? fg : l > 0.229 ? '#000000' : '#ffffff' }
}
