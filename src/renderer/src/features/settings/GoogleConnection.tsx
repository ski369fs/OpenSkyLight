import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { ipcInvoke } from '../../api/client'
import { useGoogleMutations } from '../../api/hooks'
import { OskInput } from '../../components/Osk'
import { BigButton } from '../../components/ui'

export function GoogleConnection({ web, configured, current }: { web: boolean; configured: boolean; current?: string }) {
  const { confirm } = useGoogleMutations()
  const [credentials, edit] = useState(false)
  const [clientId, setClientId] = useState('')
  const [clientSecret, setClientSecret] = useState('')
  const [starting, setStarting] = useState(false)
  const [pending, setPending] = useState<{ id: string; link: string | null }>()
  const [qr, setQr] = useState('')
  const [review, setReview] = useState<{ email: string; replacing: boolean }>()
  const [error, setError] = useState('')
  const entering = !configured || credentials

  useEffect(() => {
    if (!pending) return
    let ended = false
    let timer: ReturnType<typeof setTimeout>
    if (pending.link) void QRCode.toDataURL(pending.link, { width: 260 }).then(url => {
      if (!ended) setQr(url)
    }).catch(() => {})
    async function poll(id: string) {
      try {
        const result = await ipcInvoke('google:review', { id })
        if (!ended) {
          if (result) setReview(result)
          else timer = setTimeout(() => void poll(id), 2000)
        }
      } catch (err) {
        if (!ended) { setError((err as Error).message); setPending(undefined) }
      }
    }
    void poll(pending.id)
    return () => {
      ended = true
      clearTimeout(timer)
      void ipcInvoke('google:cancel', undefined).catch(() => {})
    }
  }, [pending])

  async function begin() {
    setStarting(true)
    setError('')
    setQr('')
    setReview(undefined)
    try {
      const result = await ipcInvoke('google:connect', entering ? { clientId, clientSecret } : undefined)
      setPending(result)
      setClientSecret('')
    } catch (err) {
      setError((err as Error).message)
    } finally { setStarting(false) }
  }

  return <div className="flex flex-col gap-3 rounded-2xl bg-paper-deep/50 p-4">
    <p>Use one owner account. Paired phones share its access to selected calendars, regardless of their personal Google permissions.</p>
    {error && <p role="alert" className="text-ember-deep">{error}</p>}
    {pending ? <>
      {review ? <>
        <p className="font-bold">Approve {review.email} as the primary Google account?</p>
        {review.replacing && <p>Replacing {current} pauses its calendars and pending changes. Its local token will be removed.</p>}
        <BigButton disabled={confirm.isPending} onClick={() => confirm.mutate({
          id: pending.id, email: review.email, replace: review.replacing
        }, {
          onSuccess: () => { setPending(undefined); edit(false); setClientId('') },
          onError: () => setPending(undefined)
        })}>
          {review.replacing ? 'Replace primary account' : 'Approve Google connection'}
        </BigButton>
      </> : <>
        <p>Complete sign-in within five minutes, then return here to approve the account.</p>
        {pending.link ? <>
          {qr && <img className="mx-auto rounded-xl" src={qr} alt="Scan to start owner sign-in" />}
          <p className="select-text break-all" dir="ltr">{pending.link}</p>
        </> : <p>Continue in the browser on this computer.</p>}
      </>}
      <BigButton variant="ghost" onClick={() => setPending(undefined)}>Cancel sign-in</BigButton>
    </> : <>
      {entering && <>
        <p>Create a Google Cloud {web ? 'Web application' : 'Desktop app'} client with the Calendar API enabled.</p>
        <OskInput value={clientId} onChange={setClientId} placeholder="OAuth client ID" />
        <input type="password" autoComplete="off" aria-label="OAuth client secret" placeholder="OAuth client secret"
          className="min-h-14 rounded-2xl bg-card px-4 text-xl" value={clientSecret} onChange={e => setClientSecret(e.target.value)} />
      </>}
      <BigButton onClick={begin} disabled={starting || (entering && (clientId.trim().length < 10 || clientSecret.trim().length < 5))}>
        {current ? 'Reconnect or replace Google account' : 'Connect Google account'}
      </BigButton>
      {configured && <BigButton variant="ghost" onClick={() => { edit(!credentials); setClientSecret('') }}>
        {credentials ? 'Use saved client' : 'Change OAuth client'}
      </BigButton>}
    </>}
  </div>
}
