import { useEffect, useRef, useState } from 'react'
import QRCode from 'qrcode'
import type { Recipe } from '@shared/recipes'
import { BigButton, Dialog } from '../../components/ui'
import { ipcInvoke } from '../../api/client'
import { factors, scaleIngredient, scaleYield } from '@shared/recipeQuantities'

function Source({ url }: { url: string }) {
  const [qr, setQr] = useState('')
  useEffect(() => {
    void QRCode.toDataURL(url, { width: 380, margin: 3 }).then(setQr).catch(() => setQr(''))
  }, [url])
  return <div className="mx-auto max-w-lg text-center">
    {qr && <img src={qr} className="mx-auto mb-4 max-h-[42vh] rounded-xl" alt="Scan to open original recipe on phone" />}
    <p className="font-bold">Open on your phone · Check the domain before visiting</p>
    <p dir="ltr" className="mt-2 select-text break-all text-ink-soft">{url}</p>
  </div>
}

export function Cooking({ recipe, minimized, minimize, close }: {
  recipe: Recipe; minimized: boolean; minimize: (value: boolean) => void; close: () => void
}) {
  const [size, setSize] = useState(24)
  const [factor, setFactor] = useState<typeof factors[number]>(1)
  const [step, setStep] = useState(0)
  const [source, setSource] = useState(false)
  const steps = useRef<(HTMLButtonElement | null)[]>([])
  const card = recipe.content
  const count = card?.instructions.reduce((total, g) => total + g.lines.length, 0) ?? 0
  let index = 0
  function go(i: number) {
    setStep(i)
    steps.current[i]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
  useEffect(() => {
    if (minimized) return
    const lease = (active: boolean) => void ipcInvoke('recipes:cooking', { active }).catch(() => {})
    lease(true)
    const timer = setInterval(() => lease(true), 15000)
    return () => { clearInterval(timer); lease(false) }
  }, [minimized])

  return <>
    {minimized && <button className="fixed right-8 bottom-4 z-30 max-w-[45vw] truncate rounded-full bg-ember px-6 py-4 text-xl font-bold text-white shadow-float"
      onClick={() => minimize(false)}>Resume Recipe · {recipe.title}</button>}
    <div data-cooking="" className={minimized ? 'hidden' : 'fixed inset-0 z-40 flex flex-col gap-5 bg-paper p-6'}>
      <header className="flex shrink-0 items-center gap-5">
        {card?.image && <img className="size-24 rounded-3xl object-cover" alt="" src={card.image} />}
        <div className="min-w-0 flex-1">
          <div className="mb-1 text-sm font-extrabold tracking-widest text-ember-deep uppercase">
            {recipe.status} · {recipe.url ? new URL(recipe.url).hostname : 'Library'}
          </div>
          <h1 className="font-display max-h-28 overflow-auto text-4xl font-semibold break-words" dir="auto">{recipe.title}</h1>
          {card && <p className="mt-2 max-h-16 overflow-auto text-lg font-bold break-words text-ink-soft">
            {[card.author, card.prep && 'Prep ' + card.prep, card.cook && 'Cook ' + card.cook,
              card.total && 'Total ' + card.total, card.yield && 'Yield ' + scaleYield(card.yield, factor)].filter(Boolean).join('   ·   ')}
          </p>}
        </div>
        <BigButton variant="ghost" onClick={() => minimize(true)}>Minimize</BigButton>
        <BigButton variant="ghost" onClick={close}>Close</BigButton>
      </header>
      {card ? <>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-5 leading-snug break-words" style={{ fontSize: size }}>
          <section aria-label="Ingredients" className="overflow-auto rounded-3xl bg-card px-6 pb-5 shadow-card">
            <div className="sticky top-0 z-10 bg-card py-4">
              <h2 className="font-display mb-3 text-3xl font-semibold">Ingredients</h2>
              <div role="group" aria-label="Ingredient multiplier" className="grid grid-cols-5 gap-2">
                {factors.map(value => <button key={value} aria-pressed={value === factor}
                  onClick={() => setFactor(value)}
                  className={'min-h-14 rounded-2xl text-2xl font-bold ' +
                    (value === factor ? 'bg-ember text-white' : 'bg-paper-deep text-ink')}>
                  {value === 0.5 ? '½' : value}×
                </button>)}
              </div>
              {factor !== 1 && <p className="mt-3 text-base font-semibold text-ember-deep">
                Check unscaled amounts and adjust quantities in the instructions by hand.
              </p>}
            </div>
            {card.ingredients.map((group, i) => <div key={i}>
              {group.heading && <h3 className="my-3 font-bold text-ember-deep" dir="auto">{group.heading}</h3>}
              {group.lines.map((line, j) => <label key={j} className="flex min-h-16 cursor-pointer items-center gap-4 border-b border-line py-3">
                <input type="checkbox" className="peer size-7 shrink-0 accent-ember" />
                <span className="min-w-0 flex-1 whitespace-pre-line peer-checked:text-ink-faint peer-checked:line-through" dir="auto">{scaleIngredient(line, factor)}</span>
              </label>)}
            </div>)}
          </section>
          <section aria-label="Instructions" className="overflow-auto rounded-3xl bg-card px-6 pb-5 shadow-card">
            <div className="sticky top-0 z-10 flex items-center justify-between bg-card py-5">
              <h2 className="font-display text-3xl font-semibold">Instructions</h2>
              {!!count && <span className="text-lg font-bold text-ink-soft">Step {step + 1} of {count}</span>}
            </div>
            {card.instructions.map((group, i) => <div key={i}>
              {group.heading && <h3 className="my-3 font-bold text-ember-deep" dir="auto">{group.heading}</h3>}
              {group.lines.map(line => {
                const n = index++
                return <button key={n} ref={el => { steps.current[n] = el }} aria-current={step === n ? 'step' : undefined}
                  className={'mb-2 flex w-full scroll-mt-24 items-start gap-4 rounded-2xl border-2 p-4 text-start ' +
                    (step === n ? 'border-ember bg-ember-soft' : 'border-transparent')}
                  onClick={() => go(n)}>
                  <span className={'grid size-10 shrink-0 place-items-center rounded-full text-xl font-bold ' +
                    (step === n ? 'bg-ember text-white' : 'bg-paper-deep')}>{n + 1}</span>
                  <span dir="auto" className="min-w-0 flex-1 whitespace-pre-line">{line}</span>
                </button>
              })}
            </div>)}
            {!!card.notes?.length && <aside className="rounded-2xl bg-paper p-5"><b>Recipe notes</b>
              {card.notes.map((note, i) => <p key={i} dir="auto" className="whitespace-pre-line">{note}</p>)}</aside>}
          </section>
        </div>
        <footer className="flex items-center gap-3">
          {recipe.url && <BigButton variant="ghost" onClick={() => setSource(true)}>Original recipe</BigButton>}
          <BigButton variant="ghost" disabled={size <= 18} onClick={() => setSize(size - 3)}>A−</BigButton>
          <BigButton variant="ghost" disabled={size >= 39} onClick={() => setSize(size + 3)}>A+</BigButton>
          <div className="flex-1" />
          <BigButton variant="ghost" disabled={!step} onClick={() => go(step - 1)}>Previous</BigButton>
          <BigButton disabled={step + 1 >= count} onClick={() => go(step + 1)}>Next step</BigButton>
        </footer>
        <Dialog open={source} title="Original recipe" onClose={() => setSource(false)}>
          {recipe.url && <Source url={recipe.url} />}
          <BigButton className="mt-4 w-full" onClick={() => setSource(false)}>Done</BigButton>
        </Dialog>
      </> : <section className="flex-1 overflow-auto rounded-3xl bg-card p-8">
        <h2 className="font-display mb-5 text-center text-2xl">{recipe.message}</h2>
        {recipe.url && <Source url={recipe.url} />}
      </section>}
    </div>
  </>
}
