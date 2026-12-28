// E2E: companion LAN API — enable the server, pair, exercise auth + the RPC
// allowlist over real HTTP, and prove a phone-side mutation shows up in the
// kiosk UI via the change broadcast. Static shell served from out/companion.
import { _electron as electron } from 'playwright-core'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import QRCode from 'qrcode'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const userData = mkdtempSync(join(tmpdir(), 'osl-companion-'))
const PORT = 8423 // uncommon port so a dev kiosk on 8420 doesn't collide
const publicOrigin = 'https://phone.example'

const app = await electron.launch({
  executablePath: electronPath,
  args: ['out/main/index.js', '--windowed'],
  env: { ...process.env, OSL_USER_DATA: userData, COMPANION_PUBLIC_URL: publicOrigin + '///' }
})

try {
  const page = await app.firstWindow()
  await page.waitForSelector('[data-tile-type="todayEvents"]', { timeout: 15000 })

  // enable the companion server and pair (no PIN on fresh data — gates open)
  const { proof, status } = await page.evaluate(async (port) => {
    const set = await window.osl.invoke('settings:set', { patch: { companion: { enabled: true, port } } })
    if (!set.ok) throw new Error(`settings:set failed: ${set.error?.message}`)
    await new Promise((r) => setTimeout(r, 500)) // listen() is async
    const issued = await window.osl.invoke('companion:issueToken', undefined)
    if (!issued.ok) throw new Error(`issueToken failed: ${issued.error?.message}`)
    const status = await window.osl.invoke('companion:getStatus', undefined)
    return { proof: issued.data.url.split('#t=')[1], status: status.data }
  }, PORT)
  if (!status.running) throw new Error(`server not running: ${JSON.stringify(status)}`)
  if (status.pairedCount !== 0) throw new Error('Pending invitation counted as a paired device')
  if (status.urls.length !== 1 || status.urls[0] !== publicOrigin + '/') throw new Error('Wrong advertised URL')

  const base = `http://127.0.0.1:${PORT}`
  const exchange = value => fetch(base + '/api/pair', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value)
  })
  const exchanged = await exchange(proof)
  if (!exchanged.ok) throw new Error('QR exchange failed')
  const { token } = await exchanged.json()
  const rpc = (channel, payload, bearer = token) =>
    fetch(`${base}/api/rpc/${channel}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
      body: payload === undefined ? '' : JSON.stringify(payload)
    })

  // health is open; everything else needs the token
  const health = await fetch(`${base}/api/health`)
  if (health.status !== 200) throw new Error(`health: ${health.status}`)
  if ((await rpc('lists:getAll', undefined, 'wrong-token')).status !== 401) throw new Error('expected 401')

  // gated channels are invisible even when authenticated
  if ((await rpc('settings:set', { patch: {} })).status !== 404) throw new Error('settings:set must 404')
  if ((await rpc('auth:setPin', { pin: null })).status !== 404) throw new Error('auth:setPin must 404')

  // the static shell serves
  const shell = await fetch(`${base}/`)
  if (shell.status !== 200 || !(await shell.text()).includes('OpenSkyLight')) throw new Error('shell not served')

  // a "phone" mutation: create a list + item, set a meal, then verify the data
  const created = await (await rpc('lists:create', { name: 'Phone groceries', color: '#46A758', kind: 'grocery' })).json()
  if (!created.ok) throw new Error(`lists:create: ${JSON.stringify(created)}`)
  const item = await (await rpc('listItems:add', { listId: created.data.id, text: 'Oat milk' })).json()
  if (!item.ok) throw new Error(`listItems:add: ${JSON.stringify(item)}`)
  const today = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const meal = await (await rpc('meals:set', { date: today, slot: 'dinner', text: 'Phone tacos' })).json()
  if (!meal.ok) throw new Error(`meals:set: ${JSON.stringify(meal)}`)

  // zod still guards the HTTP path
  const invalid = await (await rpc('lists:create', { name: '', color: 'red', kind: 'grocery' })).json()
  if (invalid.ok || invalid.error.code !== 'INVALID') throw new Error(`expected INVALID, got ${JSON.stringify(invalid)}`)

  // the kiosk UI must reflect the phone's edit WITHOUT a reload (broadcast → invalidation)
  await page.getByRole('button', { name: 'Lists', exact: true }).click()
  await page.waitForSelector('text=Phone groceries', { timeout: 5000 })
  await page.waitForSelector('text=Oat milk', { timeout: 5000 })

  // Compare every QR module against the printed link without logging the token.
  await page.getByLabel('Settings').click()
  await page.getByRole('button', { name: 'General' }).click()
  await page.getByText('Serving at ' + publicOrigin + '/', { exact: true }).waitFor()
  await page.getByText('Let paired phones edit lists, meals, and chores using your companion URL.', { exact: true }).waitFor()
  await page.getByText("If phones can't connect, check your configured companion URL, DNS, and reverse proxy settings.", { exact: true }).waitFor()
  await page.getByRole('button', { name: 'Pair a phone' }).click()
  const qr = page.getByAltText('Pairing QR code')
  const link = await page.getByLabel('Pairing link').innerText()
  const code = await page.getByLabel('Pairing code').innerText()
  await page.getByText(/Valid for 5 minutes/).waitFor()
  if (!/^\d{6}$/.test(code) || !link.startsWith(publicOrigin + '/#t=') ||
      (await rpc('lists:getAll', undefined, link.split('#t=')[1])).status !== 401)
    throw new Error('Invalid public pairing link')
  const { size, data } = QRCode.create(link).modules
  const matches = await qr.evaluate(async (image, { size, bits }) => {
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = image.naturalWidth
    const ctx = canvas.getContext('2d')
    ctx.drawImage(image, 0, 0)
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    const center = n => Math.floor((n + 1.5) * canvas.width / (size + 2)) // one-module margin
    return bits.every((bit, i) =>
      (pixels[4 * (center(Math.floor(i / size)) * canvas.width + center(i % size))] < 128) === !!bit)
  }, { size, bits: Array.from(data) })
  if (!matches) throw new Error('Pairing QR differs from the displayed URL')

  // Separate storage partitions model Safari and an installed app without sharing credentials.
  async function openPhone(partition, fragment = '') {
    const opened = app.waitForEvent('window', { timeout: 10000 })
    await app.evaluate(({ BrowserWindow }, { partition, url }) => {
      const win = new BrowserWindow({ width: 390, height: 760, webPreferences: { partition } })
      void win.loadURL(url)
    }, { partition, url: base + '/' + fragment })
    const phone = await opened
    phone.setDefaultTimeout(8000)
    return phone
  }
  const phone = await openPhone('installed')
  const input = phone.getByLabel('Six-digit code')
  await input.fill('000007')
  if (await input.inputValue() !== '000007') throw new Error('Leading zeros lost')
  await input.fill(code)
  await phone.getByRole('button', { name: 'Pair this device' }).click()
  await phone.getByText('Phone groceries').waitFor()
  await phone.reload()
  await phone.getByText('Phone groceries').waitFor()
  if ((await exchange(link.split('#t=')[1])).ok) throw new Error('QR reused after code')

  const invite = () => page.evaluate(async () => (await window.osl.invoke('companion:issueToken')).data)
  const next = await invite()
  const safari = await openPhone('browser', new URL(next.url).hash)
  await safari.getByText('Phone groceries').waitFor()
  if (new URL(safari.url()).hash || (await exchange(next.code)).ok) throw new Error('QR fragment or code survived')
  const paste = await openPhone('paste')
  await paste.getByText('Paste a pairing link instead').click()
  await paste.getByLabel('Full pairing link').fill((await invite()).url)
  await paste.getByRole('button', { name: 'Pair this device' }).click()
  await paste.getByText('Phone groceries').waitFor()
  console.log('PASS independent companion storage, numeric pairing, reload, QR, link and cross-method replay checks')

  // unpair-all kills the token
  await page.evaluate(() => window.osl.invoke('companion:unpairAll', undefined))
  if ((await rpc('lists:getAll', undefined)).status !== 401) throw new Error('expected 401 after unpairAll')

  // disabling the setting stops the server
  await page.evaluate(async (port) => {
    await window.osl.invoke('settings:set', { patch: { companion: { enabled: false, port } } })
  }, PORT)
  await new Promise((r) => setTimeout(r, 500))
  const downStatus = await page.evaluate(async () => (await window.osl.invoke('companion:getStatus', undefined)).data)
  if (downStatus.running) throw new Error('server still running after disable')

  console.log('COMPANION E2E PASS: pair, auth, allowlist, phone edit visible on kiosk, unpair, disable')
} finally {
  await app.close()
  rmSync(userData, { recursive: true, force: true })
}
