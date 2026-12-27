import { DateTime } from 'luxon'
import { hebcalUrl, localInstant, modiin, parseHebcal, type Observance } from './hebcal'
import { ksymUrl, parseKsym } from './ksym'
import { compare, type ResolutionOptions } from './resolve'

// The caller owns the network gate, rate limits and persistence.
type Request = (url: string, init: RequestInit) => Promise<Response>

async function body(response: Response, mime: string, limit: number): Promise<string> {
  if (response.status !== 200 || !response.body) throw new Error('Provider HTTP ' + response.status)
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== mime) {
    throw new Error('Unexpected provider content type')
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let result = ''
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) return result + decoder.decode()
      size += value.byteLength
      if (size > limit) throw new Error('Provider response too large')
      result += decoder.decode(value, { stream: true })
    }
  } finally {
    await reader.cancel()
  }
}

export async function readHebcalPublication(request: Request, first: string, last: string, profile = modiin) {
  const response = await request(hebcalUrl(first, last, profile), {
    redirect: 'error', signal: AbortSignal.timeout(10_000)
  })
  const json = await body(response, 'application/json', 1_000_000)
  // A failed read never returns a replacement calendar.
  const data = JSON.parse(json)
  const periods = parseHebcal(data, first, last, profile)
  const publishedAt = typeof data.date === 'string' && /(?:Z|[+-]\d\d:\d\d)$/.test(data.date)
    ? DateTime.fromISO(data.date).toUTC().toISO() : null
  return { periods, publishedAt }
}

export async function readHebcal(...args: Parameters<typeof readHebcalPublication>) {
  return (await readHebcalPublication(...args)).periods
}

interface Validators {
  etag?: string
  lastModified?: string
}

// One comparison per invocation. Never retry inside the transport.
export async function checkKsym(
  request: Request,
  period: Observance,
  now: DateTime,
  options: Omit<ResolutionOptions, 'publication'> = {},
  validators: Validators = {}
) {
  if (period.geonameid !== modiin.geonameid) throw new Error('Wrong KSYM location')
  const previous = compare(period, options)
  const entry = previous.start.selected?.at
  if (!entry || !now.isValid || now >= localInstant(entry)) {
    return { result: previous, status: 'skipped' as const }
  }
  const headers: Record<string, string> = {}
  if (options.cached && validators.etag) headers['If-None-Match'] = validators.etag
  if (options.cached && validators.lastModified) headers['If-Modified-Since'] = validators.lastModified
  try {
    const response = await request(ksymUrl, { headers, redirect: 'error', signal: AbortSignal.timeout(10_000) })
    if (response.status === 304 && options.cached && Object.keys(headers).length) {
      return { result: previous, status: 'unchanged' as const }
    }
    const publication = parseKsym(await body(response, 'text/html', 256_000), period, now)
    const result = compare(period, { ...options, publication })
    return {
      result, publication, status: 'compared' as const,
      validators: {
        etag: response.headers.get('etag') ?? undefined,
        lastModified: response.headers.get('last-modified') ?? undefined
      }
    }
  } catch (error) {
    return { result: previous, status: 'failed' as const, error: error instanceof Error ? error.message : 'KSYM unavailable' }
  }
}
