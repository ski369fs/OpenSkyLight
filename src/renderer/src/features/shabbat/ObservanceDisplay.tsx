import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { DateTime } from 'luxon'
import { displayDefaults, observanceTime, type DisplayDay, type ObservanceState } from '@shared/shabbat'
import { ipcInvoke } from '../../api/client'
import { PinDialog } from '../../components/PinDialog'
import { BigButton, Dialog } from '../../components/ui'
import { useTimers } from '../../stores/timerStore'
import { startAlarm, stopAlarm } from '../../lib/alarm'
import { weatherIcon } from '../weather/WeatherHeader'
import { Candles } from './Candles'
import './observance.css'

function greeting(day?: DisplayDay) {
  const title = day?.holiday ?? ''
  if (/Yom Kippur/i.test(title)) return ['G’mar Chatimah Tovah', 'גמר חתימה טובה']
  if (/Rosh Hashan/i.test(title)) return ['Shanah Tovah', 'שנה טובה']
  if (title && day?.shabbat) return ['Shabbat Shalom & Chag Sameach', 'שבת שלום וחג שמח']
  if (title) return ['Chag Sameach', 'חג שמח']
  return day?.shabbat ? ['Shabbat Shalom', 'שבת שלום'] : ['Observance', '']
}

function conditions(code: number) {
  if (code === 0) return 'Clear'
  if (code <= 2) return 'Partly cloudy'
  if (code === 3) return 'Cloudy'
  if (code <= 48) return 'Fog'
  if (code >= 95) return 'Storms'
  if ((code >= 71 && code <= 77) || code >= 85) return 'Snow'
  return 'Rain'
}

function Weather({ now, interactive, clock24 }: { now: DateTime; interactive: boolean; clock24: boolean }) {
  const [more, setMore] = useState(false)
  const { data, isPending } = useQuery({
    queryKey: ['observance-weather', now.toISODate()],
    queryFn: () => ipcInvoke('weather:get', undefined), retry: false, refetchInterval: 600_000
  })
  if (!data) return <p className="weather-note">{isPending ? '' : 'Forecast unavailable'}</p>
  const Icon = weatherIcon(data.code, data.isDay)
  const fetched = DateTime.fromISO(data.fetchedAt, { zone: now.zoneName! })
  const today = data.daily.find(d => d.date === now.toISODate())
  const cached = !!data.cached || now.toMillis() - fetched.toMillis() >= 600_000
  return <div className="sky" data-weather={cached ? 'cached' : 'live'} onClick={interactive ? () => setMore(!more) : undefined}>
    <div className="outlook">
      <div>
        <bdi>{data.label}</bdi>
        <Icon />
        <strong>{data.temperature}°{data.unit.toUpperCase()}</strong>
        <span>{more && today ? today.high + '° / ' + today.low + '°' : conditions(data.code)}</span>
      </div>
      {[1, 2].map(offset => {
        const date = now.plus({ days: offset })
        const forecast = data.daily.find(d => d.date === date.toISODate())
        const DayIcon = forecast && weatherIcon(forecast.code, true)
        return <div key={offset}>
          <span>{date.toFormat('cccc')}</span>
          {forecast && DayIcon ? <>
            <DayIcon />
            <strong>{forecast.high}° / {forecast.low}°</strong>
            <span>{more ? conditions(forecast.code) : 'Forecast'}</span>
          </> : <span>Unavailable</span>}
        </div>
      })}
    </div>
    <p className="weather-note" style={{ visibility: cached ? 'visible' : 'hidden' }}>Cached weather · {fetched.toFormat('ccc d LLL')}, {observanceTime(fetched, clock24)}
      {data.cached && !data.cached.complete && ' · Limited forecast'}</p>
  </div>
}

function Recovery({ state }: { state: ObservanceState }) {
  const [stage, setStage] = useState<'closed' | 'pin' | 'repeat' | 'confirm'>('closed')
  const [error, setError] = useState('')
  const holding = useRef<{ timer?: number } | null>(null)
  const reset = () => {
    window.clearTimeout(holding.current?.timer)
    holding.current = null
    void ipcInvoke('settings:recoveryHold', { action: 'cancel' }).catch(() => {})
  }
  const cancel = () => { if (holding.current) reset() }
  const close = () => { reset(); setError(''); setStage('closed') }
  useEffect(() => reset, [])
  useEffect(() => {
    if (stage === 'closed') return
    const timeout = window.setTimeout(close, 30000)
    return () => window.clearTimeout(timeout)
  }, [stage])
  const begin = async () => {
    const hold: { timer?: number } = {}
    holding.current = hold
    try {
      await ipcInvoke('settings:recoveryHold', { action: 'start' })
      if (holding.current !== hold) return
      hold.timer = window.setTimeout(async () => {
        try {
          const next = await ipcInvoke('settings:recoveryHold', { action: 'finish' })
          if (holding.current !== hold || !next) return
          holding.current = null
          setStage(next)
        } catch { cancel() }
      }, 4000)
    } catch { cancel() }
  }
  const verify = async (pin: string) => {
    try {
      if (stage === 'pin') {
        if (!await ipcInvoke('settings:authorizeRecovery', { pin })) throw new Error()
        setError('')
        setStage('repeat')
      } else if (stage === 'repeat') {
        await ipcInvoke('settings:recoverObservance', { pin })
        close()
      }
    } catch { setError('Current parent PIN required') }
  }
  const action = state.reason === 'clock' || state.reason === 'storage'
    ? 'Confirm clock and recheck schedule' : 'End this observance early'
  return <>
    <div className="admin-corner" onPointerDown={e => {
      cancel()
      if (!e.isPrimary || e.button !== 0) return
      e.currentTarget.setPointerCapture(e.pointerId)
      void begin()
    }} onPointerMove={e => {
      if (e.clientX > 90 || e.clientY > 90) cancel()
    }} onPointerUp={cancel} onPointerCancel={cancel} onLostPointerCapture={cancel} />
    {stage === 'confirm' && <Dialog open title={action + '?'} onClose={close}>
      <div className="flex justify-end gap-4">
        <BigButton variant="ghost" onClick={close}>Cancel</BigButton>
        <BigButton onClick={async () => {
          try {
            await ipcInvoke('settings:recoverObservance', { confirm: true })
            close()
          } catch { setError('Recovery unavailable. Cancel and try again.') }
        }}>Confirm</BigButton>
      </div>
      {error && <p role="alert">{error}</p>}
    </Dialog>}
    {(stage === 'pin' || stage === 'repeat') && <PinDialog key={stage} open title={stage === 'pin' ? 'Parent PIN' : action + ' · Re-enter PIN'}
      onClose={close} error={error} onSubmit={verify} />}
  </>
}

export function ObservanceDisplay({ state }: { state: ObservanceState }) {
  const { interval, day, display = displayDefaults } = state
  const zone = interval?.tzid ?? 'Asia/Jerusalem'
  const [ms, setMs] = useState(Date.now)
  const [notice, setNotice] = useState('')
  useEffect(() => {
    if (display.suppressAlerts) return
    let timeout: number
    function notify(message: string) {
      setNotice(message)
      window.clearTimeout(timeout)
      timeout = window.setTimeout(() => setNotice(''), 5000)
    }
    const conflict = window.osl.on('push:syncConflict', () => notify('A calendar item changed elsewhere'))
    const update = window.osl.on('push:updateReady', () => notify('Application update available'))
    return () => { conflict(); update(); window.clearTimeout(timeout) }
  }, [display.suppressAlerts])
  const now = DateTime.fromMillis(ms + (state.previewOffset ?? 0), { zone, locale: 'en' })
  const [english, hebrew] = greeting(day)
  const subdued = /Yom Kippur/i.test(day?.holiday ?? '')
  const [digits, meridiem] = observanceTime(now, display.clock24).split(' ')
  const last = interval?.days?.at(-1) ?? day
  const occasion = last?.holiday && last.shabbat ? 'Observance' :
    last?.shabbat ? 'Shabbat' : last?.holiday?.replace(/ (?:I{1,3}|\d{4})$/, '') ?? 'Observance'
  const resume = interval?.end && DateTime.fromISO(interval.end, { zone })
  const published = interval?.publishedEnd ? DateTime.fromISO(interval.publishedEnd, { zone }) :
    resume && resume.minus({ minutes: interval?.after ?? 0 })
  const hebrewDate = new Intl.DateTimeFormat('he-IL-u-ca-hebrew', {
    timeZone: zone, year: 'numeric', month: 'long', day: 'numeric'
  }).format(day ? DateTime.fromISO(day.date, { zone }).toJSDate() : now.toJSDate())
  const ringing = useTimers(s => s.timers.some(t => t.endsAt <= ms))
  useEffect(() => {
    const timer = window.setInterval(() => {
      setMs(Date.now())
      if (display.suppressAlerts) useTimers.getState().discardExpired()
    }, 1000)
    return () => window.clearInterval(timer)
  }, [display.suppressAlerts])
  useEffect(() => {
    if (!ringing || display.suppressAlerts || display.suppressSounds) return
    startAlarm()
    return stopAlarm
  }, [ringing, display.suppressAlerts, display.suppressSounds])
  return <div data-app-ready="true" data-observance={state.phase} className="observance"
    onContextMenu={e => e.preventDefault()} onWheel={e => e.preventDefault()}>
    <main className={subdued ? 'quiet' : ''} style={{ filter: 'brightness(' + (1 - display.dimming / 100) + ')' }}>
      <Candles subdued={subdued} />
      <section>
        <h1 className={english.length > 19 ? 'long' : ''}>{english}</h1>
        {display.showHebrew && hebrew && <bdi className="blessing" lang="he" dir="rtl">{hebrew}</bdi>}
        <time>{state.reason === 'clock' ? '—:—' : <>{digits}{meridiem && <small> {meridiem}</small>}</>}</time>
        {state.reason !== 'clock' && <p className="civil">{now.toFormat('cccc, LLLL d, yyyy')}
          {display.showHebrew && <> · <bdi lang="he" dir="rtl">{hebrewDate}</bdi></>}</p>}
        {display.showPortion && day?.portion && <p className="portion">{day.portion}</p>}
        {state.phase === 'hold' ? <div className="ending" role="status">
          Observance held · {state.reason === 'clock' ? 'Verify local time' : state.reason === 'exit' ? 'Exit needs review' : 'Review saved schedule'}
        </div> : published && resume && (
          <div className="ending">
            {occasion} ends {published.setLocale('en').toFormat('cccc')} at {observanceTime(published, display.clock24)}
          </div>
        )}
        {display.showWeather && state.reason !== 'clock' && <Weather now={now} interactive={!display.suppressInteraction} clock24={display.clock24} />}
        {!display.suppressAlerts && ringing && <p>Timer finished</p>}
        {!display.suppressAlerts && notice && <p>{notice}</p>}
      </section>
    </main>
    <Recovery key={[state.phase, state.reason, day?.date].join('/')} state={state} />
  </div>
}
