import { useRef, useState, type ComponentType, type SVGProps } from 'react'
import { DateTime } from 'luxon'
import { useSettings, useWeather } from '../../api/hooks'
import { Sheet } from '../../components/ui'
import {
  CloudIcon,
  CloudSunIcon,
  FogIcon,
  MoonIcon,
  RainIcon,
  SnowIcon,
  StormIcon,
  SunIcon
} from '../../components/icons'

type Icon = ComponentType<SVGProps<SVGSVGElement> & { size?: number }>

/** WMO weather code → icon */
export function weatherIcon(code: number, isDay: boolean): Icon {
  if (code === 0) return isDay ? SunIcon : MoonIcon
  if (code <= 2) return isDay ? CloudSunIcon : MoonIcon
  if (code === 3) return CloudIcon
  if (code === 45 || code === 48) return FogIcon
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return RainIcon
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return SnowIcon
  if (code >= 95) return StormIcon
  return CloudIcon
}

function condition(code: number) {
  if (code === 0) return 'Clear'
  if (code === 1) return 'Mostly clear'
  if (code === 2) return 'Partly cloudy'
  if (code === 3) return 'Overcast'
  if (code === 45 || code === 48) return 'Fog'
  if (code >= 51 && code <= 57) return 'Drizzle'
  if (code >= 61 && code <= 67) return 'Rain'
  if (code >= 80 && code <= 82) return 'Showers'
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'Snow'
  return code >= 95 ? 'Storms' : 'Unavailable'
}

export function WeatherButton() {
  const { data: weather } = useWeather()
  const { data: settings } = useSettings()
  const [open, setOpen] = useState(false)
  const strip = useRef<HTMLDivElement>(null)
  if (!weather) return null
  const Icon = weatherIcon(weather.code, weather.isDay)
  const zone = weather.timezone
  const now = DateTime.now().setZone(zone)
  const local = (stamp: string) => DateTime.fromISO(stamp, { zone })
  const time = (stamp: string) => local(stamp).toFormat(settings?.timeFormat === '24h' ? 'HH:mm' : 'h:mm a')
  const days = weather.daily.filter(d => d.date >= now.toISODate()!)
  const today = days.find(d => d.date === now.toISODate())
  const hours = weather.hourly?.filter(h => local(h.time) >= now.startOf('hour') &&
    local(h.time) < now.startOf('hour').plus({ hours: 24 })) ?? []
  const min = Math.min(...days.map(d => d.low))
  const range = Math.max(1, Math.max(...days.map(d => d.high)) - min)
  const stale = weather.cached || now.toMillis() - Date.parse(weather.fetchedAt) >= 600_000
  const feels = weather.feels != null && 'Feels ' + weather.feels + '°'
  const rain = today?.precipProb != null && today.precipProb + '% rain'
  const summary = today && `↑${today.high}° ↓${today.low}°`
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} aria-label="Weather forecast"
        className="pressable flex shrink-0 items-center gap-2 rounded-2xl px-2 py-1.5 text-left hover:bg-paper-deep/70">
        <Icon size={32} className="text-ember-deep" />
        <span className="font-display text-3xl leading-none">{weather.temperature}°</span>
        <span className="text-xs leading-4 font-bold">
          {stale && <span className="block text-ember-deep">Cached</span>}
          <span className="hidden lg:block">{condition(weather.code)}</span>
          <span className="hidden text-ink-soft xl:block">{feels}</span>
          <span className="hidden xl:block">{summary}{rain && <span className="hidden min-[1500px]:inline"> · {rain}</span>}</span>
        </span>
      </button>

      <Sheet open={open} onClose={() => setOpen(false)} title={weather.label} wide>
        <div className="flex flex-wrap items-center justify-between gap-4 rounded-3xl bg-paper-deep/60 p-4">
          <div className="flex items-center gap-4">
            <Icon size={54} className="text-ember-deep" />
            <span className="font-display text-5xl">{weather.temperature}°{weather.unit.toUpperCase()}</span>
            <div className="font-bold">{condition(weather.code)}<div className="text-ink-soft">{feels}</div></div>
          </div>
          <div className="grid grid-cols-2 gap-x-6 gap-y-1 font-semibold">
            <span>{summary}</span><span>{rain}</span>
            {weather.humidity != null && <span>Humidity {weather.humidity}%</span>}
            {weather.wind != null && <span>Wind {weather.wind} km/h</span>}
            {today?.sunrise && <span>Sunrise {time(today.sunrise)}</span>}
            {today?.sunset && <span>Sunset {time(today.sunset)}</span>}
          </div>
        </div>
        <p className="mt-2 text-sm font-bold text-ink-soft">
          {stale ? 'Cached · last updated' : 'Updated'} {local(weather.fetchedAt).toFormat('ccc d LLL')} {time(weather.fetchedAt)} · {zone}
        </p>
        <div className="mt-3 flex items-center gap-2">
          <h3 className="mr-auto text-xl font-bold">Next 24 hours</h3>
          {hours.length > 0 && [-1, 1].map(step => (
            <button key={step} className="pressable size-12 rounded-full bg-paper-deep text-2xl"
              aria-label={step < 0 ? 'Previous hours' : 'Later hours'}
              onClick={() => strip.current?.scrollBy({ left: step * (strip.current.clientWidth - 96), behavior: 'smooth' })}>
              {step < 0 ? '‹' : '›'}
            </button>
          ))}
        </div>
        <div ref={strip} className="mt-2 flex gap-2 overflow-x-auto pb-2">
          {!hours.length && 'Hourly forecast unavailable'}
          {hours.map(h => {
            const HourIcon = weatherIcon(h.code, h.isDay)
            return (
              <div key={h.time} className="flex w-24 shrink-0 flex-col items-center gap-1 rounded-2xl bg-paper-deep/50 py-3 font-bold">
                <span className="text-sm">{time(h.time)}</span>
                <HourIcon size={26} aria-label={condition(h.code)} className="text-ember-deep" />
                {h.temperature}°
                {h.precipProb != null && <span className="text-xs text-ink-soft">{h.precipProb}%</span>}
              </div>
            )
          })}
        </div>
        <h3 className="mt-3 mb-1 text-xl font-bold">Seven-day forecast</h3>
        {!days.length && 'Daily forecast unavailable'}
        {days.map(d => {
          const DayIcon = weatherIcon(d.code, true)
          return (
            <div key={d.date} className="flex items-center gap-3 border-t border-line py-2.5 font-bold tabular-nums">
              <span className="w-24">{d === today ? 'Today' : local(d.date).toFormat('ccc d')}</span>
              <DayIcon size={24} className="text-ember-deep" />
              <span className="hidden w-36 sm:block">{condition(d.code)}</span>
              <span className="w-14 text-right text-ink-soft">{d.precipProb != null && d.precipProb + '%'}</span>
              <span className="w-12 text-right">{d.low}°</span>
              <div className="relative h-2 flex-1 rounded-full bg-paper-deep">
                <div className="absolute h-full min-w-1 rounded-full bg-gradient-to-r from-sky-400 to-amber-400"
                  style={{ left: (d.low - min) / range * 100 + '%', width: (d.high - d.low) / range * 100 + '%' }} />
              </div>
              <span className="w-12">{d.high}°</span>
            </div>
          )
        })}
      </Sheet>
    </>
  )
}
