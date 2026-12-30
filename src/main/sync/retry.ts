import { httpStatus } from './googleSync'

export function retry(error: unknown, attempts: number) {
  const status = httpStatus(error)
  const response = (error as { response?: { headers?: Headers & Record<string, string>; data?: {
    error?: { errors?: { reason?: string }[] }
  } } })?.response
  const headers = response?.headers
  const raw = headers?.get?.('retry-after') ?? headers?.['retry-after']
  const delay = raw ? (/^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now()) : 0
  const limited = status === 429 || response?.data?.error?.errors?.some(e => /rateLimit|quota/i.test(e.reason ?? ''))
  const message = limited ? 'Rate limited · retrying' : status === 401 ? 'Sign-in required' :
    status === 403 ? 'Check calendar permissions' : 'Offline or unavailable · retrying'
  const wait = Math.min(1800000, 30000 * 2 ** Math.min(6, attempts) * (1 + Math.random() * 0.5))
  const next = new Date(Date.now() + Math.max(wait, Math.min(8e15, delay || 0))).toISOString()
  return { next, message, limited: !!limited }
}
