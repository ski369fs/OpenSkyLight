import { accessSync, constants } from 'node:fs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)

function verify(name, check) {
  try {
    check()
  } catch (cause) {
    throw new Error(`Installation check failed for ${name} on ${process.platform}-${process.arch}`, { cause })
  }
}

verify('better-sqlite3', () => {
  const Database = require('better-sqlite3')
  const db = new Database(':memory:')
  try {
    db.prepare('SELECT 1').get()
  } finally {
    db.close()
  }
})

for (const name of ['ffmpeg-static', 'electron']) {
  verify(name, () => accessSync(require(name), constants.X_OK))
}

verify('esbuild', () => require('esbuild').transformSync('1'))
