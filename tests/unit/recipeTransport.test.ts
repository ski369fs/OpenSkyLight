import { Readable } from 'node:stream'
import { it, expect, vi } from 'vitest'
import { recipeFetch } from '../../src/main/services/recipeFetch'

const request = vi.hoisted(() => vi.fn())
vi.mock('node:https', () => ({ request }))

function simulate(headers: Record<string, string>, bytes: number, remoteAddress = '8.8.8.8') {
  request.mockImplementationOnce((_options, respond) => {
    const stream = Object.assign(Readable.from([Buffer.alloc(bytes)]), {
      socket: { remoteAddress }, statusCode: 200, headers, complete: true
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
  expect(options.headers).toEqual({ Host: 'public.example', Accept: 'text/html', 'Accept-Encoding': 'identity' })
})

it('rejects compressed, wrong type, oversized or misdirected responses, including optional images', async () => {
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
