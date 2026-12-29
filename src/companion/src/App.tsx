import { RecipesPage, takeSharedUrl } from './pages/RecipesPage'
import { useEffect, useState } from 'react'
import { DateTime } from 'luxon'
import { getToken, setUnauthorizedHandler } from './api/client'
import { ListsPage } from './pages/ListsPage'
import { MealsPage } from './pages/MealsPage'
import { ChoresPage } from './pages/ChoresPage'
import { AgendaPage } from './pages/AgendaPage'
import { PairScreen } from './pages/PairScreen'

const initialShare = takeSharedUrl()

type TabId = 'recipes' | 'lists' | 'meals' | 'chores' | 'agenda'

const TABS: { id: TabId; label: string; icon: string }[] = [
  { id: 'recipes', label: 'Recipes', icon: '♨' },
  { id: 'lists', label: 'Lists', icon: '✓' },
  { id: 'meals', label: 'Meals', icon: '🍽' },
  { id: 'chores', label: 'Chores', icon: '★' },
  { id: 'agenda', label: 'Agenda', icon: '▤' }
]

export default function App({ pairingError }: { pairingError: string }) {
  const [paired, setPaired] = useState(() => getToken() !== null)
  const [tab, setTab] = useState<TabId>(initialShare !== null ? 'recipes' : 'lists')
  const [share, setShare] = useState(initialShare)
  useEffect(() => {
    function receive() {
      const url = takeSharedUrl()
      if (url !== null) { setShare(url); setTab('recipes') }
    }
    window.addEventListener('hashchange', receive)
    return () => window.removeEventListener('hashchange', receive)
  }, [])

  useEffect(() => {
    // any 401 (unpaired on the kiosk, evicted storage) drops back to pairing
    setUnauthorizedHandler(() => setPaired(false))
  }, [])

  if (!paired) return <PairScreen initialError={pairingError} onPaired={() => setPaired(true)} />

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-baseline gap-2 px-5 pt-5 pb-3" style={{ paddingTop: 'max(1.25rem, env(safe-area-inset-top))' }}>
        <h1 className="font-display text-2xl font-semibold">{TABS.find((t) => t.id === tab)?.label}</h1>
        <span className="text-sm font-bold text-ink-faint">{DateTime.now().toFormat('ccc, LLL d')}</span>
      </header>

      <main className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        <div key={tab} className="animate-rise">
          {tab === 'recipes' && <RecipesPage shared={share} clear={() => setShare(null)} />}
          {tab === 'lists' && <ListsPage />}
          {tab === 'meals' && <MealsPage />}
          {tab === 'chores' && <ChoresPage />}
          {tab === 'agenda' && <AgendaPage />}
        </div>
      </main>

      <nav
        className="flex border-t border-line bg-card"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`pressable flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-extrabold ${
              tab === t.id ? 'text-ember' : 'text-ink-faint'
            }`}
          >
            <span className="text-lg leading-none">{t.icon}</span>
            {t.label}
          </button>
        ))}
      </nav>
    </div>
  )
}
