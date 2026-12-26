import { XMLParser } from 'fast-xml-parser'
import { DateTime } from 'luxon'
import { z } from 'zod'
import { localDay, localInstant, modiin, zone, type Boundary, type Observance } from './hebcal'

export const ksymUrl = 'https://ksym.org.il/en/zmanim'

export interface Publication {
  publishedAt: string
  times: Partial<Record<Boundary, string>>
  disputed?: Partial<Record<Boundary, string[]>>
  quarantine: Partial<Record<Boundary, string>>
}

// Only the simple, explicitly closed table dialect on KSYM's weekly page.
// Never interpret the page as executable HTML or expand external entities.
const parser = new XMLParser({
  ignoreAttributes: false, parseTagValue: false, processEntities: false,
  maxNestedTags: 6, isArray: name => ['tbody', 'tr', 'td'].includes(name)
})
const attrs = { '@_style': z.string().optional(), '@_class': z.string().optional() }
const cell = z.object({ ...attrs, '#text': z.string().default('') })
const row = z.object({ ...attrs, td: z.array(cell).min(1).max(8) })
const table = z.object({ tbody: z.array(z.object({ tr: z.array(row).max(150) })).min(1).max(8) })

function readRows(html: string) {
  if (html.length > 256_000) throw new Error('KSYM page too large')
  const page = html.replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
  const openings = [...page.matchAll(/<table\b[^<>]*\sclass=["']\s*zmantable\s*["'][^<>]*>/gi)]
  if (openings.length !== 1) throw new Error('Expected one KSYM schedule')
  const index = openings[0].index!
  const end = page.indexOf('</table>', index)
  const fragment = page.slice(index, end + 8)
  if (end < 0 || /<(?!\/?(?:table|tbody|tr|td)\b)/.test(fragment) || /<table\b/.test(fragment.slice(1))) {
    throw new Error('Unsupported KSYM table markup')
  }
  const parsed = parser.parse(fragment.replaceAll('&nbsp;', ' '), true)
  return table.parse(parsed.table).tbody.flatMap(body => body.tr)
}

function publicationTime(text: string, now: DateTime, entry: DateTime) {
  const stamp = text.replace('&#43;', '+').replace(/\s+\([^()]+\)$/, '')
  const published = DateTime.fromFormat(stamp, "'Published at:' ccc LLL d yyyy HH:mm:ss 'GMT'ZZZ",
    { locale: 'en-US', setZone: true })
  if (!published.isValid || !now.isValid || published.offset !== published.setZone(zone).offset ||
      published > now || published > entry || published < entry.minus({ days: 7 })) {
    throw new Error('Invalid or stale KSYM publication')
  }
  return published.toISO({ suppressMilliseconds: true })!
}

const starts = new Set(['Candle Lighting', 'Shabbat Candle Lighting'])
const ends = new Set(['Arvit/Tzeit Shabbat', 'Tzeit Shabbat'])
const holidayEnds = new Set(['Maariv and Tzeit HaChag', 'Maariv and Tzeit HaChag (upstairs)', 'Tzeit HaChag'])

function hidden(node: z.infer<typeof cell> | z.infer<typeof row>) {
  return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(node['@_style'] ?? '')
}

export function parseKsym(html: string, period: Observance, now: DateTime): Publication {
  if (period.geonameid !== modiin.geonameid) throw new Error('KSYM only covers Modiin')
  const rows = readRows(html)
  const entry = localInstant(period.start)
  const exit = localInstant(period.end)
  const publishedAt = publicationTime(rows[0]?.td[0]['#text'] ?? '', now, entry)
  const result: Publication = { publishedAt, times: {}, quarantine: {} }
  const headers = new Map<string, Boundary[]>()
  const dateLabel = (day: DateTime) => day.setLocale('en-US').toFormat('ccc, LLL d')
  // Weekly tables put Friday lighting under Saturday's heading. On a
  // multi-day period this must never be reused for a different evening.
  for (const day of period.days) {
    const date = localDay(day.date)
    if (day.shabbat) {
      const keys: Boundary[] = []
      if (day === period.days[0]) keys.push('start')
      if (day === period.days.at(-1)) keys.push('end')
      headers.set('Shabbat, ' + date.setLocale('en-US').toFormat('LLL d'), keys)
    }
    if (day.holiday) {
      if (day === period.days[0]) headers.set(dateLabel(entry) + ' – Erev ' + day.holiday, ['start'])
      if (day === period.days.at(-1)) headers.set(dateLabel(exit) + ' – ' + day.holiday, ['end'])
    }
  }

  let section: Boundary[] = []
  let matched = false
  let shabbat = false
  for (const line of rows) {
    if (hidden(line)) continue
    const cells = line.td.filter(c => !hidden(c))
    const heading = cells.find(c => c['@_class']?.trim() === 'zmanhead')
    if (heading || line.td.length === 1) {
      const label = heading?.['#text'].split(/\r?\n/)[0].trim() ?? ''
      section = headers.get(label) ?? []
      shabbat = label.startsWith('Shabbat,')
      if (section.length) matched = true
      continue
    }
    if (!section.length) continue
    const column = (n: number) => cells.filter(c => c['@_class']?.trim() === 'zmancol' + n)
    const labels = column(2)
    if (labels.length !== 1) throw new Error('Ambiguous KSYM row')
    const label = labels[0]['#text'].replace(/\s+/g, ' ')
    const key = starts.has(label) ? 'start' : (shabbat ? ends : holidayEnds).has(label) ? 'end' : null
    if (!key || !section.includes(key)) continue
    const times = column(3)
    const time = times[0]?.['#text']
    if (times.length !== 1 || !/^(1[2-9]|2[0-3]):[0-5]\d$/.test(time ?? '') || result.times[key]) {
      result.quarantine[key] = 'Duplicate or malformed KSYM time'
      result.disputed ??= {}
      result.disputed[key] = [...(result.disputed[key] ?? []), ...(result.times[key] ? [result.times[key]!] : []),
        ...times.map(c => c['#text'].slice(0, 16))].slice(0, 8)
      delete result.times[key]
    } else if (!result.quarantine[key]) {
      const date = period[key].slice(0, 10)
      result.times[key] = DateTime.fromISO(date + 'T' + time, { zone }).toISO({ suppressMilliseconds: true })!
    }
  }
  if (!matched) throw new Error('No KSYM section for this observance')
  return result
}
