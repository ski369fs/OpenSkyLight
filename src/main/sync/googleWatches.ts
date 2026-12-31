import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { createServer, type IncomingMessage } from 'node:http'
import { and, eq } from 'drizzle-orm'
import type { AppDb } from '../db/client'
import { calendars, googleAccounts, watches } from '../db/schema'
import { current, type Binding } from '../services/calendarPolicy'
import type { GoogleSync } from './googleSync'
import { retry } from './retry'

const path = '/webhooks/google-calendar'
const day = 86400000
const hash = (token: string) => createHash('sha256').update(token).digest()
type Watch = typeof watches.$inferSelect

export function createWatches(db: AppDb, google: GoogleSync, paused: () => boolean, wake: () => void,
  interval: () => { start: string; end: string | null } | null | undefined, origin = process.env.OSL_GOOGLE_WEBHOOK_ORIGIN) {
  if (!origin) return
  let url: URL
  try {
    url = new URL(origin)
    if (url.protocol !== 'https:' || url.origin === process.env.COMPANION_PUBLIC_URL?.replace(/\/$/, '') || url.origin !== origin.replace(/\/$/, '') ||
        url.origin === process.env.OSL_GOOGLE_ORIGIN?.replace(/\/$/, '')) throw Error()
  } catch {
    console.warn('[calendar] Invalid dedicated webhook origin. Using polling.')
    return
  }
  const primary = () => db.select().from(googleAccounts).where(eq(googleAccounts.primary, true)).get()?.id
  const rows = (target?: string) => db.select().from(watches)
    .where(target === undefined ? undefined : eq(watches.target, target)).all()
  const remove = (w: Watch) => db.delete(watches).where(eq(watches.id, w.id)).run()
  const active = (w: Watch) => w.registered && w.confirmed && w.expires > Date.now()
  let ready = false
  let healthy = false
  let windowStart = 0
  let count = 0
  let retryAt = 0
  const cooldown = new Map<string, number>()
  const binding = (c?: Binding) => JSON.stringify([url.origin, c?.googleCalendarId, c?.generation])
  const belongs = (w: Watch, c?: Binding) => w.account === primary() && w.target === (c?.id ?? '') &&
    w.binding === binding(c) && (!c || current(db, c))

  function bindingFor(w: Watch) {
    if (!w.target) return binding()
    const c = db.select().from(calendars).where(eq(calendars.id, w.target)).get()
    return c && current(db, c) ? binding(c) : ''
  }

  function receive(req: IncomingMessage) {
    const now = Date.now()
    if (now - windowStart >= 60000) { windowStart = now; count = 0 }
    if (++count > 600) return 429
    const h = (key: string) => req.headersDistinct[key]?.length === 1 ? req.headersDistinct[key]![0] : ''
    if (req.method !== 'POST' || req.url !== path || h('host') !== url.host ||
        req.headers['transfer-encoding'] || (req.headers['content-length'] ?? '0') !== '0') return 404
    const id = h('x-goog-channel-id')
    const resource = h('x-goog-resource-id')
    const state = h('x-goog-resource-state')
    const sequence = h('x-goog-message-number')
    const token = h('x-goog-channel-token')
    if (!id || !resource || resource.length > 512 || !token || !/^[1-9]\d{0,19}$/.test(sequence) ||
        !['sync','exists','not_exists'].includes(state) || (state === 'sync' && sequence !== '1')) return 403
    const w = db.select().from(watches).where(eq(watches.id, id)).get()
    if (!w || w.expires <= now || w.account !== primary() || w.binding !== bindingFor(w) ||
        (!w.resource && state !== 'sync') || (w.resource && w.resource !== resource) ||
        !timingSafeEqual(hash(token), Buffer.from(w.digest, 'hex'))) return 403
    if (BigInt(sequence) <= BigInt(w.sequence)) return 204
    const hold = paused()
    if (hold && w.pending) return 204
    db.update(watches).set(hold ? { pending: true } :
      { pending: true, sequence, resource, confirmed: true,
        renew: w.registered ? w.expires - Math.min(day, Math.floor((w.expires - now) / 3)) : w.renew }).where(eq(watches.id, id)).run()
    if (!hold && w.registered) wake()
    return 204
  }

  const server = createServer({ maxHeaderSize: 8192, requestTimeout: 5000, headersTimeout: 5000 }, (req, res) => {
    let code = 503
    try { code = receive(req) } catch { /* fail closed */ }
    res.writeHead(code, { Connection: 'close', 'Cache-Control': 'no-store' }).end()
  })
  server.maxConnections = 32
  server.setTimeout(5000)
  server.on('error', () => { ready = healthy = false; console.warn('[calendar] Watch listener unavailable. Using polling.') })
  function listen(port = 8422, host = '0.0.0.0') {
    server.listen(port, host, () => { ready = true })
    return server
  }

  async function maintain(list: Binding[]) {
    if (paused() || !ready) return
    const account = primary()
    const now = Date.now()
    const targets = [undefined, ...list.filter(c => c.enabled && c.googleCalendarId && c.googleAccountId === account && current(db, c))]
    const valid = (c?: Binding) => !paused() && account === primary() && (!c || current(db, c))
    // Retire locally. Old provider leases expire without using another account's credentials.
    for (const w of rows()) {
      if (w.expires <= now || w.account !== account || w.binding !== bindingFor(w)) remove(w)
    }
    healthy = !!account
    if (!account) return
    const next = interval()
    for (const c of targets) {
      if (!valid(c)) return
      const candidates = rows(c?.id ?? '').filter(w => belongs(w, c)).sort((a,b) => b.expires - a.expires)
      const live = candidates.find(active)
      if (!live) healthy = false
      if (live) {
        for (const old of candidates) if (old !== live && active(old) && !old.pending) remove(old)
        if (live.renew > now && !(next && Date.parse(next.start) < now + day &&
          live.expires < (next.end ? Date.parse(next.end) : now + 4 * day) + 3600000 && live.expires < now + 5 * day)) continue
      }
      const key = account + ':' + (c?.id ?? '')
      if (now < retryAt || now < (cooldown.get(key) ?? 0) || candidates.some(w => !active(w) && w.renew > now)) continue
      for (const stale of candidates) if (!active(stale) && !stale.pending) remove(stale)
      const id = randomUUID()
      const token = randomBytes(32).toString('base64url')
      const requestBody = { id, token, type: 'web_hook', address: url.origin + path, expiration: String(now + 7 * day) }
      db.insert(watches).values({ id, target: c?.id ?? '', account, binding: binding(c), expires: now + 120000,
        renew: now + 60000, registered: false, confirmed: false, digest: hash(token).toString('hex'),
        sequence: '0', pending: false }).run()
      try {
        const client = google.api(account, () => valid(c))
        const opts = { retry: false, timeout: 15000 }
        const { data } = c ? await client.events.watch({ calendarId: c.googleCalendarId!, requestBody }, opts)
          : await client.calendarList.watch({ showHidden: true, requestBody }, opts)
        if (!valid(c)) return
        const row = db.select().from(watches).where(eq(watches.id, id)).get()
        const expires = Number(data.expiration)
        if (!row || data.id !== id || !data.resourceId || (row.resource && row.resource !== data.resourceId) ||
            !Number.isSafeInteger(expires) || expires < now + 60000) throw Error()
        db.update(watches).set({ registered: true, expires, resource: data.resourceId,
          renew: row.confirmed ? expires - Math.min(day, Math.floor((expires - now) / 3)) : now + 600000 }).where(eq(watches.id, id)).run()
        cooldown.set(key, now + 60000)
        if (row.pending) wake()
      } catch (error) {
        if (!valid(c)) return
        const backoff = retry(error, 3)
        if (backoff.limited) retryAt = Date.parse(backoff.next)
        cooldown.set(key, Date.parse(backoff.next))
        db.delete(watches).where(eq(watches.id, id)).run()
      }
    }
  }

  function ticket(c?: Binding) {
    const items = rows(c?.id ?? '').filter(w => belongs(w, c) && w.registered && w.pending)
    return items.length ? () => {
      if (!paused()) for (const w of items) db.update(watches).set({ pending: false })
        .where(and(eq(watches.id, w.id), eq(watches.sequence, w.sequence))).run()
    } : undefined
  }
  return { listen, maintain, ticket, covered: (c: Binding) => ready && rows(c.id).some(w => belongs(w,c) && active(w)),
    healthy: () => healthy, close: () => { ready = false; server.close() } }
}
