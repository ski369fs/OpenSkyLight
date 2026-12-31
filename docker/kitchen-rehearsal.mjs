// Run from a trusted image with a stopped profile backup mounted read-only.
import { copyFileSync, constants, existsSync, lstatSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'

function requireCheck(ok) {
  if (!ok) throw Error('Verification failed')
}

function verify(db, expected) {
  const schema = db.pragma('user_version', { simple: true })
  console.log('Database schema', schema)
  requireCheck(schema === expected)
  const integrity = db.pragma('integrity_check')
  requireCheck(integrity.length === 1 && integrity[0].integrity_check === 'ok')
  requireCheck(db.pragma('foreign_key_check').length === 0)
  console.log('Integrity OK, no foreign-key errors')
}

const quote = name => '"' + name.replaceAll('"', '""') + '"'
function snapshot(db, tables, baseline) {
  return tables.map(({ name, fields }, index) => {
    const hash = createHash('sha256')
    let count = 0
    const sql = 'SELECT rowid,' + fields.map(quote).join(',') + ' FROM ' + quote(name) + ' ORDER BY rowid'
    const limit = baseline && name === 'sync_outbox' ? ' LIMIT ' + baseline[index].count : ''
    for (const row of db.prepare(sql + limit).raw().safeIntegers().iterate()) {
      hash.update(JSON.stringify(row, (_, v) => typeof v === 'bigint' ? { integer: String(v) } : v) + '\n')
      count++
    }
    return { name, count, digest: hash.digest('hex') }
  })
}

async function rehearse(mode, source) {
  requireCheck(['check', 'migrate', 'restore'].includes(mode) && source)
  const file = join(mkdtempSync(join(tmpdir(), 'family-rehearsal-')), 'openskylight.db')
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const path = join(source, 'openskylight.db' + suffix)
    if (suffix && !existsSync(path)) continue
    requireCheck(lstatSync(path).isFile())
    copyFileSync(path, file + suffix, constants.COPYFILE_EXCL)
  }
  let db = new Database(file, { fileMustExist: true })
  verify(db, 3)
  const tables = db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'").all()
    .map(({ name }) => ({ name, fields: db.pragma('table_info(' + quote(name) + ')').map(c => c.name) }))
  for (const name of ['people','calendars','events','event_people','chores','chore_completions','lists',
    'list_items','recipes','recipe_details','meal_slots','settings','sync_outbox','google_accounts']) {
    requireCheck(tables.some(t => t.name === name))
  }
  const before = snapshot(db, tables)
  console.log('Google accounts:', db.prepare('SELECT count(*) FROM google_accounts').pluck().get())
  console.log('Local events:', db.prepare("SELECT count(*) FROM events e JOIN calendars c ON c.id=e.calendar_id WHERE c.provider='local'").pluck().get())
  console.log('Companion pairing store present:', !!db.prepare("SELECT 1 FROM settings WHERE key='companion.tokens.v1'").get())
  if (mode === 'migrate') {
    const { runMigrations } = await import('../src/main/db/migrations.ts')
    db.pragma('journal_mode = WAL')
    db.pragma('foreign_keys = ON')
    runMigrations(db)
    db.close()
    db = new Database(file, { fileMustExist: true })
    verify(db, 7)
    requireCheck(db.prepare('SELECT count(*) FROM google_watches').pluck().get() === 0)
    console.log('Outbox after migration:', db.prepare('SELECT state,count(*) AS entries FROM sync_outbox GROUP BY state').all())
  }
  const after = snapshot(db, tables, before)
  for (const [i, item] of before.entries()) {
    const result = after[i]
    // Migration 6 may append protected legacy work, never change existing fields.
    requireCheck(item.digest === result.digest && item.count === result.count)
    console.log(item.name, item.count, 'original rows verified')
  }
  db.close()
  console.log('PASS', mode)
}

rehearse(process.argv[2], process.argv[3]).catch(() => {
  console.error('STOP: check image, free scratch space, schema, integrity and preservation before continuing.')
  process.exitCode = 1
})
