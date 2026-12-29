import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { uuidv7 } from '@shared/uuid'
import { rpc, RpcError } from '../api/client'

export function takeSharedUrl() {
  if (location.pathname !== '/recipes/import' || !location.hash.startsWith('#url=')) return null
  const fragment = location.hash.slice(5)
  history.replaceState(null, '', location.pathname)
  try { return decodeURIComponent(fragment) } catch { return '' }
}

export function RecipesPage({ shared, clear }: { shared: string | null; clear: () => void }) {
  const [url, setUrl] = useState(shared ?? '')
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [inbox, setInbox] = useState(false)
  const [selected, select] = useState('')
  const [requestId, renew] = useState(uuidv7)
  useEffect(() => {
    if (shared !== null) { setUrl(shared); renew(uuidv7()); select(''); setMessage('') }
  }, [shared])
  const list = useQuery({
    queryKey: ['recipes'], queryFn: () => rpc('recipes:list', undefined), retry: false,
    refetchInterval: q => q.state.data?.some(r => ['queued', 'importing'].includes(r.status)) ? 2500 : 30000
  })
  const detail = useQuery({
    queryKey: ['recipe', selected], queryFn: () => rpc('recipes:get', { id: selected }), enabled: !!selected
  })
  const recipe = detail.data
  const card = recipe?.content
  const problem = (e: unknown) => setMessage(e instanceof RpcError ? e.message : 'Check your connection or sign in again.')
  async function send(retry?: string) {
    setSending(true)
    try {
      const item = await rpc('recipes:import', { url: retry ?? url.trim(), requestId: retry ? uuidv7() : requestId })
      setMessage('FamilyHub received this recipe · ' + item.status)
      select('')
      setUrl('')
      clear()
      renew(uuidv7())
      setInbox(false)
      await list.refetch()
    } catch (e) { problem(e) } finally { setSending(false) }
  }
  let destination: URL | undefined
  try { destination = new URL(url) } catch { /* partial input */ }
  const valid = destination && ['http:', 'https:'].includes(destination.protocol) && !destination.username && !destination.password
  const button = 'min-h-12 rounded-2xl bg-ember px-4 font-bold text-white disabled:opacity-50'
  return <section className="space-y-4">
    <div className="space-y-3 rounded-3xl bg-card p-4">
      <label className="block font-bold">Recipe URL
        <input type="url" inputMode="url" maxLength={4096} value={url} disabled={sending} placeholder="https://…"
          className="mt-2 block w-full rounded-xl border border-line bg-transparent p-3"
          onChange={e => { setUrl(e.target.value); renew(uuidv7()); setMessage('') }} />
      </label>
      {url && <p className="break-all">{valid ? destination?.hostname : 'Enter an HTTP or HTTPS recipe link.'}</p>}
      <button className={button + ' w-full'} disabled={!valid || sending} onClick={() => send()}>
        {sending ? 'Sending…' : 'Send to FamilyHub'}
      </button>
      <small>{matchMedia('(display-mode: standalone)').matches ? 'Home Screen app' : 'Browser'} · {list.isSuccess ? 'Paired' : 'Checking connection'}</small>
      {list.isError && <p>Unable to refresh. Check your connection or reopen the companion to sign in.</p>}
      <details><summary>iPhone Shortcut setup</summary>
        <p>Receive URLs and Text from Share Sheet → Get URLs → choose one → URL Encode → append to the text below → Open URLs. Confirm Send here. Pair this browser once if prompted.</p>
        <code className="select-all break-all">{location.origin}/recipes/import#url=</code>
      </details>
    </div>
    <p role="status" className="font-bold">{message}</p>
    {recipe && <article className="space-y-3 rounded-2xl bg-card p-4">
      <button onClick={() => select('')}>← Library</button>
      <h2 dir="auto" className="text-xl font-bold">{recipe.title}</h2>
      {recipe.url && <a className="block break-all underline" href={recipe.url} target="_blank" rel="noreferrer noopener">Original recipe</a>}
      {recipe.message}
      {recipe.url && ['link-only', 'failed'].includes(recipe.status) &&
        <button className={button} disabled={sending} onClick={() => send(recipe.url!)}>Retry import</button>}
      {card?.image && <img alt="" className="max-h-52 rounded-xl" src={card.image} />}
      <button className={button} onClick={() => rpc('recipes:open', { id: selected })
        .then(() => setMessage('Kitchen request sent')).catch(problem)}>Open in kitchen</button>
      {card && <>
        <p>{[card.author, card.yield && 'Yield ' + card.yield, card.prep && 'Prep ' + card.prep, card.cook && 'Cook ' + card.cook, card.total && 'Total ' + card.total].filter(Boolean).join(' · ')}</p>
        {[card.ingredients, card.instructions].map((groups, i) => <section key={i}>
          <h3 className="font-bold">{i ? 'Instructions' : 'Ingredients'}</h3>
          {groups.map((g, j) => <div key={j}><strong dir="auto">{g.heading}</strong>
            {g.lines.map((line, k) => <p key={k} dir="auto" className="my-2 whitespace-pre-line">{line}</p>)}</div>)}
        </section>)}
        {card.notes?.map((note, i) => <p key={i} dir="auto">{note}</p>)}
      </>}
    </article>}
    <div className="flex gap-4 font-bold">
      <button aria-pressed={inbox} onClick={() => setInbox(true)}>Inbox ({list.data?.filter(r => r.unread).length ?? 0})</button>
      <button aria-pressed={!inbox} onClick={() => setInbox(false)}>All Recipes</button>
    </div>
    {list.data?.filter(r => !inbox || r.unread).map(r =>
      <button key={r.id} className="block w-full rounded-2xl bg-card p-4 text-left" disabled={['queued', 'importing'].includes(r.status)}
        onClick={() => {
          select(r.id)
          document.querySelector('main')?.scrollTo(0, 0)
          void rpc('recipes:read', { id: r.id }).then(() => list.refetch()).catch(problem)
        }}>
        <strong dir="auto">{r.title}</strong><p>{r.status} · {r.message}</p>
      </button>)}
  </section>
}
