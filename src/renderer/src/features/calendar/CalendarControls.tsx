import { useState } from 'react'
import { PERSON_COLORS, type CalendarConflict, type CalendarDto, type ManagedCalendar } from '@shared/types'
import { useCalendars, useCalendarPreferences, useCatalog, useGoogleMutations, useSettings } from '../../api/hooks'
import { BigButton, Dialog, FieldLabel, Sheet, Toggle } from '../../components/ui'

function ColorOptions({ c }: { c: CalendarDto }) {
  const { change } = useCalendarPreferences()
  return <div className="mt-3 flex flex-wrap items-center gap-2">
    {PERSON_COLORS.map(color => <button key={color} aria-label={'Choose ' + color} type="button"
      className="pressable h-12 w-12 rounded-full border border-line" style={{ backgroundColor: color }}
      onClick={() => change.mutate({ id: c.id, color })} />)}
    {c.provider === 'google' && <BigButton variant="ghost" onClick={() => change.mutate({ id: c.id, color: null })}>Use Google color</BigButton>}
  </div>
}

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
      {choosing && <ColorOptions c={c} />}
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

const columns = 'grid grid-cols-[minmax(0,1fr)_repeat(3,5rem)_3rem] items-center lg:grid-cols-[minmax(0,1fr)_repeat(3,6rem)_3rem]'

// Keep the full cell tappable even with a smaller switch track.
function CalendarSwitch({ label, checked, disabled, onChange }: {
  label: string; checked: boolean; disabled: boolean; onChange: (value: boolean) => void
}) {
  return <button type="button" role="switch" aria-label={label} aria-checked={checked} disabled={disabled}
    className="grid min-h-12 place-items-center disabled:opacity-35 enabled:active:scale-95"
    onClick={() => onChange(!checked)}>
    <span className={'flex h-7 w-12 items-center rounded-full p-1 ' + (checked ? 'justify-end bg-ember' : 'bg-ink/25')}>
      <span className="h-5 w-5 rounded-full bg-card shadow-card" />
    </span>
  </button>
}

function ManagedRow({ c }: { c: ManagedCalendar }) {
  const { configure, resolve } = useGoogleMutations()
  const [review, setReview] = useState<CalendarConflict | null>(null)
  const choose = (choice: 'local' | 'google') => {
    if (review) resolve.mutate({ id: review.id, revision: review.revision, choice })
    setReview(null)
  }
  const { change } = useCalendarPreferences()
  const [confirm, setConfirm] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const active = c.available && c.enabled
  const canEdit = active && (c.accessRole === 'writer' || c.accessRole === 'owner')
  const role = c.quarantined ? 'Binding needs review'
    : c.accessRole === 'freeBusyReader' ? 'Free/busy only'
    : !c.available ? 'Access unavailable'
    : c.accessRole === 'reader' ? 'Read-only' : c.primary ? 'Primary' : ''
  const blocked = c.readOnly ? c.pending : c.conflicts
  return <div className="border-b border-line">
    <div className={columns + ' min-h-14'}>
      <div className="flex min-w-0 items-center gap-3 pl-2">
        <span className="h-4 w-4 shrink-0 rounded-full" style={{ backgroundColor: c.color }} />
        <div className="min-w-0">
          <strong className={'block text-lg ' + (expanded ? 'break-words' : 'truncate')} dir="auto">{c.name}</strong>
          {(role || c.pending > 0 || c.syncError || c.retryMessage) && <div className="flex flex-wrap gap-x-3 text-sm font-bold text-ink-soft">
            {role && <span>{role}</span>}
            {c.pending > 0 && <span>{c.pending} pending</span>}
            {blocked > 0 && <span className="text-ember-deep">{blocked} blocked</span>}
            {c.retryMessage && <span>{c.retryMessage}</span>}
            {c.syncError && <span className="text-ember-deep">Sync error</span>}
          </div>}
        </div>
      </div>
      <CalendarSwitch label={'Sync ' + c.name} checked={c.enabled}
        disabled={c.quarantined || (!c.available && !c.enabled) || configure.isPending}
        onChange={enabled => configure.mutate({ id: c.id, enabled })} />
      <CalendarSwitch label={'Show ' + c.name} checked={active && c.visible} disabled={!active || change.isPending}
        onChange={visible => change.mutate({ id: c.id, visible })} />
      <CalendarSwitch label={'Allow editing ' + c.name} checked={canEdit && c.allowEditing} disabled={!canEdit || configure.isPending}
        onChange={allowEditing => configure.mutate({ id: c.id, allowEditing })} />
      <button type="button" className="pressable h-12 rounded-full text-xl font-bold text-ink-soft"
        aria-label={'Details for ' + c.name} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
        {expanded ? '×' : '•••'}
      </button>
    </div>
    {expanded && <div className="mb-2 space-y-2 rounded-xl bg-card p-3 font-semibold">
      <p>{c.accessRole === 'freeBusyReader' ? 'Google does not allow access to event details' : c.accessRole ?? 'Unverified'}
        {c.googleHidden && ' · Hidden in Google'}{c.quarantined && ' · Duplicate or incomplete binding'}
        {c.lastSyncedAt ? ' · Last synced ' + new Date(c.lastSyncedAt).toLocaleString() : active && ' · Awaiting first sync'}</p>
      {c.syncError && <p className="break-words text-ember-deep">{c.syncError}</p>}
      {c.splits?.map(item => <BigButton key={item.id} variant="ghost" disabled={resolve.isPending}
        onClick={() => resolve.mutate({ id: item.id, revision: item.revision, choice: 'verify' })}>
        Recheck both series in Google · {item.title}
      </BigButton>)}
      {c.review.map(item => <BigButton key={item.id} variant="ghost" onClick={() => setReview(item)}>
        Review conflict · {item.title}
      </BigButton>)}
      {c.conflicts > c.review.length && <p>Local changes preserved. The original Google event is unavailable or its identity could not be confirmed. These changes stay blocked.</p>}
      {c.writesPaused && c.resumable > 0 && canEdit && c.allowEditing &&
        <BigButton variant="ghost" onClick={() => setConfirm(true)}>Review paused writes</BigButton>}
      {active && <ColorOptions c={c} />}
    </div>}
    <Dialog open={!!review} title="Review calendar change" onClose={() => setReview(null)}>
      {review && <div className="space-y-3">
        <strong>{c.name}</strong>
        <div className="rounded-xl bg-paper-deep p-3">
          <strong>FamilyHub{review.deletion && ' · Delete event'}</strong>
          <p dir="auto" className="whitespace-pre-wrap break-words">{review.local}</p>
        </div>
        <div className="rounded-xl bg-paper-deep p-3">
          <strong>Google Calendar</strong>
          <p dir="auto" className="whitespace-pre-wrap break-words">{review.google}</p>
        </div>
        <p className="text-sm">Google will be checked again before applying your choice.</p>
        <div className="flex flex-wrap gap-2">
          <BigButton variant="ghost" onClick={() => choose('google')}>Keep Google version</BigButton>
          <BigButton onClick={() => choose('local')}>{review.deletion ? 'Delete from Google' : 'Apply my changes'}</BigButton>
        </div>
      </div>}
    </Dialog>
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
  const [search, setSearch] = useState('')
  const last = data.find(c => c.metadataAt)?.metadataAt
  const query = search.trim().toLocaleLowerCase()
  const rows = data.filter(c => (filter === 'All' || c.enabled === (filter === 'Enabled')) &&
    c.name.toLocaleLowerCase().includes(query))
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))

  return <section aria-label="Manage calendars" className="mt-4">
    <div className="flex items-end gap-3 pt-2">
      <div className="min-w-0 flex-1"><Destination /></div>
      <BigButton variant="ghost" disabled={refresh.isPending} onClick={() => refresh.mutate(undefined)}>Refresh calendars</BigButton>
    </div>
    <div className="my-2 flex items-center justify-between gap-3">
      <div className="flex gap-1">{['All', 'Enabled', 'Disabled'].map(name =>
        <button key={name} type="button" aria-pressed={name === filter} onClick={() => setFilter(name)}
          className={'pressable min-h-12 rounded-full px-4 font-bold ' + (name === filter ? 'bg-ink text-paper' : 'text-ink-soft')}>{name}</button>)}</div>
      <input type="search" dir="auto" aria-label="Search calendars" placeholder="Search calendars" value={search}
        className="h-12 min-w-0 max-w-sm flex-1 rounded-xl border border-line bg-card px-4 text-lg font-semibold focus:border-ember"
        onChange={event => setSearch(event.target.value)} />
    </div>
    <details className="text-base text-ink-soft">
      <summary className="min-h-11 cursor-pointer py-2 font-bold">How calendar controls work</summary>
      <p><strong>Sync</strong> · Keep this calendar synchronized with Google.</p>
      <p><strong>Visible</strong> · Display this calendar’s events in FamilyHub.</p>
      <p><strong>Editable</strong> · Allow FamilyHub to modify events when Google permissions permit.</p>
      <p className="mb-2">Paired phones use the connected Google account’s permissions.</p>
    </details>
    <div className={columns + ' sticky top-0 z-10 min-h-11 border-y border-line bg-paper-deep text-center font-bold text-ink-soft'}>
      <span className="pl-2 text-left">Calendar ({rows.length})
        <span className="ml-3 text-sm font-medium">{error || refresh.isError ? 'Refresh failed · cached list retained'
          : last ? 'Checked ' + new Date(last).toLocaleTimeString() : 'Waiting for calendar details'}</span>
      </span>
      <span>Sync</span><span>Visible</span><span>Editable</span>
    </div>
    {rows.map(c => <ManagedRow key={c.id} c={c} />)}
    {!rows.length && <p className="py-5 text-center font-semibold">No matching calendars</p>}
  </section>
}
