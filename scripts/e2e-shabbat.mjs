import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { strict as assert } from 'node:assert'
import { launchApp, newUserData, cleanupUserData } from './e2e-lib.mjs'

const userData = newUserData('osl-shabbat-')
const calendar = JSON.parse(readFileSync('tests/fixtures/shabbat/hebcal-2026.json', 'utf8'))
const html = readFileSync('tests/fixtures/shabbat/vayechi.html', 'utf8')

async function check(restart) {
  const { app, page } = await launchApp({ userData })
  try {
    page.setDefaultTimeout(7000)
    await app.evaluate((_, { calendar, html, restart }) => {
      Date.now = () => Date.parse('2026-12-25T10:00:00+02:00')
      globalThis.fetch = async (url, init) => {
        if (restart || init?.redirect !== 'error') throw new Error('Unexpected network call')
        if (String(url).startsWith('https://www.hebcal.com/hebcal?')) return Response.json(calendar)
        if (url === 'https://ksym.org.il/en/zmanim') return new Response(html, { headers: { 'content-type': 'text/html' } })
        throw new Error('Unexpected destination')
      }
    }, { calendar, html, restart })
    const click = name => page.getByRole('button', { name, exact: true }).click()
    await page.getByLabel('Settings').click()
    await click('Shabbat & Yom Tov')
    const sheet = page.locator('.animate-sheet-up')
    const shot = async (name) => {
      await sheet.evaluate((el, name) => {
        if (name === 'preferences') el.querySelectorAll('details')[0].scrollIntoView()
        else el.scrollTop = name === 'import' ? el.scrollHeight : 0
      }, name)
      await sheet.screenshot({ path: 'shots/shabbat-' + name + '.png', animations: 'disabled' })
    }
    if (restart) {
      await page.getByText('Entry · manual').waitFor()
      await page.getByText('Exit · imported').waitFor()
      await page.getByText('Compare providers & edit times').click()
      await click('Reset end')
      await page.getByText('Exit · ksym').waitFor()
      await page.getByText('Entry · manual').waitFor()
      return
    }
    await page.getByText('Location, providers & timing').click()
    await page.getByRole('switch', { name: /Prefer KSYM/ }).click()
    await shot('preferences')
    await click('Save preferences')
    await page.getByText('Check next KSYM').waitFor()
    await click('Validate Hebcal')
    await page.getByLabel('Observance', { exact: true }).waitFor()
    await click('Check next KSYM')
    await page.getByText('Exit · ksym').waitFor()
    await shot('schedule')
    await page.getByText('Compare providers & edit times').click()
    await page.getByLabel('start', { exact: true }).fill('16:13')
    await click('Set start')
    await page.getByText('Entry · manual').waitFor()
    await shot('comparison')
    await page.getByText('Annual CSV import & export').click()
    const path = join(userData, 'schedule.csv')
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath })
    }, path)
    await click('Export CSV')
    await page.getByText('CSV saved').waitFor()
    const csv = readFileSync(path, 'utf8')
    assert.ok(csv.includes('2026-12-25,16:13,2026-12-26,17:16'))
    await page.locator('input[type=file]').setInputFiles({
      name: 'preview.csv', mimeType: 'text/csv',
      buffer: Buffer.from(csv.replace('16:13,2026-12-26,17:16', '16:11,2026-12-26,17:23'))
    })
    await page.getByText(/Changes · 1 · Protected overrides · 1/).waitFor()
    await shot('import')
    await click('Apply import')
    await page.getByText('Exit · imported').waitFor()
  } catch (e) {
    console.error(await page.locator('.animate-sheet-up').innerText({ timeout: 1000 }).catch(() => 'No settings sheet'))
    throw e
  } finally {
    await app.close()
  }
}

try {
  await check(false)
  await check(true)
  console.log('Shabbat settings, provider comparison, CSV, restart and independent reset passed')
} finally {
  cleanupUserData(userData)
}
