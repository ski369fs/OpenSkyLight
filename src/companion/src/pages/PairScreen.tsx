import { useState } from 'react'
import { GhostButton } from '../components/ui'
import { setToken } from '../api/client'

export function PairScreen({ onRetry }: { onRetry: () => void }) {
const [pairingUrl, setPairingUrl] = useState('')
const [error, setError] = useState('')

function pairPhone() {
const match = pairingUrl.trim().match(/[#&]t=([A-Za-z0-9_-]+)/)

if (!match) {
setError('Invalid pairing URL. Please paste the full pairing link.')
return
}

setToken(match[1])
setError('')
onRetry()
}

return (
<div className="flex h-full flex-col items-center justify-center gap-5 px-8 text-center">
<img src="/icon-192.png" alt="" className="h-20 w-20 rounded-3xl shadow-card" />
<h1 className="font-display text-3xl font-semibold">OpenSkyLight</h1>
<p className="max-w-xs text-base font-semibold text-ink-soft">
This phone isn't paired with the family display.
</p>
<ol className="max-w-xs list-decimal space-y-1.5 pl-5 text-left text-base font-semibold text-ink-soft">
<li>On the display, open Settings → General</li>
<li>
Under <span className="font-extrabold">Companion app</span>, tap{' '}
<span className="font-extrabold">Pair a phone</span>
</li>
<li>Scan the QR code with this phone's camera</li>
</ol>
<GhostButton onClick={onRetry}>I've scanned it — retry</GhostButton>

<div className="w-full max-w-xs border-t border-gray-300 pt-5">
<p className="mb-3 font-semibold">Or paste your pairing link</p>
<input
type="text"
value={pairingUrl}
onChange={(e) => setPairingUrl(e.target.value)}
placeholder="Paste pairing URL"
autoCapitalize="none"
autoCorrect="off"
spellCheck={false}
className="w-full rounded-xl border border-gray-300 bg-white p-3 text-base"
/>
{error && <p className="mt-2 text-sm text-red-600">{error}</p>}
<div className="mt-3">
<GhostButton onClick={pairPhone}>Pair this device</GhostButton>
</div>
</div>
</div>
)
}
