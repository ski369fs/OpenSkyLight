import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { shabbatConfig, type BoundaryView, type ScheduleView, type ShabbatConfig, type ShabbatRequest } from '@shared/shabbat'
import { ipcInvoke } from '../../api/client'
import { useSettings, useSettingsMutation } from '../../api/hooks'
import { BigButton, Toggle } from '../../components/ui'
import { OskInput } from '../../components/Osk'

const panel = 'rounded-2xl bg-card shadow-card p-5 space-y-3'
const row = 'flex flex-wrap items-center justify-between gap-3'
const field = 'rounded-xl bg-paper-deep p-3 font-bold'
const time = (at?: string) => at?.slice(11, 16) ?? 'Review'
const stamp = (at?: string) => at?.replace('T', ' ').replace('.000', '') ?? 'No retrieval'

function BoundaryEditor({ label, value, save }: {
  label: string
  value: BoundaryView
  save: (time: string | null) => void
}) {
  const [draft, setDraft] = useState(value.selected?.slice(11, 16) ?? '')
  return <div className="flex-1 space-y-2">
    <strong>{label} · {value.hebcal.slice(0, 10)}</strong>
    <p>Hebcal {time(value.hebcal)} · KSYM {value.ksym ? time(value.ksym) : '—'}</p>
    {value.publishedAt && <p>Published {stamp(value.publishedAt)}</p>}
    {value.disputed && <p>Held for review · {value.disputed.join(', ')}</p>}
    {value.warnings.map(w => <p className="text-ember-deep" key={w}>{w}</p>)}
    <div className="flex flex-wrap items-center gap-2">
      <input type="time" aria-label={label} className={field} min="12:00" value={draft}
        onChange={e => setDraft(e.target.value)} />
      <BigButton disabled={!draft} onClick={() => save(draft)}>Set {label}</BigButton>
      {(value.source === 'manual' || value.source === 'imported') &&
        <BigButton variant="ghost" onClick={() => save(null)}>Reset {label}</BigButton>}
    </div>
  </div>
}

function Configuration({ config, save }: { config: ShabbatConfig; save: (c: ShabbatConfig) => void }) {
  const [draft, set] = useState(config)
  const parsed = shabbatConfig.safeParse(draft)
  const toggle = (key: { [K in keyof ShabbatConfig]: ShabbatConfig[K] extends boolean ? K : never }[keyof ShabbatConfig], label: string) =>
    <div className={row}>{label}<Toggle label={label} checked={draft[key]} onChange={v => set({ ...draft, [key]: v })} /></div>
  const number = (key: 'geonameid' | 'before' | 'after' | 'candleMinutes' | 'havdalahMinutes', label: string) =>
    <label className="block">{label}
      <input type="number" className={field + ' block w-full'} min={key === 'before' || key === 'after' ? 0 : 1}
        max={key === 'geonameid' ? 999999999 : 120} value={Number.isNaN(draft[key]) ? '' : draft[key]}
        onChange={e => set({ ...draft, [key]: e.target.valueAsNumber })} />
    </label>
  return <details className={panel}>
    <summary className="cursor-pointer text-lg font-bold">Location, providers & timing</summary>
    {toggle('automaticRequested', 'Automatic Shabbat and Yom Tov mode')}
    <div className="grid grid-cols-2 gap-4">
      {number('before', 'Activate before entry (min)')}
      {number('after', 'Resume after exit (min)')}
      {number('geonameid', 'GeoNames ID')}
      <div>Timezone<OskInput value={draft.tzid} onChange={tzid => set({ ...draft, tzid })} /></div>
      {number('candleMinutes', 'Hebcal minutes before sunset')}
      {number('havdalahMinutes', 'Hebcal minutes after sunset')}
    </div>
    {toggle('israel', 'Israeli calendar (off for Diaspora)')}
    {toggle('elevation', 'Use elevation in Hebcal calculations')}
    {toggle('ksym', 'Prefer KSYM')}
    {draft.ksym && toggle('automaticKsym', 'Automatic KSYM retrieval')}
    <p>Validate Hebcal after changing location or calculations. Accepted KSYM times remain cached when checks are off.</p>
    <details className="rounded-2xl bg-paper-deep p-5">
      <summary className="cursor-pointer text-lg font-bold">Display & interaction</summary>
      <div className="mt-5 grid grid-cols-2 gap-x-10 gap-y-4">
        {toggle('suppressInteraction', 'Suppress ordinary input')}
        {toggle('keepAwake', 'Keep display awake')}
        {toggle('suppressSounds', 'Mute application sounds')}
        {toggle('suppressAlerts', 'Silence alarms & notifications')}
        {toggle('showHebrew', 'Hebrew greeting & date')}
        {toggle('showPortion', 'Weekly Torah portion')}
        <label className={row}>Clock format
          <select className={field} value={draft.clock24 === null ? 'dashboard' : draft.clock24 ? '24h' : '12h'}
            onChange={e => set({ ...draft, clock24: e.target.value === 'dashboard' ? null : e.target.value === '24h' })}>
            <option value="dashboard">Use dashboard</option>
            <option value="12h">12-hour</option>
            <option value="24h">24-hour</option>
          </select>
        </label>
        {toggle('showWeather', 'Show weather')}
        {toggle('liveWeather', 'Allow live Open-Meteo updates')}
        <label>Dim display · {draft.dimming}%
          <input type="range" className="block w-full accent-amber-600" min="0" max="85" step="5"
            value={draft.dimming} onChange={e => set({ ...draft, dimming: e.target.valueAsNumber })} />
        </label>
      </div>
      <p className="mt-4 text-sm">Live weather is on by default. Saved forecasts are used offline or when live updates are off. Allowing input enables forecast details only. Recovery requires two PIN entries if a parent PIN is set, or explicit confirmation otherwise.</p>
    </details>
    {!parsed.success && <p role="alert">{parsed.error.issues[0].message}</p>}
    <BigButton disabled={!parsed.success} onClick={() => save(draft)}>Save preferences</BigButton>
  </details>
}

export function ShabbatTab() {
  const { data: state, refetch: refreshState } = useQuery({
    queryKey: ['observance'], queryFn: () => ipcInvoke('settings:observance', undefined)
  })
  const { data } = useSettings()
  const mutation = useSettingsMutation()
  const [view, setView] = useState<ScheduleView>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [replace, setReplace] = useState(false)
  const [entry, setEntry] = useState('')
  async function run(req: ShabbatRequest, config?: ShabbatConfig) {
    setError('')
    setBusy(true)
    try {
      if (config) await mutation.mutateAsync({ shabbat: config })
      const result = await ipcInvoke('settings:shabbat', req)
      setView(result)
      void refreshState()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Schedule unavailable')
      setView(v => v && { ...v, preview: undefined })
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => { void run({ action: 'view' }) }, [])
  // Read local status only. Keep an in-progress import preview and edits intact.
  useEffect(() => {
    if (busy || !view || view.preview) return
    let disposed = false
    const timer = window.setInterval(() => {
      void ipcInvoke('settings:shabbat', { action: 'view', year: view.year }).then(result => {
        if (!disposed) setView(result)
      }).catch(() => { /* The observance gate may have closed. */ })
    }, 60_000)
    return () => { disposed = true; window.clearInterval(timer) }
  }, [busy, view])
  if (!view || !data) return <p>{error || 'Loading schedule…'}</p>
  const { periods, year, today, status, preview, maintenance } = view
  const config = data.shabbat
  const next = periods.find(p => p.exit >= today)
  const current = periods.find(p => p.entry === entry) ?? next ?? periods.at(-1)
  const move = (year: number) => { setEntry(''); void run({ action: 'view', year }) }
  const edit = (boundary: 'start' | 'end', time: string | null) => current &&
    run({ action: 'edit', year, entry: current.entry, boundary, time })
  return <fieldset disabled={busy} className="min-w-0 space-y-4">
    <div className={row}>
      <div><strong>{config.geonameid === 282926 ? 'Modi’in' : config.geonameid} · {config.tzid} · {config.israel ? 'Israel' : 'Diaspora'}</strong>
        <p>{state && state.phase !== 'disabled'
          ? 'Automatic activation · ' + state.phase + (state.reason ? ' · ' + state.reason : '')
          : 'Automatic activation is disabled'}</p></div>
      <div className={row}>
        <BigButton variant="ghost" disabled={year <= 2000} onClick={() => move(year - 1)}>Previous</BigButton>
        <strong>{year}</strong>
        <BigButton variant="ghost" disabled={year >= 2100} onClick={() => move(year + 1)}>Next</BigButton>
      </div>
    </div>
    {error && <p role="alert">{error}</p>}
    {view.warnings.map(w => <p key={w} className="font-bold text-ember-deep">{w}</p>)}
    {current && <div className={panel}>
      <div className={row}>
        <strong>{next === current ? 'Upcoming or in progress' : 'Selected period'}</strong>
        <select aria-label="Observance" className={field + ' max-w-full'} value={current.entry} onChange={e => setEntry(e.target.value)}>
          {periods.map(p => <option key={p.entry} value={p.entry}>
            {p.entry} – {p.exit} · {p.title}{p.start.warnings.length || p.end.warnings.length ? ' ⚠' : ''}
          </option>)}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-4">
        {(['start', 'end'] as const).map(key => {
          const b = current[key]
          return <div className="rounded-xl bg-paper-deep p-4" key={key}>
            {key === 'start' ? 'Entry' : 'Exit'} · {b.source === 'cached-ksym' ? 'Cached KSYM'
              : b.source === 'hebcal' ? 'Hebcal fallback' : b.source ?? 'Unresolved'}
            <p className="text-3xl font-bold">{time(b.selected)}</p>
            {key === 'start' ? 'Activate' : 'Resume'} · {b.effective?.slice(0, 16).replace('T', ' ') ?? 'Blocked'}
          </div>
        })}
      </div>
      {current.transitions.length > 0 && <p>Continuous observance · No break between holy days</p>}
      <details key={current.entry}>
        <summary className="cursor-pointer py-2 font-bold">Compare providers & edit times</summary>
        <div className="grid grid-cols-2 gap-4">
          <BoundaryEditor key={'start' + current.start.selected + current.start.source} label="start" value={current.start} save={v => edit('start', v)} />
          <BoundaryEditor key={'end' + current.end.selected + current.end.source} label="end" value={current.end} save={v => edit('end', v)} />
        </div>
      </details>
    </div>}
    <div className={panel}>
      <div className={row}>
        <strong>{periods.length} periods {periods.length > 0 && '· ' + periods[0].entry + ' to ' + periods.at(-1)!.exit}</strong>
        <BigButton onClick={() => run({ action: 'validate', year, provider: 'hebcal' })}>Validate Hebcal</BigButton>
        {config.ksym && <BigButton variant="ghost" onClick={() => run({ action: 'validate', year, provider: 'ksym' })}>Check next KSYM</BigButton>}
      </div>
      <p className="text-sm">Jewish calendar and calculated times by Hebcal.com · CC BY 4.0</p>
      {(['hebcal', 'ksym'] as const).map(k => <div key={k}>
        {k === 'hebcal' ? 'Hebcal' : 'KSYM'} · Last successful retrieval · {stamp(status[k].lastSuccess)}
        {status[k].error && <p role="alert" className="text-ember-deep">{status[k].error}</p>}
      </div>)}
      {config.ksym && <>
        <p>Next KSYM check · {!maintenance.permitted ? 'Paused pending site permission'
          : !maintenance.enabled ? 'Off' : maintenance.complete ? 'Already covered'
            : maintenance.nextCheck ? stamp(maintenance.nextCheck) : 'No pending check'}</p>
        {maintenance.entry && <p>Upcoming entry {maintenance.entry} · {maintenance.complete
          ? 'Both boundaries covered by local times or overrides' : 'Local coverage incomplete'}</p>}
      </>}
    </div>
    <Configuration key={JSON.stringify(config)} config={config} save={c => run({ action: 'view', year }, c)} />
    <details className={panel}>
      <summary className="cursor-pointer text-lg font-bold">Annual CSV import & export</summary>
      <p>Use the exported format with local 24-hour times and one row per continuous period. Only changed times become imported overrides.</p>
      <BigButton disabled={!periods.length} onClick={() => run({ action: 'export', year })}>Export CSV</BigButton>
      {view.exported && <p role="status">CSV saved</p>}
      {!preview && <>
        <div className={row}>Replace existing overrides<Toggle checked={replace} onChange={setReplace} /></div>
        <label>Preview CSV <input type="file" accept=".csv" disabled={!periods.length} onChange={async e => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (!file) return
          if (file.size > 16384) return setError('CSV exceeds 16 KiB')
          try {
            await run({ action: 'preview', year, replace, csv: await file.text() })
          } catch { setError('Unable to read CSV') }
        }} /></label>
      </>}
      {preview && <div className="space-y-3">
        <strong>Changes · {preview.changes.length} · Protected overrides · {preview.preserved}</strong>
        <div className="max-h-52 overflow-y-auto">{preview.changes.map(c =>
          <p key={c.date + c.boundary}>{c.date} · {c.boundary} · {time(c.from)} → {time(c.to)} imported</p>)}</div>
        <BigButton disabled={!preview.changes.length} onClick={() => run({ action: 'apply', year, token: preview.token })}>Apply import</BigButton>
        <BigButton variant="ghost" onClick={() => move(year)}>Cancel</BigButton>
      </div>}
    </details>
  </fieldset>
}
