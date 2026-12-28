import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { invitationFromLink, pairDevice } from './api/client'
import App from './App'
import './styles.css'

// Scrub before any request. Redeem outside React so StrictMode cannot consume the link twice.
const invitation = invitationFromLink(window.location.hash)
if (window.location.hash.startsWith('#t=')) history.replaceState(null, '', window.location.pathname)

// the companion follows the phone's own theme (the kiosk follows the sun)
const darkQuery = window.matchMedia('(prefers-color-scheme: dark)')
const applyTheme = (): void => {
  document.documentElement.classList.toggle('dark', darkQuery.matches)
}
applyTheme()
darkQuery.addEventListener('change', applyTheme)

const queryClient = new QueryClient()

const root = createRoot(document.getElementById('root')!)
async function start() {
  if (invitation) root.render(<p className="p-8 text-center">Pairing this device…</p>)
  const pairingError = invitation ? await pairDevice(invitation) : ''
  root.render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <App pairingError={pairingError} />
      </QueryClientProvider>
    </StrictMode>
  )
}
void start()
