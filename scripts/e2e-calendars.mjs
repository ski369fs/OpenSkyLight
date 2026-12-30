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
  assert.equal(db.pragma('user_version', { simple: true }), 5)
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
    if (view === 'manage') await page.getByText('Default for new events').evaluate(el => el.scrollIntoView({ block: 'start' }))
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
  await button('Settings').click()
  await button('Calendars').click()
  await toggle('Sync Family plans').waitFor()
  await page.getByText(/1 pending/).waitFor()
  await snap('manage', 1920, 1080)
  await snap('manage', 1280, 800)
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
