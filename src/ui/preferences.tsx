import { inChatGPT } from './surface'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { clsx } from 'clsx'
import {
  Check,
  Copy,
  FolderGit2,
  FolderOpen,
  GitPullRequest,
  HardDrive,
  Keyboard,
  Laptop,
  Moon,
  Pin,
  PinOff,
  RefreshCw,
  Settings2,
  ShieldCheck,
  Sun,
  Trash2,
  UserRound,
} from 'lucide-react'
import { key, repoName } from '../shared/domain'
import { Avatar, Dialog, Failure, IconBtn, Loading, Spinner } from './components'
import { call } from './api'
import type { Result } from './api'
import { command, fullDate, refOf, short, size, useApp, useCodexVersion, useTask, when } from './core'
import { Brand } from './brand'
import './preferences.css'
import { HostPicker } from './host'

function Option({
  title,
  description,
  on,
  toggle,
}: {
  title: string
  description: ReactNode
  on: boolean
  toggle: (v: boolean) => void
}) {
  return (
    <div className="option">
      <div className="grow">
        <strong>{title}</strong>
        <div className="sub">{description}</div>
      </div>
      <button
        type="button"
        className={clsx('switch', on && 'on')}
        role="switch"
        aria-checked={on}
        aria-label={title}
        onClick={() => toggle(!on)}
      >
        <span />
      </button>
    </div>
  )
}
function General() {
  const codex = useCodexVersion()
  const { profile, version, prefs, save } = useApp()
  return (
    <div className="preference-content">
      <h3>Appearance</h3>
      <div className="theme-options">
        {(
          [
            ['system', 'System', Laptop],
            ['light', 'Light', Sun],
            ['dark', 'Dark', Moon],
          ] as const
        ).map(([k, label, Icon]) => (
          <button
            type="button"
            className={clsx('choice', prefs.theme === k && 'chosen')}
            aria-pressed={prefs.theme === k}
            onClick={() => save({ theme: k })}
            key={k}
          >
            <Icon size={17} />
            {label}
            {prefs.theme === k && <Check size={14} />}
          </button>
        ))}
      </div>
      <h3>Diff viewer</h3>
      <div className="option">
        <div className="grow">
          <strong>Layout</strong>
        </div>
        <div className="segment">
          {(['unified', 'split'] as const).map((k) => (
            <button
              type="button"
              key={k}
              className={prefs.style === k ? 'selected' : ''}
              onClick={() => save({ style: k })}
            >
              {k === 'split' ? 'Split' : 'Unified'}
            </button>
          ))}
        </div>
      </div>
      <Option
        title="Wrap long lines"
        description="Fit code within each column."
        on={prefs.wrap}
        toggle={(wrap) => save({ wrap })}
      />
      <Option
        title="Ignore whitespace"
        description="Recompute visible diffs without indentation and trailing-space changes."
        on={prefs.ignoreWhitespace}
        toggle={(ignoreWhitespace) => save({ ignoreWhitespace })}
      />
      <Option
        title="Fold generated files"
        description="Start with lockfiles, snapshots and generated assets collapsed."
        on={prefs.hideGenerated}
        toggle={(hideGenerated) => save({ hideGenerated })}
      />
      {!inChatGPT && (
        <>
          <Option
            title="Use the TypeScript language server"
            description="For JavaScript and TypeScript, use an installed native server when an existing Perch checkout matches the revision. Other lookups use the local structural index."
            on={prefs.semanticNavigation}
            toggle={(semanticNavigation) => save({ semanticNavigation })}
          />
          <h3>Desktop</h3>
          <Option
            title="Codex notifications"
            description="When Perch is in the background, notify me when a turn finishes or needs attention."
            on={prefs.notify}
            toggle={(notify) => save({ notify })}
          />
        </>
      )}
      <div className="stack box">
        <div className="row">
          <Brand size={18} />
          <strong>Perch {version}</strong>
        </div>
        <div className="sub">
          {profile.gh}
          <br />
          {inChatGPT
            ? 'ChatGPT extension'
            : codex.isPending
              ? 'Checking Codex CLI…'
              : codex.data || 'Codex CLI was not detected.'}
        </div>
        <p className="sub">
          {inChatGPT
            ? 'The extension stores drafts separately from standalone Perch. ChatGPT can read opened revisions and save draft comments. You submit reviews from Perch.'
            : 'Reviews and conversations stay on this Mac until you publish to GitHub or send a message to Codex.'}
        </p>
      </div>
    </div>
  )
}
const split = (s: string) => [...new Set(s.split(/[\s,]+/).filter(Boolean))]
function GitHub() {
  const { profile, prefs, save, toast } = useApp()
  const [repos, setRepos] = useState(prefs.repos.join('\n'))
  const [orgs, setOrgs] = useState(prefs.orgs.join('\n'))
  const names = split(repos),
    groups = split(orgs)
  const modified = names.join(' ') !== prefs.repos.join(' ') || groups.join(' ') !== prefs.orgs.join(' ')
  const bad =
    names.find((s) => !repoName.safeParse(s).success) || groups.find((s) => !/^[\w.-]{1,120}$/.test(s))
  const large = names.length > 100 || groups.length > 50
  return (
    <div className="preference-content">
      <h3>GitHub account</h3>
      <div className="row account">
        <Avatar size={34} name={profile.login} />
        <div>
          <strong>{profile.name}</strong>
          <div className="sub">
            @{profile.login} · {profile.host}
          </div>
        </div>
      </div>
      <HostPicker current={profile.host} />
      <p className="sub">
        {inChatGPT
          ? 'Each host and account has its own drafts, chat links and settings. To change accounts, run '
          : 'Each host and account has its own drafts, chats, worktrees and settings. To change accounts on this host, quit Perch, run '}
        <code>gh auth switch --hostname {profile.host}</code>
        {inChatGPT ? ' and reopen this panel.' : ' and reopen.'}
      </p>
      <Option
        title="Refresh automatically"
        description="Keep Inbox up to date in the background and refresh visible PRs, including running checks."
        on={prefs.autoRefresh}
        toggle={(autoRefresh) => save({ autoRefresh })}
      />
      <h3>Inbox scope</h3>
      <p className="sub">
        Leave both fields empty to use your GitHub search results across repositories. You can override
        this scope with a repo or org filter in a GitHub search.
      </p>
      <label className="field">
        Repositories
        <textarea
          rows={3}
          placeholder="owner/repository"
          value={repos}
          onChange={(e) => setRepos(e.target.value)}
        />
      </label>
      <label className="field">
        Organizations
        <textarea
          rows={2}
          placeholder="organization"
          value={orgs}
          onChange={(e) => setOrgs(e.target.value)}
        />
      </label>
      {bad && <small className="danger">Invalid GitHub name “{bad}”</small>}
      {large && (
        <small className="danger">Limit your search to 100 repositories and 50 organizations.</small>
      )}
      <div className="row">
        <button
          type="button"
          className="btn primary"
          onClick={() => {
            save({ repos: names, orgs: groups })
            toast('Inbox scope updated')
          }}
          disabled={!!bad || large || !modified}
        >
          Apply scope
        </button>
        <small>Separate entries with new lines or commas.</small>
      </div>
    </div>
  )
}

type Details = Result<'workspaces'>[number]
function WorktreeRow({ w }: { w: Details }) {
  const { open, copy, confirm } = useApp()
  const { pending, run } = useTask()
  const ref = refOf(w)
  const keep =
    !!w.modified.length ||
    w.commits > 0 ||
    w.pinned ||
    w.running ||
    w.external ||
    !!w.error ||
    (!w.safe && !w.busy)
  const remove = async () => {
    if (
      !(await confirm({
        title: 'Remove this worktree?',
        body: (
          <div className="stack">
            <strong>
              {w.repo} #{w.number}
            </strong>
            <p>
              This deletes the managed checkout on this Mac. Your threads, review drafts and private notes
              stay available. Continuing a review will recreate the checkout.
            </p>
            <code className="break">{w.path}</code>
          </div>
        ),
        confirm: 'Remove worktree',
        danger: true,
      }))
    ) {
      return
    }
    await run(() => call('remove', ref), 'Worktree removed')
  }
  const reclaim = async () => {
    if (
      await confirm({
        title: 'Return worktree to Perch?',
        body: 'First finish the turn in the other client and close that thread. Perch can then resume the conversation or clean up the worktree when eligible.',
        confirm: 'Return to Perch',
      })
    ) {
      await run(() => call('reclaim', ref), 'Returned worktree to Perch')
    }
  }
  return (
    <div className="worktree-row">
      <div className="row">
        <GitPullRequest size={15} />
        <button type="button" className="link ellipsis" title={key(w)} onClick={() => open(ref)}>
          {w.repo} #{w.number}
        </button>
        {w.pinned && <span className="badge accent">Pinned</span>}
        <div className="grow" />
        <small>{size(w.bytes)}</small>
      </div>
      <div className="row muted">
        <code>{short(w.head)}</code>
        <span>·</span>
        <span title={fullDate(w.updated)}>Used {when(w.updated)}</span>
        <span>·</span>
        {w.closedSince ? 'Closed' : 'Open'}
      </div>
      <div className="sub break">
        {w.external
          ? 'Handed off to another client'
          : w.running
            ? 'Codex is working'
            : w.error || w.reason}
        {!!w.commits && <span> · {w.commits} local commit(s)</span>}
        {!!w.modified.length && <span> · {w.modified.length} local change(s)</span>}
      </div>
      <div className="row">
        <button
          type="button"
          className="btn sm"
          disabled={pending}
          onClick={() => void run(() => call('pin', { ref, pin: !w.pinned }))}
        >
          {w.pinned ? <PinOff size={13} /> : <Pin size={13} />}
          {w.pinned ? 'Unpin' : 'Pin'}
        </button>
        <button type="button" className="btn sm" onClick={() => void run(() => call('reveal', ref))}>
          <FolderOpen size={14} />
          Finder
        </button>
        <IconBtn label="Copy checkout path" icon={Copy} size={13} onClick={() => copy(w.path)} />
        <div className="grow" />
        {w.external ? (
          <button type="button" className="btn sm" onClick={() => void reclaim()} disabled={pending}>
            End handoff
          </button>
        ) : (
          <button
            type="button"
            className="btn sm danger"
            title={keep ? 'Protected · ' + w.reason : 'Delete managed checkout'}
            disabled={keep || pending}
            onClick={() => void remove()}
          >
            <Trash2 size={13} />
            Remove
          </button>
        )}
      </div>
    </div>
  )
}
function Days({ label, days, change }: { label: string; days: number; change: (v: number) => void }) {
  const [s, set] = useState(String(days))
  const save = () => {
    const v = Number(s)
    if (Number.isInteger(v) && v >= 1 && v <= 3650) {
      change(v)
    } else {
      set(String(days))
    }
  }
  return (
    <label className="days">
      <span>{label}</span>
      <input
        type="number"
        min={1}
        max={3650}
        value={s}
        onChange={(e) => set(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.currentTarget.blur()
          }
        }}
      />
      days
    </label>
  )
}
function Worktrees() {
  const { prefs, save, confirm, toast } = useApp()
  const list = useQuery({
    queryKey: ['workspaces'],
    queryFn: () => call('workspaces', undefined),
    staleTime: 0,
  })
  const { run, pending } = useTask()
  const rows = list.data || []
  async function sweep() {
    if (
      !(await confirm({
        title: 'Run cleanup now?',
        body: 'Perch will verify the PRs on GitHub and remove only clean, unpinned, inactive checkouts that meet the cleanup intervals.',
        confirm: 'Run cleanup',
      }))
    ) {
      return
    }
    await run(async () => {
      const cleared = await call('sweep', undefined)
      toast(
        cleared.length ? cleared.length + ' worktree(s) removed' : 'No worktrees eligible for cleanup',
      )
      await list.refetch()
    })
  }
  return (
    <div className="preference-content">
      <h3>Worktrees</h3>
      <p className="sub">
        Starting Codex creates one writable checkout for that PR. All of its threads share the checkout.
        Browsing and GitHub reviews don’t create one.
      </p>
      <Option
        title="Automatic cleanup"
        description="Check at startup and every 24 hours while Perch is open."
        on={prefs.cleanup}
        toggle={(cleanup) => save({ cleanup })}
      />
      {prefs.cleanup && (
        <div className="intervals">
          <Days
            label="After merge or close"
            days={prefs.closedDays}
            change={(closedDays) => save({ closedDays })}
          />
          <Days
            label="After inactivity on an open PR"
            days={prefs.idleDays}
            change={(idleDays) => save({ idleDays })}
          />
        </div>
      )}
      <div className="notice info">
        <ShieldCheck size={16} />
        <span>
          Pinned, active and handed-off checkouts are kept. Local commits, changes, untracked or ignored
          files, and uncertain Git state also block removal. Cleanup keeps conversations and drafts.
        </span>
      </div>
      <div className="spaced">
        <h4>
          {rows.length} {rows.length === 1 ? 'checkout' : 'checkouts'} ·{' '}
          {size(rows.reduce((n, w) => n + (w.bytes || 0), 0))}
        </h4>
        <div className="row">
          <IconBtn
            label="Refresh worktrees"
            icon={RefreshCw}
            size={14}
            onClick={() => void list.refetch()}
            disabled={list.isFetching}
          />
          {prefs.cleanup && (
            <button
              type="button"
              className="btn sm"
              disabled={!rows.length || pending || list.isFetching}
              onClick={() => void sweep()}
            >
              {pending && <Spinner size={12} />}Run cleanup
            </button>
          )}
        </div>
      </div>
      {list.error && <Failure compact error={list.error} retry={() => list.refetch()} />}
      {list.isPending ? (
        <Loading label="Checking local state…" />
      ) : rows.length ? (
        rows.map((w) => <WorktreeRow key={key(w)} w={w} />)
      ) : (
        <div className="box center muted">
          <HardDrive size={15} />
          No managed checkouts on this Mac.
        </div>
      )}
    </div>
  )
}
export function Preferences({ initial, close }: { initial: string; close: () => void }) {
  const [page, set] = useState(
    initial === 'workspaces' && !inChatGPT ? 'worktrees' : initial === 'github' ? 'github' : 'general',
  )
  const { version } = useApp()
  return (
    <Dialog title="Settings" width={790} className="preferences" close={close}>
      <aside className="settings-nav">
        {(
          [
            ['general', 'General', Settings2],
            ['github', 'GitHub', UserRound],
            ['worktrees', 'Worktrees', FolderGit2],
          ] as const
        ).map(([k, n, Icon]) =>
          inChatGPT && k === 'worktrees' ? null : (
            <button
              type="button"
              key={k}
              className={clsx('nav-item', page === k && 'selected')}
              onClick={() => set(k)}
            >
              <Icon size={15} />
              {n}
            </button>
          ),
        )}
        <button
          type="button"
          className="nav-item"
          onClick={() => {
            close()
            setTimeout(() => command('shortcuts'))
          }}
        >
          <Keyboard size={15} />
          Shortcuts
        </button>
        <div className="grow" />
        <div className="row sub">
          <Brand size={18} />
          Perch {version}
        </div>
      </aside>
      <div className="settings-body" key={page}>
        {page === 'general' ? <General /> : page === 'github' ? <GitHub /> : <Worktrees />}
      </div>
    </Dialog>
  )
}
