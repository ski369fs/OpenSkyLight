import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, createReadStream, existsSync } from 'node:fs'
import { access, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const require = createRequire(import.meta.url)
const root = dirname(require.resolve('electron/package.json'))

if (process.platform !== 'linux' || process.env.OSL_DOCKER_SYSTEM_UNZIP !== '1') {
  // Same entry point as the official install-electron command.
  execFileSync(process.execPath, [join(root, 'install.js')], { stdio: 'inherit' })
} else {
  await installLinuxDistribution()
}

async function installLinuxDistribution() {
  const { version } = require('electron/package.json')
  const archive = `electron-v${version}-linux-${process.arch}.zip`
  const expected = require('electron/checksums.json')[archive]
  if (!/^[a-f0-9]{64}$/.test(expected)) throw new Error(`Missing Electron checksum for ${archive}`)

  const temp = await mkdtemp(join(tmpdir(), 'osl-electron-'))
  const zip = join(temp, archive)
  const dist = join(root, 'dist')
  try {
    const url = `https://github.com/electron/electron/releases/download/v${version}/${archive}`
    execFileSync('curl', ['--fail', '--location', '--proto', '=https', '--retry', '3', '-o', zip, url], {
      stdio: 'inherit'
    })
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(zip)) hash.update(chunk)
    if (hash.digest('hex') !== expected) throw new Error(`SHA-256 mismatch for ${archive}`)

    console.log(`Verified ${archive}, extracting with system unzip`)
    execFileSync('unzip', ['-qo', zip, '-d', dist], { stdio: 'inherit' })
    await access(join(dist, 'electron'), constants.X_OK)
    const installed = await readFile(join(dist, 'version'), 'utf8')
    if (installed.replace(/^v/, '') !== version) throw new Error('Unexpected Electron version')
    const types = join(dist, 'electron.d.ts')
    if (existsSync(types)) await rename(types, join(root, 'electron.d.ts'))
    await writeFile(join(root, 'path.txt'), 'electron')
  } finally {
    await rm(temp, { recursive: true, force: true })
  }
}
