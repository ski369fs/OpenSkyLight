import { EventEmitter } from 'node:events'
import type { IpcMainInvokeEvent, WebContents } from 'electron'
import { expect, it, vi } from 'vitest'
import { isGoogleAuthorizationUrl, protectDashboard, trustedSender } from '../../src/main/rendererSecurity'

const dashboard = 'file:///app/out/renderer/index.html'

function windowFixture() {
  const mainFrame = { url: dashboard }
  const contents = Object.assign(new EventEmitter(), {
    mainFrame, isDestroyed: () => false, setWindowOpenHandler: vi.fn()
  })
  const trusted = (senderFrame: unknown) =>
    trustedSender({ sender: contents, senderFrame } as unknown as IpcMainInvokeEvent)
  const register = () => protectDashboard(contents as unknown as WebContents, dashboard)
  return { contents, mainFrame, trusted, register }
}

it('only accepts IPC from the registered main frame at the dashboard document', () => {
  const { mainFrame, trusted, register } = windowFixture()
  expect(trusted(mainFrame)).toBe(false)
  register()
  expect(trusted(mainFrame)).toBe(true)
  expect(trusted({ ...mainFrame })).toBe(false)
  expect(trusted(null)).toBe(false)
  mainFrame.url = dashboard + '#settings'
  expect(trusted(mainFrame)).toBe(true)
  mainFrame.url = 'file:///app/other.html'
  expect(trusted(mainFrame)).toBe(false)
})

it('blocks subframes, remote navigation, redirects and popups while allowing reload', () => {
  const { contents, register } = windowFixture()
  register()
  const preventDefault = vi.fn()
  const event = { preventDefault, isMainFrame: true, url: dashboard }
  contents.emit('will-frame-navigate', event)
  expect(preventDefault).not.toHaveBeenCalled()
  contents.emit('will-frame-navigate', { ...event, isMainFrame: false })
  contents.emit('will-frame-navigate', { ...event, url: 'https://example.org/' })
  contents.emit('will-redirect', event)
  expect(preventDefault).toHaveBeenCalledTimes(3)
  expect(contents.setWindowOpenHandler.mock.calls[0][0]({ url: 'file:///other' })).toEqual({ action: 'deny' })
})

it('only permits the Google OAuth authorization endpoint for the system browser', () => {
  const google = 'https://accounts.google.com/o/oauth2/v2/auth'
  expect(isGoogleAuthorizationUrl(google + '?client_id=test')).toBe(true)
  for (const url of ['invalid', 'mailto:test@example.org', google + '/other', google.replace('https:', 'http:'),
    google.replace('.com', '.com.example.org'), google.replace('//', '//user@')]) {
    expect(isGoogleAuthorizationUrl(url)).toBe(false)
  }
})
