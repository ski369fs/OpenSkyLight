import { useMemo, useState } from 'react'
import { DateTime } from 'luxon'
import type { EditScope, EventPatch, OccurrenceDto, RecurrenceInput } from '@shared/types'
import { describeRecurrence } from '@shared/recurrence/build'
import { useCalendars, useEventDetail, useEventMutations, usePeople, useSettings } from '../../api/hooks'
import { useUi, ZONE, type EditorState } from '../../stores/uiStore'
import { BigButton, Dialog, FieldLabel, Sheet, Toggle } from '../../components/ui'
import { OskInput } from '../../components/Osk'
import { DateField, TimeField } from '../../components/DateTimePickers'
import { initials, textOn } from '../../lib/format'
import { useWeekStartsOn } from './useCalendarData'

const WEEKDAY_SHORT = ['M', 'T', 'W', 'T', 'F', 'S', 'S']

interface FormState {
  description: string
  color: string | null
  title: string
  calendarId: string
  personIds: string[]
  allDay: boolean
  date: string
  endDate: string
  startMin: number
  endMin: number
  location: string
  recurrence: RecurrenceInput | null
}

function occurrenceToForm(occ: OccurrenceDto, zone: string, description: string, color: string | null, location: string, recurrence: RecurrenceInput | null): FormState {
  const start = DateTime.fromISO(occ.start, { zone: 'utc' }).setZone(zone)
  const end = DateTime.fromISO(occ.end, { zone: 'utc' }).setZone(zone)
  const lastDay = end > start ? end.minus({ milliseconds: 1 }) : end
  return {
    description, color,
    title: occ.title,
    calendarId: occ.calendarId,
    personIds: occ.personIds,
    allDay: occ.allDay,
    date: start.toISODate()!,
    endDate: (occ.allDay ? lastDay : end).toISODate()!,
    startMin: start.hour * 60 + start.minute,
    endMin: occ.allDay ? 600 : end.hour * 60 + end.minute,
    location,
    recurrence
  }
}

function formTimes(form: FormState, zone: string): { start: string; end: string } {
  const day = DateTime.fromISO(form.date, { zone })
  if (form.allDay) {
    const start = day.startOf('day')
    const endDay = DateTime.fromISO(form.endDate < form.date ? form.date : form.endDate, { zone })
    return { start: start.toUTC().toISO()!, end: endDay.plus({ days: 1 }).startOf('day').toUTC().toISO()! }
  }
  const wall = (date: string, minutes: number) => {
    const dt = DateTime.fromISO(date, { zone }).set({ hour: Math.floor(minutes / 60), minute: minutes % 60 })
    return dt.hour * 60 + dt.minute === minutes && dt.getPossibleOffsets().length === 1 ? dt : DateTime.invalid('DST transition')
  }
  const start = wall(form.date, form.startMin)
  const end = wall(form.endDate, form.endMin)
  return { start: start.toUTC().toISO()!, end: end.toUTC().toISO()! }
}

export function EventEditor() {
  const editor = useUi((s) => s.editor)
  const closeEditor = useUi((s) => s.closeEditor)
  if (editor.mode === 'closed') return null
  const key = editor.mode === 'create' ? `create-${editor.date}` : `edit-${editor.occurrence.key}`
  return <EditorSheet key={key} editor={editor} onClose={closeEditor} />
}

function EditorSheet({ editor, onClose }: { editor: Exclude<EditorState, { mode: 'closed' }>; onClose: () => void }) {
  const { data: people = [] } = usePeople()
  const { data: calendars = [] } = useCalendars()
  const { data: settings } = useSettings()
  const weekStartsOn = useWeekStartsOn()
  const timeFormat = settings?.timeFormat ?? '12h'
  const mutations = useEventMutations()

  const occ = editor.mode === 'edit' ? editor.occurrence : null
  const { data: detail } = useEventDetail(occ?.eventId ?? null)
  const writableCalendars = calendars.filter((c) => !c.readOnly)

  const initial: FormState | null = useMemo(() => {
    if (editor.mode === 'create') {
      if (!settings) return null
      const preferred = settings.defaultCalendarId
        ? writableCalendars.find(c => c.id === settings.defaultCalendarId)
        : writableCalendars.find(c => c.primary) ?? writableCalendars.find(c => c.provider === 'google') ?? writableCalendars[0]
      return {
        description: '', color: null,
        title: '',
        calendarId: preferred?.id ?? '',
        personIds: [],
        allDay: false,
        date: editor.date,
        endDate: editor.date,
        startMin: 9 * 60,
        endMin: 10 * 60,
        location: '',
        recurrence: null
      }
    }
    if (!detail) return null
    return occurrenceToForm(occ!, detail.tz, detail.description ?? '', detail.googleColorId ?? null, detail.location ?? '', occ!.eventId === occ!.masterId ? detail.recurrence : null)
    // For exception rows the recurrence lives on the master; editing one occurrence never edits the rule.
  }, [editor, detail, occ, writableCalendars, settings])

  const [form, setForm] = useState<FormState | null>(null)
  const [scopeAsk, setScopeAsk] = useState<'save' | 'delete' | null>(null)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [destination, setDestination] = useState('')
  const state = form ?? initial

  if (!state) {
    return <Sheet open onClose={onClose} title={editor.mode === 'create' ? 'New event' : 'Edit event'} children={<div className="h-40" />} />
  }
  const patch = (p: Partial<FormState>): void => setForm({ ...state, ...p })

  const isRecurringSeries = occ?.isRecurring ?? false
  const recurrenceChanged = JSON.stringify(state.recurrence) !== JSON.stringify(initial?.recurrence ?? null)
  const selected = calendars.find(c => c.id === state.calendarId)
  const google = selected?.provider === 'google'
  const zone = detail?.tz || (state.allDay && selected?.zone) || ZONE
  const times = formTimes(state, zone)
  const validTimes = state.endDate >= state.date && Date.parse(times.end) > Date.parse(times.start)
  const valid = writableCalendars.some(c => c.id === state.calendarId) && state.title.trim().length > 0 && validTimes

  const buildChanges = (): EventPatch => {
    const changes: EventPatch = {}
    if (!initial) return changes
    if (state.description !== initial.description) changes.description = state.description || null
    if (google && state.color !== initial.color) changes.googleColorId = state.color
    if (state.title !== initial.title) changes.title = state.title.trim()
    if (state.location !== initial.location) changes.location = state.location.trim() || null
    if (JSON.stringify([...state.personIds].sort()) !== JSON.stringify([...initial.personIds].sort()))
      changes.personIds = state.personIds
    const timesChanged =
      state.allDay !== initial.allDay ||
      state.date !== initial.date ||
      state.endDate !== initial.endDate ||
      state.startMin !== initial.startMin ||
      state.endMin !== initial.endMin
    if (timesChanged) {
      const t = times
      changes.start = t.start
      changes.end = t.end
      changes.allDay = state.allDay
      changes.tz = zone
    }
    if (recurrenceChanged) changes.recurrence = state.recurrence
    return changes
  }

  const save = (scope: EditScope = 'all'): void => {
    if (editor.mode === 'create') {
      const t = times
      mutations.create.mutate(
        {
          calendarId: state.calendarId,
          title: state.title.trim(),
          location: state.location.trim() || null,
          start: t.start,
          end: t.end,
          tz: zone,
          description: state.description || null,
          ...(google && state.color ? { googleColorId: state.color } : {}),
          allDay: state.allDay,
          personIds: state.personIds,
          recurrence: state.recurrence
        },
        { onSuccess: onClose }
      )
      return
    }
    const changes = buildChanges()
    if (Object.keys(changes).length === 0) {
      onClose()
      return
    }
    mutations.update.mutate(
      {
        id: scope === 'this' ? occ!.eventId : occ!.masterId,
        scope,
        occurrenceStart: occ!.occurrenceStart,
        changes
      },
      { onSuccess: onClose }
    )
  }

  const doDelete = (scope: EditScope = 'all'): void => {
    mutations.remove.mutate(
      {
        id: scope === 'this' ? occ!.eventId : occ!.masterId,
        scope,
        occurrenceStart: occ!.occurrenceStart
      },
      { onSuccess: onClose }
    )
  }

  const onSaveTap = (): void => {
    if (!valid) return
    if (editor.mode === 'edit' && isRecurringSeries) setScopeAsk('save')
    else save()
  }

  const onDeleteTap = (): void => {
    if (isRecurringSeries) setScopeAsk('delete')
    else setConfirmDelete(true)
  }

  const recurOptions: { value: string; label: string }[] = [
    { value: 'none', label: 'Never' },
    { value: 'daily', label: 'Daily' },
    { value: 'weekly', label: 'Weekly' },
    { value: 'monthly', label: 'Monthly' },
    { value: 'yearly', label: 'Yearly' }
  ]

  return (
    <Sheet open onClose={onClose} title={editor.mode === 'create' ? 'New event' : 'Edit event'} wide>
      <div className="flex flex-col gap-3 pb-2">
        <OskInput
          value={state.title}
          onChange={(title) => patch({ title })}
          placeholder="What's happening?"
          autoFocus={editor.mode === 'create'}
        />

        {people.length > 0 && (
          <div>
            <FieldLabel>Who</FieldLabel>
            <div className="flex flex-wrap gap-2">
              {people.map((p) => {
                const on = state.personIds.includes(p.id)
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() =>
                      patch({
                        personIds: on ? state.personIds.filter((id) => id !== p.id) : [...state.personIds, p.id]
                      })
                    }
                    className={`pressable flex min-h-12 items-center gap-2 rounded-full border-2 py-1 pr-4 pl-1.5 text-base font-bold transition-colors ${
                      on ? 'border-transparent text-white' : 'border-line bg-card text-ink-soft'
                    }`}
                    style={on ? { backgroundColor: p.color, color: textOn(p.color) } : undefined}
                  >
                    <span
                      className="flex h-9 w-9 items-center justify-center rounded-full text-sm font-extrabold"
                      style={{ backgroundColor: on ? 'rgba(255,255,255,0.3)' : p.color, color: on ? 'inherit' : textOn(p.color) }}
                    >
                      {initials(p.name)}
                    </span>
                    {p.name}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <div className="grid gap-3 lg:grid-cols-[3fr_2fr]">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-[1fr_1fr_auto]">
          <DateField label={state.allDay ? 'First day' : 'Date'} value={state.date} weekStartsOn={weekStartsOn} onChange={(date) => patch({ date, endDate: state.endDate < date ? date : state.endDate })} />
          <DateField label={state.allDay ? 'Last day' : 'End date'} value={state.endDate} weekStartsOn={weekStartsOn} onChange={(endDate) => patch({ endDate })} />
          <div className="flex items-end gap-3 pb-1">
            <div>
              <FieldLabel>All day</FieldLabel>
              <Toggle checked={state.allDay} onChange={(allDay) => patch({ allDay })} label="All day" />
            </div>
          </div>
        </div>

        {!state.allDay && (
          <div className="grid grid-cols-2 gap-4">
            <TimeField
              label="Starts"
              minutes={state.startMin}
              timeFormat={timeFormat}
              onChange={(startMin) => {
                const duration = state.endMin - state.startMin
                patch(state.endDate !== state.date ? { startMin } : { startMin, endMin: Math.min(startMin + Math.max(duration, 15), 24 * 60 - 5) })
              }}
            />
            <TimeField label="Ends" minutes={state.endMin} timeFormat={timeFormat} onChange={(endMin) => patch({ endMin })} />
          </div>
        )}

        </div>
        <div className="text-sm font-semibold text-ink-soft">{zone} · {selected?.name}
          {detail?.pending && ' · Waiting for Google'}
          {!validTimes && ' · Choose a later end and avoid skipped or ambiguous hours.'}
        </div>
        {google && isRecurringSeries ? <p>Repeating event · Change its pattern in Google to preserve exceptions.</p> : <div>
          <FieldLabel>Repeats</FieldLabel>
          <div className="flex flex-wrap items-center gap-2">
            {recurOptions.map((opt) => {
              const on = (state.recurrence?.freq ?? 'none') === opt.value
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() =>
                    patch({
                      recurrence:
                        opt.value === 'none'
                          ? null
                          : {
                              freq: opt.value as RecurrenceInput['freq'],
                              ...(opt.value === 'weekly'
                                ? { byWeekdays: [DateTime.fromISO(state.date, { zone }).weekday - 1] }
                                : {})
                            }
                    })
                  }
                  className={`pressable min-h-12 rounded-full px-5 text-base font-bold ${
                    on ? 'bg-ink text-paper' : 'border-2 border-line bg-card text-ink-soft'
                  }`}
                >
                  {opt.label}
                </button>
              )
            })}
          </div>
          {state.recurrence?.freq === 'weekly' && (
            <div className="mt-3 flex gap-2">
              {WEEKDAY_SHORT.map((label, i) => {
                const on = state.recurrence?.byWeekdays?.includes(i) ?? false
                return (
                  <button
                    key={i}
                    type="button"
                    onClick={() => {
                      const cur = state.recurrence?.byWeekdays ?? []
                      const next = on ? cur.filter((d) => d !== i) : [...cur, i]
                      patch({ recurrence: { ...state.recurrence!, byWeekdays: next.length > 0 ? next : [i] } })
                    }}
                    className={`pressable flex h-12 w-12 items-center justify-center rounded-full text-base font-extrabold ${
                      on ? 'bg-ember text-white' : 'bg-paper-deep text-ink-soft'
                    }`}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          )}
          {state.recurrence && (
            <div className="mt-3 flex items-center gap-3">
              <span className="text-base font-semibold text-ink-soft">{describeRecurrence(state.recurrence)}</span>
              <button
                type="button"
                onClick={() =>
                  patch({
                    recurrence: {
                      ...state.recurrence!,
                      untilDate: state.recurrence!.untilDate
                        ? undefined
                        : DateTime.fromISO(state.date, { zone }).plus({ months: 3 }).toISODate()!
                    }
                  })
                }
                className="pressable rounded-full border-2 border-line bg-card px-4 py-1.5 text-sm font-bold text-ink-soft"
              >
                {state.recurrence.untilDate ? 'Remove end date' : 'Set end date'}
              </button>
            </div>
          )}
          {state.recurrence?.untilDate && (
            <div className="mt-3 max-w-xs">
              <DateField
                label="Repeats until"
                value={state.recurrence.untilDate}
                weekStartsOn={weekStartsOn}
                onChange={(untilDate) => patch({ recurrence: { ...state.recurrence!, untilDate } })}
              />
            </div>
          )}
        </div>}

        <div className="grid gap-3 sm:grid-cols-2">
          <OskInput value={state.description} onChange={description => patch({ description })} placeholder="Description (optional)" />
          <OskInput value={state.location} onChange={(location) => patch({ location })} placeholder="Location (optional)" />
        </div>

        {editor.mode === 'create' && (
          <div>
            <FieldLabel>Save to calendar</FieldLabel>
            {!writableCalendars.some(c => c.id === state.calendarId) && <p className="mb-2 font-bold text-ember-deep">
              {writableCalendars.length ? 'Default unavailable. Choose another calendar.' : 'No writable calendar available.'}
            </p>}
            <div className="flex flex-wrap gap-2">
              {writableCalendars.map((c) => {
                const on = state.calendarId === c.id
                return (
                  <button
                    key={c.id}
                    type="button"

                    onClick={() => patch({ calendarId: c.id, color: null })}
                    className={`pressable flex min-h-12 items-center gap-2 rounded-full border-2 px-4 text-base font-bold disabled:opacity-50 ${
                      on ? 'border-ink bg-ink text-paper' : 'border-line bg-card text-ink-soft'
                    }`}
                  >
                    <span className="h-3.5 w-3.5 rounded-full" style={{ backgroundColor: c.color }} />
                    {c.name}
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {google && selected?.palette && Object.keys(selected.palette).length > 0 && (
          <div className="flex flex-wrap items-center gap-1">
            <button className="min-h-12 px-3 font-bold" onClick={() => patch({ color: null })}>{!state.color && '✓ '}Calendar color</button>
            {Object.entries(selected.palette).map(([id, paint]) =>
              <button key={id} aria-label={'Event color ' + id} aria-pressed={state.color === id}
                className="grid size-12 place-items-center" onClick={() => patch({ color: id })}>
                <span className="grid size-8 place-items-center rounded-full font-bold" style={{ backgroundColor: paint.background, color: paint.foreground }}>{state.color === id && '✓'}</span>
              </button>)}
          </div>
        )}
        {detail?.canMove && !occ?.readOnly && !form && <div className="flex flex-wrap gap-2">
          {writableCalendars.filter(c => c.provider === 'google' && c.id !== state.calendarId).map(c =>
            <button key={c.id} className="min-h-12 rounded-xl bg-card px-4 font-bold" onClick={() => setDestination(c.id)}>Move to {c.name}</button>)}
        </div>}
        <Dialog open={!!destination} title="Move event online?" onClose={() => setDestination('')}>
          <p>Moving to {calendars.find(c => c.id === destination)?.name} changes the organizer. Only events without guests can move. No invitations will be sent.</p>
          <BigButton disabled={mutations.move.isPending} onClick={() => mutations.move.mutate({ id: detail!.id, destination }, { onSuccess: onClose })}>Confirm move</BigButton>
          <BigButton variant="ghost" onClick={() => setDestination('')}>Cancel</BigButton>
        </Dialog>
        <div className="sticky bottom-0 flex items-center gap-3 bg-paper py-2">
          {editor.mode === 'edit' && !occ?.readOnly && (
            <BigButton variant="danger" onClick={onDeleteTap}>
              Delete
            </BigButton>
          )}
          <div className="flex-1" />
          <BigButton variant="ghost" onClick={onClose}>
            Cancel
          </BigButton>
          <BigButton onClick={onSaveTap} disabled={!valid || occ?.readOnly} className="min-w-36">
            Save
          </BigButton>
        </div>
      </div>

      <ScopeDialog
        open={scopeAsk !== null}
        intent={scopeAsk ?? 'save'}
        protect={google && !detail?.canSplit}
        singleOnly={google && (occ?.eventId !== occ?.masterId || (!detail?.canSplit && scopeAsk === 'save' && !!buildChanges().start))}
        hideThis={scopeAsk === 'save' && recurrenceChanged}
        onClose={() => setScopeAsk(null)}
        onPick={(scope) => {
          setScopeAsk(null)
          if (scopeAsk === 'save') save(scope)
          else doDelete(scope)
        }}
      />

      <Dialog open={confirmDelete} onClose={() => setConfirmDelete(false)} title="Delete this event?">
        <div className="flex flex-col gap-3">
          <BigButton variant="danger" onClick={() => doDelete('all')}>
            Delete event
          </BigButton>
          <BigButton variant="ghost" onClick={() => setConfirmDelete(false)}>
            Keep it
          </BigButton>
        </div>
      </Dialog>
    </Sheet>
  )
}

function ScopeDialog({
  open,
  intent,
  protect, singleOnly,
  hideThis,
  onClose,
  onPick
}: {
  open: boolean
  intent: 'save' | 'delete'
  protect?: boolean
  singleOnly?: boolean
  hideThis?: boolean
  onClose: () => void
  onPick: (scope: EditScope) => void
}) {
  const verb = intent === 'save' ? 'Change' : 'Delete'
  return (
    <Dialog open={open} onClose={onClose} title={`${verb} a repeating event`}>
      <div className="flex flex-col gap-3">
        {!hideThis && (
          <BigButton variant="ghost" onClick={() => onPick('this')}>
            Just this one
          </BigButton>
        )}
        {protect ? <p>Following events protected. Check pending changes, exceptions or complex rules in Google.</p> : <BigButton variant="ghost" onClick={() => onPick('following')}>
          This and following
        </BigButton>}
        {!singleOnly && <BigButton variant={intent === 'delete' ? 'danger' : 'primary'} onClick={() => onPick('all')}>
          All events in the series
        </BigButton>}
      </div>
    </Dialog>
  )
}
