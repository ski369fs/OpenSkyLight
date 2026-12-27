import { randomUUID } from 'node:crypto'
import { and, count, desc, eq, gte, inArray, like, sql } from 'drizzle-orm'
import { DateTime } from 'luxon'
import type { BoundaryView, ScheduleView, ShabbatRequest, ShabbatConfig } from '@shared/shabbat'
import type { AppDb } from '../../db/client'
import { shabbatOverrides as overrides, shabbatPeriods as periods, shabbatPublications as publications } from '../../db/schema'
import { invalid } from '../errors'
import type { SettingsService } from '../settingsService'
import { evening, exportCsv, planCsv, type Edit } from './csv'
import type { Boundary } from './hebcal'
import { checkKsym, readHebcalPublication } from './providers'
import { compare } from './resolve'
import { nextCheck, retrieval } from './maintenance'

type Provider = 'hebcal' | 'ksym'

export function scheduleScope({ geonameid, tzid, israel, candleMinutes, havdalahMinutes, elevation }: ShabbatConfig) {
  return JSON.stringify([geonameid, tzid, israel, candleMinutes, havdalahMinutes, elevation])
}

export function effectiveTime(selected: string, key: Boundary, profile: ShabbatConfig) {
  return DateTime.fromISO(selected, { zone: profile.tzid })
    .plus({ minutes: key === 'start' ? -profile.before : profile.after }).toISO({ suppressMilliseconds: true })
}

export function createShabbatService(db: AppDb, settings: SettingsService,
  request: Parameters<typeof readHebcalPublication>[0] = (url, init) => fetch(url, init),
  now = () => DateTime.now(),
  policy: { enabled: boolean; recurringKsym: boolean; signal: () => AbortSignal } = {
    enabled: false, recurringKsym: false, signal: () => new AbortController().signal
  }) {
  let pending: { token: string; snapshot: string; edits: Edit[] } | undefined
  let validating = false

  function plan(profile: ShabbatConfig, local: DateTime): ScheduleView['maintenance'] {
    const scope = scheduleScope(profile)
    const enabled = policy.enabled && profile.ksym && profile.automaticKsym
    const base = { enabled, permitted: policy.recurringKsym, complete: false }
    if (!profile.ksym) return base
    const row = db.select().from(periods).where(and(eq(periods.scope, scope),
      gte(periods.entry, local.toISODate()!))).orderBy(periods.entry).limit(2).all()
      .find(r => Date.parse(r.period.start) > local.toMillis())
    if (!row) return base
    const { entry, resolution } = row
    const edits = db.select().from(overrides).where(and(eq(overrides.scope, scope), eq(overrides.entry, entry))).all()
    const complete = (['start', 'end'] as const).every(k => edits.some(e => e.boundary === k) ||
      (!!resolution.cache.times[k] && !resolution.cache.quarantine[k]))
    const start = edits.find(e => e.boundary === 'start')?.instant ?? resolution.start.selected?.at
    if (!start) return base
    const cutoff = Math.min(Date.parse(row.period.start), Date.parse(start) - profile.before * 60_000)
    const next = enabled && policy.recurringKsym
      ? nextCheck(start, complete, local, retrieval(settings, 'ksym', scope, entry), cutoff) : undefined
    return { ...base, entry, complete, nextCheck: next ? DateTime.fromMillis(next, { zone: profile.tzid }).toISO()! : undefined }
  }

  async function maintain() {
    if (!policy.enabled || validating || policy.signal().aborted) return
    const profile = settings.getAll().shabbat
    if (!profile.automaticRequested && !(profile.ksym && profile.automaticKsym && policy.recurringKsym)) return
    const local = now().setZone(profile.tzid)
    const scope = scheduleScope(profile)
    const upcoming = plan(profile, local)
    if (upcoming.entry && upcoming.nextCheck && Date.parse(upcoming.nextCheck) <= local.toMillis()) {
      return run({ action: 'validate', provider: 'ksym', year: Number(upcoming.entry.slice(0, 4)) })
    }
    // Schedules are keyed by entry year. Include a possible December carry-over.
    const years = new Set([local.year, local.minus({ days: 3 }).year, local.plus({ days: 45 }).year])
    for (const year of years) {
      if (year < 2000 || year > 2100) continue
      const coverage = db.select({ saved: count(), expected: sql<number>`json_array_length(${publications.payload})` })
        .from(periods).innerJoin(publications, eq(periods.hebcalId, publications.id))
        .where(and(eq(periods.scope, scope), like(periods.entry, year + '-%')))
        .groupBy(periods.hebcalId).all()
      if (coverage.length === 1 && coverage[0].saved === coverage[0].expected) continue
      if (retrieval(settings, 'hebcal', scope, String(year)).earliest > local.toMillis()) continue
      return run({ action: 'validate', provider: 'hebcal', year })
    }
  }

  async function run(req: ShabbatRequest): Promise<ScheduleView> {
    const profile = settings.getAll().shabbat
    const { tzid } = profile
    const scope = scheduleScope(profile)
    const local = now().setZone(tzid)
    const year = req.year ?? local.year
    const prefix = year + '-%'
    const errorKey = (provider: Provider) => 'shabbat-error-' + scope + year + provider
    const rows = () => db.select().from(periods)
      .where(and(eq(periods.scope, scope), like(periods.entry, prefix))).orderBy(periods.entry).all()
    const edits = () => db.select().from(overrides)
      .where(and(eq(overrides.scope, scope), like(overrides.entry, prefix))).all()
    const snapshot = () => JSON.stringify([profile, year, rows(), edits()])
    const lookup = (entry: string) => {
      const row = rows().find(r => r.entry === entry)
      if (!row) throw invalid('Validate the observance first')
      return row
    }

    function view(): ScheduleView {
      const saved = edits()
      const records = rows()
      const warnings: string[] = []
      const status: ScheduleView['status'] = { hebcal: {}, ksym: {} }
      for (const provider of ['hebcal', 'ksym'] as const) {
        const ids = records.flatMap(r => provider === 'hebcal' ? [r.hebcalId] : r.ksymId ? [r.ksymId] : [])
        const last = db.select({ at: publications.retrievedAt })
          .from(publications).where(inArray(publications.id, ids))
          .orderBy(desc(publications.retrievedAt)).limit(1).get()
        status[provider] = { lastSuccess: last?.at, error: settings.getRaw(errorKey(provider)) ?? undefined }
      }
      const list = records.map(({ entry, period, resolution }) => {
        const boundary = (key: Boundary): BoundaryView => {
          const report = resolution[key]
          const cached = resolution.cache.times[key]
          const edit = saved.find(e => e.entry === entry && e.boundary === key)
          const selected = edit?.instant ?? report.selected?.at
          const effective = selected ? effectiveTime(selected, key, profile) ?? undefined : undefined
          return {
            hebcal: report.hebcal, ksym: cached?.at, publishedAt: cached?.publishedAt,
            selected, source: edit?.source ?? (cached && report.selected && status.ksym.error ? 'cached-ksym' : report.selected?.source), effective,
            warnings: report.warnings, disputed: resolution.cache.disputed?.[key]
          }
        }
        return {
          entry, exit: period.end.slice(0, 10), transitions: period.transitions,
          title: period.days.map(d => d.holiday ?? d.portion ?? 'Shabbat').join(' · '),
          start: boundary('start'), end: boundary('end')
        }
      })
      if (!list.length) warnings.push('No validated schedule for this location and entry year.')
      else if (list.at(-1)!.exit <= local.plus({ days: 14 }).toISODate()! && year >= local.year &&
          !db.select({ entry: periods.entry }).from(periods)
            .where(and(eq(periods.scope, scope), like(periods.entry, (year + 1) + '-%'))).get()) {
        warnings.push('Coverage ends soon. Check the next entry year.')
      }
      if (list.some(p => !p.end.selected)) warnings.push('Exit under review. Set an explicit exit before use.')
      return { year, today: local.toISODate()!, periods: list, status, warnings, maintenance: plan(profile, local) }
    }

    async function validate(provider: Provider) {
      const existing = rows()
      const row = existing.find(r => DateTime.fromISO(r.period.start) > local)
      if (provider === 'ksym' && (!profile.ksym || !row || DateTime.fromISO(row.period.start) > local.plus({ days: 7 }))) {
        throw invalid('Enable KSYM and validate a year with an entry in the next seven days.')
      }
      const target = provider === 'hebcal' ? String(year) : row!.entry
      const record = retrieval(settings, provider, scope, target)
      const signal = policy.signal()
      signal.throwIfAborted()
      if (record.blockedUntil > local.toMillis()) throw invalid('Provider rate limit. Try again later.')
      if ((record.state.freshUntil ?? 0) > local.toMillis() && record.state.success) return
      const manual = provider === 'ksym' && row ? edits().find(e => e.entry === row.entry && e.boundary === 'start') : undefined
      const entryTime = provider === 'ksym' ? manual?.instant ?? row?.resolution.start.selected?.at : undefined
      await record.run(request, signal, now, entryTime, async transport => {
        const id = randomUUID()
        const publication = { id, scope, provider, profile }
        const unchanged = () => {
          signal.throwIfAborted()
          policy.signal().throwIfAborted()
          if (JSON.stringify(settings.getAll().shabbat) !== JSON.stringify(profile)) {
            throw invalid('Settings changed during validation. Try again.')
          }
        }
        if (provider === 'hebcal') {
          // Group by the evening of entry, including December 31 entries.
          const result = await readHebcalPublication(transport, year + '-01-02', (year + 1) + '-01-01', profile)
          unchanged()
          const payload = result.periods.filter(p => p.start.startsWith(year + '-'))
          if (!payload.length || existing.some(r => !payload.some(p =>
            p.start.startsWith(r.entry) && p.end.startsWith(r.period.end.slice(0, 10))))) {
            throw invalid('Calendar structure changed. Previous schedule retained.')
          }
          db.transaction(tx => {
            tx.insert(publications).values({ ...publication, payload, publishedAt: result.publishedAt,
              retrievedAt: now().toUTC().toISO()! }).run()
            for (const period of payload) {
              const entry = period.start.slice(0, 10)
              const old = existing.find(r => r.entry === entry)
              const resolution = compare(period, { cached: old?.ksymId ? old.resolution.cache : undefined })
              const update = { hebcalId: id, period, resolution }
              tx.insert(periods).values({ scope, entry, ...update })
                .onConflictDoUpdate({ target: [periods.scope, periods.entry], set: update }).run()
            }
            settings.deleteRaw(errorKey(provider))
          })
        } else {
          if (!row) throw invalid('No upcoming period')
          const checked = await checkKsym(transport, row.period, local, { cached: row.resolution.cache }, record.state)
          unchanged()
          if (checked.status === 'unchanged' && row.ksymId) {
            db.transaction(tx => {
              tx.update(publications).set({ retrievedAt: now().toUTC().toISO()! })
                .where(eq(publications.id, row.ksymId!)).run()
              settings.deleteRaw(errorKey(provider))
            })
            return
          }
          if (checked.status !== 'compared' || !Object.keys(checked.publication.times).length &&
              !Object.keys(checked.publication.quarantine).length) throw invalid('No matching KSYM publication')
          const payload = checked.publication
          if (row.ksymId) {
            const previous = db.select().from(publications).where(eq(publications.id, row.ksymId)).get()
            if (previous?.publishedAt && Date.parse(previous.publishedAt) > Date.parse(payload.publishedAt)) throw invalid('Older KSYM publication')
          }
          db.transaction(tx => {
            tx.insert(publications).values({ ...publication, payload, publishedAt: payload.publishedAt,
              retrievedAt: now().toUTC().toISO()! }).run()
            tx.update(periods).set({ ksymId: id, resolution: checked.result })
              .where(and(eq(periods.scope, scope), eq(periods.entry, row.entry))).run()
            settings.deleteRaw(errorKey(provider))
          })
          Object.assign(record.state, checked.validators)
        }
      })
    }

    function write(changes: Edit[], source: 'manual' | 'imported') {
      db.transaction(tx => {
        for (const change of changes) {
          const value = { ...change, scope, source, updatedAt: now().toUTC().toISO()! }
          tx.insert(overrides).values(value).onConflictDoUpdate({
            target: [overrides.scope, overrides.entry, overrides.boundary], set: value
          }).run()
        }
      })
    }

    if (req.action === 'view') return view()
    if (validating) throw invalid('Wait for validation to finish')
    if (req.action === 'validate') {
      validating = true
      try {
        await validate(req.provider)
      } catch (e) {
        const reason = e instanceof Error && e.name === 'AppError' ? e.message : 'Unable to retrieve, validate or save schedule.'
        settings.setRaw(errorKey(req.provider), reason + ' Cached data retained.')
      } finally {
        validating = false
      }
    } else if (req.action === 'edit') {
      const { entry, boundary, time } = req
      const date = lookup(entry).period[boundary].slice(0, 10)
      if (time === null) {
        db.delete(overrides).where(and(eq(overrides.scope, scope), eq(overrides.entry, entry),
          eq(overrides.boundary, boundary))).run()
      } else write([{ entry, boundary, instant: evening(date, time, tzid) }], 'manual')
    } else if (req.action === 'export') {
      const result = view()
      return { ...result, csv: exportCsv(result.periods) }
    } else if (req.action === 'preview') {
      pending = undefined
      const result = view()
      const plan = planCsv(req.csv, result.periods, tzid, req.replace)
      const token = randomUUID()
      pending = { token, snapshot: snapshot(), edits: plan.edits }
      result.preview = { token, preserved: plan.preserved, changes: plan.edits.map(e => ({
        date: e.instant.slice(0, 10), boundary: e.boundary, to: e.instant,
        from: result.periods.find(p => p.entry === e.entry)![e.boundary].selected
      })) }
      return result
    } else {
      if (!pending || pending.token !== req.token || snapshot() !== pending.snapshot) {
        throw invalid('Schedule changed or preview expired. Preview the file again.')
      }
      const changes = pending.edits
      pending = undefined
      write(changes, 'imported')
    }
    return view()
  }

  return { run, maintain }
}
