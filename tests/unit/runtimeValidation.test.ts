import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { openDatabase } from '../../src/main/db/client'
import { eventPeople } from '../../src/main/db/schema'
import { buildChannelTable, dispatch, type Services } from '../../src/main/ipc/router'
import { createPeopleService } from '../../src/main/services/peopleService'
import { eventPatchSchema, settingsPatchSchema } from '../../src/shared/ipc/schemas'
import { createSettingsService } from '../../src/main/services/settingsService'

it('defaults older profiles to automatic keyboard activation and validates each persisted mode', () => {
  const { db, sqlite } = openDatabase(':memory:')
  try {
    const settings = createSettingsService(db)
    settings.set({ timeFormat: '24h' })
    expect(settings.getAll().keyboardMode).toBe('auto')
    for (const keyboardMode of ['always', 'off', 'auto']) {
      const { patch } = settingsPatchSchema.parse({ patch: { keyboardMode } })
      settings.set(patch)
      expect(createSettingsService(db).getAll()).toMatchObject({ keyboardMode, timeFormat: '24h' })
    }
    expect(settingsPatchSchema.safeParse({ patch: { keyboardMode: 'unknown' } }).success).toBe(false)
  } finally {
    sqlite.close()
  }
})

it('rejects oversized collections before expanding errors for every invalid entry', () => {
  const invalid = Array(10000).fill(null)
  for (const result of [
    eventPatchSchema.safeParse({ personIds: invalid }),
    settingsPatchSchema.safeParse({ patch: { homeLayout: invalid } })
  ]) {
    expect(result.error?.issues).toMatchObject([{ code: 'too_big' }])
  }
  expect(eventPatchSchema.safeParse({ personIds: Array(20).fill('person') }).success).toBe(true)
})

it('checks the PIN gate and rejects invalid settings before mutation', async () => {
  const assertUnlocked = vi.fn()
  const set = vi.fn()
  const services = { auth: { assertUnlocked }, settings: { set },
    observance: { signal: () => new AbortController().signal } } as unknown as Services
  const table = buildChannelTable(services)
  for (const patch of [{ internal: true }, { companion: { enabled: true, port: 'invalid' } }, null]) {
    const result = await dispatch(services, table, 'settings:set', { patch }, { gate: 'pin' })
    expect(result).toMatchObject({ ok: false, error: { code: 'INVALID', message: expect.any(String) } })
  }
  expect(assertUnlocked).toHaveBeenCalledTimes(3)
  expect(set).not.toHaveBeenCalled()
})

it('retains committed rows and schema across reopen and rolls back foreign key failures', () => {
  const dir = mkdtempSync(join(tmpdir(), 'osl-db-'))
  const path = join(dir, 'test.db')
  let handle = openDatabase(path)
  try {
    const { db, sqlite } = handle
    const schema = sqlite.prepare('SELECT * FROM sqlite_master ORDER BY name').all()
    expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal')
    const input = { name: 'O’Neil "שלום"', role: 'child' as const, color: '#abc123' }
    const person = db.transaction((tx) => createPeopleService(tx).create(input))
    expect(() => db.transaction((tx) => {
      createPeopleService(tx).create({ ...input, name: 'Must roll back' })
      tx.insert(eventPeople).values({ eventId: 'missing', personId: person.id }).run()
    })).toThrow(/foreign key/i)
    sqlite.close()
    handle = openDatabase(path)
    expect(createPeopleService(handle.db).list()).toEqual([person])
    expect(handle.sqlite.prepare('SELECT * FROM sqlite_master ORDER BY name').all()).toEqual(schema)
    expect(handle.sqlite.pragma('user_version', { simple: true })).toBe(3)
    expect(handle.sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(handle.sqlite.pragma('foreign_key_check')).toEqual([])
    expect(handle.sqlite.pragma('integrity_check', { simple: true })).toBe('ok')
  } finally {
    if (handle.sqlite.open) handle.sqlite.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
