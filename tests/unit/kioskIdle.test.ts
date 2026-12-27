import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const electronMock = vi.hoisted(() => ({
  app: { isPackaged: false },
  dialog: {},
  net: {},
  powerMonitor: { getSystemIdleTime: vi.fn(() => 0) },
  powerSaveBlocker: { start: vi.fn(() => 1), stop: vi.fn(), isStarted: vi.fn(() => true) },
  protocol: { handle: vi.fn() }
}))
vi.mock('electron', () => electronMock)

import { createKiosk } from '../../src/main/kiosk/kiosk'
import { createActivityThrottle } from '../../src/shared/activityThrottle'

const realPlatform = process.platform
function setPlatform(p: string): void {
  Object.defineProperty(process, 'platform', { value: p, configurable: true })
}
const settings = {
  getAll: () => ({ screensaver: { folder: '/photos', idleMinutes: 1 }, sleep: { enabled: false } })
} as never

function makeKiosk() {
  const broadcast = vi.fn()
  const kiosk = createKiosk({ settings, broadcast })
  const states = () => broadcast.mock.calls.filter((c) => c[0] === 'push:kioskIdle').map((c) => c[1].state)
  return { kiosk, states }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
  setPlatform(realPlatform)
})

describe('kiosk image protocols', () => {
  function handler(scheme: string) {
    const { kiosk } = makeKiosk()
    kiosk.start()
    const entry = electronMock.protocol.handle.mock.calls.find(([name]) => name === scheme)
    kiosk.stop()
    if (!entry) throw new Error(`Missing handler for ${scheme}`)
    return entry[1] as (request: { url: string }) => Response | Promise<Response>
  }

  it('rejects nested photo paths, non-images and invalid encoding', async () => {
    const photo = handler('osl-photo')
    for (const path of ['sub%2Ffile.png', 'sub%5Cfile.jpg', 'notes.txt']) {
      expect((await photo({ url: `osl-photo://photos/${path}` })).status).toBe(403)
    }
    expect((await photo({ url: 'osl-photo://photos/%ZZ.jpg' })).status).toBe(400)
  })

  it('rejects BirdNET image requests outside the fixed endpoint format', async () => {
    const bird = handler('osl-bird')
    for (const base of ['file:///photos', 'https://example.org/path', 'https://example.org?query']) {
      const url = `osl-bird://image?base=${encodeURIComponent(base)}&sci=bird`
      expect((await bird({ url })).status).toBe(400)
    }
  })
})

describe('kiosk idle detection', () => {
  it('gives the observance priority and restores the normal sleep and idle policy', () => {
    setPlatform('win32')
    vi.setSystemTime(new Date(2026, 11, 25, 22))
    electronMock.powerMonitor.getSystemIdleTime.mockReturnValue(600)
    const preferences = { screensaver: { folder: '/photos', idleMinutes: 1 },
      sleep: { enabled: true, start: '21:00', end: '06:00' } }
    const original = structuredClone(preferences)
    const kiosk = createKiosk({ settings: { getAll: () => preferences } as never, broadcast: vi.fn() })
    kiosk.start()
    vi.advanceTimersByTime(5000)
    expect(kiosk.status()).toEqual({ sleeping: true, screensaverOn: true })
    kiosk.observe(true, true)
    vi.advanceTimersByTime(60000)
    expect(kiosk.status()).toEqual({ sleeping: false, screensaverOn: false })
    kiosk.observe(true, false)
    expect(kiosk.status()).toEqual({ sleeping: true, screensaverOn: false })
    kiosk.observe(false, true)
    vi.advanceTimersByTime(5000)
    expect(kiosk.status()).toEqual({ sleeping: true, screensaverOn: true })
    expect(preferences).toEqual(original)
    kiosk.stop()
    electronMock.powerMonitor.getSystemIdleTime.mockReturnValue(0)
  })

  it('on Linux uses renderer-reported activity, not powerMonitor', () => {
    setPlatform('linux')
    const { kiosk, states } = makeKiosk()
    kiosk.start()
    vi.advanceTimersByTime(55_000)
    kiosk.reportActivity()
    vi.advanceTimersByTime(30_000)
    expect(states()).toEqual([])
    vi.advanceTimersByTime(35_000)
    expect(states()).toEqual(['screensaver'])
    kiosk.reportActivity()
    vi.advanceTimersByTime(5_000)
    expect(states()).toEqual(['screensaver', 'active'])
    expect(electronMock.powerMonitor.getSystemIdleTime).not.toHaveBeenCalled()
    kiosk.stop()
  })
  it('on Windows keeps using powerMonitor.getSystemIdleTime', () => {
    setPlatform('win32')
    electronMock.powerMonitor.getSystemIdleTime.mockReturnValue(120)
    const { kiosk, states } = makeKiosk()
    kiosk.start()
    vi.advanceTimersByTime(5_000)
    expect(states()).toEqual(['screensaver'])
    expect(electronMock.powerMonitor.getSystemIdleTime).toHaveBeenCalled()
    kiosk.stop()
  })
})

describe('createActivityThrottle', () => {
  it('sends the first event at once, then at most once per interval', () => {
    let t = 0
    const send = vi.fn()
    const report = createActivityThrottle(send, 3_000, () => t)
    report()
    report()
    t = 2_999
    report()
    expect(send).toHaveBeenCalledTimes(1)
    t = 3_000
    report()
    expect(send).toHaveBeenCalledTimes(2)
  })
})
