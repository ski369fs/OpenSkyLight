import type { IpcMainInvokeEvent, WebContents } from 'electron'

const documents = new WeakMap<WebContents, string>()

export function isDashboard(url: string, expected: string): boolean {
  return url.split('#', 1)[0] === expected.split('#', 1)[0]
}

export function protectDashboard(contents: WebContents, expected: string): void {
  documents.set(contents, expected)
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame || !isDashboard(event.url, expected)) event.preventDefault()
  })
  contents.on('will-redirect', (event) => event.preventDefault())
  // Chromium can commit about:blank without either cancellable event.
  contents.on('did-navigate', (_event, url) => {
    if (!isDashboard(url, expected)) {
      void contents.loadURL(expected).catch(() => {
        if (!contents.isDestroyed()) console.error('[kiosk] Dashboard recovery failed')
      })
    }
  })
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
}

export function trustedSender({ sender, senderFrame }: IpcMainInvokeEvent): boolean {
  const expected = documents.get(sender)
  if (!expected || sender.isDestroyed() || !senderFrame || senderFrame !== sender.mainFrame) return false
  return isDashboard(senderFrame.url, expected)
}

export function isGoogleAuthorizationUrl(raw: string): boolean {
  const url = URL.parse(raw)
  return url?.origin === 'https://accounts.google.com' && url.protocol === 'https:' &&
    !url.username && !url.password && url.pathname === '/o/oauth2/v2/auth'
}
