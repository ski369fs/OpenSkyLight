import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { Recipe, RecipeSummary, RecipeNotice } from '@shared/recipes'
import { uuidv7 } from '@shared/uuid'
import { useSettings } from '../../api/hooks'
import { ipcInvoke } from '../../api/client'
import { BigButton, Dialog, SegmentedControl } from '../../components/ui'
import { OskInput } from '../../components/Osk'
import { useToasts } from '../../stores/toastStore'
import { useUi } from '../../stores/uiStore'
import { Cooking } from './Cooking'

export function useRecipes() {
  return useQuery({ queryKey: ['recipes'], queryFn: () => ipcInvoke('recipes:list', undefined) })
}

function Library({ open, current }: { open: (id: string) => void; current?: string }) {
  const { data = [] } = useRecipes()
  const [tab, setTab] = useState<'inbox' | 'all' | 'recent'>('inbox')
  const [search, setSearch] = useState('')
  const [adding, setAdding] = useState(false)
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [remove, setRemove] = useState<RecipeSummary>()
  const toast = useToasts(s => s.push)
  const matches = data.filter(item => (tab === 'all' || (tab === 'recent' ? item.opened : item.unread)) &&
    (item.title + ' ' + (item.url ?? '')).toLowerCase().includes(search.trim().toLowerCase()))
  if (tab === 'recent') matches.sort((a, b) => b.opened!.localeCompare(a.opened!))

  async function submit(retry?: string) {
    try {
      const item = await ipcInvoke('recipes:import', { url: retry ?? url.trim(), requestId: uuidv7() })
      setUrl('')
      setAdding(false)
      setSearch('')
      setTab('all')
      if (!['queued','importing'].includes(item.status)) toast('Already in your library')
    } catch (e) {
      if (retry) toast((e as Error).message)
      else setError((e as Error).message)
    }
  }
  return <section className="flex h-full flex-col gap-5 p-6">
    <div className="flex items-center gap-5">
      <h1 className="font-display text-4xl font-semibold">Recipes</h1>
      <SegmentedControl value={tab} onChange={setTab} options={[
        { value: 'inbox', label: 'Inbox · ' + data.filter(r => r.unread).length },
        { value: 'all', label: 'All Recipes' }, { value: 'recent', label: 'Recent' }
      ]} />
      <div className="min-w-0 flex-1"><OskInput value={search} onChange={setSearch} placeholder="Search name or source" /></div>
      <BigButton onClick={() => { setError(''); setAdding(true) }}>Import URL</BigButton>
    </div>
    <div className="grid min-h-0 flex-1 auto-rows-max grid-cols-2 gap-4 overflow-auto xl:grid-cols-3">
      {!matches.length && <p className="col-span-full rounded-3xl bg-card p-10 text-center text-xl text-ink-soft">
        {search ? 'No matching recipes' : 'Nothing here yet. Import a URL or share from a paired phone.'}</p>}
      {matches.map(item => <article key={item.id} className="flex flex-col gap-3 rounded-3xl bg-card p-5 shadow-card">
        <button className="flex-1 text-left" disabled={['queued', 'importing'].includes(item.status)} onClick={() => open(item.id)}>
          <span className="text-sm font-bold tracking-wide text-ember-deep uppercase">{item.unread && 'New · '}{item.status}</span>
          <h2 className="font-display my-2 text-2xl font-semibold break-words" dir="auto">{item.title}</h2>
          <span className="break-all text-ink-soft">{item.url && new URL(item.url).hostname}</span>
          {item.message && <p className="mt-2">{item.message}</p>}
        </button>
        {item.url && ['link-only', 'failed'].includes(item.status) &&
          <BigButton disabled={current === item.id} onClick={() => submit(item.url!)}>Retry import</BigButton>}
        <BigButton variant="ghost" disabled={current === item.id} onClick={() => setRemove(item)}>Delete</BigButton>
      </article>)}
    </div>
    <Dialog open={adding} title="Import recipe URL" onClose={() => setAdding(false)}>
      <OskInput autoFocus value={url} onChange={setUrl} placeholder="https://…" />
      <p role="alert" className="my-3 text-ember-deep">{error}</p>
      <BigButton disabled={!url.trim()} onClick={submit}>Import</BigButton>
    </Dialog>
    <Dialog open={!!remove} title="Delete recipe?" onClose={() => setRemove(undefined)}>
      <p dir="auto" className="mb-4 break-words">{remove?.title}</p>
      <div className="flex gap-3">
        <BigButton variant="ghost" onClick={() => setRemove(undefined)}>Cancel</BigButton>
        <BigButton variant="danger" onClick={() => {
          if (remove) void ipcInvoke('recipes:delete', { id: remove.id }).catch(() => toast('Unable to delete recipe'))
          setRemove(undefined)
        }}>Confirm delete</BigButton>
      </div>
    </Dialog>
  </section>
}

const importing = 'Importing recipe…'
const received = 'New recipe in Inbox'
const requested = 'Recipe requested from phone'
function clearNotices() {
  const { toasts, dismiss } = useToasts.getState()
  for (const item of toasts) {
    if ([importing, received, requested].includes(item.message)) dismiss(item.id)
  }
}

export function Recipes() {
  const view = useUi(s => s.view)
  const { data: settings } = useSettings()
  const client = useQueryClient()
  const toast = useToasts(s => s.push)
  const [current, setCurrent] = useState<Recipe>()
  const [minimized, minimize] = useState(false)
  const active = useRef('')
  const [pending, setPending] = useState<RecipeNotice>()
  const lastInput = useRef(0)

  async function open(id: string) {
    if (active.current) {
      if (active.current === id) minimize(false)
      else toast('Close the current recipe before opening another.')
      return
    }
    active.current = id
    try {
      const recipe = await ipcInvoke('recipes:get', { id })
      clearNotices()
      setCurrent(recipe)
      minimize(false)
      await ipcInvoke('recipes:read', { id }).catch(() => toast('Could not save reading status'))
    } catch {
      active.current = ''
      toast('Unable to open recipe')
    }
  }

  useEffect(() => {
    const activity = () => { lastInput.current = Date.now() }
    const events = ['pointerdown', 'keydown', 'wheel']
    events.forEach(e => document.addEventListener(e, activity, true))
    const off = window.osl.on('push:recipe', payload => {
      const event = payload as RecipeNotice
      void client.invalidateQueries({ queryKey: ['recipes'] })
      if (event.action !== 'changed') clearNotices()
      if (event.action === 'queued') toast(importing)
      if (event.action === 'open' || event.action === 'ready') {
        toast(event.action === 'open' ? requested : received)
        if (!active.current && (event.action === 'open' || settings?.recipeAutoOpen)) {
          setPending(previous => previous ?? event)
        }
      }
    })
    return () => { off(); events.forEach(e => document.removeEventListener(e, activity, true)) }
  }, [client, settings?.recipeAutoOpen, toast])

  useEffect(() => {
    if (!pending) return
    const timer = setInterval(() => {
      if (active.current || (pending.action === 'ready' && !settings?.recipeAutoOpen)) { setPending(undefined); return }
      if (Date.now() - lastInput.current < 1800 || document.querySelector('.osl-dialog,.osl-sheet,.osl-osk-tray,[data-home-grid][data-editing]') ||
          document.activeElement?.matches('input,textarea,[contenteditable=true]')) return
      setPending(undefined)
      void open(pending.id)
    }, 300)
    return () => clearInterval(timer)
  }, [pending, settings?.recipeAutoOpen])

  return <>
    {view === 'recipes' && <Library open={open} current={current?.id} />}
    {current && <Cooking recipe={current} minimized={minimized} minimize={minimize}
      close={() => { active.current = ''; setCurrent(undefined); minimize(false) }} />}
  </>
}
