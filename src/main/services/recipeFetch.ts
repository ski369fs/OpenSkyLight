import { Resolver } from 'node:dns/promises'
import { request as http } from 'node:http'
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

type Result = { redirect: string } | { bytes: Buffer; type: string }
function download(url: URL, address: string, image: boolean, signal: AbortSignal): Promise<Result> {
  const secure = url.protocol === 'https:'
  const limit = image ? 1024 * 1024 : 2 * 1024 * 1024
  return new Promise((resolve, reject) => {
    // Connect to the validated literal address. Keep the original Host and TLS identity.
    const req = (secure ? https : http)({
      hostname: address, port: secure ? 443 : 80, path: url.pathname + url.search,
      servername: isIP(host(url)) ? undefined : host(url), agent: false, signal,
      headers: { Host: url.host, 'Accept-Encoding': 'identity', Accept: image ? 'image/jpeg,image/png,image/webp' : 'text/html' }
    }, res => {
      const fail = () => { res.destroy(); reject(new Error('Recipe resource unavailable')) }
      res.on('error', reject)
      if (!res.socket.remoteAddress || ipaddr.process(res.socket.remoteAddress).toString() !== ipaddr.parse(address).toString()) return fail()
      const status = res.statusCode ?? 0
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        resolve({ redirect: res.headers.location })
        res.destroy()
        return
      }
      const type = res.headers['content-type']?.split(';')[0].trim().toLowerCase() ?? ''
      // Refuse compressed responses so wire and decoded byte limits coincide.
      if (status !== 200 || (res.headers['content-encoding'] ?? 'identity') !== 'identity' ||
          Number(res.headers['content-length']) > limit ||
          !(image ? ['image/jpeg', 'image/png', 'image/webp'].includes(type) : type === 'text/html')) return fail()
      let size = 0
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > limit) return fail()
        chunks.push(chunk)
      })
      res.on('end', () => res.complete ? resolve({ type, bytes: Buffer.concat(chunks) }) : fail())
    })
    req.on('error', reject)
    req.end()
  })
}

export async function recipeFetch(raw: string, image: boolean, signal: AbortSignal,
  resolve = addresses, request = download) {
  let url = recipeUrl(raw)
  for (let hop = 0; hop <= 3; hop++) {
    signal.throwIfAborted()
    const ips = await resolve(host(url), signal)
    if (!ips.length || !ips.every(publicAddress)) throw invalid('Destination blocked')
    signal.throwIfAborted()
    const result = await request(url, ips[0], image, signal)
    if ('redirect' in result) {
      url = recipeUrl(result.redirect, url)
      continue
    }
    return { ...result, url }
  }
  throw invalid('Too many redirects')
}
