import { useEffect } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { ChoreCreateInput, ChoreUpdateInput } from '@shared/types'
import { getToken, rpc } from './client'

/** Phone tabs get suspended constantly — focus/reconnect refetch is the real
 * freshness mechanism; the 20s interval covers a phone left on the counter. */
const LIVE = { refetchInterval: 20_000, refetchOnWindowFocus: true, refetchOnReconnect: true } as const

export function usePeople() {
  return useQuery({ queryKey: ['people'], queryFn: () => rpc('people:list', undefined), ...LIVE })
}

export function useLists() {
  return useQuery({ queryKey: ['lists'], queryFn: () => rpc('lists:getAll', undefined), ...LIVE })
}

export function useMeals(start: string, end: string) {
  return useQuery({
    queryKey: ['meals', start, end],
    queryFn: () => rpc('meals:getRange', { start, end }),
    ...LIVE
  })
}

export function useChoresDay(date: string) {
  return useQuery({ queryKey: ['choresDay', date], queryFn: () => rpc('chores:getDay', { date }), ...LIVE })
}

export function useChores() {
  return useQuery({ queryKey: ['chores'], queryFn: () => rpc('chores:list', undefined), ...LIVE })
}

export function useBalances() {
  return useQuery({ queryKey: ['balances'], queryFn: () => rpc('stars:balances', undefined), ...LIVE })
}

export function useOccurrences(start: string, end: string) {
  const client = useQueryClient()
  useEffect(() => {
    let controller: AbortController | undefined
    let timer: ReturnType<typeof setTimeout>
    let delay = 2000
    async function connect() {
      clearTimeout(timer)
      controller?.abort()
      const token = getToken()
      if (!token || document.hidden || !navigator.onLine) return
      controller = new AbortController()
      const { signal } = controller
      try {
        const res = await fetch('/api/calendar-updates', { headers: { Authorization: 'Bearer ' + token },
          signal, redirect: 'error', cache: 'no-store' })
        if (!res.ok || !res.body || !res.headers.get('Content-Type')?.startsWith('text/event-stream')) throw Error()
        const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        while (!signal.aborted) {
          const { done, value } = await reader.read()
          if (done || signal.aborted) break
          delay = 2000
          buffer += value
          const frames = buffer.split('\n\n')
          buffer = frames.pop()!
          if (frames.includes('data: refresh')) void client.invalidateQueries({ queryKey: ['occurrences'] })
        }
      } catch { /* existing query polling covers Access redirects and outages */ }
      if (!signal.aborted) {
        timer = setTimeout(connect, delay)
        delay = Math.min(60000, delay * 2)
      }
    }
    void connect()
    document.addEventListener('visibilitychange', connect)
    window.addEventListener('online', connect)
    window.addEventListener('offline', connect)
    return () => {
      clearTimeout(timer)
      controller?.abort()
      document.removeEventListener('visibilitychange', connect)
      window.removeEventListener('online', connect)
      window.removeEventListener('offline', connect)
    }
  }, [client])
  return useQuery({
    queryKey: ['occurrences', start, end],
    queryFn: () => rpc('events:getOccurrences', { start, end }),
    ...LIVE
  })
}

export function useInvalidatingMutation<TInput, TOutput>(
  fn: (input: TInput) => Promise<TOutput>,
  keys: string[][]
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: fn,
    onSuccess: () => {
      for (const key of keys) void queryClient.invalidateQueries({ queryKey: key })
    }
  })
}

export function useListMutations() {
  const keys = [['lists']]
  return {
    create: useInvalidatingMutation(
      (input: { name: string; color: string; kind: 'grocery' | 'todo' | 'custom' }) => rpc('lists:create', input),
      keys
    ),
    addItem: useInvalidatingMutation((input: { listId: string; text: string }) => rpc('listItems:add', input), keys),
    toggleItem: useInvalidatingMutation((input: { id: string }) => rpc('listItems:toggle', input), keys),
    clearChecked: useInvalidatingMutation((input: { listId: string }) => rpc('listItems:clearChecked', input), keys)
  }
}

export function useMealMutations() {
  return {
    set: useInvalidatingMutation(
      (input: { date: string; slot: 'breakfast' | 'lunch' | 'dinner' | 'snack'; text: string | null }) =>
        rpc('meals:set', input),
      [['meals']]
    )
  }
}

export function useChoreMutations() {
  const keys = [['choresDay'], ['chores'], ['balances']]
  return {
    create: useInvalidatingMutation((input: ChoreCreateInput) => rpc('chores:create', input), keys),
    update: useInvalidatingMutation((input: ChoreUpdateInput) => rpc('chores:update', input), keys),
    complete: useInvalidatingMutation((input: { choreId: string; date: string }) => rpc('chores:complete', input), keys),
    uncomplete: useInvalidatingMutation(
      (input: { choreId: string; date: string }) => rpc('chores:uncomplete', input),
      keys
    )
  }
}
