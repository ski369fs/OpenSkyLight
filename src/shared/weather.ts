import { z } from 'zod'

const reading = {
  temperature: z.number(), code: z.int().nonnegative(), isDay: z.boolean()
}
const chance = z.number().min(0).max(100).nullable()

// Extra fields are optional so the original observance snapshots remain readable.
export const weatherReport = z.object({
  ...reading,
  unit: z.enum(['c', 'f']), label: z.string(), fetchedAt: z.iso.datetime(),
  timezone: z.string().optional(), feels: z.number().optional(),
  humidity: z.number().min(0).max(100).optional(), wind: z.number().nonnegative().optional(),
  hourly: z.array(z.object({
    ...reading, time: z.iso.datetime(), precipProb: chance
  })).max(168).optional(),
  daily: z.array(z.object({
    date: z.iso.date(), code: z.int().nonnegative(), high: z.number(), low: z.number(),
    precipProb: chance, sunrise: z.iso.datetime().optional(), sunset: z.iso.datetime().optional()
  })).max(7),
  cached: z.object({ timezone: z.string(), validThrough: z.string(), complete: z.boolean() }).optional()
})

export type WeatherDto = z.infer<typeof weatherReport>
