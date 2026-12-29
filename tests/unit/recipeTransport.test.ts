import { gzipSync, deflateSync, brotliCompressSync } from 'node:zlib'
import { getCACertificates } from 'node:tls'
import { Readable } from 'node:stream'
import { it, expect, vi } from 'vitest'
import { recipeFetch } from '../../src/main/services/recipeFetch'

const request = vi.hoisted(() => vi.fn())
vi.mock('node:https', () => ({ request }))

function simulate(headers: Record<string, string>, bytes: number | Buffer, remoteAddress = '8.8.8.8', statusCode = 200) {
  request.mockImplementationOnce((_options, respond) => {
    const stream = Object.assign(Readable.from([typeof bytes === 'number' ? Buffer.alloc(bytes) : bytes]), {
      socket: { remoteAddress }, statusCode, headers, complete: true
    })
    return { on() {}, end() { respond(stream) } }
  })
}
const read = (image = false) => recipeFetch('https://public.example/path#private', image,
  new AbortController().signal, async () => ['8.8.8.8'])

it('sends only an anonymous request to the pinned address with the correct TLS hostname', async () => {
  simulate({ 'content-type': 'text/html; charset=utf-8' }, 20)
  await expect(read()).resolves.toMatchObject({ type: 'text/html' })
  const options = request.mock.calls.at(-1)![0]
  expect(options).toMatchObject({ hostname: '8.8.8.8', servername: 'public.example', agent: false, path: '/path' })
  expect(options.rejectUnauthorized).toBe(true)
  if (process.platform === 'win32') {
    expect(new Set(options.ca)).toEqual(new Set([...getCACertificates('default'), ...getCACertificates('system')]))
  } else expect(options.ca).toBeUndefined()
  expect(options.headers).toEqual({ Host: 'public.example', Accept: 'text/html',
    'User-Agent': expect.stringContaining('FamilyHub'), 'Accept-Encoding': 'gzip, deflate, br' })
})

it('rejects corrupt compressed, wrong type, oversized or misdirected responses, including optional images', async () => {
  const html = { 'content-type': 'text/html' }
  simulate({ ...html, 'content-encoding': 'gzip' }, 8)
  await expect(read()).rejects.toThrow()
  simulate(html, 32, '127.0.0.1')
  await expect(read()).rejects.toThrow()
  simulate({ ...html, 'content-length': '4000000' }, 1)
  await expect(read()).rejects.toThrow()
  simulate(html, 2 * 1024 * 1024 + 1)
  await expect(read()).rejects.toThrow()
  simulate({ 'content-type': 'image/svg+xml' }, 128)
  await expect(read(true)).rejects.toThrow()
  simulate({ 'content-type': 'image/jpeg' }, 1024 * 1024 + 1)
  await expect(read(true)).rejects.toThrow()
})

it('does not start a request after cancellation', async () => {
  const dns = vi.fn()
  await expect(recipeFetch('https://public.example/', false, AbortSignal.abort(), dns)).rejects.toThrow()
  expect(dns).not.toHaveBeenCalled()
})

it('decodes gzip, Brotli and deflate and enforces the expanded limit for each', async () => {
  for (const [encoding, encode] of Object.entries({ gzip: gzipSync, br: brotliCompressSync, deflate: deflateSync })) {
    const headers = { 'content-type': 'text/html', 'content-encoding': encoding }
    const raw = Buffer.from('<p>½ cup · מלח</p>')
    simulate(headers, encode(raw))
    expect((await read()).bytes).toEqual(raw)
    simulate(headers, encode(Buffer.alloc(2097153)))
    await expect(read()).rejects.toMatchObject({ stage: 'decoded-limit' })
  }
  simulate({ 'content-type': 'image/jpeg', 'content-encoding': 'gzip' }, gzipSync(Buffer.alloc(1048577)))
  await expect(read(true)).rejects.toMatchObject({ stage: 'decoded-limit' })
})
it('distinguishes network failures and rejects stacked encodings and access denials', async () => {
  simulate({ 'content-type': 'text/html', 'content-encoding': 'br, gzip' }, 0)
  await expect(read()).rejects.toMatchObject({ stage: 'encoding' })
  simulate({}, 0, '8.8.8.8', 403)
  await expect(read()).rejects.toThrow('HTTP 403')
  request.mockImplementationOnce(() => ({
    on(_event: string, reject: (error: unknown) => void) { reject({ code: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' }) },
    end() {}
  }))
  await expect(read()).rejects.toMatchObject({ stage: 'tls', detail: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE' })
})
