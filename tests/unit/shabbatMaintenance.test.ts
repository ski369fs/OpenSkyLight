import { readFileSync } from 'node:fs'
import { DateTime } from 'luxon'
import { afterEach, expect, it, vi } from 'vitest'
import { openDatabase } from '../../src/main/db/client'
import { createSettingsService } from '../../src/main/services/settingsService'
import { createShabbatService } from '../../src/main/services/shabbat/schedule'
import { ksymUrl } from '../../src/main/services/shabbat/ksym'
import { shabbatDefaults } from '../../src/shared/shabbat'
import { calendar } from '../fixtures/shabbat/data'

const html = readFileSync(new URL('../fixtures/shabbat/vayechi.html', import.meta.url), 'utf8')
const partial = html.replace('Arvit/Tzeit Shabbat', 'Arvit')
const page = (body = html, headers = {}) => new Response(body, {
  headers: { 'content-type': 'text/html', ...headers }
})
const zone = 'Asia/Jerusalem'
function local(at: string) {
  const value = DateTime.fromISO(at, { zone })
  if (!value.isValid) throw new Error('Invalid fixture date')
  return value
}
const year = 2026
const view = { action: 'view', year } as const
const manual = { action: 'validate', provider: 'ksym', year } as const
let handle: ReturnType<typeof openDatabase>
afterEach(() => handle.sqlite.close())

async function fixture(at = '2026-12-25T10:00', permitted = true) {
  handle = openDatabase(':memory:')
  const settings = createSettingsService(handle.db)
  settings.set({ shabbat: { ...shabbatDefaults, automaticRequested: true, ksym: true, automaticKsym: true } })
  let time = local(at)
  const gate = new AbortController()
  const provider = vi.fn(async (_init: RequestInit) => page())
  const annual = vi.fn(async (_url: string) => Response.json(calendar))
  const restart = () => createShabbatService(handle.db, settings,
    (url, init) => url === ksymUrl ? provider(init) : annual(url), () => time,
    { enabled: true, recurringKsym: permitted, signal: () => gate.signal })
  const service = restart()
  await service.maintain()
  expect(annual).toHaveBeenCalledOnce()
  return { ...service, restart, gate, provider, annual, settings, move: (value: string) => { time = local(value) } }
}

it('never schedules without permission, but leaves explicit validation available', async () => {
  const f = await fixture(undefined, false)
  await f.maintain()
  expect((await f.run(view)).maintenance.permitted).toBe(false)
  expect(f.provider).not.toHaveBeenCalled()
  await f.run(manual)
  expect(f.provider).toHaveBeenCalledOnce()
})

it('coalesces missed windows, excludes concurrent requests and stops after complete coverage', async () => {
  const f = await fixture()
  await Promise.all([f.maintain(), f.maintain()])
  const restarted = f.restart()
  f.move('2026-12-25T15:30')
  await restarted.maintain()
  expect(f.provider).toHaveBeenCalledOnce()
  const result = await restarted.run(view)
  expect(result.maintenance.complete).toBe(true)
  expect(result.maintenance.nextCheck).toBeUndefined()
  expect(result.periods.at(-1)?.end.source).toBe('ksym')
})

it('revalidates partial coverage across restarts and accepts 304 without duplicating the publication', async () => {
  const f = await fixture()
  f.provider.mockResolvedValueOnce(page(partial, { etag: '"one"', 'last-modified': 'Fri, 25 Dec 2026 06:24:00 GMT' }))
    .mockResolvedValueOnce(new Response(null, { status: 304 }))
  await f.maintain()
  const first = await f.run(view)
  expect(first.periods.at(-1)).toMatchObject({ start: { source: 'ksym' }, end: { source: 'hebcal' } })
  expect(first.maintenance.nextCheck).toContain('T10:20:')
  f.move('2026-12-25T10:21')
  const restarted = f.restart()
  await restarted.maintain()
  expect(f.provider.mock.calls[1][0].headers).toMatchObject({
    'If-None-Match': '"one"', 'If-Modified-Since': 'Fri, 25 Dec 2026 06:24:00 GMT'
  })
  expect((await restarted.run(view)).status.ksym.lastSuccess).toContain('08:21')
  expect(handle.sqlite.prepare("SELECT count(*) AS n FROM shabbat_publications WHERE provider='ksym'").get()).toEqual({ n: 1 })
})

it('respects freshness and persistent rate limits for scheduled and manual requests', async () => {
  const f = await fixture()
  f.provider.mockResolvedValueOnce(page(partial, { 'cache-control': 'max-age=3600', age: '60' }))
    .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'retry-after': '7200' } }))
  await f.maintain()
  f.move('2026-12-25T10:30')
  await f.restart().maintain()
  expect(f.provider).toHaveBeenCalledOnce()
  f.move('2026-12-25T11:00')
  await f.maintain()
  f.move('2026-12-25T12:59')
  const retry = f.restart()
  await retry.maintain()
  expect((await retry.run(manual)).periods.at(-1)?.start.source).toBe('cached-ksym')
  expect(f.provider).toHaveBeenCalledTimes(2)
  f.move('2026-12-25T13:01')
  await retry.maintain()
  expect(f.provider).toHaveBeenCalledTimes(3)
})

it('keeps a manual start and cached exit through an outage and a stale publication', async () => {
  const f = await fixture()
  await f.maintain()
  await f.run({ action: 'edit', year, entry: '2026-12-25', boundary: 'start', time: '16:13' })
  f.provider.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(page(html.replace('Dec 26', 'Dec 19')))
  for (const service of [f, f.restart()]) {
    const result = await service.run(manual)
    expect(result.periods.at(-1)).toMatchObject({
      start: { source: 'manual' }, end: { source: 'cached-ksym', selected: '2026-12-26T17:16:00+02:00' }
    })
  }
})

it('recovers from network failure with one bounded retry rather than polling every tick', async () => {
  const f = await fixture('2026-12-25T11:00')
  f.provider.mockRejectedValueOnce(new Error('offline'))
  await f.maintain()
  await f.restart().maintain()
  expect(f.provider).toHaveBeenCalledOnce()
  f.move('2026-12-25T11:16')
  await f.restart().maintain()
  expect((await f.run(view)).maintenance.complete).toBe(true)
})

it('uses one continuous Shavuot and Shabbat period with a weekday refresh window', async () => {
  const f = await fixture('2026-05-18T18:00')
  const state = await f.run(view)
  expect(state.maintenance.nextCheck).toContain('2026-05-18T19:')
  const period = state.periods.find(p => p.entry === '2026-05-21')!
  expect(period.exit).toBe('2026-05-23')
  expect(period.transitions).toHaveLength(1)
  f.move('2026-05-18T20:00')
  await f.maintain()
  expect(f.provider).toHaveBeenCalledOnce()
  expect((await f.run(view)).periods).toEqual(state.periods)
})

it('prefetches the next entry year only near rollover and backs off on incomplete responses', async () => {
  const f = await fixture('2026-10-01T10:00', false)
  await f.restart().maintain()
  expect(f.annual).toHaveBeenCalledOnce()
  f.move('2026-12-30T10:00')
  await f.maintain()
  expect(f.annual.mock.calls[1][0]).toContain('start=2026-12-29')
  await f.restart().maintain()
  expect(f.annual).toHaveBeenCalledTimes(2)
  f.move('2027-01-01T12:00')
  await f.maintain()
  expect(f.annual).toHaveBeenCalledTimes(3)
  expect((await f.run(view)).periods.length).toBeGreaterThan(50)
})

it('reuses a prefetched year in January and repairs a missing period without repeating covered imports', async () => {
  const f = await fixture('2025-12-31T12:00', false)
  // Only 2026 is available from this fixture. The missing 2025 import is in backoff.
  await f.maintain()
  const imported = await f.run(view)
  expect(imported.periods.length).toBeGreaterThan(50)
  expect(f.annual).toHaveBeenCalledTimes(2)
  f.move('2026-01-04T12:00')
  await f.restart().maintain()
  expect(f.annual).toHaveBeenCalledTimes(2)
  handle.sqlite.prepare('DELETE FROM shabbat_periods WHERE entry = ?').run(imported.periods[0].entry)
  await f.restart().maintain()
  expect((await f.run(view)).periods).toEqual(imported.periods)
  expect(f.annual).toHaveBeenCalledTimes(3)
})

it('blocks both manual and scheduled transports on the active or safety-hold signal', async () => {
  const f = await fixture()
  f.gate.abort()
  await f.maintain()
  await f.run(manual)
  await f.run({ ...manual, provider: 'hebcal' })
  expect(f.annual).toHaveBeenCalledOnce()
  expect(f.provider).not.toHaveBeenCalled()
})

it('aborts in-flight validation and discards a response that arrives after entry', async () => {
  const f = await fixture()
  f.provider.mockImplementationOnce(async init => {
    f.gate.abort()
    expect(init.signal?.aborted).toBe(true)
    return page()
  })
  await f.maintain()
  expect(f.provider).toHaveBeenCalledOnce()
  expect((await f.run(view)).periods.at(-1)?.start.source).toBe('hebcal')
})

it('does not accept an unsolicited 304, store a no-store response or retry an unrelated page every tick', async () => {
  const f = await fixture()
  f.provider.mockResolvedValueOnce(new Response(null, { status: 304 }))
    .mockResolvedValueOnce(page(html, { 'cache-control': 'no-store' }))
    .mockResolvedValueOnce(page(html.replace('Dec 26', 'Dec 19')))
  for (const at of ['10:00', '10:21', '15:21']) {
    f.move('2026-12-25T' + at)
    await f.restart().maintain()
    expect((await f.run(view)).periods.at(-1)?.end.source).toBe('hebcal')
  }
  f.move('2026-12-25T15:41')
  await f.maintain()
  expect(f.provider).toHaveBeenCalledTimes(3)
})

it('retains quarantine on a conflicting earlier exit across restarts until a manual exit is set', async () => {
  const f = await fixture()
  await f.maintain()
  f.provider.mockResolvedValueOnce(page(html.replace('17:16', '17:15')))
  await f.run(manual)
  const service = f.restart()
  const disputed = await service.run(view)
  expect(disputed.periods.at(-1)?.end.selected).toBeUndefined()
  expect(disputed.maintenance.complete).toBe(false)
  const edited = await service.run({ action: 'edit', year, entry: '2026-12-25', boundary: 'end', time: '17:20' })
  expect(edited.maintenance.complete).toBe(true)
  expect(edited.periods.at(-1)?.end.source).toBe('manual')
})

it('can disable recurring checks independently of manual checks', async () => {
  const f = await fixture()
  f.settings.set({ shabbat: { ...f.settings.getAll().shabbat, automaticKsym: false } })
  await f.restart().maintain()
  expect(f.provider).not.toHaveBeenCalled()
  await f.run(manual)
  expect(f.provider).toHaveBeenCalledOnce()
})
