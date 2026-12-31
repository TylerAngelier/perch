import { inChatGPT, extension, agentName } from './surface'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { clsx } from 'clsx'
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  Copy,
  Ellipsis,
  ExternalLink,
  FilePenLine,
  GitBranch,
  GitCommitHorizontal,
  Inbox,
  Keyboard,
  MessageCircle,
  PanelRight,
  RefreshCw,
} from 'lucide-react'
import { useComparison } from './diff/useComparison'
import { fullPR, key, urlFor } from '../shared/domain'
import { useOptimisticSelect } from './optimistic'
import type { Activity, Conversation, DiffScope, Draft, Pull, Ref } from '../shared/domain'
import { call, err } from './api'
import { cache, command, q, refresh, short, useApp, useCommand, useLocal } from './core'
import {
  Avatar,
  CI,
  Delta,
  Failure,
  IconBtn,
  Loading,
  Menu,
  MenuItem,
  Resize,
  Spinner,
  Status,
  checkState,
} from './components'
import { ReviewData, anchorOf } from './reviewContext'
import type { View, FocusEditor, Jump, OverviewTarget } from './reviewContext'
import type { Attachment } from './surface'
import { Changes } from './diff/changes'
import { Checks, Overview } from './overview'
import { Finish } from './drafts/finish'
import { DraftDialog } from './drafts/editor'
import type { Landing } from './core'
import { CodexRail } from './codex/rail'
import './review.css'

export function Review({ target, landing }: { target: Ref; landing: Landing | undefined }) {
  const { prefs, inbox, browse, profile } = useApp()
  const details = useQuery({
    queryKey: q(target, 'pull'),
    queryFn: () => call('pull', target),
    staleTime: 20_000,
    refetchInterval: prefs.autoRefresh ? 60_000 : false,
    refetchOnWindowFocus: prefs.autoRefresh,
  })
  const local = useLocal(target)
  if ((details.error && !details.data) || (local.error && !local.data)) {
    return (
      <div className="error-page">
        <Failure error={details.error || local.error} retry={() => refresh(target)} />
        <div className="row">
          <button type="button" className="btn" onClick={inbox}>
            <ArrowLeft size={15} />
            Inbox
          </button>
          <button type="button" className="btn" onClick={() => browse(urlFor(target, profile.host))}>
            Open on GitHub
            <ArrowUpRight size={14} />
          </button>
        </div>
      </div>
    )
  }
  if (!details.data || !local.data) {
    return <Loading label={'Opening ' + target.repo + ' #' + target.number + '…'} />
  }
  return (
    <Workspace
      target={target}
      landing={landing}
      latest={details.data}
      local={local.data}
      syncing={details.isFetching}
      error={details.error}
    />
  )
}
function reviewPage(landing?: Landing): OverviewTarget | 'files' | 'checks' {
  if (!landing || landing === 'overview' || landing === 'discussion') {
    return { section: landing ?? 'overview' }
  }
  // An explicit file, comparison, draft or agent request opens alongside the diff.
  return landing === 'checks' ? 'checks' : 'files'
}
function Workspace({
  target,
  landing,
  latest,
  local,
  syncing,
  error,
}: {
  target: Ref
  landing: Landing | undefined
  latest: Pull
  local: NonNullable<ReturnType<typeof useLocal>['data']>
  syncing: boolean
  error: Error | null
}) {
  const { prefs, save, copy, browse, toast, active, inbox, profile } = useApp()
  const [pinned, pin] = useState(latest)
  const newer = latest.head !== pinned.head || latest.base !== pinned.base ? latest : undefined
  const pr = newer ? pinned : latest
  const [page, navigate] = useState(() => reviewPage(landing))
  const tab = typeof page === 'string' ? page : 'overview'
  const setTab = useCallback((view: View) => navigate(reviewPage(view)), [])
  const [jump, setJump] = useState<Jump>()
  const activeFileRef = useRef<string | undefined>(undefined)
  const [chat, setChat] = useState(landing === 'codex' || active.some((a) => key(a.ref) === key(target)))
  const [attachment, attach] = useState<Attachment>()
  const [finish, showFinish] = useState(landing === 'drafts')
  const [editor, editDraft] = useState<FocusEditor>()
  const [reattach, move] = useState<Draft>()
  const [width, setWidth] = useState(window.innerWidth)
  const agent = active.find((a) => key(a.ref) === key(target))
  const refId = target
  const activity = useQuery({
    queryKey: q(target, 'activity'),
    select: useOptimisticSelect<Activity>(q(target, 'activity')),
    queryFn: () => call('activity', target),
    refetchInterval: prefs.autoRefresh ? 90_000 : false,
  })
  const checks = useQuery({
    queryKey: q(target, 'checks', pr.head),
    queryFn: () => call('checks', { ref: target, head: pr.head }),
    refetchInterval: (x) =>
      prefs.autoRefresh
        ? x.state.data?.checks.some((c) => checkState(c.status) === 'wait')
          ? 30_000
          : 120_000
        : false,
  })
  const commits = useQuery({
    queryKey: q(target, 'commits', pr.head),
    queryFn: () => call('commits', target),
    staleTime: 300_000,
  })
  const initial = typeof landing === 'object' ? landing : undefined
  const { selectScope, ...comparison } = useComparison(
    target,
    pr,
    activity.data,
    !!newer,
    initial?.head === pr.head ? initial.scope : fullPR,
  )
  useEffect(() => {
    if (initial && initial.head !== pr.head) {
      toast('This PR changed since the inbox synced. Choose a comparison for this revision.')
    }
  }, [initial, pr.head, toast])
  // Reopening the same PR leaves its local drafts mounted. An explicit Files
  // link also exits the repository reader and resets any narrower comparison.
  const [opened, setOpened] = useState(target)
  if (opened !== target) {
    setOpened(target)
    if (landing === 'files' || landing === 'checks' || landing === 'overview') {
      navigate(reviewPage(landing))
    }
    if (landing === 'files') {
      selectScope(fullPR)
      setJump({ path: '' })
    }
  }
  const { scope } = comparison
  const drafts = local.drafts.comments
  const ready = drafts.filter((d) => d.kind === 'comment').length
  const threads = activity.data?.threads || []
  const unresolved = threads.filter((t) => !t.resolved).length
  const ci = checks.data?.checks || []
  const failed = ci.filter((c) => checkState(c.status) === 'fail').length
  const waiting = ci.filter((c) => checkState(c.status) === 'wait').length
  const passed = ci.filter((c) => checkState(c.status) === 'pass').length
  const status = failed
    ? 'failure'
    : waiting
      ? 'pending'
      : passed
        ? 'success'
        : ci.length
          ? 'skipped'
          : checks.isPending
            ? 'pending'
            : null
  const label = failed
    ? failed + ' failed'
    : waiting
      ? waiting + ' pending'
      : passed
        ? passed + ' passed'
        : ci.length
          ? ci.length + ' skipped'
          : checks.isPending
            ? 'Checking…'
            : checks.error
              ? 'Checks unavailable'
              : 'No checks'
  const setScope = useCallback(
    (scope: DiffScope) => {
      selectScope(scope)
      setTab('files')
      setJump(undefined)
      move(undefined)
    },
    [selectScope, setTab],
  )
  const setCommit = (sha?: string) => setScope(sha ? { kind: 'commit', sha } : fullPR)
  const go = useCallback(
    (j: Jump, destination: DiffScope = fullPR) => {
      setTab('files')
      selectScope(destination)
      setJump({ ...j, token: Date.now() })
      showFinish(false)
      editDraft(undefined)
    },
    [selectScope, setTab],
  )
  const chooseThread = useCallback(
    (t: Conversation) => {
      const anchor = anchorOf(t)
      if (anchor) {
        go({ ...anchor, thread: t.id })
      } else {
        navigate({ section: 'discussion', thread: t.id })
      }
    },
    [go],
  )
  const ask = useCallback((a: Attachment) => {
    showFinish(false)
    editDraft(undefined)
    setChat(true)
    attach(a)
    if (a.anchor) {
      setJump({ ...a.anchor, token: Date.now() })
    }
  }, [])
  const moveDraft = useCallback(
    (d?: Draft) => {
      move(d)
      if (d) {
        showFinish(false)
        editDraft(undefined)
        go({ path: d.anchor?.path || '' })
      }
    },
    [go],
  )
  const refreshHead = () => {
    pin(latest)
    attach(undefined)
    selectScope(fullPR)
    setJump(undefined)
    setTab('files')
    move(undefined)
  }
  // Retain the most recent metadata for this revision when a newer head arrives.
  if (!newer && latest !== pinned) {
    pin(latest)
  }
  const { repo, number } = target
  useEffect(() => {
    if (!newer) {
      void call('seen', { ref: { repo, number }, updated: latest.updated })
        .then(() => cache.invalidateQueries({ queryKey: ['index'] }))
        .catch((error_: unknown) => toast(err(error_), true))
    }
  }, [latest.updated, repo, number, newer, toast])
  useEffect(() => {
    const onSize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', onSize)
    return () => window.removeEventListener('resize', onSize)
  }, [])
  useEffect(() => {
    document.title = pr.title + ' · ' + pr.repo + ' #' + pr.number + ' — Perch'
    return () => {
      document.title = 'Perch'
    }
  }, [pr.title, pr.repo, pr.number])
  const fileCommand = useRef<'find' | 'filterFiles' | undefined>(undefined)
  // An Enterprise file list may arrive long after the first shortcut. Wait for
  // the viewer's command listeners and cancel if the reviewer has moved on.
  useEffect(() => {
    const pending = fileCommand.current
    if (!pending || (tab === 'files' && comparison.files.isPending)) {
      return
    }
    fileCommand.current = undefined
    if (tab === 'files' && comparison.files.data?.files.length) {
      command(pending)
    }
  }, [tab, comparison.files.isPending, comparison.files.data])
  useCommand((cmd) => {
    if (document.querySelector('dialog[open]')) {
      return
    }
    if (cmd === 'overview' || cmd === 'files' || cmd === 'discussion' || cmd === 'checks') {
      setTab(cmd)
    } else if (cmd === 'find' || cmd === 'filterFiles') {
      if (tab !== 'files' || comparison.files.isPending) {
        setTab('files')
        fileCommand.current = cmd
      }
    } else if (cmd === 'finish') {
      showFinish(true)
    } else if (cmd === 'codex') {
      setChat((v) => !v)
    } else if (cmd === 'showCodex') {
      setChat(true)
    } else if (cmd === 'copyURL') {
      copy(urlFor(pr, profile.host), 'PR link copied')
    } else if (cmd === 'browser') {
      browse(urlFor(pr, profile.host))
    } else if (cmd === 'escape') {
      if (reattach) {
        move(undefined)
      } else if (tab !== 'files') {
        inbox()
      } else {
        command('diffEscape')
      }
    }
  })
  const nav = [
    ['overview', 'Overview', null],
    ['files', 'Files', pr.changedFiles],
    ['checks', 'Checks', ci.length || null],
  ] as const
  const expanded = chat && Math.min(prefs.chatWidth, width * 0.51)
  const selectedCommit = scope.kind === 'commit' ? scope.sha : pr.head
  return (
    <ReviewData.Provider
      value={{
        refId,
        activeFileRef,
        pr,
        newer,
        ...comparison,
        commits,
        checks,
        activity,
        setScope,
        setCommit,
        local,
        tab,
        setTab,
        jump,
        go,
        ask,
        chooseThread,
        moveDraft,
        reattach,
        finish: () => showFinish(true),
        editDraft,
      }}
    >
      {extension && <extension.Tools />}
      {chat && extension && (
        <extension.Ask
          attachment={attachment}
          close={() => {
            setChat(false)
            attach(undefined)
          }}
        />
      )}
      <section className="review-shell">
        <div className="pr-header">
          <div className="spaced pr-heading">
            <h1 title={pr.title} className="grow">
              <span className="ellipsis">{pr.title}</span> <span className="pr-number">#{pr.number}</span>
            </h1>
            <div className="row shrink0">
              {extension && <extension.Resume pull={pr} />}
              <button
                type="button"
                className={clsx('btn toggle-chat', chat && 'active')}
                title={inChatGPT ? 'Ask ChatGPT' : 'Toggle Codex  C'}
                aria-label={inChatGPT ? 'Ask ChatGPT' : agentName}
                aria-pressed={chat}
                onClick={() => setChat((c) => !c)}
              >
                {agent ? <Spinner size={14} /> : <PanelRight size={15} />}
                <span>{inChatGPT ? 'Ask ChatGPT' : agentName}</span>
                {agent?.state === 'waiting' && <i className="unread" />}
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => showFinish(true)}
                title="Finish review  ⌘⇧↵"
              >
                Finish review{ready > 0 && <span className="count">{ready}</span>}
                <ChevronDown size={14} />
              </button>
            </div>
          </div>
          <div className="spaced pr-topline">
            <div className="row metadata min0">
              <Status item={pr} />
              <span className="row author-by">
                <Avatar name={pr.author} size={24} />
                <span className="ellipsis">{pr.author}</span>
              </span>
              <button
                type="button"
                className="bare repo-btn"
                onClick={() => browse(urlFor(pr, profile.host))}
                title="Open on GitHub"
              >
                <span className="ellipsis">{pr.repo}</span>

                <ArrowUpRight size={12} />
              </button>
              <button
                type="button"
                className="bare branch"
                title={'Copy branch ' + pr.headName}
                onClick={() => copy(pr.headName, 'Branch name copied')}
              >
                <GitBranch size={13} />
                <span className="ellipsis">{pr.headName}</span>
                <ArrowRight size={12} />
                <span className="ellipsis">{pr.baseName}</span>
              </button>
            </div>
            <div className="row pr-top-actions">
              <IconBtn
                label="Copy PR link"
                icon={Copy}
                size={14}
                onClick={() => copy(urlFor(pr, profile.host), 'PR link copied')}
              />
              <IconBtn
                label="Refresh from GitHub  ⌘R"
                size={14}
                icon={RefreshCw}
                className={syncing ? 'refreshing' : ''}
                disabled={syncing}
                onClick={() => refresh(target)}
              />
              <Menu label="PR actions" trigger={<Ellipsis size={16} />}>
                <MenuItem icon={ExternalLink} onClick={() => browse(urlFor(pr, profile.host))}>
                  Open on GitHub
                </MenuItem>
                <MenuItem icon={Copy} onClick={() => copy(pr.head)}>
                  Copy head SHA
                </MenuItem>
                <MenuItem icon={GitBranch} onClick={() => copy(pr.headName)}>
                  Copy branch name
                </MenuItem>
                {pr.canEdit && (
                  <MenuItem
                    icon={FilePenLine}
                    onClick={() => {
                      setTab('overview')
                      setTimeout(() => command('editPR'), 120)
                    }}
                  >
                    Edit title and description
                  </MenuItem>
                )}
                <hr />
                <MenuItem icon={Inbox} onClick={inbox} hint="I">
                  Inbox
                </MenuItem>
              </Menu>
            </div>
          </div>
          <div className="spaced review-nav">
            <nav>
              {nav.map(([id, title, n]) => (
                <button
                  type="button"
                  key={id}
                  className={clsx(id === tab && 'selected')}
                  data-tab={id}
                  aria-current={id === tab ? 'page' : undefined}
                  onClick={() => setTab(id)}
                >
                  {title}
                  {n !== null && <span className="count">{n}</span>}
                </button>
              ))}
            </nav>
            <div className="row">
              {!!drafts.length && (
                <button type="button" className="btn sm ghost" onClick={() => showFinish(true)}>
                  <FilePenLine size={14} />
                  {drafts.length} local
                </button>
              )}
              <button
                type="button"
                className={'ci-summary ' + checkState(status)}
                onClick={() => setTab('checks')}
              >
                <CI value={status} />
                {label}
              </button>
              <Delta item={pr} />
            </div>
          </div>
        </div>
        {error && <Failure compact error={error} retry={() => refresh(target)} />}
        {newer && (
          <div className="notice banner">
            <AlertCircle size={15} />
            <span className="grow">
              {newer.head !== pr.head ? 'New commits are available.' : 'The base branch changed.'} You’re
              reviewing {short(pr.head)}. Your drafts are saved.
            </span>
            <button type="button" className="btn sm" onClick={refreshHead}>
              Load latest {short(newer.head)}
            </button>
          </div>
        )}
        {reattach && (
          <div className="notice info banner">
            <FilePenLine size={15} />
            <div className="grow ellipsis">
              Choose a line or range to reattach “{reattach.body.slice(0, 90)}”
            </div>
            <button type="button" className="btn sm" onClick={() => move(undefined)}>
              Cancel
            </button>
          </div>
        )}
        <div className="review-columns">
          <div className="review-body">
            <div className="file-screen" hidden={tab !== 'files'}>
              <Changes />
            </div>
            {typeof page !== 'string' && <Overview target={page} />}
            {tab === 'checks' && <Checks />}
          </div>
          {chat && !inChatGPT && (
            <aside className="codex-rail" style={{ width: expanded || undefined }}>
              <Resize
                label="Resize Codex"
                reverse
                min={315}
                max={Math.min(width * 0.51, 900)}
                value={expanded || prefs.chatWidth}
                onChange={(chatWidth) => save({ chatWidth })}
              />
              <CodexRail
                attachment={attachment}
                clear={() => attach(undefined)}
                hide={() => setChat(false)}
              />
            </aside>
          )}
        </div>
        <footer className="statusbar">
          <button
            type="button"
            className="bare"
            onClick={() => copy(selectedCommit, 'Commit SHA copied')}
            title={selectedCommit}
          >
            <GitCommitHorizontal size={14} />
            <code>{short(selectedCommit)}</code>
          </button>
          <span className="sep" />
          <button
            type="button"
            className="bare"
            onClick={() => navigate({ section: unresolved ? 'unresolved' : 'discussion' })}
          >
            <MessageCircle size={13} />
            {unresolved} unresolved
          </button>
          <button type="button" className="bare" onClick={() => showFinish(true)}>
            <FilePenLine size={13} />
            {drafts.length} local
          </button>
          {agent && (
            <button type="button" className="bare accent" onClick={() => setChat(true)}>
              <Spinner size={12} />
              Codex {agent.state === 'waiting' ? 'needs input' : agent.state}
            </button>
          )}
          <span className="grow" />
          {tab === 'files' && (
            <>
              <span className="diff-hint">
                <kbd>J</kbd> <kbd>K</kbd> Files
              </span>
              <span className="diff-hint">
                <kbd>N</kbd> <kbd>P</kbd> Hunks
              </span>
              <span className="nav-hint">
                <kbd>⌘ [</kbd> Back
              </span>
              <span className="nav-hint">
                <kbd>⌘ ]</kbd> Forward
              </span>
            </>
          )}
          <button type="button" className="bare" onClick={() => command('shortcuts')}>
            <Keyboard size={14} /> Shortcuts
          </button>
        </footer>
        {finish && <Finish close={() => showFinish(false)} />}
        {editor && <DraftDialog data={editor} close={() => editDraft(undefined)} />}
      </section>
    </ReviewData.Provider>
  )
}
