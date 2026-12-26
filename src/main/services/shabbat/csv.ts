import { DateTime } from 'luxon'
import { clock, type PeriodView } from '@shared/shabbat'
import { invalid } from '../errors'
import type { Boundary } from './hebcal'

const header = 'entry_date,entry_time,exit_date,exit_time'
export interface Edit {
  entry: string
  boundary: Boundary
  instant: string
}

export function evening(date: string, time: string, zone: string) {
  const local = date + 'T' + time
  const dt = DateTime.fromISO(local, { zone })
  if (!clock.safeParse(time).success || !dt.isValid || dt.hour < 12 ||
      dt.toFormat("yyyy-MM-dd'T'HH:mm") !== local || dt.getPossibleOffsets().length !== 1) {
    throw invalid('Expected an unambiguous local evening time on ' + date + ' (12:00–23:59)')
  }
  return dt.toISO({ suppressMilliseconds: true })!
}

export function exportCsv(periods: PeriodView[]) {
  if (!periods.length) throw invalid('Validate the year first')
  return [header, ...periods.map(p => {
    if (!p.start.selected || !p.end.selected) throw invalid('Resolve disputed times before exporting')
    return [p.entry, p.start.selected.slice(11, 16), p.exit, p.end.selected.slice(11, 16)].join(',')
  })].join('\r\n') + '\r\n'
}

// Strict four-column interchange. No formulas, free text, locale dates or inferred transitions.
export function planCsv(csv: string, periods: PeriodView[], zone: string, replace: boolean) {
  const lines = csv.replace(/^\uFEFF/, '').replace(/\r?\n$/, '').split(/\r?\n/)
  if (lines.shift() !== header || !lines.length || lines.length > periods.length) {
    throw invalid('Use the exported CSV header and one row per observance')
  }
  const seen = new Set<string>()
  const edits: Edit[] = []
  let preserved = 0
  for (const [i, line] of lines.entries()) {
    const fields = line.split(',')
    const [entry, start, exit, end] = fields
    const period = periods.find(p => p.entry === entry && p.exit === exit)
    if (fields.length !== 4 || !period || seen.has(entry)) {
      throw invalid('Duplicate or mismatched observance on line ' + (i + 2))
    }
    seen.add(entry)
    for (const boundary of ['start', 'end'] as const) {
      const instant = boundary === 'start' ? evening(entry, start, zone) : evening(exit, end, zone)
      const current = period[boundary]
      if (instant === current.selected) continue
      if (!replace && (current.source === 'manual' || current.source === 'imported')) preserved++
      else edits.push({ entry, boundary, instant })
    }
  }
  return { edits, preserved }
}
