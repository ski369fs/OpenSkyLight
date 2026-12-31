import { Recipes } from './features/recipes/Recipes'
import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { ObservanceState } from '@shared/shabbat'
import { ipcInvoke } from './api/client'
import { ObservanceDisplay } from './features/shabbat/ObservanceDisplay'
import { useTimers } from './stores/timerStore'
import { useToasts } from './stores/toastStore'
import { usePushInvalidation, useSettings } from './api/hooks'
import { useTheme } from './lib/useTheme'
import { useUi } from './stores/uiStore'
import { HomeView } from './features/home/HomeView'
import { Header, Fab } from './features/shell/Header'
import { Toasts } from './features/shell/Toasts'
import { UpdateBanner } from './features/shell/UpdateBanner'
import { WeekView } from './features/calendar/WeekView'
import { DayView } from './features/calendar/DayView'
import { MonthView } from './features/calendar/MonthView'
import { AgendaView } from './features/calendar/AgendaView'
import { ChoresView } from './features/chores/ChoresView'
import { ListsView } from './features/lists/ListsView'
import { EventEditor } from './features/calendar/EventEditor'
import { SettingsSheet } from './features/settings/SettingsSheet'
import { KioskOverlays } from './features/kiosk/KioskOverlays'
import { OskTray } from './components/Osk'

export default function App() {
  const [state, setState] = useState<ObservanceState>()
  const client = useQueryClient()
  useEffect(() => {
    let current: ObservanceState | undefined
    let disposed = false
    function accept(next: ObservanceState) {
      if (disposed) return
      if (next.display || current?.display) {
        useTimers.getState().discardExpired()
        useToasts.setState({ toasts: [] })
        useUi.getState().setSettingsOpen(false)
        useUi.getState().closeEditor()
        if (!!next.display !== !!current?.display) client.clear()
      }
      current = next
      setState(next)
    }
    const off = window.osl.on('push:observance', data => accept(data as ObservanceState))
    // Subscribe first. A later transition wins over a delayed bootstrap reply.
    void ipcInvoke('settings:observance', undefined).then(result => {
      if (!current) accept(result)
    }).catch(() => console.error('Cannot establish observance state'))
    return () => { disposed = true; off() }
  }, [client])
  if (!state) return <div className="fixed inset-0 bg-[#10141c]" />
  if (state.phase === 'active' || state.phase === 'hold') return <ObservanceDisplay state={state} />
  return <Dashboard />
}

function Dashboard() {
  usePushInvalidation()
  useEffect(() => {
    const online = () => { void ipcInvoke('sync:now', undefined).catch(() => {}) }
    window.addEventListener('online', online)
    return () => window.removeEventListener('online', online)
  }, [])
  useTheme()
  const view = useUi((s) => s.view)
  const { data: settings } = useSettings()

  // Apply the configured default screen once at boot (only if the user
  // hasn't already navigated away from the initial view).
  const bootApplied = useRef(false)
  // data-app-ready: the boot signal e2e tests (and humans debugging) can trust —
  // set the frame after settings load and the boot view is applied
  const [ready, setReady] = useState(false)
  useEffect(() => {
    if (!settings || bootApplied.current) return
    bootApplied.current = true
    const state = useUi.getState()
    if (settings.defaultView !== state.view && state.view === 'home') {
      state.setView(settings.defaultView)
    }
    requestAnimationFrame(() => setReady(true))
  }, [settings])

  return (
    <div className="flex h-full flex-col" data-dashboard="" data-app-ready={ready ? 'true' : undefined}>
      <Header />
      <main className="min-h-0 flex-1">
        <Recipes />
        {view === 'home' && <HomeView />}
        {view === 'week' && <WeekView />}
        {view === 'day' && <DayView />}
        {view === 'month' && <MonthView />}
        {view === 'agenda' && <AgendaView />}
        {view === 'chores' && <ChoresView />}
        {view === 'lists' && <ListsView />}
      </main>
      {view !== 'recipes' && view !== 'chores' && view !== 'lists' && view !== 'home' && <Fab />}
      <EventEditor />
      <SettingsSheet />
      <OskTray mode={settings?.keyboardMode ?? 'auto'} />
      <Toasts />
      <UpdateBanner />
      <KioskOverlays />
    </div>
  )
}
