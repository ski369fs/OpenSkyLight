import { safeStorage } from 'electron'

/**
 * Warn about camera URLs and legacy secrets independently of the Google vault.
 * On Linux without a keyring (gnome-keyring / KWallet), safeStorage falls back to
 * the 'basic_text' backend; the user chose to allow that with a warning in Settings.
 */
export function secretsStoredAsPlainText(): boolean {
  if (process.platform !== 'linux') return false
  try {
    return !safeStorage.isEncryptionAvailable() || ['basic_text', 'unknown'].includes(safeStorage.getSelectedStorageBackend())
  } catch {
    return true
  }
}
