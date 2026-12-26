import { localInstant as parseInstant, modiin, type Boundary, type Observance } from './hebcal'
import type { Publication } from './ksym'

interface LocalTime {
  at: string
  publishedAt: string
}

// One in-memory snapshot per period. Pass it back on the next comparison.
// Keep unresolved conflicts across failed or partial refreshes as well.
export interface LocalCache {
  entryDate: string
  exitDate: string
  times: Partial<Record<Boundary, LocalTime>>
  disputed?: Publication['disputed']
  heldAt?: Partial<Record<Boundary, string>>
  quarantine: Publication['quarantine']
}

export interface ResolutionOptions {
  manual?: Partial<Record<Boundary, string>>
  cached?: LocalCache
  publication?: Publication
  reviewMinutes?: number
}

interface Selection {
  at: string
  source: 'manual' | 'ksym' | 'cached-ksym' | 'hebcal'
}

export interface BoundaryReport {
  hebcal: string
  selected?: Selection
  differenceMinutes?: number
  warnings: string[]
  quarantine?: string
}

export interface Comparison {
  start: BoundaryReport
  end: BoundaryReport
  cache: LocalCache
}

export function compare(period: Observance, options: ResolutionOptions = {}): Comparison {
  const { publication, manual, cached, reviewMinutes = 5 } = options
  if (!Number.isFinite(reviewMinutes) || reviewMinutes < 0) throw new Error('Invalid review threshold')
  if ((publication || cached) && period.geonameid !== modiin.geonameid) throw new Error('Wrong KSYM location')
  const localInstant = (value: string) => parseInstant(value, period.tzid)
  const entry = localInstant(period.start)
  const cache: LocalCache = {
    entryDate: period.start.slice(0, 10), exitDate: period.end.slice(0, 10),
    times: {}, quarantine: {}
  }
  if (cached && (cached.entryDate !== cache.entryDate || cached.exitDate !== cache.exitDate)) {
    throw new Error('Wrong cached period')
  }

  function resolve(key: Boundary): BoundaryReport {
    const hebcal = period[key]
    const expected = localInstant(hebcal)
    const report: BoundaryReport = { hebcal, warnings: [] }
    const sameDate = (value: string) => localInstant(value).hasSame(expected, 'day')
    const previous = cached?.times[key]
    let hold = cached?.quarantine[key]
    let heldAt = cached?.heldAt?.[key]
    let disputed = cached?.disputed?.[key]
    if (previous) {
      if (!sameDate(previous.at)) throw new Error('Wrong cached boundary')
      cache.times[key] = previous
    }
    const current = publication?.times[key]
    if (publication) {
      const stamp = localInstant(publication.publishedAt)
      if (stamp > entry || stamp < entry.minus({ days: 7 }) ||
          (previous && stamp < localInstant(previous.publishedAt))) {
        report.warnings.push('Stale or out-of-window KSYM publication ignored')
      } else if (hold && heldAt && stamp <= localInstant(heldAt)) {
        report.warnings.push('Replaying a disputed publication cannot clear review')
      } else if (publication.quarantine[key]) {
        hold = publication.quarantine[key]
        heldAt = publication.publishedAt
        disputed = publication.disputed?.[key]
      } else if (current) {
        const delta = localInstant(current).diff(expected, 'minutes').minutes
        report.differenceMinutes = delta
        if (!sameDate(current) || Math.abs(delta) > reviewMinutes) {
          hold = 'KSYM date or time requires review'
        } else if (previous && previous.at !== current &&
            (previous.publishedAt === publication.publishedAt ||
             (key === 'end' && localInstant(current) < localInstant(previous.at)))) {
          hold = 'Conflicting KSYM revision requires review'
        } else {
          hold = undefined
          cache.times[key] = { at: current, publishedAt: publication.publishedAt }
        }
        if (hold) {
          heldAt = publication.publishedAt
          disputed = [current]
        }
      }
    }

    const local = cache.times[key]
    if (local) {
      report.differenceMinutes ??= localInstant(local.at).diff(expected, 'minutes').minutes
      report.selected = { at: local.at, source: local === previous ? 'cached-ksym' : 'ksym' }
    }
    if (report.differenceMinutes) report.warnings.push('KSYM minus Hebcal: ' + report.differenceMinutes + ' min')
    if (hold) {
      if (heldAt) {
        cache.heldAt ??= {}
        cache.heldAt[key] = heldAt
      }
      if (disputed) {
        cache.disputed ??= {}
        cache.disputed[key] = disputed
      }
      report.quarantine = cache.quarantine[key] = hold
      report.warnings.push(hold)
      // Keep accepted data but never suggest an exit while conflicting evidence is unresolved.
      if (key === 'end') delete report.selected
    } else {
      report.selected ??= { at: hebcal, source: 'hebcal' }
    }
    const override = manual?.[key]
    if (override !== undefined) {
      if (!sameDate(override)) throw new Error('Override on wrong date')
      report.selected = { at: override, source: 'manual' }
    }
    return report
  }

  const start = resolve('start')
  const end = resolve('end')
  return { start, end, cache }
}

// Pure planning only. No network requests, polling, timers or persisted state.
export function refreshOpportunities(entry: string, covered: boolean): string[] {
  const start = parseInstant(entry)
  return covered ? [] : [72, 48, 24, 6, 1].map(hours =>
    start.minus({ hours }).toISO({ suppressMilliseconds: true })!)
}
