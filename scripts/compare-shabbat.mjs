// Offline. Optional arguments: annual Hebcal JSON, KSYM HTML, observance date (YYYY-MM-DD).
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DateTime } from 'luxon'
import { runnerImport } from 'vite'

const fixtures = 'tests/fixtures/shabbat/'
const load = async name => (await runnerImport(resolve('src/main/services/shabbat/' + name + '.ts'),
  { configFile: false })).module
const { parseHebcal, zone } = await load('hebcal')
const { parseKsym } = await load('ksym')
const { compare } = await load('resolve')
const read = path => readFileSync(path === '-' ? 0 : path, 'utf8')
const [json, html, date] = process.argv.slice(2)
if ((json || html || date) && !(json && html && date)) throw new Error('Provide JSON, HTML and an observance date together')
const year = date?.slice(0, 4) ?? '2026'
const periods = parseHebcal(JSON.parse(read(json ?? fixtures + 'hebcal-2026.json')),
  year + '-01-01', year + '-12-31')
const selected = periods.find(p => p.days.some(day => day.date === (date ?? '2026-12-26')))
if (!selected) throw new Error('No observance covering requested date')
const now = date ? DateTime.now() : DateTime.fromISO('2026-12-25T09:00', { zone })
const publication = parseKsym(read(html ?? fixtures + 'vayechi.html'), selected, now)
const result = compare(selected, { publication })
console.log('Hebcal.com (CC BY 4.0) | Asia/Jerusalem | Israel | periods:', periods.length)
for (const key of ['start', 'end']) {
  const { selected, warnings, hebcal } = result[key]
  console.log(key, selected?.at ?? 'REVIEW', selected?.source ?? '-', 'Hebcal', hebcal, ...warnings)
  if (!selected) process.exitCode = 1
}

if (!date) {
  // Historical image transcriptions are comparison evidence only, never live provider input.
  const rows = JSON.parse(read(fixtures + 'ksym-2026.json'))
  const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
  let matches = 0
  console.log('Entry date  Exit date   KSYM         Hebcal       Delta min (KSYM - Hebcal)')
  for (const [first, start, last, end, name] of rows) {
    const period = periods.find(p => p.start.startsWith(first) && p.end.startsWith(last))
    if (!period) throw new Error('Missing comparison interval: ' + first)
    const a = period.start.slice(11, 16)
    const b = period.end.slice(11, 16)
    matches += Number(start === a) + Number(end === b)
    console.log(first, last, start, end, '|', a, b, '|', minutes(start) - minutes(a), minutes(end) - minutes(b), name)
  }
  console.log('Exact boundaries:', matches + '/' + rows.length * 2)
}
