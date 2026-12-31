import { codeTheme } from '../diff/appearance'
import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { FileDiff } from '@pierre/diffs/react'
import { parsePatchFiles } from '@pierre/diffs'
import {
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ClipboardCopy,
  FolderOpen,
  GitBranch,
  GitCommitHorizontal,
  Pin,
  PinOff,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react'
import { key } from '../../shared/domain'
import { call } from '../api'
import { cache, q, command, localChanged, short, useApp, useTask } from '../core'
import { Dialog, Failure, IconBtn, Loading } from '../components'
import { useReview } from '../reviewContext'

export function useWork() {
  const { refId, local } = useReview()
  return useQuery({
    queryKey: ['work', key(refId)],
    queryFn: () => call('workspace', refId),
    enabled: !!local.workspace,
    staleTime: 10_000,
  })
}
function LocalDiff({ patch }: { patch: string }) {
  const files = useMemo(() => {
    try {
      return parsePatchFiles(patch, { throwOnError: true }).flatMap((p) => p.files)
    } catch {
      return []
    }
  }, [patch])
  if (!files.length) {
    return <pre className="original">{patch}</pre>
  }
  return (
    <div className="local-patches">
      {files.map((file, i) => (
        <LocalFile key={file.name + i} file={file} />
      ))}
    </div>
  )
}
function LocalFile({ file }: { file: ReturnType<typeof parsePatchFiles>[number]['files'][number] }) {
  const [expanded, set] = useState(file.unifiedLineCount < 2500)
  const { prefs } = useApp()
  return (
    <div className="local-patch">
      <button type="button" className="row" aria-expanded={expanded} onClick={() => set(!expanded)}>
        {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        <code className="ellipsis">{file.name}</code>
      </button>
      {expanded &&
        (file.hunks.length ? (
          <FileDiff
            fileDiff={file}
            options={{
              diffStyle: 'unified',
              overflow: 'wrap',
              themeType: prefs.theme,
              theme: codeTheme,
              disableFileHeader: true,
              diffIndicators: 'classic',
            }}
          />
        ) : (
          <div className="sub box">Binary, renamed or empty file · Open in Finder to inspect.</div>
        ))}
    </div>
  )
}
export function WorkPanel({ close, busy }: { close: () => void; busy: boolean }) {
  const { pr, refId, local, newer } = useReview()
  const w = local.workspace
  const [title, describe] = useState('')
  const { run, pending } = useTask()
  const { confirm, toast, copy } = useApp()
  const info = useWork()
  const preview = useQuery({
    queryKey: ['work', key(refId), 'preview'],
    queryFn: () => call('preview', refId),
    enabled: !!w && !busy && !local.external,
    staleTime: 0,
    gcTime: 30_000,
  })
  if (!w) {
    return null
  }
  const data = preview.data
  const ahead = data && data.head !== data.base
  const changed = !!data?.status
  const drift = !!newer || w.head !== pr.head
  const locked = busy || local.external || pending || preview.isFetching || !!data?.branch
  async function commit() {
    if (!data || !title.trim()) {
      return
    }
    if (
      !(await confirm({
        title: 'Commit all local changes?',
        body: (
          <div className="stack">
            <strong>{title}</strong>
            <p>
              This creates a local commit in the Perch checkout, including the new files shown below.
              Nothing is sent to GitHub until you push.
            </p>
            <pre className="original">{data.status}</pre>
          </div>
        ),
        confirm: 'Create commit',
      }))
    ) {
      return
    }
    void run(async () => {
      const sha = await call('commit', { ref: refId, title, revision: data.revision })
      describe('')
      toast('Created local commit ' + short(sha))
      await preview.refetch()
    })
  }
  async function push() {
    if (!data || !w) {
      return
    }
    if (
      !(await confirm({
        title: 'Push to ' + pr.headName + '?',
        body: (
          <div className="stack">
            <strong>
              {pr.repo} #{pr.number}
            </strong>
            <p>
              This updates the pull request branch from <code>{short(w.head)}</code> to{' '}
              <code>{short(data.head)}</code>. GitHub will notify subscribers and may run workflows. Perch
              only accepts a fast-forward push.
            </p>
          </div>
        ),
        confirm: 'Push to GitHub',
      }))
    ) {
      return
    }
    void run(async () => {
      const sha = await call('push', { ref: refId, revision: data.revision })
      close()
      toast('Pushed ' + short(sha) + ' to ' + pr.headName)
      // GitHub may accept a push a few seconds before the PR endpoint reports its new head.
      const queryKey = q(refId, 'pull')
      for (const delay of [1200, 3500, 9000]) {
        setTimeout(() => {
          if (cache.getQueryData<{ head: string }>(queryKey)?.head === w.head) {
            void cache.invalidateQueries({ queryKey })
          }
        }, delay)
      }
    })
  }
  return (
    <Dialog
      width={820}
      title="Review worktree"
      subtitle={pr.repo + ' #' + pr.number + ' · ' + (w.branch || 'Detached checkout')}
      className="work-panel"
      close={close}
      busy={pending}
      footer={
        <>
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              close()
              setTimeout(() => command('workspaces'))
            }}
          >
            Manage worktrees
          </button>
          <span className="grow" />
          <button type="button" className="btn" disabled={pending} onClick={close}>
            Done
          </button>
          {changed ? (
            <button
              type="button"
              className="btn primary"
              disabled={locked || !title.trim() || data?.truncated}
              onClick={() => void commit()}
            >
              <GitCommitHorizontal size={14} />
              Commit all
            </button>
          ) : (
            ahead && (
              <button
                type="button"
                className="btn primary"
                disabled={locked || drift || !pr.canPush || pr.state !== 'open' || data.truncated}
                onClick={() => void push()}
              >
                <ArrowUp size={14} />
                Push to branch
              </button>
            )
          )}
        </>
      }
    >
      <div className="stack">
        <div className="row work-path">
          <code className="grow break">{w.path}</code>
          <IconBtn label="Copy path" icon={ClipboardCopy} onClick={() => copy(w.path)} />
          <IconBtn
            label="Reveal in Finder"
            icon={FolderOpen}
            onClick={() => void run(() => call('reveal', refId))}
          />
          <button
            type="button"
            className="btn sm"
            onClick={() => void run(() => call('pin', { ref: refId, pin: !w.pinned }))}
          >
            {w.pinned ? <PinOff size={13} /> : <Pin size={13} />}
            {w.pinned ? 'Unpin' : 'Pin'}
          </button>
        </div>
        <div className="spaced">
          <div className="row">
            <GitBranch size={15} />
            <code>PR {short(w.head)}</code>
            {ahead && (
              <>
                <span>→</span>
                <code>Local {short(data.head)}</code>
              </>
            )}
            <span className="sub">
              {info.data?.commits || 0} ahead · {info.data?.modified.length || 0} changed
            </span>
          </div>
          <IconBtn
            label="Refresh worktree"
            icon={RefreshCw}
            disabled={busy || pending || local.external || preview.isFetching}
            onClick={() => localChanged(refId)}
          />
        </div>
        {drift && (
          <div className="notice">
            The checkout and the latest PR have different revisions. Finish or preserve local work before
            updating this checkout.
          </div>
        )}
        {busy || local.external ? (
          <div className="notice">
            {busy
              ? 'Wait for the current turn to finish before inspecting local changes.'
              : 'End the handoff or resume the conversation in Perch to manage changes.'}
          </div>
        ) : preview.isPending ? (
          <Loading label="Reading local changes…" />
        ) : preview.error ? (
          <Failure compact error={preview.error} retry={() => preview.refetch()} />
        ) : data ? (
          <>
            {data.branch && (
              <div className="notice">
                A local branch is checked out. Perch won’t commit or push in this state.
              </div>
            )}
            {data.truncated && (
              <div className="notice">
                This preview exceeds 400,000 characters. Inspect and manage this change outside Perch.
              </div>
            )}
            {ahead && !pr.canPush && (
              <div className="notice">
                Push requires write access to the original branch in the same repository. Fork updates
                must be handled outside Perch.
              </div>
            )}
            {changed && (
              <label className="field">
                Commit message
                <input
                  value={title}
                  onChange={(e) => describe(e.target.value)}
                  placeholder="Describe your changes"
                  maxLength={255}
                />
              </label>
            )}
            {data.patch ? (
              <>
                <h4>All changes since checkout</h4>
                <LocalDiff patch={data.patch} />
              </>
            ) : (
              <div className="box center">
                <ShieldCheck size={15} className="success" />
                No changes relative to the checked-out PR.
              </div>
            )}
            {changed && (
              <div className="sub">
                Committing includes all staged, unstaged and untracked files. Commit and push release the
                current idle conversation. You can resume it afterward.
              </div>
            )}
          </>
        ) : null}
      </div>
    </Dialog>
  )
}
