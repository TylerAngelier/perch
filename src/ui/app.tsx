import { extension } from './surface'
import { HostPicker } from './host'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { useCallback, useEffect, useRef, useState, Component } from 'react'
import type { ReactNode } from 'react'
import { AlertCircle } from 'lucide-react'
import { clsx } from 'clsx'
import { call, err, listen } from './api'
import type { Result } from './api'
import { App, cache, command, receiveAgent, refresh, refOf, useCommand } from './core'
import type { AppContext, Landing, ToastNotice } from './core'
import { Brand } from './brand'
import { Dialog, Loading } from './components'
import { key } from '../shared/domain'
import type { Ref } from '../shared/domain'
import { Inbox } from './inbox'
import { Review } from './review'
import { Preferences } from './preferences'
import { Top, Notices } from './shell/chrome'
import { Palette } from './shell/palette'
import { useShortcuts, Shortcuts } from './shell/shortcuts'
import './style.css'
import './shell/shell.css'

class Boundary extends Component<{ children: ReactNode }, { error?: Error | undefined }> {
  override state: { error?: Error | undefined } = {}
  static getDerivedStateFromError(error: Error) {
    return { error }
  }
  override render() {
    if (this.state.error) {
      return (
        <div className="empty">
          <AlertCircle />
          <h3>Perch couldn’t display this view</h3>
          <p className="sub">{this.state.error.message}</p>
          <button type="button" className="btn" onClick={() => this.setState({ error: undefined })}>
            Try again
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
function Boot() {
  const init = useQuery({
    queryKey: ['init'],
    networkMode: 'always',
    queryFn: () => call('init', undefined),
    staleTime: Infinity,
  })
  if (init.isPending) {
    return (
      <div className="boot">
        <Brand size={50} />
        <Loading label="Connecting to GitHub…" />
      </div>
    )
  }
  if (init.error) {
    return (
      <div className="boot">
        <div className="onboard">
          <Brand size={48} />
          <h1>Connect GitHub to Perch</h1>
          <p>
            Use the active GitHub CLI account on this Mac for GitHub.com or your GitHub Enterprise domain.
          </p>
          <HostPicker error={err(init.error)} busy={init.isFetching} retry={() => void init.refetch()} />
        </div>
      </div>
    )
  }
  return <Desktop info={init.data} />
}
const modals = ['commands', 'open', 'settings', 'github', 'workspaces', 'shortcuts'] as const
type Modal = (typeof modals)[number]
type Confirm = Parameters<AppContext['confirm']>[0] & { resolve: (ok: boolean) => void }
let serial = 0
function Desktop({ info }: { info: Result<'init'> }) {
  const [prefs, setPrefs] = useState(info.settings)
  const latest = useRef(prefs)
  const [modal, setModal] = useState<Modal>()
  const [landing, setLanding] = useState<Landing>()
  const [question, setQuestion] = useState<Confirm>()
  const [notices, setNotices] = useState<Array<ToastNotice>>([])
  const recent =
    useQuery({
      queryKey: ['index'],
      queryFn: () => call('index', undefined),
      refetchInterval: extension ? 10_000 : false,
    }).data || []
  const active = useQuery({
    queryKey: ['active'],
    queryFn: () => call('active', undefined),
    initialData: info.active,
  }).data
  const hide = useCallback((id: number) => setNotices((ns) => ns.filter((n) => n.id !== id)), [])
  const toast: AppContext['toast'] = useCallback(
    (text, bad, action) => {
      const id = ++serial
      setNotices((ns) => [...ns.filter((n) => n.text !== text), { id, text, bad, action }].slice(-3))
      setTimeout(() => hide(id), bad ? 9600 : 4200)
    },
    [hide],
  )
  const save: AppContext['save'] = useCallback(
    (p) => {
      const next = { ...latest.current, ...p }
      latest.current = next
      setPrefs(next)
      void call('settings', next).catch((error: unknown) => toast('Settings · ' + err(error), true))
    },
    [toast],
  )
  const confirm: AppContext['confirm'] = useCallback(
    (data) =>
      new Promise((resolve) => {
        setQuestion({ ...data, resolve })
      }),
    [],
  )
  const answer = (value: boolean) => {
    question?.resolve(value)
    setQuestion(undefined)
  }
  const open = useCallback(
    (p: Ref, destination?: Landing) => {
      setLanding(destination)
      const current = refOf(p)
      const old = latest.current.tabs
      const tabs = old.some((r) => key(r) === key(current)) ? old : [...old, current].slice(-100)
      save({ current, tabs })
      setModal(undefined)
    },
    [save],
  )
  const inbox = useCallback(() => {
    setLanding(undefined)
    save({ current: null })
    setModal(undefined)
  }, [save])
  const close = useCallback(
    (p: Ref) => {
      const last = latest.current
      const i = last.tabs.findIndex((r) => key(r) === key(p))
      const tabs = last.tabs.filter((r) => key(r) !== key(p))
      const current =
        last.current && key(last.current) === key(p) ? tabs[i] || tabs[i - 1] || null : last.current
      if (last.current && key(last.current) === key(p)) {
        setLanding(undefined)
      }
      save({ tabs, current })
      if (!cache.getQueryData<Result<'active'>>(['active'])?.some((a) => key(a.ref) === key(p))) {
        const l = cache.getQueryData<Result<'local'>>(['local', key(p)])
        if (l?.active) {
          void call('release', { ref: refOf(p), id: l.active }).catch(() => {})
        }
      }
    },
    [save],
  )
  const copy = useCallback(
    (text: string, label = 'Copied') =>
      void call('copy', text)
        .then(() => toast(label))
        .catch((error: unknown) => toast(err(error), true)),
    [toast],
  )
  const browse = useCallback(
    (url: string) => void call('external', url).catch((error: unknown) => toast(err(error), true)),
    [toast],
  )
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const theme = () =>
      (document.documentElement.dataset.theme =
        prefs.theme === 'system'
          ? (extension?.theme() ?? (media.matches ? 'dark' : 'light'))
          : prefs.theme)
    theme()
    media.addEventListener('change', theme)
    window.addEventListener('perch-theme', theme)
    return () => {
      media.removeEventListener('change', theme)
      window.removeEventListener('perch-theme', theme)
    }
  }, [prefs.theme])
  useEffect(
    () =>
      listen((e) => {
        receiveAgent(e)
        if (e.kind === 'toast') {
          toast(e.text)
        }
        if (e.kind === 'open' && e.source === 'inbox') {
          open(e.ref, e.target ?? 'overview')
        } else if (e.kind === 'open') {
          open(e.ref, 'codex')
          setTimeout(() => command('showCodex'), 100)
        }
        if (e.kind === 'command') {
          command(e.command)
        }
      }),
    [open, toast],
  )
  useCommand((name) => {
    if (document.querySelector('dialog[open]') || question) {
      return
    }
    const p = latest.current
    const modalName = modals.find((item) => item === name)
    if (modalName) {
      setModal(modalName)
    }
    if (name === 'inbox') {
      inbox()
    }
    if (name === 'refresh') {
      refresh(p.current)
    }
    if (name === 'close' && p.current) {
      close(p.current)
    }
    if (name === 'nextTab' || name === 'prevTab') {
      const list = [null, ...p.tabs]
      const currentTab = p.current
      const i = currentTab ? p.tabs.findIndex((t) => key(t) === key(currentTab)) + 1 : 0
      const n = list[(i + list.length + (name === 'nextTab' ? 1 : -1)) % list.length]
      if (n) {
        open(n)
      } else {
        inbox()
      }
    }
  })
  useShortcuts(!!prefs.current)
  const current = prefs.current
  return (
    <App.Provider
      value={{
        profile: info.profile,
        version: info.version,
        prefs,
        save,
        recent,
        active,
        open,
        inbox,
        close,
        toast,
        copy,
        browse,
        confirm,
      }}
    >
      <div className="desktop">
        <Top />
        <div className="screen" hidden={!!current}>
          <Boundary>
            <Inbox visible={!current} />
          </Boundary>
        </div>
        {current && (
          <div className="screen">
            <Boundary key={key(current)}>
              <Review target={current} landing={landing} />
            </Boundary>
          </div>
        )}
      </div>
      {modal === 'commands' || modal === 'open' ? (
        <Palette mode={modal} close={() => setModal(undefined)} />
      ) : modal === 'shortcuts' ? (
        <Shortcuts close={() => setModal(undefined)} />
      ) : modal ? (
        <Preferences initial={modal} close={() => setModal(undefined)} />
      ) : null}
      {question && (
        <Dialog
          title={question.title}
          width={450}
          close={() => answer(false)}
          className="confirm"
          footer={
            <>
              <button type="button" className="btn" onClick={() => answer(false)}>
                Cancel
              </button>
              <button
                type="button"
                className={clsx('btn', question.danger ? 'destructive' : 'primary')}
                onClick={() => answer(true)}
              >
                {question.confirm}
              </button>
            </>
          }
        >
          {question.body}
        </Dialog>
      )}
      <Notices notices={notices} hide={hide} />
    </App.Provider>
  )
}
const root = document.getElementById('root')
if (!root) {
  throw new Error('Missing application root.')
}
const renderer = createRoot(root)
let panel = 0
function render() {
  renderer.render(
    <Boundary>
      <QueryClientProvider key={panel} client={cache}>
        <Boot />
      </QueryClientProvider>
    </Boundary>,
  )
}
render()
if (extension) {
  window.addEventListener('perch-reconnect', () => {
    cache.clear()
    panel++
    render()
  })
}
