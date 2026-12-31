import { inChatGPT } from './surface'
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import type { ReactNode } from 'react'
import { QueryClient, useQuery } from '@tanstack/react-query'
import { call, err } from './api'
import type { Result } from './api'
import { key } from '../shared/domain'
import { discussionEdit, optimistic } from './optimistic'
import type { DiffScope, AgentEvent, AgentSnapshot, Profile, Ref, Settings } from '../shared/domain'
import type { Write } from '../shared/contracts/write'

export const cache = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 30_000, gcTime: 30 * 60_000, refetchOnWindowFocus: false },
  },
})
type Command = { name: string; value: string }
declare global {
  interface WindowEventMap {
    'perch:command': CustomEvent<Command>
  }
}
export function command(name: string, value = '') {
  window.dispatchEvent(new CustomEvent<Command>('perch:command', { detail: { name, value } }))
}
export function useCommand(callback: (name: string, value: string) => void) {
  const onCommand = useEffectEvent(callback)
  useEffect(() => {
    const handler = ({ detail }: CustomEvent<Command>) => onCommand(detail.name, detail.value)
    window.addEventListener('perch:command', handler)
    return () => window.removeEventListener('perch:command', handler)
  }, [])
}
type Notice = {
  id: number
  text: string
  bad?: boolean | undefined
  action?: { label: string; click: () => void } | undefined
}
export type Landing =
  | 'codex'
  | 'drafts'
  | 'files'
  | 'overview'
  | 'discussion'
  | 'checks'
  | { head: string; scope: Extract<DiffScope, { kind: 'since-review' }> }
type Context = {
  profile: Profile
  version: string
  prefs: Settings
  save: (p: Partial<Settings>) => void
  open: (ref: Ref, landing?: Landing) => void
  close: (ref: Ref) => void
  inbox: () => void
  toast: (s: string, bad?: boolean, action?: Notice['action']) => void
  copy: (text: string, label?: string) => void
  browse: (url: string) => void
  recent: Result<'index'>
  active: Result<'active'>
  confirm: (data: {
    title: string
    body: ReactNode
    confirm: string
    danger?: boolean
  }) => Promise<boolean>
}
export type ToastNotice = Notice
export type AppContext = Context
export const App = createContext<Context | null>(null)
export function useApp() {
  const app = useContext(App)
  if (!app) {
    throw new Error('Missing application provider.')
  }
  return app
}
export const refOf = ({ repo, number }: Ref): Ref => ({ repo, number })
export const q = (ref: Ref, ...args: Array<unknown>) => ['pr', key(ref), ...args]
export const localKey = (ref: Ref) => ['local', key(ref)]
export const snapshotKey = (id: string) => ['agent', id]
export const live = (s?: AgentSnapshot | null) =>
  s && ['working', 'waiting', 'starting', 'stopping'].includes(s.state)
// Mounted only by Settings and the Codex panel. The inbox never waits on the CLI.
export function useCodexVersion() {
  return useQuery({
    queryKey: ['codexVersion'],
    queryFn: () => call('codexVersion', undefined),
    staleTime: 60_000,
  })
}
export function useLocal(ref: Ref) {
  return useQuery({
    queryKey: localKey(ref),
    queryFn: () => call('local', ref),
    staleTime: 0,
    // Native chat tools can save drafts from a different MCP connection.
    refetchInterval: inChatGPT ? 5000 : false,
  })
}
export function localChanged(ref: Ref) {
  void cache.invalidateQueries({ queryKey: localKey(ref) })
  void cache.invalidateQueries({ queryKey: ['index'] })
  void cache.invalidateQueries({ queryKey: ['workspaces'] })
  void cache.invalidateQueries({ queryKey: ['work', key(ref)] })
}
function githubChanged(ref: Ref) {
  void cache.invalidateQueries({ queryKey: q(ref), predicate: (q) => q.queryKey[2] !== 'pair' })
  void cache.invalidateQueries({ queryKey: ['inbox'] })
}
export function refresh(ref?: Ref | null) {
  if (ref) {
    localChanged(ref)
    githubChanged(ref)
  } else {
    void cache.invalidateQueries({ queryKey: ['inbox'] })
    void cache.invalidateQueries({ queryKey: ['index'] })
  }
}
export function receiveAgent(e: AgentEvent) {
  if (e.kind === 'workload') {
    void cache.invalidateQueries({ queryKey: ['workload'] })
  }
  if (e.kind === 'local') {
    localChanged(e.ref)
  }
  if (e.kind === 'github') {
    githubChanged(e.ref)
  }
  if (e.kind === 'agent') {
    const s = e.data
    const old = cache.getQueryData<AgentSnapshot>(snapshotKey(s.id))
    cache.setQueryData(snapshotKey(s.id), s)
    if (!old || old.state !== s.state) {
      void cache.invalidateQueries({ queryKey: ['active'] })
      if (!live(s)) {
        void cache.invalidateQueries({ queryKey: ['work', key(s.ref)] })
        void cache.invalidateQueries({ queryKey: ['workspaces'] })
      }
    }
  }
}
export function useTask() {
  const { toast } = useApp()
  const [pending, setPending] = useState(false)
  const lock = useRef(false)
  const run = useCallback(
    async <T,>(fn: () => Promise<T>, note?: string) => {
      if (lock.current) {
        return
      }
      lock.current = true
      setPending(true)
      try {
        const v = await fn()
        if (note) {
          toast(note)
        }
        return v
      } catch (error) {
        toast(err(error), true)
      } finally {
        lock.current = false
        setPending(false)
      }
    },
    [toast],
  )
  return { pending, run }
}
export function usePublisher(ref: Ref) {
  const { run, pending } = useTask()
  const { toast, browse } = useApp()
  const write = (action: Write, done?: () => void) =>
    run(async () => {
      const send = () => call('publish', { ref, action })
      const edit = discussionEdit(action)
      const result = edit ? await optimistic(cache, q(ref, 'activity'), edit, send) : await send()
      if (edit) {
        void cache.invalidateQueries({ queryKey: q(ref, 'activity') })
        void cache.invalidateQueries({ queryKey: q(ref, 'pull') })
        void cache.invalidateQueries({ queryKey: ['inbox'] })
      }
      const url = 'url' in result ? result.url : null
      toast(
        result.message,
        false,
        url ? { label: 'View on GitHub', click: () => browse(url) } : undefined,
      )
      done?.()
      return result
    })
  return { write, pending }
}
export function useComposer(ref: Ref, id: string, initial = '', restore = true) {
  const { toast } = useApp()
  const { repo, number } = ref
  const scope = JSON.stringify([repo, number, id])
  const [content, set] = useState<{ scope: string; text: string }>()
  const edits = useRef(0)
  useLayoutEffect(() => {
    if (!restore) {
      return
    }
    let active = true
    const revision = edits.current
    void call('getText', { ref: { repo, number }, id })
      .then((text) => {
        if (active && edits.current === revision) {
          set(text ? { scope, text } : undefined)
        }
      })
      .catch((error: unknown) => toast(err(error), true))
    return () => {
      active = false
    }
  }, [repo, number, id, scope, toast, restore])
  const save = (text: string) => {
    edits.current++
    set({ scope, text })
    void call('saveText', { ref, id, text }).catch((error: unknown) => toast(err(error), true))
  }
  return [content?.scope === scope ? content.text : initial, save] as const
}
export function useDebounce<T>(value: T, delay = 250) {
  const [result, set] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => set(value), delay)
    return () => clearTimeout(timer)
  }, [value, delay])
  return result
}
export const when = (value: string | number) => {
  const seconds = Math.round((Date.now() - new Date(value).valueOf()) / 1000)
  if (seconds < 60) {
    return 'just now'
  }
  if (seconds < 3600) {
    return Math.floor(seconds / 60) + 'm ago'
  }
  if (seconds < 86_400) {
    return Math.floor(seconds / 3600) + 'h ago'
  }
  if (seconds < 86_400 * 7) {
    return Math.floor(seconds / 86_400) + 'd ago'
  }
  const date = new Date(value)
  return date.toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
  })
}
export const fullDate = (date: string | number) => new Date(date).toLocaleString()
export const short = (sha: string) => sha.slice(0, 7)
export function size(bytes?: number) {
  if (bytes === undefined) {
    return 'Unknown'
  }
  if (bytes < 1024) {
    return bytes + ' B'
  }
  const n = Math.min(Math.floor(Math.log2(bytes) / 10), 3)
  return (bytes / 1024 ** n).toFixed(n === 1 ? 0 : 1) + ' ' + ['B', 'KB', 'MB', 'GB'][n]
}
export function isElement(target: EventTarget | null | undefined): target is Element {
  return !!target && 'nodeType' in target && target.nodeType === Node.ELEMENT_NODE
}
export function editable(e: EventTarget | null) {
  return isElement(e) && Boolean(e.closest('input,textarea,select,[contenteditable=true]'))
}
export const rangeName = (a: { startLine?: number | undefined; line: number; side: string }) =>
  (a.side === 'LEFT' ? 'Old ' : '') +
  'L' +
  (a.startLine && a.startLine !== a.line ? a.startLine + '–' : '') +
  a.line
export const basename = (path: string) => path.slice(path.lastIndexOf('/') + 1)
export const folder = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
export function safeColor(input: string) {
  let hash = 0
  for (const c of input) {
    hash = (hash * 31 + c.charCodeAt(0)) | 0
  }
  return ['teal', 'blue', 'violet', 'ochre', 'rose'][Math.abs(hash) % 5]
}
