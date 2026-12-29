import { getCACertificates } from 'node:tls'
import { Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { createBrotliDecompress, createGunzip, createInflate } from 'node:zlib'
import { Resolver } from 'node:dns/promises'
import { request as http, type IncomingMessage } from 'node:http'
import { request as https } from 'node:https'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'
import { invalid } from './errors'

function host(url: URL) {
  return url.hostname.replace(/^\[|\]$/g, '')
}

export function publicAddress(address: string) {
  if (!isIP(address) || address.includes('%')) return false
  const ip = ipaddr.parse(address)
  if (ip.range() !== 'unicast') return false
  // Accept only native global IPv6 space. Reject transition and documentation ranges.
  if (ip.kind() === 'ipv6') {
    const [a, b, c] = ip.toByteArray()
    return (a & 224) === 32 && !(a === 0x20 && b === 1 && c < 2) &&
      !(a === 0x3f && b === 0xff && c < 16)
  }
  return !address.startsWith('192.88.99.') && address !== '168.63.129.16'
}

export function recipeUrl(raw: string, base?: URL) {
  const bad = () => invalid('Use a public HTTP or HTTPS recipe URL without credentials or a custom port.')
  if (raw.length > 4096 || /[\\\u0000-\u0020\u007f]/.test(raw) ||
      (!base && !/^https?:\/\/[^/]/i.test(raw)) || /^(?:https?:)?\/\/[^/?#]*@/i.test(raw)) throw bad()
  const url = URL.parse(raw, base?.href)
  if (!url || url.href.length > 4096 || !['https:', 'http:'].includes(url.protocol) || url.port || url.username || url.password) throw bad()
  const name = host(url)
  if (name.endsWith('.') || (isIP(name) ? !publicAddress(name) : !name.includes('.') ||
      /\.(localhost|local|lan|internal|home|arpa|onion|invalid|test)\.?$/i.test(name))) throw bad()
  return url
}

async function addresses(name: string, signal: AbortSignal) {
  if (isIP(name)) return [name]
  const resolver = new Resolver({ timeout: 2500, tries: 1 })
  const cancel = () => resolver.cancel()
  signal.addEventListener('abort', cancel, { once: true })
  const absent = (e: NodeJS.ErrnoException) => {
    if (e.code === 'ENODATA' || e.code === 'ENOTFOUND') return []
    throw e
  }
  try {
    const [v4, v6] = await Promise.all([resolver.resolve4(name).catch(absent), resolver.resolve6(name).catch(absent)])
    return [...v4, ...v6]
  } finally {
    signal.removeEventListener('abort', cancel)
  }
}

// Scope Windows trust to recipe HTTPS requests. Electron may ignore Node CLI flags.
let windowsRoots: string[] | undefined
function trustedRoots() {
  if (process.platform !== 'win32') return undefined
  return windowsRoots ??= [...new Set([...getCACertificates('default'), ...getCACertificates('system')])]
}

export class RecipeFailure extends Error {
  constructor(readonly stage: string, message: string, readonly detail?: string) {
    super(message)
  }
}

function networkError(error: NodeJS.ErrnoException, stage: string) {
  if (error instanceof RecipeFailure) return error
  const code = /^[A-Z0-9_]{1,64}$/.test(error.code ?? '') ? error.code : undefined
  if (code && /CERT|TLS|SSL|SIGNATURE|ISSUER|SELF_SIGNED/.test(code)) {
    return new RecipeFailure('tls', 'Certificate verification failed. Check system trust and clock.', code)
  }
  return new RecipeFailure(stage, 'Recipe ' + stage + ' failed. Check connectivity and retry.', code)
}

async function readBody(res: IncomingMessage, limit: number, signal: AbortSignal) {
  const encoding = (res.headers['content-encoding'] ?? 'identity').trim().toLowerCase()
  const decoder = encoding === 'gzip' ? createGunzip() : encoding === 'br' ? createBrotliDecompress() :
    encoding === 'deflate' ? createInflate() : undefined
  if (!decoder && encoding !== 'identity') throw new RecipeFailure('encoding', 'Unsupported response encoding.')
  const chunks: Buffer[] = []
  let received = 0
  let decoded = 0
  const wire = new Transform({
    transform(chunk, _, done) {
      received += chunk.length
      if (received > limit) return done(new RecipeFailure('wire-limit', 'Recipe download too large.'))
      done(null, chunk)
    }
  })
  const output = new Writable({
    write(chunk, _, done) {
      decoded += chunk.length
      if (decoded > limit) return done(new RecipeFailure('decoded-limit', 'Decoded recipe too large.'))
      chunks.push(chunk)
      done()
    }
  })
  if (decoder) await pipeline(res, wire, decoder, output, { signal })
  else await pipeline(res, wire, output, { signal })
  if (!res.complete) throw new RecipeFailure('body', 'Incomplete download. Retry the import.')
  return Buffer.concat(chunks)
}

type Result = { redirect: string } | { bytes: Buffer; type: string }
function download(url: URL, address: string, image: boolean, signal: AbortSignal): Promise<Result> {
  const secure = url.protocol === 'https:'
  const limit = image ? 1024 * 1024 : 2 * 1024 * 1024
  return new Promise((resolve, reject) => {
    // Connect to the validated literal address. Keep the original Host and TLS identity.
    const req = (secure ? https : http)({
      ...(secure && { ca: trustedRoots(), rejectUnauthorized: true }),
      hostname: address, port: secure ? 443 : 80, path: url.pathname + url.search,
      servername: isIP(host(url)) ? undefined : host(url), agent: false, signal,
      headers: { Host: url.host, 'User-Agent': 'OpenSkyLight-FamilyHub/1.5 (recipe import)',
        'Accept-Encoding': 'gzip, deflate, br', Accept: image ? 'image/jpeg,image/png,image/webp' : 'text/html' }
    }, res => {
      const fail = (stage: string, message: string) => { res.destroy(); reject(new RecipeFailure(stage, message)) }
      if (!res.socket.remoteAddress || ipaddr.process(res.socket.remoteAddress).toString() !== ipaddr.parse(address).toString()) return fail('peer', 'Unexpected destination address.')
      const status = res.statusCode ?? 0
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        resolve({ redirect: res.headers.location })
        res.destroy()
        return
      }
      const type = res.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? ''
      if (status !== 200) return fail('http', 'Recipe site returned HTTP ' + status + '.')
      if (!(image ? ['image/jpeg', 'image/png', 'image/webp'].includes(type) : type === 'text/html')) {
        return fail('content-type', 'Unsupported response type.')
      }
      if (Number(res.headers['content-length']) > limit) return fail('wire-limit', 'Recipe download too large.')
      readBody(res, limit, signal).then(bytes => resolve({ bytes, type }), error => {
        res.destroy()
        reject(networkError(error, 'body'))
      })
    })
    req.on('error', error => reject(networkError(error, 'connection')))
    req.end()
  })
}

export async function recipeFetch(raw: string, image: boolean, signal: AbortSignal,
  resolve = addresses, request = download) {
  let url = recipeUrl(raw)
  for (let hop = 0; hop <= 3; hop++) {
    signal.throwIfAborted()
    const ips = await resolve(host(url), signal).catch(error => { throw networkError(error, 'dns') })
    if (!ips.length || !ips.every(publicAddress)) throw new RecipeFailure('address', 'Destination blocked')
    signal.throwIfAborted()
    const result = await request(url, ips[0], image, signal)
    if ('redirect' in result) {
      try { url = recipeUrl(result.redirect, url) } catch { throw new RecipeFailure('redirect', 'Unsafe redirect blocked.') }
      continue
    }
    return { ...result, url }
  }
  throw new RecipeFailure('redirect', 'Too many redirects')
}
