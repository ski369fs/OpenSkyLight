import { useState } from 'react'
import { PERSON_COLORS, type CalendarDto, type ManagedCalendar } from '@shared/types'
import { useCalendars, useCalendarPreferences, useCatalog, useGoogleMutations, useSettings } from '../../api/hooks'
import { BigButton, Dialog, FieldLabel, Sheet, Toggle } from '../../components/ui'

function DisplayRow({ c }: { c: CalendarDto }) {
  const { change } = useCalendarPreferences()
  const [choosing, setChoosing] = useState(false)
  return (
    <div className="rounded-2xl bg-card p-3">
      <div className="flex items-center gap-3">
        <button type="button" aria-label={'Color for ' + c.name} className="pressable grid h-12 w-12 place-items-center rounded-full border border-line"
          onClick={() => setChoosing(!choosing)}>
          <span className="h-8 w-8 rounded-full" style={{ backgroundColor: c.color }} />
        </button>
        <div className="min-w-0 flex-1 truncate font-bold" dir="auto">{c.name}</div>
        <Toggle checked={c.visible} onChange={visible => change.mutate({ id: c.id, visible })} label={'Show ' + c.name} />
      </div>
      {choosing && <div className="mt-3 flex flex-wrap items-center gap-2">
        {PERSON_COLORS.map(color => <button key={color} aria-label={'Choose ' + color} type="button"
          className="pressable h-12 w-12 rounded-full border border-line" style={{ backgroundColor: color }}
          onClick={() => change.mutate({ id: c.id, color })} />)}
        {c.provider === 'google' && <BigButton variant="ghost" onClick={() => change.mutate({ id: c.id, color: null })}>Use Google color</BigButton>}
      </div>}
    </div>
  )
}

function Destination() {
  const { data = [] } = useCalendars()
  const id = useSettings().data?.defaultCalendarId
  const { destination } = useCalendarPreferences()
  const writable = data.filter(c => !c.readOnly)
  return <div>
    <FieldLabel>Default for new events</FieldLabel>
    <select className="h-14 w-full rounded-xl border border-line bg-card px-4 text-lg font-bold"
      aria-label="Default for new events" value={id ?? ''} onChange={e => destination.mutate(e.target.value || null)}>
      <option value="">Automatic · prefer Google</option>
      {id && !writable.some(c => c.id === id) && <option disabled value={id}>Unavailable · choose another calendar</option>}
      {writable.map(c => <option key={c.id} value={c.id}>{c.name} · {c.provider}</option>)}
    </select>
  </div>
}

export function CalendarFilters() {
  const [open, setOpen] = useState(false)
  const { data = [] } = useCalendars()
  return <>
    <button type="button" aria-label="Calendar filters" onClick={() => setOpen(true)}
      className="pressable flex h-12 min-w-12 shrink-0 items-center justify-center rounded-full border border-line bg-card px-3">
      <span className="grid grid-cols-2 gap-1">{(data.length ? data.slice(0, 4) : [{ id: '', color: '#aaa' }]).map(c =>
        <span key={c.id} className="h-3 w-3 rounded-full" style={{ backgroundColor: c.color }} />)}</span>
    </button>
    <Sheet open={open} onClose={() => setOpen(false)} title="Calendar filters">
      <div className="flex flex-col gap-3">
        <Destination />
        <p className="mt-2 font-semibold text-ink-soft">Show or hide events without changing sync. Tap a color to customize it.</p>
        {data.map(c => <DisplayRow key={c.id} c={c} />)}
      </div>
    </Sheet>
  </>
}

function ManagedRow({ c }: { c: ManagedCalendar }) {
  const { configure } = useGoogleMutations()
  const [confirm, setConfirm] = useState(false)
  const canEdit = c.available && ['owner', 'writer'].includes(c.accessRole ?? '')
  const reason = c.quarantined ? 'Duplicate or incomplete binding · review required'
    : c.accessRole === 'freeBusyReader' ? 'Free/busy only · event details unavailable'
    : !c.available ? 'Access unavailable or unverified' : !c.enabled ? 'Sync off'
    : c.syncError ? 'Sync error' : c.lastSyncedAt ? 'Synced ' + new Date(c.lastSyncedAt).toLocaleString() : 'Awaiting first sync'
  return <div className="rounded-2xl border border-line bg-card p-4 shadow-card">
    <div className="flex items-center gap-3">
      <span className="h-7 w-7 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
      <strong className="min-w-0 flex-1 truncate text-xl" dir="auto">{c.name}</strong>
      {c.isNew && <button className="pressable min-h-11 rounded-xl bg-paper-deep px-3 font-bold" onClick={() => configure.mutate({ id: c.id, reviewed: true })}>New · Got it</button>}
      <span className="font-bold capitalize text-ink-soft">{c.accessRole ?? 'Unverified'}</span>
    </div>
    <p className="mt-1 text-sm font-semibold text-ink-soft">{reason}{c.primary && ' · Primary'}{c.googleHidden && ' · Hidden in Google'}</p>
    <div className="mt-3 flex flex-wrap items-center gap-5 font-bold">
      {!c.quarantined && (c.enabled || c.available) && <label className="flex min-h-12 items-center gap-2">Sync
        <Toggle label={'Sync ' + c.name} checked={c.enabled} onChange={enabled => configure.mutate({ id: c.id, enabled })} />
      </label>}
      {canEdit && c.enabled && <label className="flex min-h-12 items-center gap-2">Allow editing from FamilyHub
        <Toggle label={'Allow editing ' + c.name} checked={c.allowEditing} onChange={allowEditing => configure.mutate({ id: c.id, allowEditing })} />
      </label>}
    </div>
    {c.enabled && c.available && <DisplayRow c={c} />}
    {c.pending > 0 && <div className="mt-2 rounded-xl bg-paper-deep p-3 font-bold">
      {c.pending} pending · {c.readOnly ? c.pending : c.conflicts} blocked
      {c.conflicts > 0 && <p className="text-base font-medium">Local changes preserved. The original Google event is unavailable or its identity could not be confirmed. These changes stay blocked.</p>}
      {c.writesPaused && c.resumable > 0 && canEdit && c.enabled && c.allowEditing &&
        <BigButton variant="ghost" onClick={() => setConfirm(true)}>Review paused writes</BigButton>}
    </div>}
    <Dialog open={confirm} title="Resume calendar writes?" onClose={() => setConfirm(false)}>
      <p className="mb-4">Send {c.resumable} pending changes to {c.name}? Unresolved conflicts will stay blocked.</p>
      <BigButton onClick={() => { configure.mutate({ id: c.id, resume: true }); setConfirm(false) }}>Confirm resume</BigButton>
    </Dialog>
  </div>
}

export function CalendarManager() {
  const { data = [], error } = useCatalog()
  const { refresh } = useGoogleMutations()
  const [filter, setFilter] = useState('All')
  const last = data.find(c => c.metadataAt)?.metadataAt
  return <section className="mt-4 flex flex-col gap-3">
    <Destination />
    <p className="text-base font-medium text-ink-soft">Enabled calendars use the connected account’s permissions, including on paired phones. Phone users’ individual Google permissions do not apply.</p>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-sm font-bold">{error || refresh.isError ? 'Refresh failed · cached list retained' : last ? 'Checked ' + new Date(last).toLocaleString() : 'Waiting for calendar details'}</span>
      <BigButton variant="ghost" disabled={refresh.isPending} onClick={() => refresh.mutate(undefined)}>Refresh calendars</BigButton>
    </div>
    <div className="flex flex-wrap gap-2">{['All', 'Enabled', 'Disabled', 'New'].map(name =>
      <button key={name} onClick={() => setFilter(name)} className={'pressable min-h-12 rounded-full px-4 font-bold ' +
        (name === filter ? 'bg-ink text-paper' : 'bg-card text-ink-soft')}>{name}</button>)}</div>
    {data.filter(c => filter === 'All' || (filter === 'New' ? c.isNew : c.enabled === (filter === 'Enabled')))
      .map(c => <ManagedRow key={c.id} c={c} />)}
  </section>
}
