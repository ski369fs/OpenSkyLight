import type { IpcChannel, IpcContract, IpcResult } from '@shared/ipc/contract'

const TOKEN_KEY = 'osl.companionToken'

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function setToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token)
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY)
}

export function invitationFromLink(link: string): string | undefined {
  return /#t=([A-Za-z0-9_-]{43})$/.exec(link.trim())?.[1]
}

/** Send the proof only to this origin. Never follow redirects or retry a single-use request. */
export async function pairDevice(proof: string): Promise<string> {
  try {
    const res = await fetch('/api/pair', {
      method: 'POST', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15_000),
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(proof)
    })
    if (res.status === 429) return 'Too many attempts. Wait 10 minutes, then request a new code.'
    if (res.status === 400) return 'Invalid, expired or already used. Check the code or request a new one.'
    if (res.status === 403) return 'Pairing is unavailable. Check the dashboard and your access.'
    if (!res.ok) return 'Pairing is unavailable. Please try again later.'
    const { token } = await res.json()
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) return 'Unexpected pairing response.'
    try {
      setToken(token)
    } catch {
      return 'Cannot save pairing. Enable browser storage and request a new code.'
    }
    return ''
  } catch {
    return 'Could not reach the companion. Check your connection and access, then request a new code.'
  }
}

let onUnauthorized: () => void = () => {}
export function setUnauthorizedHandler(fn: () => void): void {
  onUnauthorized = fn
}

export class RpcError extends Error {
  code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
  }
}

/** Same shape as the kiosk renderer's ipcInvoke, over HTTP. */
export async function rpc<K extends IpcChannel>(
  channel: K,
  req: IpcContract[K]['req']
): Promise<IpcContract[K]['res']> {
  const res = await fetch(channel === 'recipes:import' ? '/api/recipes/import' : `/api/rpc/${channel}`, {
    redirect: 'error',
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getToken() ?? ''}`,
      'Content-Type': 'application/json'
    },
    body: req === undefined ? '' : JSON.stringify(req)
  })
  if (!res.headers.get('content-type')?.includes('application/json')) throw new Error('Reopen the companion to sign in')
  const json = (await res.json()) as IpcResult<IpcContract[K]['res']>
  if (res.status === 401 && !json.ok && json.error?.code === 'UNAUTHORIZED') {
    clearToken()
    onUnauthorized()
    throw new RpcError('UNAUTHORIZED', 'Not paired')
  }
  if (!json.ok) throw new RpcError(json.error.code, json.error.message)
  return json.data
}
