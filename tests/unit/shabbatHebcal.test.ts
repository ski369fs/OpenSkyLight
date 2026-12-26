import { describe, expect, it } from 'vitest'
import { hebcalUrl, localInstant, modiin, parseHebcal } from '../../src/main/services/shabbat/hebcal'
import { refreshOpportunities } from '../../src/main/services/shabbat/resolve'
import { calendar, samples } from '../fixtures/shabbat/data'

const year = (input: unknown) => parseHebcal(input, '2026-01-01', '2026-12-31')
const periods = year(calendar)
const byEntry = (date: string) => periods.find(period => period.start.startsWith(date))!

describe('Israeli calendar structure', () => {
  it('requests explicit Israel rules, adjustable calculations and padded dates', () => {
    const params = new URL(hebcalUrl('2026-01-01', '2026-12-31')).searchParams
    expect(Object.fromEntries(params)).toMatchObject({
      geonameid: '282926', i: 'on', ue: 'off', b: '22', m: '33', c: 'on', maj: 'on',
      start: '2025-12-28', end: '2027-01-04'
    })
    const url = hebcalUrl('2026-05-22', '2026-05-22', {
      ...modiin, elevation: true, candleMinutes: 25, havdalahMinutes: 30
    })
    expect(url).toContain('ue=on&b=25&m=30')
    expect(() => hebcalUrl('2026-02-29', '2026-03-01')).toThrow()
    expect(() => hebcalUrl('2026-02-01', '2026-01-01')).toThrow()
    expect(() => hebcalUrl('2026-01-01', '2026-02-01', { ...modiin, havdalahMinutes: 0 })).toThrow()
  })

  it('matches 55 periods and the independently transcribed Phase 1 boundaries', () => {
    expect(periods).toHaveLength(55)
    expect(periods.flatMap(p => p.days).filter(d => d.holiday)).toHaveLength(8)
    for (const [first, start, last, end, name] of samples) {
      const period = byEntry(first)
      expect(period.start.slice(11, 16)).toBe(start)
      expect(period.end.slice(0, 16)).toBe(last + 'T' + (name === 'Rosh Hashanah' ? '19:22' : end))
    }
  })

  it('uses Shabbat candles rather than timed Chanukah holidays', () => {
    expect(byEntry('2026-12-11').days).toEqual([
      { date: '2026-12-12', shabbat: true, portion: 'Parashat Miketz' }
    ])
    expect(periods.some(p => p.start.startsWith('2026-12-07'))).toBe(false)
  })

  it('keeps both days of Rosh Hashanah, including Shabbat, in one period', () => {
    const p = byEntry('2026-09-11')
    expect(p.days.map(d => d.holiday)).toEqual(['Rosh Hashana 5787', 'Rosh Hashana II'])
    expect(p.days[0].shabbat).toBe(true)
    expect(p.transitions).toEqual(['2026-09-12T19:23:00+03:00'])
    expect(p.end).toBe('2026-09-13T19:22:00+03:00')
  })

  it('keeps Shavuot through Shabbat even with a pre-sunset internal transition', () => {
    const p = byEntry('2026-05-21')
    expect(p.days.map(d => d.shabbat)).toEqual([false, true])
    expect(p.transitions).toEqual(['2026-05-22T19:12:00+03:00'])
    expect(p.end).toBe('2026-05-23T20:08:00+03:00')
  })

  it('recognizes Yom Kippur and excludes ordinary fasts and Chol HaMoed', () => {
    expect(byEntry('2026-09-20')).toMatchObject({
      start: '2026-09-20T18:17:00+03:00', end: '2026-09-21T19:11:00+03:00',
      days: [{ holiday: 'Yom Kippur', shabbat: false }]
    })
    expect(periods.flatMap(p => p.days.map(d => d.date))).not.toContain('2026-07-23')
    expect(byEntry('2026-09-25').days).toHaveLength(1)
  })

  it('validates both Israeli DST changes and plans elapsed hours before weekday entry', () => {
    expect(['03-20', '03-27', '10-23', '10-30'].map(date =>
      localInstant(byEntry('2026-' + date).start).offset)).toEqual([120, 180, 180, 120])
    const entry = byEntry('2026-09-20').start
    expect(refreshOpportunities(entry, false).map(t =>
      localInstant(entry).diff(localInstant(t), 'hours').hours)).toEqual([72, 48, 24, 6, 1])
    expect(refreshOpportunities(entry, true)).toEqual([])
    expect(refreshOpportunities(byEntry('2026-03-27').start, false)[0]).toBe('2026-03-24T17:34:00+02:00')
  })

  it('rejects malformed, wrong-location, partial and inconsistent data', () => {
    for (const input of [null, {}, { ...calendar, items: [] }, { ...calendar, range: {} }]) {
      expect(() => year(input)).toThrow()
    }
    for (const patch of [{ geonameid: 1 }, { cc: 'US' }, { tzid: 'UTC' }, { latitude: 1 }]) {
      expect(() => year({ ...calendar, location: { ...calendar.location, ...patch } })).toThrow()
    }
    for (const date of ['2026-02-30', '2026-03-27T18:34:00+02:00', '2026-12-25T16:20:00', '2025-01-01']) {
      expect(() => year({ ...calendar, items: [{ ...calendar.items[0], date }] })).toThrow()
    }
    expect(() => year({ ...calendar, items: [...calendar.items, calendar.items[0]] })).toThrow(/Duplicate/)
    for (const prefix of ['2026-05-22T', '2026-09-13T', '2026-12-25T']) {
      expect(() => year({ ...calendar, items: calendar.items.filter(e => !e.date.startsWith(prefix)) })).toThrow()
    }
  })

  it('rejects Diaspora additions and missing Israeli holiday flags', () => {
    const extra = { title: 'Simchat Torah', date: '2026-10-04', category: 'holiday', yomtov: true }
    expect(() => year({ ...calendar, items: [...calendar.items, extra] })).toThrow(/non-Israeli/)
    expect(() => year({ ...calendar, items: calendar.items.filter(e => e.date !== '2026-09-13') })).toThrow(/Missing/)
  })

  it('rejects stray boundaries on weekdays and premature exits inside a period', () => {
    for (const [category, date] of [
      ['candles', '2026-05-18T19:00:00+03:00'], ['havdalah', '2026-05-19T20:00:00+03:00'],
      ['havdalah', '2026-05-22T20:00:00+03:00']
    ]) {
      const items = [...calendar.items, { category, date, title: 'Unexpected' }]
      expect(() => year({ ...calendar, items })).toThrow(/Unexpected calendar boundary/)
    }
  })
})

// Reduced dated excerpts from Hebcal.com, CC BY 4.0. Ask for only one day
// inside each interval to exercise the adapter's window padding.
describe('adjacent days at the edges of a query', () => {
  function excerpt(date: string, times: string[], festivals: string[]) {
    const range = { start: times[0].slice(0, 10), end: times.at(-1)!.slice(0, 10) }
    const items = [
      ...times.map((at, i) => ({ date: at, category: i === times.length - 1 ? 'havdalah' : 'candles', title: 'Time' })),
      ...festivals.map(at => ({ date: at, category: 'holiday', title: 'Holiday', yomtov: true }))
    ]
    const result = parseHebcal({ location: calendar.location, range, items }, date, date)
    expect(result).toHaveLength(1)
    expect(result[0].start).toBe(times[0])
    expect(result[0].end).toBe(times.at(-1))
    expect(result[0].transitions).toEqual(times.slice(1, -1))
  }

  it('groups Shabbat followed by Pesach', () => {
    excerpt('2025-04-12', ['2025-04-11T18:44:00+03:00', '2025-04-12T19:40:00+03:00',
      '2025-04-13T19:41:00+03:00'], ['2025-04-13'])
  })

  it('groups three days of Rosh Hashanah followed by Shabbat', () => {
    excerpt('2024-10-04', ['2024-10-02T18:01:00+03:00', '2024-10-03T18:55:00+03:00',
      '2024-10-04T17:58:00+03:00', '2024-10-05T18:52:00+03:00'], ['2024-10-03', '2024-10-04'])
  })

  it('includes the preceding December entry for a January Shabbat', () => {
    excerpt('2022-01-01', ['2021-12-31T16:24:00+02:00', '2022-01-01T17:20:00+02:00'], [])
  })
})
