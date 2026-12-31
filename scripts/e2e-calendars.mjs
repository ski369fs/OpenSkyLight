import assert from 'node:assert/strict'
import Database from 'better-sqlite3'
import { join } from 'node:path'
import { launchApp, cleanupUserData, newUserData } from './e2e-lib.mjs'

const userData = newUserData('calendar-management-')
let running
try {
  const initial = await launchApp({ userData })
  await initial.app.close()
  const db = new Database(join(userData, 'openskylight.db'))
  assert.equal(db.pragma('user_version', { simple: true }), 7)
  db.exec(`
    INSERT INTO google_accounts(id,email,is_primary) VALUES('owner','household@example.invalid',1);
    INSERT INTO calendars(id,provider,name,google_account_id,google_calendar_id,google_bg,enabled,visible,access_role,
      allow_editing,google_primary,is_new,metadata_at) VALUES
      ('family','google','Family plans','owner','one','#3464c5',1,1,'owner',1,1,0,datetime('now')),
      ('school','google','School holidays','owner','two','#80489a',1,0,'reader',0,0,0,datetime('now')),
      ('clubs','google','After-school clubs','owner','three','#a9432e',0,0,'writer',0,0,1,datetime('now'));
    INSERT INTO events(id,calendar_id,title,start_at,end_at,tz,created_at,updated_at,dirty,blocked_reason)
      VALUES('saved','family','Preserved','2026-01-01','2026-01-02','UTC','x','x',1,'remote_series_cancelled');
  `)
  const add = db.prepare(`INSERT INTO calendars(id,provider,name,google_account_id,google_calendar_id,google_bg,
    enabled,visible,access_role,allow_editing,metadata_at) VALUES(?,'google',?,'owner',?,?,?,?,?, ?,datetime('now'))`)
  const names = ['Art class', 'Basketball', 'Birthdays', 'Book club', 'Carpool', 'Choir', 'Community events',
    'Dance class', 'Dentist', 'Exams', 'Fitness', 'Garden', 'Holidays', 'Kitchen', 'Library', 'Music lessons',
    'Parents', 'Public holidays', 'Rehearsals', 'School trips', 'Scouts', 'Swimming', 'Travel', 'Volunteering',
    'Weekend plans', 'Work', 'חופשות']
  names.forEach((name, i) => {
    const enabled = Number([1, 2, 4, 16].includes(i))
    const role = i % 3 ? 'writer' : 'reader'
    add.run('demo-' + i, name, 'remote-' + i, ['#e19738', '#368876', '#cc586a', '#4087bc'][i % 4],
      enabled, i === 2 ? 0 : enabled, role, Number(i === 1))
  })
  db.exec("UPDATE calendars SET sync_error='Calendar synchronization failed' WHERE id='demo-4'")
  const local = { title: 'Team practice', location: 'North court', startAt: '2027-01-14T15:00:00Z',
    endAt: '2027-01-14T16:00:00Z', tz: 'Asia/Jerusalem', allDay: false, description: 'Bring water',
    personIds: [], rrule: null, rdates: null, exdates: null }
  db.prepare(`INSERT INTO events(id,calendar_id,provider_event_id,title,location,start_at,end_at,tz,description,
    created_at,updated_at,dirty,blocked_reason) VALUES('practice','demo-1','abc123',?,?,?,?,?,?,'x','x',1,'concurrent_change')`)
    .run(local.title, local.location, local.startAt, local.endAt, local.tz, local.description)
  db.prepare(`INSERT INTO sync_outbox(id,entity_id,op,payload,created_at,calendar_id,remote_id,account_id,remote_calendar,
    remote,state,reason,fields) VALUES('0194d162-1234-7def-8012-000000000010','practice','update',?,'x','demo-1','abc123',
    'owner','remote-1',?,'blocked','concurrent_change','["location"]')`)
    .run(JSON.stringify(local), JSON.stringify({ value: { ...local, location: 'West gym' }, etag: 'fixture' }))
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('google.eventPalette',?)")
    .run(JSON.stringify(Object.fromEntries(['#368876','#e19738','#3464c5','#80489a','#cc586a'].map((background,i) =>
      [String(i+1), { background, foreground: '#ffffff' }]))))
  db.close()
  const { app, page } = running = await launchApp({ userData })
  page.setDefaultTimeout(8000)
  const button = name => page.getByRole('button', { name, exact: true })
  const toggle = name => page.getByRole('switch', { name, exact: true })
  const snap = async (view, width, height) => {
    await page.setViewportSize({ width, height })
    await page.evaluate(async () => {
      await document.fonts.ready
      await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations === 1).map(a => a.finished.catch(() => {})))
    })
    if (view.startsWith('manage')) await manager.evaluate(el => el.scrollIntoView({ block: 'start' }))
    await page.screenshot({ path: 'shots/calendar-' + view + '-' + width + '.png' })
  }
  await button('Week').click()
  await button('Calendar filters').click()
  await toggle('Show School holidays').click()
  await page.getByLabel('Default for new events').selectOption('family')
  await button('Color for Family plans').click()
  await button('Use Google color').waitFor()
  await snap('filters', 1920, 1080)
  await snap('filters', 1280, 800)
  await page.reload()
  await button('Week').click()
  await button('Add event').click()
  await page.getByPlaceholder("What's happening?").fill('Family picnic')
  await page.getByPlaceholder('Description (optional)').fill('Bring blankets and a picnic basket')
  await page.getByPlaceholder('Location (optional)').fill('Community park')
  await button('Event color 3').click()
  await page.evaluate(() => document.activeElement?.blur())
  await snap('editor', 1920, 1080)
  await snap('editor', 1280, 800)
  await button('Save').click()
  await page.getByPlaceholder("What's happening?").waitFor({ state: 'hidden' })
  await page.reload()
  await button('Settings').click()
  await button('Calendars').click()
  await toggle('Sync Family plans').waitFor()
  await toggle('Sync Family plans').locator('..').getByText(/2 pending/).waitFor()
  await button('Sync now').evaluate(el => el.scrollIntoView({ block: 'center' }))
  await snap('live', 1920, 1080)
  await snap('live', 1280, 800)
  const manager = page.getByRole('region', { name: 'Manage calendars' })
  const namesInView = () => manager.getByRole('switch', { name: /^Sync / }).evaluateAll(nodes =>
    nodes.map(node => node.getAttribute('aria-label').slice(5)))
  assert.equal((await namesInView()).length, 30)
  assert.deepEqual((await namesInView()).slice(0, 7), ['Basketball', 'Birthdays', 'Carpool', 'Family plans', 'Parents', 'School holidays', 'After-school clubs'])
  assert.ok(await toggle('Allow editing School holidays').isDisabled())
  assert.ok(await toggle('Show After-school clubs').isDisabled())
  // Other synthetic calendars may also report errors once the offline scheduler runs.
  await toggle('Sync Carpool').locator('..').getByText('Sync error', { exact: true }).waitFor()
  for (const theme of ['light', 'dark']) {
    await page.evaluate(t => window.osl.invoke('settings:set', { patch: { theme: t } }), theme)
    await page.waitForFunction(t => document.documentElement.classList.contains('dark') === (t === 'dark'), theme)
    for (const [width, height] of [[1920,1080], [1280,800]]) {
      await snap('manage-' + theme, width, height)
      assert.ok(await manager.evaluate(el => el.scrollWidth <= el.clientWidth))
      const a = await toggle('Sync Family plans').boundingBox()
      const b = await toggle('Sync After-school clubs').boundingBox()
      assert.ok(a.x === b.x && a.height >= 44)
    }
  }
  await button('Details for Basketball').click()
  await button('Review conflict · Team practice').waitFor()
  await snap('manage-status', 1920, 1080)
  await snap('manage-status', 1280, 800)
  await button('Review conflict · Team practice').click()
  await page.getByText(/North court/).waitFor()
  await page.getByText(/West gym/).waitFor()
  await snap('conflict', 1920, 1080)
  await snap('conflict', 1280, 800)
  await button('Keep Google version').click()
  await button('Details for Basketball').click()
  await button('Enabled').click()
  assert.equal((await namesInView()).length, 6)
  await button('Disabled').click()
  assert.equal((await namesInView()).length, 24)
  const search = page.getByLabel('Search calendars')
  await search.fill('CLUBS')
  assert.deepEqual(await namesInView(), ['After-school clubs'])
  await search.fill('')
  await button('All').click()
  await button('Details for Family plans').click()
  await button('Use Google color').waitFor()
  await manager.getByText(/Local changes preserved/).waitFor()
  await toggle('Sync Family plans').click()
  await page.waitForFunction(async () => !(await window.osl.invoke('calendars:list')).data.some(c => c.id === 'family'))
  await page.reload()
  await button('Week').click()
  await button('Add event').click()
  await page.getByText(/Default unavailable/).waitFor()
  assert.ok(await button('Save').isDisabled())
  await app.close()
  running = undefined
  const check = new Database(join(userData, 'openskylight.db'), { readonly: true })
  assert.equal(check.prepare("SELECT visible FROM calendars WHERE id='school'").pluck().get(), 1)
  assert.equal(check.prepare("SELECT blocked_reason FROM events WHERE id='saved'").pluck().get(), 'remote_series_cancelled')
  check.close()
  console.log('PASS calendar preferences, controls, blocked changes, default validation and persistence')
} finally {
  await running?.app.close()
  cleanupUserData(userData)
}
