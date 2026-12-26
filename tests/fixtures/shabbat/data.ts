import { readFileSync } from 'node:fs'

export const calendar: {
  location: { geonameid: number; tzid: string; cc: string; latitude: number; longitude: number }
  range: { start: string; end: string }
  items: { title: string; date: string; category: string; yomtov?: boolean }[]
} = JSON.parse(readFileSync(new URL('./hebcal-2026.json', import.meta.url), 'utf8'))

export const samples: string[][] = JSON.parse(readFileSync(new URL('./ksym-2026.json', import.meta.url), 'utf8'))
