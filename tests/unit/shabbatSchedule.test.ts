import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { DateTime } from 'luxon'
import { afterEach, expect, it, vi } from 'vitest'
import { openDatabase } from '../../src/main/db/client'
import { createSettingsService } from '../../src/main/services/settingsService'
import { createShabbatService } from '../../src/main/services/shabbat/schedule'
import { hebcalUrl, modiin, parseHebcal } from '../../src/main/services/shabbat/hebcal'
import { shabbatConfig, shabbatDefaults, shabbatRequest } from '../../src/shared/shabbat'
import { calendar } from '../fixtures/shabbat/data'

const page = readFileSync(new URL('../fixtures/shabbat/vayechi.html', import.meta.url), 'utf8')
const year = 2026
it('checks the Diaspora second day and location independently of the device timezone', () => {
  const profile = { ...modiin, israel: false, tzid: 'America/New_York', geonameid: 5128581 }
  const day = '2026-05-22'
  const range = { start: '2026-05-21', end: '2026-05-23' }
  const location = { ...profile, latitude: 40.71, longitude: -74, cc: 'US' }
  const items = [
    { date: range.start + 'T19:45:00-04:00', category: 'candles', title: 'Entry' },
    { date: day, category: 'holiday', title: 'Shavuot I', yomtov: true },
    { date: day + 'T19:46:00-04:00', category: 'candles', title: 'Transition' },
    { date: range.end + 'T20:40:00-04:00', category: 'havdalah', title: 'Exit' },
    { date: range.end, category: 'holiday', title: 'Shavuot II', yomtov: true }
  ]
  expect(new URL(hebcalUrl(day, day, profile)).searchParams.get('i')).toBe('off')
  expect(parseHebcal({ location, range, items }, day, day, profile)[0].days).toHaveLength(2)
  expect(() => parseHebcal({ location, range, items: items.slice(0, -1) }, day, day, profile)).toThrow(/Missing/)
  expect(() => parseHebcal({ location, range, items }, day, day, { ...profile, israel: true })).toThrow()
})
const entry = '2026-12-25'
const now = () => {
  const instant = DateTime.fromISO('2026-12-25T10:00', { zone: 'Asia/Jerusalem' })
  if (!instant.isValid) throw new Error('Invalid fixture time')
  return instant
}
const hebcal = { action: 'validate', year, provider: 'hebcal' } as const
const ksym = { ...hebcal, provider: 'ksym' } as const
const view = { action: 'view', year } as const
const start = { action: 'edit', entry, year, boundary: 'start', time: '16:13' } as const
const csv = 'entry_date,entry_time,exit_date,exit_time\r\n2026-12-25,16:11,2026-12-26,17:32'
const preview = { action: 'preview', year, csv, replace: false } as const
const dir = mkdtempSync(join(tmpdir(), 'osl-schedule-'))
let handle: ReturnType<typeof openDatabase>
function setup(path = ':memory:') {
  handle = openDatabase(path)
  const settings = createSettingsService(handle.db)
  const request = vi.fn(async (url: string) => url.startsWith('https://www.hebcal.com/hebcal?')
    ? Response.json(calendar) : new Response(page, { headers: { 'content-type': 'text/html' } }))
  const { run } = createShabbatService(handle.db, settings, request, now)
  return { run, request, settings, sql: handle.sqlite }
}
afterEach(() => {
  if (handle?.sqlite.open) handle.sqlite.close()
})

it('migrates synthetic v1 data, fills older settings and retains accepted data on reopen', async () => {
  const path = join(dir, 'synthetic.db')
  const old = new Database(path)
  const source = readFileSync(new URL('../../src/main/db/migrations.ts', import.meta.url), 'utf8')
  old.exec(source.split(String.fromCharCode(96))[1])
  old.pragma('user_version = 1')
  old.exec("INSERT INTO people(id,name,color,created_at) VALUES('one','Synthetic','blue','2026-01-01')")
  old.prepare('INSERT INTO settings VALUES(?,?)').run('timeFormat', '"24h"')
  old.close()
  const { settings, run, sql } = setup(path)
  expect(settings.getAll()).toMatchObject({ timeFormat: '24h', shabbat: shabbatDefaults })
  settings.setRaw('shabbat', '{"ksym":true}')
  expect(settings.getAll().shabbat.before).toBe(5)
  await run(hebcal)
  await run(ksym)
  await run(start)
  sql.close()
  const reopened = setup(path)
  expect(reopened.sql.pragma('user_version', { simple: true })).toBe(2)
  expect(reopened.sql.prepare('SELECT name FROM people').get()).toEqual({ name: 'Synthetic' })
  expect(reopened.sql.pragma('foreign_key_check')).toEqual([])
  expect(reopened.sql.pragma('integrity_check', { simple: true })).toBe('ok')
  const saved = await reopened.run(view)
  expect(saved.periods.at(-1)).toMatchObject({
    start: { source: 'manual', effective: '2026-12-25T16:08:00+02:00' },
    end: { source: 'ksym', selected: '2026-12-26T17:16:00+02:00', effective: '2026-12-26T17:16:00+02:00' }
  })
  expect(saved.status.ksym.lastSuccess).toBeTruthy()
  expect(reopened.request).not.toHaveBeenCalled()
  reopened.sql.close()
  rmSync(dir, { recursive: true })
})

it('isolates cached periods, previews and overrides by location, region and calculation profile', async () => {
  const { run, settings, request } = setup()
  const base = { ...shabbatDefaults, geonameid: 12345, automaticRequested: true }
  settings.set({ shabbat: base })
  request.mockResolvedValueOnce(Response.json({ ...calendar, location: { ...calendar.location, geonameid: base.geonameid } }))
  await run(hebcal)
  await run(start)
  const token = (await run(preview)).preview!.token
  for (const change of [{ geonameid: 12346 }, { tzid: 'Asia/Amman' }, { israel: false },
    { candleMinutes: 23 }, { havdalahMinutes: 34 }, { elevation: true }]) {
    settings.set({ shabbat: shabbatConfig.parse({ ...base, ...change }) })
    expect((await run(view)).periods).toEqual([])
    await expect(run(start)).rejects.toThrow(/Validate/)
    await expect(run({ action: 'apply', year, token })).rejects.toThrow(/expired/)
  }
  settings.set({ shabbat: { ...base, before: 7 } })
  expect((await run(view)).periods.at(-1)?.start).toMatchObject({
    source: 'manual', effective: '2026-12-25T16:06:00+02:00'
  })
  expect(request).toHaveBeenCalledTimes(1)
})

it('initializes fresh, keeps missing coverage explicit and validates settings and IPC', async () => {
  const { run, request, sql } = setup()
  expect(sql.pragma('user_version', { simple: true })).toBe(2)
  expect((await run(view)).warnings.join()).toMatch(/No validated/)
  await run(ksym)
  expect(request).not.toHaveBeenCalled()
  expect(shabbatRequest.safeParse({ ...hebcal, url: 'https://example.org' }).success).toBe(false)
  for (const bad of [{ tzid: 'Bogus/Zone' }, { israel: false }, { before: -1 }, { ksym: true, geonameid: 1 }]) {
    expect(shabbatConfig.safeParse({ ...shabbatDefaults, ...bad }).success).toBe(false)
  }
})

it('retains provider data on failed reads and rolls back an interrupted annual replacement', async () => {
  const { run, request, settings, sql } = setup()
  settings.set({ shabbat: { ...shabbatDefaults, ksym: true } })
  await run(hebcal)
  const saved = await run(ksym)
  request.mockRejectedValueOnce(new Error('offline'))
  const retained = await run(ksym)
  expect(retained.periods.at(-1)?.end.source).toBe('cached-ksym')
  expect(retained.periods.at(-1)?.end.selected).toBe(saved.periods.at(-1)?.end.selected)
  request.mockResolvedValueOnce(Response.json({}))
  expect((await run(hebcal)).status.hebcal.error).toBeTruthy()
  sql.exec("CREATE TRIGGER interrupt BEFORE UPDATE ON shabbat_periods WHEN NEW.entry='2026-12-25' BEGIN SELECT RAISE(ABORT,'stop'); END")
  expect((await run(hebcal)).periods).toEqual(retained.periods)
  expect(sql.prepare('SELECT count(*) AS n FROM shabbat_publications').get()).toEqual({ n: 2 })
  sql.exec('DROP TRIGGER interrupt')
  expect((await run(hebcal)).periods.at(-1)?.end.source).toBe('cached-ksym')
})

it('keeps disputed exits blocked through refresh, edit and independent reset', async () => {
  const { run, request, settings } = setup()
  settings.set({ shabbat: { ...shabbatDefaults, ksym: true } })
  await run(hebcal)
  request.mockResolvedValueOnce(new Response(page.replace('17:16', '17:51'), { headers: { 'content-type': 'text/html' } }))
  const disputed = await run(ksym)
  expect(disputed.periods.at(-1)?.end.disputed?.[0]).toContain('17:51')
  expect((await run(ksym)).periods.at(-1)?.end.selected).toBeUndefined()
  expect((await run(hebcal)).periods.at(-1)?.end.effective).toBeUndefined()
  await expect(run({ action: 'export', year })).rejects.toThrow(/disputed/)
  await run(start)
  const end = { ...start, boundary: 'end', time: '17:20' } as const
  expect((await run(end)).periods.at(-1)?.end.source).toBe('manual')
  const reset = (await run({ ...end, time: null })).periods.at(-1)!
  expect(reset.end.selected).toBeUndefined()
  expect(reset.start.source).toBe('manual')
})

it('previews only changes, protects prior edits, expires stale previews and rolls back failed imports', async () => {
  const { run, sql } = setup()
  await run(hebcal)
  const exported = (await run({ action: 'export', year })).csv!
  expect((await run({ ...preview, csv: exported })).preview?.changes).toHaveLength(0)
  const apply = (token: string) => run({ action: 'apply', year, token })
  const stale = (await run(preview)).preview!
  await run(start)
  await expect(apply(stale.token)).rejects.toThrow(/expired/)
  const plan = (await run(preview)).preview!
  expect(plan.preserved).toBe(1)
  expect(plan.changes).toHaveLength(1)
  const applied = await apply(plan.token)
  expect(applied.periods.at(-1)).toMatchObject({ start: { source: 'manual' }, end: { source: 'imported' } })
  await expect(apply(plan.token)).rejects.toThrow()
  sql.exec("CREATE TRIGGER interrupt BEFORE INSERT ON shabbat_overrides WHEN NEW.boundary='end' BEGIN SELECT RAISE(ABORT,'stop'); END")
  const replace = (await run({ ...preview, replace: true, csv: csv.replace('17:32', '17:34') })).preview!
  expect(replace.changes).toHaveLength(2)
  await expect(apply(replace.token)).rejects.toThrow()
  expect((await run(view)).periods).toEqual(applied.periods)
})

it('rejects mismatches and duplicates, preserves continuous periods and applies DST-aware offsets', async () => {
  const { run, settings } = setup()
  await run(hebcal)
  for (const bad of [csv + '\n' + csv.split('\n')[1], csv.replace('12-26', '12-27'),
    csv.replace('16:11', '25:00'), csv.replace('16:11', '=1+2'), csv + ',']) {
    await expect(run({ ...preview, csv: bad })).rejects.toThrow()
  }
  settings.set({ shabbat: { ...shabbatDefaults, before: 10, after: 7 } })
  const multi = csv.split('\n')[0] + '\n2026-05-21,18:21,2026-05-23,20:32'
  const plan = (await run({ ...preview, csv: multi })).preview!
  const result = await run({ action: 'apply', token: plan.token, year })
  const p = result.periods.find(p => p.entry === '2026-05-21')!
  expect(p.transitions).toHaveLength(1)
  expect(p.start.effective).toBe('2026-05-21T18:11:00+03:00')
  expect(p.end.effective).toBe('2026-05-23T20:39:00+03:00')
  expect(result.periods.find(p => p.entry === '2026-03-27')?.start.effective).toMatch(/\+03:00$/)
  expect(result.periods.find(p => p.entry === '2026-03-20')?.start.effective).toMatch(/\+02:00$/)
})
