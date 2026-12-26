import { readFileSync } from 'node:fs'
import { DateTime } from 'luxon'
import { describe, expect, it, vi } from 'vitest'
import { checkKsym, readHebcal } from '../../src/main/services/shabbat/providers'
import { parseHebcal, zone } from '../../src/main/services/shabbat/hebcal'
import { parseKsym } from '../../src/main/services/shabbat/ksym'
import { compare } from '../../src/main/services/shabbat/resolve'
import { calendar } from '../fixtures/shabbat/data'

const html = readFileSync(new URL('../fixtures/shabbat/vayechi.html', import.meta.url), 'utf8')
const now = DateTime.fromISO('2026-12-25T10:00', { zone })
const periods = parseHebcal(calendar, '2026-01-01', '2026-12-31')
const period = periods.find(p => p.start.startsWith('2026-12-25'))!
const parse = (page: string) => parseKsym(page, period, now)
const publication = parse(html)
const cached = compare(period, { publication }).cache

function row(label: string, time: string) {
  return '<tr><td class="zmancol2">' + label + '</td><td class="zmancol3">' + time + '</td></tr>'
}

describe('explicit provider transport', () => {
  it('validates the Hebcal response before returning a calendar', async () => {
    const request = vi.fn(async () => Response.json(calendar))
    expect(await readHebcal(request, '2026-01-01', '2026-12-31')).toEqual(periods)
    expect(request).toHaveBeenCalledWith(expect.stringContaining('https://www.hebcal.com/hebcal?'),
      expect.objectContaining({ redirect: 'error' }))
    await expect(readHebcal(async () => Response.json({}), '2026-01-01', '2026-12-31')).rejects.toThrow()
  })

  it('sends conditional headers and preserves accepted data on 304', async () => {
    const first = await checkKsym(async () => new Response(html, {
      headers: { 'content-type': 'text/html; charset=UTF-8', etag: '"week"' }
    }), period, now)
    if (first.status !== 'compared') throw new Error('Expected a publication')
    const request = vi.fn(async () => new Response(null, { status: 304 }))
    const second = await checkKsym(request, period, now, { cached: first.result.cache }, first.validators)
    expect(second.status).toBe('unchanged')
    expect(second.result.cache).toEqual(cached)
    expect(request).toHaveBeenCalledWith('https://ksym.org.il/en/zmanim',
      expect.objectContaining({ headers: { 'If-None-Match': '"week"' }, redirect: 'error' }))
  })

  it('retains cached boundaries on network, rate limit, oversized, stale and invalid responses', async () => {
    for (const get of [
      async () => { throw new Error('offline') },
      async () => new Response('', { status: 429 }),
      async () => new Response('login'),
      async () => new Response('x'.repeat(256001), { headers: { 'content-type': 'text/html' } }),
      async () => new Response(html.replace('Dec 26', 'Dec 19'), { headers: { 'content-type': 'text/html' } })
    ]) {
      const request = vi.fn(get)
      const check = await checkKsym(request, period, now, { cached })
      expect(check.status).toBe('failed')
      expect(request).toHaveBeenCalledTimes(1)
      expect(check.result.cache).toEqual(cached)
      expect(check.result.end.selected?.source).toBe('cached-ksym')
    }
  })

  it('skips retrieval during a multi-day period, even at an internal transition', async () => {
    const request = vi.fn(async () => new Response(''))
    const rh = periods.find(p => p.start.startsWith('2026-09-11'))!
    const result = await checkKsym(request, rh, DateTime.fromISO(rh.transitions[0]))
    expect(result.status).toBe('skipped')
    expect(request).not.toHaveBeenCalled()
  })
})

describe('optional KSYM weekly publication', () => {
  it('anchors Friday entry and Saturday exit to the dated Shabbat section', () => {
    expect(publication).toEqual({
      publishedAt: '2026-12-25T08:23:24+02:00', quarantine: {},
      times: { start: '2026-12-25T16:20:00+02:00', end: '2026-12-26T17:16:00+02:00' }
    })
  })

  it('ignores early, Chanukah, weekday and other-section times', () => {
    const page = html.replace('display:none', '').replace('N/A', '15:04')
      .replace('>Candle Lighting<', '>Shabbat Candle Lighting<')
      .replace('>Arvit/Tzeit Shabbat<', '>Tzeit Shabbat<')
      .replace('<tr style=', row('Recommended Chanukiah lighting', '16:11') +
        row('Arvit (upstairs)', '17:01') + '<tr style=')
    expect(parse(page).times).toEqual(publication.times)
    expect(parse(html.replace('Arvit/Tzeit Shabbat', 'Arvit')).times.end).toBeUndefined()
    expect(parse(html.replace('>Candle Lighting<', '>Earliest Candle Lighting<')).times.start).toBeUndefined()
  })

  it('discards the internal Friday candle row in a Shavuot to Shabbat period', () => {
    const p = periods.find(o => o.start.startsWith('2026-05-21'))!
    const page = html.replace('Fri Dec 25 2026', 'Thu May 21 2026').replace('0200', '0300')
      .replace('Dec 26', 'May 23').replace('16:20', '19:12').replace('17:16', '20:08')
    const result = parseKsym(page, p, DateTime.fromISO('2026-05-21T11:00', { zone }))
    expect(result.times).toEqual({ end: p.end })
    expect(compare(p, { publication: result }).start.selected?.source).toBe('hebcal')
  })

  it('accepts explicitly dated weekday Yom Tov sections only for that holiday', () => {
    const p = periods.find(o => o.start.startsWith('2026-09-20'))!
    const page = html.replace('Fri Dec 25 2026', 'Sun Sep 20 2026').replace('0200', '0300')
      .replace('Shabbat, Dec 26', 'Sun, Sep 20 – Erev Yom Kippur').replace('16:20', '18:17')
      .replace('Sun–Thu', 'Mon, Sep 21 – Yom Kippur')
      .replace('Arvit (upstairs)', 'Maariv and Tzeit HaChag (upstairs)').replace('17:05', '19:11')
    const at = DateTime.fromISO('2026-09-20T11:00', { zone })
    expect(parseKsym(page, p, at).times).toEqual({ start: p.start, end: p.end })
    expect(() => parseKsym(page.replaceAll('Yom Kippur', 'Pesach'), p, at)).toThrow()
  })

  it('rejects stale, future, invalid and wrong-location publications', () => {
    for (const page of [
      html.replace('Dec 26', 'Dec 19'), html.replace('Dec 25', 'Dec 18'),
      html.replace('08:23', '11:23'), html.replace('0200', '0300'), html.replace('2026', '2025'),
      html.replace('Published at:', 'Uploaded:'), html.replace('Dec 26', 'Feb 30')
    ]) expect(() => parse(page)).toThrow()
    expect(() => parseKsym(html, { ...period, geonameid: 1 }, now)).toThrow()
  })

  it('rejects invalid structure, excessive size, markup and competing tables', () => {
    for (const page of ['Login', 'x'.repeat(256001), html + html, html.replace('</table>', ''),
      html.replace('16:20', '<script>16:20</script><b>16:20</b>'),
      html.replace('<tbody>', '<!DOCTYPE injected><tbody>'), '<!--' + html + '-->']) {
      expect(() => parse(page)).toThrow()
    }
  })
})

describe('independent boundary decisions', () => {
  it('works with Hebcal alone or either KSYM field missing', () => {
    expect(compare(period).end.selected).toEqual({ at: period.end, source: 'hebcal' })
    for (const key of ['start', 'end'] as const) {
      const partial = parse(html.replace(key === 'start' ? '>Candle Lighting<' : '>Arvit/Tzeit Shabbat<', '>Other<'))
      const result = compare(period, { publication: partial })
      expect(result[key].selected?.source).toBe('hebcal')
      expect(result[key === 'start' ? 'end' : 'start'].selected?.source).toBe('ksym')
    }
  })

  it('reports the Rosh Hashanah discrepancy and honors the validated local exit', () => {
    const p = periods.find(o => o.start.startsWith('2026-09-11'))!
    const end = '2026-09-13T19:23:00+03:00'
    const result = compare(p, { publication: {
      publishedAt: '2026-09-10T12:00:00+03:00', times: { end }, quarantine: {}
    } })
    expect(result.end.selected).toEqual({ at: end, source: 'ksym' })
    expect(result.end.differenceMinutes).toBe(1)
    expect(result.end.warnings).toHaveLength(1)
    expect(result.start.selected?.source).toBe('hebcal')
    expect(compare(p, { cached: result.cache }).end.selected).toEqual({ at: end, source: 'cached-ksym' })
  })

  it('preserves both cached boundaries on retrieval failure and partial replacement', () => {
    const failed = compare(period, { cached })
    expect(failed.cache).toEqual(cached)
    expect(failed.start.selected?.source).toBe('cached-ksym')
    expect(failed.end.selected?.source).toBe('cached-ksym')
    const update = parse(html.replace('08:23', '09:00').replace('16:20', '16:21').replace('Arvit/Tzeit Shabbat', 'Other'))
    const result = compare(period, { cached, publication: update })
    expect(result.start.selected?.at).toContain('16:21')
    expect(result.end.selected?.source).toBe('cached-ksym')
    expect(cached.times.start?.at).toContain('16:20')
    expect(compare(period, { cached: result.cache, publication }).start.selected?.at).toContain('16:21')
    expect(() => compare(periods[0], { cached })).toThrow()
  })

  it('quarantines bad clock fields independently without losing accepted data', () => {
    const bad = parse(html.replace('16:20', '25:90'))
    const result = compare(period, { publication: bad, cached })
    expect(result.start.quarantine).toBeTruthy()
    expect(result.cache.times).toEqual(cached.times)
    expect(result.end.selected?.source).toBe('ksym')
  })

  it('holds conflicting exits through subsequent failures until reviewed', () => {
    const duplicate = parse(html.replace('<tr style=', row('Tzeit Shabbat', '17:19') + '<tr style='))
    for (const conflict of [duplicate, parse(html.replace('17:16', '18:16')),
      parse(html.replace('17:16', '17:17')), parse(html.replace('08:23', '09:00').replace('17:16', '17:15'))]) {
      const result = compare(period, { cached, publication: conflict })
      expect(result.end.quarantine).toBeTruthy()
      expect(result.end.selected).toBeUndefined()
      expect(result.cache.times.end).toEqual(cached.times.end)
      expect(compare(period, { cached: result.cache }).end.selected).toBeUndefined()
      expect(compare(period, { cached: result.cache, publication }).end.selected).toBeUndefined()
      expect(compare(period, { cached: result.cache, manual: { end: period.end } }).end.selected?.source).toBe('manual')
    }
    expect(compare(period, { publication: duplicate }).end.selected).toBeUndefined()
  })

  it('applies only date-specific manual times and retains the local source', () => {
    const manual = { start: '2026-12-25T16:10:00+02:00' }
    const result = compare(period, { publication, manual })
    expect(result.start.selected).toEqual({ at: manual.start, source: 'manual' })
    expect(result.end.selected?.source).toBe('ksym')
    expect(result.cache).toEqual(cached)
    expect(() => compare(period, { manual: { end: manual.start } })).toThrow()
    expect(() => compare(period, { manual: { start: '2026-12-25T16:10:00+03:00' } })).toThrow()
  })
})
