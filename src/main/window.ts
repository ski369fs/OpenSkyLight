import { app, BrowserWindow } from 'electron'
import { join } from 'path'
import { pathToFileURL } from 'node:url'
import { isDashboard, protectDashboard } from './rendererSecurity'

export function createMainWindow(restricted = () => false): BrowserWindow {
  const devUrl = !app.isPackaged && process.env['ELECTRON_RENDERER_URL']
  const isDev = !!devUrl
  const dashboard = devUrl ? new URL(devUrl) : pathToFileURL(join(__dirname, '../renderer/index.html'))
  if (devUrl && (dashboard.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(dashboard.hostname))) {
    throw new Error('Development renderer must use loopback HTTP')
  }
  // Dev runs windowed by default; production runs kiosk fullscreen.
  // Override with --kiosk (force kiosk in dev) or --windowed (force windowed in prod).
  const windowed = process.argv.includes('--windowed') || (isDev && !process.argv.includes('--kiosk'))

  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    show: false,
    fullscreen: !windowed,
    kiosk: !windowed,
    autoHideMenuBar: true,
    backgroundColor: restricted() ? '#10141c' : '#F7F3EC',
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  win.once('ready-to-show', () => win.show())
  // Navigation replaces the initial frame. Lock pinch zoom on each new document.
  const contents = win.webContents
  contents.on('before-input-event', event => {
    if (restricted()) event.preventDefault()
  })
  contents.on('dom-ready', async () => {
    // Recovery replaces transient documents such as about:blank immediately.
    if (!isDashboard(contents.getURL(), dashboard.href)) return
    try {
      await contents.setVisualZoomLevelLimits(1, 1)
    } catch (error) {
      if (!contents.isDestroyed()) console.error('[kiosk] Failed to lock pinch zoom', error)
    }
  })
  protectDashboard(contents, dashboard.href)
  void win.loadURL(dashboard.href)
  return win
}
