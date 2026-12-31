import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { request } from 'node:http'
import { launchApp, newUserData, cleanupUserData } from './e2e-lib.mjs'

// Use a disposable web client and key. Stop before following any Google redirect.
const userData = newUserData('osl-google-')
const key = join(userData, 'fixture-key')
writeFileSync(key, randomBytes(32), { mode: 0o600 })
const origin = 'https://calendar.example'
const port = 8426
const { app, page } = await launchApp({ userData, env: {
  OSL_GOOGLE_ORIGIN: origin, OSL_GOOGLE_KEY_FILE: key, COMPANION_PUBLIC_URL: origin
} })
try {
  page.setDefaultTimeout(7000)
  const ipc = (key, data) => page.evaluate(([key, data]) => window.osl.invoke(key, data), [key, data])
  const credentials = { clientId: 'synthetic-client', clientSecret: 'synthetic-secret' }
  assert.ok((await ipc('settings:set', { patch: { companion: { enabled: true, port } } })).ok)
  await page.waitForFunction(async () => (await window.osl.invoke('companion:getStatus')).data.running)
  assert.ok((await ipc('google:connect', credentials)).ok)
  assert.ok((await ipc('google:cancel')).ok)
  assert.ok((await ipc('auth:setPin', { pin: '7654' })).ok)
  await page.getByLabel('Settings').click()
  await page.getByRole('button', { name: 'Calendars', exact: true }).click()
  await page.getByText('Google sign-ins use the configured encryption key (AES-256-GCM).').waitFor()
  assert.equal(await page.getByText(/New Google sign-ins require secure storage/).count(), 0)
  await page.getByPlaceholder('OAuth client ID').fill(credentials.clientId)
  await page.getByPlaceholder('OAuth client secret').fill(credentials.clientSecret)
  await page.getByRole('button', { name: 'Connect Google account' }).click()
  await page.getByAltText('Scan to start owner sign-in').waitFor()
  const link = new URL(await page.getByText(/^https:\/\/calendar\.example\/oauth\/google\/start#/).innerText())
  // Intercept the HTTPS origin like a TLS terminator. Chromium must supply the
  // Origin, form encoding and body itself. Block external redirects at session level.
  const opened = app.waitForEvent('window', { timeout: 7000 })
  await app.evaluate(({ BrowserWindow }) => {
    const win = new BrowserWindow({ show: false, webPreferences: { partition: 'oauth-test', sandbox: true } })
    win.webContents.session.webRequest.onBeforeRequest({ urls: ['https://accounts.google.com/*'] },
      (_details, callback) => callback({ cancel: true }))
    void win.loadURL('about:blank')
  })
  const browser = await opened
  browser.setDefaultTimeout(7000)
  const start = origin + link.pathname
  let submission
  let redirect
  const forward = ({ method, headers, data }) =>
    new Promise((resolve, reject) => {
      const req = request({ hostname: '127.0.0.1', port, path: link.pathname, method,
        headers: { ...headers, host: link.host }
      }, res => {
        let body = ''
        res.on('data', chunk => { body += chunk })
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }))
      })
      req.on('error', reject)
      req.end(data)
    })
  await browser.route('**/*', async route => {
    const r = route.request()
    if (r.url() !== start) return route.abort()
    const input = { method: r.method(), headers: await r.allHeaders(), data: r.postDataBuffer() }
    if (input.method === 'POST') submission = input
    const response = await forward(input)
    if (response.status === 303) redirect = response
    const forwarded = Object.fromEntries(Object.entries(response.headers)
      .filter(([name]) => !['transfer-encoding', 'connection', 'keep-alive'].includes(name))
      .map(([name, value]) => [name, Array.isArray(value) ? value.join('\n') : value]))
    await route.fulfill({ ...response, headers: forwarded })
  })
  const landing = await browser.goto(link.href)
  assert.equal(landing.headers()['referrer-policy'], 'same-origin')
  assert.ok(browser.url() === start)
  await browser.getByRole('button', { name: 'Continue to Google' }).click()
  assert.equal(submission.headers.origin, origin)
  assert.equal(redirect?.status, 303)
  assert.equal(redirect.headers['referrer-policy'], 'no-referrer')
  assert.ok(new URL(redirect.headers.location).origin === 'https://accounts.google.com')
  const bound = await app.evaluate(async ({ session }) => {
    const cookies = await session.fromPartition('oauth-test').cookies.get({ name: '__Host-osl-google' })
    const c = cookies[0]
    return cookies.length === 1 && c.secure && c.httpOnly && c.hostOnly && c.sameSite === 'lax' &&
      c.domain === 'calendar.example' && c.path === '/'
  })
  assert.ok(bound, 'Chromium must store the secure host-only binding')
  const replay = await forward(submission)
  assert.equal(replay.status, 403)
  assert.equal(replay.headers['content-type'], 'text/plain; charset=utf-8')
  assert.equal(replay.headers['referrer-policy'], 'no-referrer')
  await browser.close()
  await page.getByRole('button', { name: 'Cancel sign-in' }).click()
  await page.getByAltText('Scan to start owner sign-in').waitFor({ state: 'hidden' })
  assert.equal((await ipc('google:getStatus')).data.configured, false)
  await ipc('auth:lock')
  assert.equal((await ipc('google:connect', credentials)).error.code, 'LOCKED')
  console.log('PASS Google owner gate, isolated web QR handoff, replay rejection and cancellation')
} finally {
  await app.close()
  cleanupUserData(userData)
}
