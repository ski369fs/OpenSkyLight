import { retry } from './retry'
import { and, eq, isNull } from 'drizzle-orm'
import { z } from 'zod'
import { uuidv7 } from '@shared/uuid'
import type { AppDb } from '../db/client'
import { calendars } from '../db/schema'
import { pending, writable } from '../services/calendarPolicy'
import { createSettingsService } from '../services/settingsService'
import type { GoogleAuth } from './googleAuth'
import type { GoogleSync } from './googleSync'

const rgb = z.string().regex(/^#[0-9a-f]{6}$/i)
const colors = z.record(z.string().regex(/^\d+$/), z.object({ background: rgb, foreground: rgb }))
const entry = z.object({
  id: z.string().trim().min(1), summary: z.string().nullish(), summaryOverride: z.string().nullish(),
  accessRole: z.string().min(1), hidden: z.boolean().optional(), primary: z.boolean().optional(),
  backgroundColor: rgb.nullish(), foregroundColor: rgb.nullish(), colorId: z.string().nullish(),
  timeZone: z.string().nullish(), deleted: z.boolean().optional()
})
const page = z.object({ items: z.array(entry), nextPageToken: z.string().min(1).nullish() })
const interval = 300_000

export function createDiscovery(db: AppDb, auth: GoogleAuth, google: GoogleSync, signal: () => AbortSignal) {
  const prefs = createSettingsService(db)
  let running: { id: string; task: Promise<void> } | undefined
  let last = ''
  let next = 0
  let failures = 0
  let retryAt = 0

  let epoch = 0
  async function reconcile(id: string) {
    const generation = epoch
    const lease = signal()
    const client = google.api(id)
    const check = () => {
      if (generation !== epoch || lease.aborted || auth.status().accounts[0]?.id !== id) throw Error('Discovery cancelled')
    }
    const snapshot = new Map<string, z.infer<typeof entry>>()
    const tokens = new Set<string>()
    let pageToken: string | undefined
    do {
      check()
      const response = await client.calendarList.list({ showHidden: true, maxResults: 250, pageToken }, { signal: lease })
      const batch = page.parse(response.data)
      for (const item of batch.items) {
        if (snapshot.has(item.id)) throw Error('Duplicate provider calendar')
        snapshot.set(item.id, item)
      }
      pageToken = batch.nextPageToken ?? undefined
      if (pageToken && (tokens.has(pageToken) || tokens.size >= 100)) throw Error('Invalid discovery pagination')
      if (pageToken) tokens.add(pageToken)
    } while (pageToken)
    check()
    const palette = z.object({ calendar: colors, event: colors }).parse((await client.colors.get({}, { signal: lease })).data)
    check()
    const metadataAt = new Date().toISOString()
    db.transaction(tx => {
      const known = tx.select().from(calendars).where(and(eq(calendars.provider, 'google'),
        eq(calendars.googleAccountId, id), isNull(calendars.deletedAt))).all()
      const ids = new Set(known.map(c => c.googleCalendarId))
      for (const c of known) {
        if (c.quarantined) continue
        const item = snapshot.get(c.googleCalendarId!)
        const role = !item || item.deleted ? 'missing' : item.accessRole
        const changed = role !== c.accessRole
        tx.update(calendars).set({
          ...(!item || item.deleted ? {} : metadata(item)),
          metadataAt, accessRole: role, readOnly: !writable(role),
          generation: c.generation + Number(changed),
          writesPaused: c.writesPaused || (!writable(role) && pending(tx, c.id).resumable > 0),
          ...(item && c.legacyColor && !item.deleted ? {
            legacyColor: false, colorOverride: metadata(item).googleBg?.toLowerCase() === c.color.toLowerCase() ? null : c.color
          } : {})
        }).where(eq(calendars.id, c.id)).run()
      }
      function metadata(item: z.infer<typeof entry>) {
        const pair = palette.calendar[item.colorId ?? '']
        return { name: item.summaryOverride || item.summary || item.id, googlePrimary: !!item.primary,
          googleHidden: !!item.hidden, googleZone: item.timeZone ?? null,
          googleBg: item.backgroundColor ?? pair?.background ?? null, googleFg: item.foregroundColor ?? pair?.foreground ?? null }
      }
      for (const item of snapshot.values()) {
        if (ids.has(item.id) || item.deleted) continue
        tx.insert(calendars).values({ ...metadata(item), id: uuidv7(), provider: 'google', googleAccountId: id,
          googleCalendarId: item.id, enabled: false, visible: false, isNew: true, metadataAt,
          accessRole: item.accessRole, readOnly: !writable(item.accessRole) }).run()
      }
      prefs.setRaw('google.eventPalette', JSON.stringify(palette.event))
    })
  }

  function refresh(force = false): Promise<void> | undefined {
    if (signal().aborted) return
    const account = auth.status().accounts[0]
    if (!account) return
    const id = account.id
    if (running?.id === id) return running.task
    if (last !== id) { last = id; next = retryAt = failures = 0 }
    if (Date.now() < retryAt) {
      if (force) return Promise.reject(Error('Please retry calendar refresh later'))
      return
    }
    if (!force && Date.now() < next) return
    const task = reconcile(id).then(() => {
      if (last === id) { failures = 0; next = Date.now() + interval }
    }).catch(error => {
      if (last === id && !signal().aborted) retryAt = Date.parse(retry(error, ++failures).next)
      throw Error('Calendar refresh failed. Previous metadata retained.')
    }).finally(() => { if (running?.task === task) running = undefined })
    running = { id, task }
    return task
  }
  return { refresh, reset() { epoch++; running = undefined; last = ''; next = 0 } }
}
