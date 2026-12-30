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
  assert.equal((await ipc('google:connect', credentials)).error.code, 'LOCKED')
  assert.ok((await ipc('auth:setPin', { pin: '7654' })).ok)
  await page.getByLabel('Settings').click()
  await page.getByRole('button', { name: 'Calendars', exact: true }).click()
  await page.getByPlaceholder('OAuth client ID').fill(credentials.clientId)
  await page.getByPlaceholder('OAuth client secret').fill(credentials.clientSecret)
  await page.getByRole('button', { name: 'Connect Google account' }).click()
  await page.getByAltText('Scan to start owner sign-in').waitFor()
  const link = new URL(await page.getByText(/^https:\/\/calendar\.example\/oauth\/google\/start#/).innerText())
  const start = () => new Promise((resolve, reject) => {
    const body = 'ticket=' + link.hash.slice(1)
    const req = request({ hostname: '127.0.0.1', port, path: link.pathname, method: 'POST',
      headers: { host: link.host, origin, 'content-type': 'application/x-www-form-urlencoded', 'content-length': body.length }
    }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end(body)
  })
  assert.equal(await start(), 303)
  assert.equal(await start(), 403)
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
