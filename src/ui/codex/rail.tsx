import { useState } from 'react'
import { useQuery, skipToken } from '@tanstack/react-query'
import { clsx } from 'clsx'
import {
  AlertCircle,
  Archive,
  ArchiveRestore,
  ArrowRight,
  ArrowUpRight,
  BotMessageSquare,
  Copy,
  Ellipsis,
  ExternalLink,
  FileCode2,
  FolderGit2,
  FolderOpen,
  GitBranch,
  LockKeyhole,
  MessageSquare,
  PanelRightClose,
  Pencil,
  Pin,
  Plus,
  RefreshCw,
  SquareTerminal,
  X,
} from 'lucide-react'
import type { AgentSnapshot, ThreadLink } from '../../shared/domain'
import { call, err } from '../api'
import {
  cache,
  command,
  live,
  localChanged,
  short,
  snapshotKey,
  useApp,
  useCodexVersion,
  useTask,
  when,
} from '../core'
import { Dialog, Failure, IconBtn, Loading, Menu, MenuItem, Spinner } from '../components'
import { useReview } from '../reviewContext'
import type { Attachment } from '../reviewContext'
import { Timeline } from './timeline'
import { Composer, Approval } from './composer'
import { useWork, WorkPanel } from './worktree'
import './codex.css'

const labels: Record<AgentSnapshot['state'], string> = {
  idle: 'Ready',
  working: 'Working',
  failed: 'Needs attention',
  released: 'Paused',
  waiting: 'Needs input',
  stopping: 'Stopping',
  starting: 'Starting',
}
type Props = { attachment: Attachment | undefined; clear: () => void; hide: () => void }
function Rename({ t, close }: { t: ThreadLink; close: () => void }) {
  const { refId } = useReview()
  const [name, change] = useState(t.title)
  const { pending, run } = useTask()
  const save = () => {
    if (name.trim()) {
      void run(async () => {
        await call('rename', { ref: refId, id: t.id, title: name.trim() })
        close()
      })
    }
  }
  return (
    <Dialog
      title="Rename thread"
      close={close}
      width={410}
      footer={
        <>
          <button type="button" className="btn" onClick={close} disabled={pending}>
            Cancel
          </button>
          <button type="button" className="btn primary" disabled={pending || !name.trim()} onClick={save}>
            Rename
          </button>
        </>
      }
    >
      <label className="field">
        Thread name
        <input
          data-focus
          maxLength={120}
          value={name}
          onChange={(e) => change(e.target.value)}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              save()
            }
          }}
        />
      </label>
    </Dialog>
  )
}
export function CodexRail({ attachment, clear, hide }: Props) {
  const { pr, refId, local, newer } = useReview()
  const { prefs, copy, confirm } = useApp()
  const codex = useCodexVersion()
  const [renaming, rename] = useState(false)
  const [work, setWork] = useState(false)
  const [loading, setLoading] = useState('')
  const [problem, setProblem] = useState<string>()
  const t = local.threads.find((t) => t.id === local.active && !t.archived)
  const threads = local.threads.filter((t) => !t.archived)
  const archived = local.threads.filter((t) => t.archived)
  const { pending, run } = useTask()
  const id = t?.id
  const active = useQuery({
    queryKey: snapshotKey(id || ''),
    queryFn: id ? () => call('snapshot', { ref: refId, id }) : skipToken,
    staleTime: 0,
  })
  const s = active.data
  const w = local.workspace
  const status = useWork()
  const drift = !!w && w.head !== pr.head
  const working = !!live(s)
  const loaded = !!s && s.state !== 'released' && !!w
  const ready = loaded && !drift && s.head === pr.head && !local.external
  const server = useQuery({
    queryKey: ['catalog', w?.path],
    queryFn: () => call('catalog', refId),
    enabled: loaded,
    staleTime: 300_000,
  })
  const mutating = pending || !!loading
  const blocked = mutating || working
  const model =
    server.data?.models.find((m) => m.id === prefs.model) || server.data?.models.find((m) => m.default)
  async function start(previous?: ThreadLink, update = false, throughTurn?: string) {
    if (blocked || newer) {
      return
    }
    setProblem(undefined)
    setLoading(
      throughTurn
        ? 'Continuing from saved history…'
        : drift && update
          ? 'Updating checkout…'
          : !w
            ? 'Fetching the PR and creating a worktree…'
            : previous
              ? 'Resuming thread…'
              : 'Starting thread…',
    )
    try {
      if (update && drift) {
        await call('update', { ref: refId, head: pr.head })
      }
      const snap = await call('start', {
        ref: refId,
        head: local.external && drift && !update ? w.head : pr.head,
        id: previous?.id,
        throughTurn,
        model: model?.id || prefs.model || undefined,
      })
      cache.setQueryData(snapshotKey(snap.id), snap)
      localChanged(refId)
    } catch (error) {
      setProblem(err(error))
    } finally {
      setLoading('')
    }
  }
  async function continueReview() {
    const through = s?.handoff?.throughTurn
    if (!through || !t || blocked) {
      return
    }
    if (
      await confirm({
        title: 'Continue in a new thread?',
        body: (
          <div className="stack">
            <strong>{t.title}</strong>
            <p>
              Perch will copy the conversation through the last completed turn. Your original thread stays
              available. Later messages are separate.
            </p>
            <p>
              Finish any work in the other client first. Both threads share this PR’s worktree and review
              drafts.
            </p>
          </div>
        ),
        confirm: 'Create continuation',
      })
    ) {
      await start(t, false, through)
    }
  }
  async function update() {
    if (
      await confirm({
        title: 'Update worktree to ' + short(pr.head) + '?',
        body: (
          <div className="stack">
            <p>
              Perch will switch the managed checkout from {w && short(w.head)} to the new PR head. Only a
              clean checkout can be updated.
            </p>
            <p>
              {t
                ? 'Resume “' + t.title + '” on the latest code.'
                : 'Start a conversation on the latest code.'}
            </p>
          </div>
        ),
        confirm: 'Update and continue',
      })
    ) {
      await start(t, true)
    }
  }
  async function handoff(mode: 'desktop' | 'cli') {
    if (!id || working) {
      return
    }
    if (local.external && mode === 'desktop') {
      await run(() => call('handoff', { ref: refId, id }))
      return
    }
    if (
      !(await confirm({
        title: mode === 'desktop' ? 'Open this thread in ChatGPT?' : 'Continue in the Codex CLI?',
        body: (
          <div className="stack">
            <strong>{t?.title}</strong>
            <p>
              Perch will release the thread and protect its worktree from cleanup. Finish the turn there
              before resuming here.
            </p>
            <small>
              Perch’s local draft tools and approval controls are available inside Perch. The external
              client has its own permissions.
            </small>
          </div>
        ),
        confirm: mode === 'desktop' ? 'Open in ChatGPT' : 'Copy resume command',
      }))
    ) {
      return
    }
    await run(
      () => call(mode === 'desktop' ? 'handoff' : 'handoffCLI', { ref: refId, id }),
      mode === 'cli' ? 'Copied codex resume command' : undefined,
    )
  }
  async function archive(thread: ThreadLink) {
    if (
      !thread.archived &&
      !(await confirm({
        title: 'Archive this thread?',
        body:
          '“' +
          thread.title +
          '” will move to your Codex archive. The shared worktree and drafts stay with the PR.',
        confirm: 'Archive',
      }))
    ) {
      return
    }
    void run(
      async () => {
        await call('archive', { ref: refId, id: thread.id, archived: !thread.archived })
      },
      thread.archived ? 'Thread restored' : 'Thread archived',
    )
  }
  const hasLocal = !!status.data?.modified.length || !!status.data?.commits
  const closeRail = <IconBtn label="Hide Codex" size={15} icon={PanelRightClose} onClick={hide} />
  const attachmentCard = attachment && (
    <div className="attach-pill">
      <FileCode2 size={14} />
      <span className="ellipsis">{attachment.label}</span>
      <IconBtn label="Remove attachment" icon={X} size={13} onClick={clear} />
    </div>
  )
  return (
    <>
      <header className="chat-header">
        <h4>Codex</h4>
        {local.threads.length > 0 && (
          <Menu
            label="Switch review thread"
            align="start"
            width={272}
            trigger={<span className="ellipsis">{t?.title || 'Threads'}</span>}
            caret
            btn="thread-switch"
          >
            <h4>Review threads</h4>
            {threads.map((thread) => (
              <MenuItem
                title={thread.title}
                key={thread.id}
                active={thread.id === id}
                hint={when(thread.updated)}
                disabled={blocked || drift || !!newer || (local.external && thread.id !== id)}
                icon={MessageSquare}
                onClick={() => void start(thread)}
              >
                {thread.title}
              </MenuItem>
            ))}
            <hr />
            <MenuItem
              icon={Plus}
              disabled={blocked || drift || !!newer || local.external}
              onClick={() => void start()}
            >
              New empty thread
            </MenuItem>
            {!!archived.length && (
              <>
                <hr />
                <h4>Archived · Select to restore</h4>
                {archived.map((thread) => (
                  <MenuItem
                    key={thread.id}
                    disabled={blocked || local.external}
                    icon={ArchiveRestore}
                    onClick={() => void archive(thread)}
                  >
                    {thread.title}
                  </MenuItem>
                ))}
              </>
            )}
          </Menu>
        )}
        <div className="grow" />
        {t && (
          <IconBtn
            label="New empty thread"
            icon={Plus}
            disabled={blocked || drift || !!newer || local.external}
            onClick={() => void start()}
          />
        )}
        {!!(t || w) && (
          <Menu label="Codex thread actions" trigger={<Ellipsis size={16} />} width={236}>
            {t && (
              <>
                <MenuItem icon={Pencil} disabled={blocked || local.external} onClick={() => rename(true)}>
                  Rename thread
                </MenuItem>
                <MenuItem icon={Copy} onClick={() => copy(t.id, 'Thread ID copied')}>
                  Copy thread ID
                </MenuItem>
                <MenuItem
                  icon={ExternalLink}
                  disabled={blocked || !w}
                  onClick={() => void handoff('desktop')}
                >
                  Open in ChatGPT
                </MenuItem>
                <MenuItem
                  icon={SquareTerminal}
                  disabled={blocked || local.external || !w}
                  onClick={() => void handoff('cli')}
                >
                  Continue in CLI
                </MenuItem>
                {loaded && (
                  <MenuItem
                    icon={LockKeyhole}
                    disabled={blocked}
                    onClick={() => void run(() => call('release', { ref: refId, id: t.id }))}
                  >
                    Release thread
                  </MenuItem>
                )}
                <hr />
              </>
            )}
            {w && (
              <>
                <MenuItem icon={FolderGit2} onClick={() => setWork(true)}>
                  Inspect local changes
                </MenuItem>
                <MenuItem icon={FolderOpen} onClick={() => void run(() => call('reveal', refId))}>
                  Show in Finder
                </MenuItem>
                <MenuItem
                  icon={Pin}
                  active={w.pinned}
                  onClick={() => void run(() => call('pin', { ref: refId, pin: !w.pinned }))}
                >
                  Pin worktree
                </MenuItem>
              </>
            )}
            <MenuItem icon={GitBranch} onClick={() => command('workspaces')}>
              Manage worktrees
            </MenuItem>
            {t && (
              <>
                <hr />
                <MenuItem
                  icon={Archive}
                  disabled={blocked || local.external}
                  onClick={() => void archive(t)}
                >
                  Archive thread
                </MenuItem>
              </>
            )}
          </Menu>
        )}
        {closeRail}
      </header>
      {w && (
        <div className="chat-status">
          <button
            type="button"
            className={clsx('checkout-link', hasLocal && 'dirty')}
            title={'Inspect worktree · ' + w.path}
            onClick={() => setWork(true)}
          >
            <FolderGit2 size={13} />
            {hasLocal
              ? (status.data?.modified.length || 0) +
                ' changed' +
                (status.data?.commits ? ' · ' + status.data.commits + ' ahead' : '')
              : short(w.head)}
            {w.pinned && <Pin size={11} />}
          </button>
          <div className="grow" />
          {t && (
            <>
              {' '}
              {working ? (
                <span className="row accent">
                  <Spinner size={12} />
                  {s && labels[s.state]}
                </span>
              ) : (
                <button
                  type="button"
                  className="link"
                  disabled={blocked}
                  onClick={() => void handoff('desktop')}
                >
                  Open in ChatGPT
                  <ArrowUpRight size={12} />
                </button>
              )}
            </>
          )}
        </div>
      )}
      {problem && (
        <div className="chat-failure">
          <Failure compact error={problem} />
          <IconBtn label="Dismiss Codex error" icon={X} size={13} onClick={() => setProblem(undefined)} />
        </div>
      )}
      {active.error && <Failure error={active.error} retry={() => active.refetch()} />}
      {t && s ? (
        <Timeline snapshot={s} connected={loaded} />
      ) : id && active.isPending ? (
        <Loading label="Reading conversation…" />
      ) : null}
      {!t && !loading && (
        <div className="agent-onboarding">
          <div className="agent-emblem">
            <BotMessageSquare size={24} />
          </div>
          <h2>Review with Codex</h2>
          <p>Ask questions, test changes and add inline drafts to your review.</p>
          <div className="checkout-intro">
            <div className="row">
              <GitBranch size={14} />
              <code className="ellipsis">{pr.headName}</code>
              <span className="grow" />
              <code>{short(pr.head)}</code>
            </div>
            <p>
              {w
                ? 'Uses this PR’s existing worktree.'
                : 'Starting creates a dedicated Git worktree on this Mac.'}{' '}
              Codex can edit files and run commands there.
            </p>
            <p>Review untrusted code carefully. Publishing a comment requires your approval.</p>
          </div>
          {attachmentCard}
          {!drift && !newer && (
            <button
              type="button"
              className="btn primary lg"
              onClick={() => void start()}
              disabled={blocked || local.external}
            >
              <MessageSquare size={15} />
              Start Codex review
            </button>
          )}
          {codex.data === null && (
            <small>
              Install the Codex CLI and run <code>codex login</code>.
            </small>
          )}
        </div>
      )}
      {s?.error && <Failure error={s.error} />}
      {server.error && loaded && <Failure error={server.error} retry={() => server.refetch()} />}
      {s?.question && <Approval key={s.question.id} question={s.question} id={s.id} />}
      {loading ? (
        <div className="chat-bottom">
          <Loading label={loading} />
        </div>
      ) : working || (ready && !newer) ? (
        s && (
          <Composer key={s.id} session={s} catalog={server.data} attachment={attachment} clear={clear} />
        )
      ) : newer ? (
        <div className="chat-bottom">
          <div className="notice">
            <AlertCircle size={14} />
            Load the latest PR revision to continue with Codex.
          </div>
        </div>
      ) : t && s?.handoff && local.external ? (
        <div className="chat-bottom handoff-choice">
          {attachmentCard}
          <div className="row">
            <LockKeyhole size={14} />
            <strong>Original thread is in use</strong>
          </div>
          <div className="sub">
            ChatGPT or the CLI can keep a thread open in the background.
            {s.handoff.unavailable
              ? ' The latest history is unavailable.'
              : s.handoff.skipped
                ? ' A continuation skips unfinished turns.'
                : s.handoff.throughTurn
                  ? ' You can continue from the last completed turn.'
                  : ' No completed turn is available to copy.'}{' '}
            To keep the same thread, quit the other client when it’s safe and retry.
          </div>
          <div className="handoff-options">
            <button type="button" className="btn sm" disabled={blocked} onClick={() => void start(t)}>
              <RefreshCw size={13} />
              Retry original
            </button>
            {s.handoff.throughTurn && (
              <button
                type="button"
                className="btn sm primary"
                disabled={blocked}
                onClick={() => void continueReview()}
              >
                <GitBranch size={13} />
                Continue in new thread
              </button>
            )}
          </div>
        </div>
      ) : drift && !(local.external && t) ? (
        <div className="chat-bottom stack">
          <div className="sub">
            Your checkout is at {short(w.head)}. The PR is now at {short(pr.head)}.
          </div>
          <button
            type="button"
            className="btn primary"
            onClick={() => void update()}
            disabled={blocked || local.external}
          >
            <RefreshCw size={14} />
            Update worktree and continue
          </button>
          {local.external && (
            <button type="button" className="link" onClick={() => command('workspaces')}>
              End handoff in Worktrees
            </button>
          )}
        </div>
      ) : t ? (
        <div className="chat-bottom stack">
          {attachmentCard}
          <div className="sub">
            {local.external
              ? 'Finish your turn in the other client before continuing.' +
                (drift ? ' Resume first, then update the checkout.' : '')
              : !w
                ? 'Resume to recreate this PR’s worktree. Your conversation is saved.'
                : 'Continue the saved conversation on this PR.'}
          </div>
          <button type="button" className="btn primary" disabled={blocked} onClick={() => void start(t)}>
            <ArrowRight size={14} />
            Resume in Perch
          </button>
        </div>
      ) : null}
      {renaming && t && <Rename t={t} close={() => rename(false)} />}
      {work && w && <WorkPanel close={() => setWork(false)} busy={working} />}
    </>
  )
}
