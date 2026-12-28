import { useState } from 'react'
import { PrimaryButton } from '../components/ui'
import { invitationFromLink, pairDevice } from '../api/client'

export function PairScreen({ initialError, onPaired }: { initialError: string; onPaired: () => void }) {
  const [linkMode, setLinkMode] = useState(false)
  const [value, setValue] = useState('')
  const [error, setError] = useState(initialError)
  const [busy, setBusy] = useState(false)

  async function submit() {
    if (busy) return
    const proof = linkMode ? invitationFromLink(value) : value.trim()
    if (!proof || (!linkMode && !/^\d{6}$/.test(proof))) {
      setError(linkMode ? 'Paste the full pairing link from the display.' : 'Enter all six digits of the code.')
      return
    }
    setBusy(true)
    setError('')
    const message = await pairDevice(proof)
    if (!message) return onPaired()
    setError(message)
    setBusy(false)
  }

  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-5 px-6 py-10 text-center">
      <img src="/icon-192.png" alt="" className="h-16 w-16 rounded-3xl shadow-card" />
      <h1 className="font-display text-3xl font-semibold">Pair this device</h1>
      <p className="max-w-xs font-semibold text-ink-soft">
        On the family display, open Settings → General → Companion app and tap <strong>Pair a phone</strong>.
        Use a new code here even if you already paired in Safari.
      </p>
      <form className="flex w-full max-w-xs flex-col gap-4 rounded-card bg-card p-5 shadow-card"
        onSubmit={event => { event.preventDefault(); void submit() }}>
        <label className="font-extrabold" htmlFor="invitation">{linkMode ? 'Full pairing link' : 'Six-digit code'}</label>
        <input id="invitation" type="text" inputMode={linkMode ? 'url' : 'numeric'} disabled={busy}
          autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
          placeholder={linkMode ? 'Paste pairing URL' : '000000'} value={value}
          onChange={e => { setValue(e.target.value); setError('') }}
          className={'w-full rounded-xl border border-line bg-paper p-3 ' +
            (linkMode ? 'text-base' : 'text-center text-3xl font-bold tracking-widest tabular-nums')} />
        {error && <p role="alert" className="text-sm font-bold text-ember">{error}</p>}
        <PrimaryButton type="submit" disabled={busy}>{busy ? 'Pairing…' : 'Pair this device'}</PrimaryButton>
        <button type="button" disabled={busy} className="pressable min-h-11 font-bold text-ink-soft"
          onClick={() => { setLinkMode(!linkMode); setValue(''); setError('') }}>
          {linkMode ? 'Use a six-digit code' : 'Paste a pairing link instead'}
        </button>
      </form>
      <p className="max-w-xs text-sm font-semibold text-ink-faint">Each code or QR link works once for five minutes.</p>
    </main>
  )
}
