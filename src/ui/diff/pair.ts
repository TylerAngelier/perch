import { call } from '../api'
import { cache, q } from '../core'
import type { Params } from '../../shared/contracts/ipc'

type Load = Params<'pair'>
// Reserve bandwidth for navigation. Scrolling past an already unmounted item
// doesn't need another pair of remote contents requests.
let running = 0
const queue: Array<() => void> = []
async function load(p: Load, signal: AbortSignal) {
  if (running >= 4) {
    await new Promise<void>((r) => {
      queue.push(r)
    })
  }
  running++
  try {
    signal.throwIfAborted()
    return await call('pair', p)
  } finally {
    running--
    queue.shift()?.()
  }
}
export const pairQuery = (p: Load) => ({
  queryKey: q(p.ref, 'pair', p.head, p.base, p.scope, p.path),
  queryFn: ({ signal }: { signal: AbortSignal }) => load(p, signal),
  gcTime: 5 * 60_000,
  staleTime: Infinity,
})
export const fetchPair = (p: Load) => cache.fetchQuery(pairQuery(p))
