import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { safeStorage } from 'electron'
import { AppError } from '../services/errors'

const prefix = Buffer.from('FH1:')
const desktop = Buffer.from('OS1:')

export function googleVault(keyPath = process.env.OSL_GOOGLE_KEY_FILE, web = !!process.env.OSL_GOOGLE_ORIGIN) {
  function key() {
    if (keyPath) {
      if (!isAbsolute(keyPath)) throw new Error()
      const file = statSync(keyPath)
      if (!file.isFile() || file.size !== 32 || (process.platform !== 'win32' && (file.mode & 0o077))) throw new Error()
      const bytes = readFileSync(keyPath)
      if (bytes.length !== 32 || bytes.every(b => b === bytes[0])) throw new Error()
      return bytes
    }
    if (web || !safeStorage.isEncryptionAvailable() ||
      (process.platform === 'linux' && ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend()))) throw new Error()
    return null
  }

  function check() {
    try { return key() ? 'key' as const : 'system' as const } catch {
      throw new AppError('STORAGE', 'Secure Google storage unavailable. Check the key file or system keyring.')
    }
  }

  function seal(value: string, purpose: string): Buffer {
    check()
    const bytes = key()
    if (!bytes) return Buffer.concat([desktop, safeStorage.encryptString(JSON.stringify([purpose, value]))])
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', bytes, iv)
    cipher.setAAD(Buffer.from('FH1:' + purpose))
    const body = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return Buffer.concat([prefix, iv, cipher.getAuthTag(), body])
  }

  function open(data: Buffer, purpose: string): string {
    const bytes = key()
    if (data.subarray(0, 4).equals(prefix)) {
      if (!bytes || data.length <= 32) throw new Error()
      const decipher = createDecipheriv('aes-256-gcm', bytes, data.subarray(4, 16))
      decipher.setAAD(Buffer.from('FH1:' + purpose))
      decipher.setAuthTag(data.subarray(16, 32))
      return Buffer.concat([decipher.update(data.subarray(32)), decipher.final()]).toString('utf8')
    }
    if (bytes || data.subarray(0, 6).toString() === 'plain:') throw new Error()
    // Read legacy OS-encrypted values only through a usable platform keyring.
    if (!data.subarray(0, 4).equals(desktop)) return safeStorage.decryptString(data)
    const [bound, value] = JSON.parse(safeStorage.decryptString(data.subarray(4)))
    if (bound !== purpose || typeof value !== 'string') throw new Error()
    return value
  }
  return { check, seal, open }
}
