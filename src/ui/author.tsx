import { useState } from 'react'
import { GitMerge, AlertTriangle, X, Send } from 'lucide-react'
import { clsx } from 'clsx'
import type { MergeMethod } from '../shared/domain'
import { useReview } from './reviewContext'
import { short, useApp, usePublisher } from './core'
import { Avatar, Dialog, Spinner, checkState } from './components'
import { Editor } from './markdown'

export function EditPull({ close }: { close: () => void }) {
  const { refId, pr } = useReview()
  const { write, pending } = usePublisher(refId)
  const [title, setTitle] = useState(pr.title)
  const [body, setBody] = useState(pr.body)
  const [initial] = useState({ title: pr.title, body: pr.body })
  const conflict = initial.title !== pr.title || initial.body !== pr.body
  const save = () => {
    if (!conflict && title.trim()) {
      void write({ type: 'edit', title, body, expected: initial }, close)
    }
  }
  return (
    <Dialog
      title="Edit pull request"
      subtitle={pr.repo + ' #' + pr.number}
      close={close}
      width={690}
      busy={pending}
      footer={
        <>
          <button type="button" className="btn" onClick={close} disabled={pending}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            onClick={save}
            disabled={!title.trim() || pending || conflict}
          >
            {pending && <Spinner />}Save changes
          </button>
        </>
      }
    >
      <div className="stack">
        {conflict && (
          <div className="notice">
            <AlertTriangle size={14} />
            The title or description changed on GitHub. Copy your changes before reopening this editor.
          </div>
        )}
        <label className="field">
          Title
          <input data-focus maxLength={255} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <h4>Description</h4>
        <Editor
          value={body}
          onChange={setBody}
          rows={11}
          placeholder="Describe these changes…"
          onSubmit={save}
        />
      </div>
    </Dialog>
  )
}

export function RequestReview({ close }: { close: () => void }) {
  const { refId, pr } = useReview()
  const { write, pending } = usePublisher(refId)
  const [value, setValue] = useState('')
  const selected = [
    ...new Set(
      value
        .split(/[\s,]+/)
        .map((s) => s.replace(/^@/, ''))
        .filter(Boolean),
    ),
  ]
  const unknown = selected.find((s) => !/^[a-z\d_-]+(?:\/[\w.-]+)?$/i.test(s))
  const invalid = selected.some((s) => s.toLowerCase() === pr.author.toLowerCase())
    ? 'GitHub does not allow authors to review their own PR.'
    : unknown
      ? 'Check the reviewer name “' + unknown + '”.'
      : selected.length > 30
        ? 'Choose up to 30 reviewers.'
        : ''
  const suggested = [
    ...new Set([...pr.suggested, ...pr.reviewers.map((r) => r.split(' · ')[0] ?? r)]),
  ].filter((n) => n !== pr.author && !pr.requested.includes(n) && !selected.includes(n))
  const request = () => {
    if (selected.length && !invalid) {
      void write({ type: 'request', reviewers: selected }, close)
    }
  }
  return (
    <Dialog
      title="Request reviews"
      subtitle={pr.repo + ' #' + pr.number}
      close={close}
      busy={pending}
      footer={
        <>
          <button type="button" className="btn" onClick={close} disabled={pending}>
            Cancel
          </button>
          <button
            type="button"
            className="btn primary"
            disabled={!!invalid || !selected.length || pending}
            onClick={request}
          >
            {pending ? <Spinner /> : <Send size={13} />}Send{' '}
            {selected.length === 1 ? 'request' : 'requests'}
          </button>
        </>
      }
    >
      <div className="stack">
        <label className="field">
          GitHub users or teams
          <input
            data-focus
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="@username, organization/team"
          />
          <small>Separate logins or team names with commas. GitHub will notify each reviewer.</small>
        </label>
        {invalid && <div className="notice">{invalid}</div>}
        {!!selected.length && (
          <div className="row wrap">
            {selected.map((s) => (
              <button
                type="button"
                className="tag"
                key={s}
                onClick={() => setValue(selected.filter((n) => n !== s).join(', '))}
              >
                {s}
                <X size={12} />
              </button>
            ))}
          </div>
        )}
        {!!suggested.length && (
          <>
            <h4>Suggested and previous reviewers</h4>
            <div className="row wrap">
              {suggested.map((s) => (
                <button
                  type="button"
                  className="btn sm"
                  key={s}
                  onClick={() => setValue([...selected, s].join(', '))}
                >
                  <Avatar name={s} size={16} />
                  {s}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </Dialog>
  )
}
const methods: Record<MergeMethod, [string, string]> = {
  merge: ['Create a merge commit', 'Keep all commits and add a merge commit on the base branch.'],
  squash: ['Squash and merge', 'Combine all changes into one commit.'],
  rebase: ['Rebase and merge', 'Replay each commit onto the base branch.'],
}
export function Merge({ close }: { close: () => void }) {
  const { refId, pr, newer, checks } = useReview()
  const { profile } = useApp()
  const { write, pending } = usePublisher(refId)
  const [method, set] = useState<MergeMethod>(pr.mergeMethods[0] || 'merge')
  const [title, change] = useState('')
  const [body, describe] = useState('')
  const ci = checks.data?.checks || []
  const incomplete =
    ci.some((c) => ['fail', 'wait'].includes(checkState(c.status))) || !!checks.error || checks.isPending
  const send = () =>
    void write(
      {
        type: 'merge',
        base: pr.base,
        baseName: pr.baseName,
        head: pr.head,
        method,
        title: method === 'rebase' ? undefined : title.trim(),
        body: method === 'rebase' ? undefined : body,
      },
      close,
    )
  return (
    <Dialog
      title={'Merge #' + pr.number + ' into ' + pr.baseName + '?'}
      subtitle={pr.repo + ' · Signed in as @' + profile.login}
      close={close}
      busy={pending}
      width={565}
      footer={
        <>
          <button type="button" className="btn" onClick={close} disabled={pending}>
            Cancel
          </button>
          <button
            type="button"
            className="btn merge-primary"
            disabled={!!newer || pending || pr.mergeable === false || pr.draft}
            onClick={send}
          >
            {pending ? <Spinner /> : <GitMerge size={14} />}Confirm merge
          </button>
        </>
      }
    >
      <div className="stack">
        <strong>{pr.title}</strong>
        <p className="sub">
          Merge <code>{pr.headName}</code> at <code>{short(pr.head)}</code> into{' '}
          <code>{pr.baseName}</code>. GitHub will enforce the repository rules.
        </p>
        {incomplete && (
          <div className="notice">
            <AlertTriangle size={15} />
            Some checks are incomplete or failing.
          </div>
        )}
        {pr.decision === 'CHANGES_REQUESTED' && (
          <div className="notice">A reviewer requested changes.</div>
        )}
        {newer && <div className="notice">Refresh to review the new revision.</div>}
        {pr.mergeMethods.map((m) => (
          <label key={m} className={clsx('choice', method === m && 'chosen')}>
            <input type="radio" value={m} checked={method === m} onChange={() => set(m)} />
            <div className="grow">
              <strong>{methods[m][0]}</strong>
              <div className="sub">{methods[m][1]}</div>
            </div>
          </label>
        ))}
        {method !== 'rebase' && (
          <>
            <label className="field">
              Commit title
              <input
                placeholder="Use GitHub’s default"
                maxLength={255}
                value={title}
                onChange={(e) => change(e.target.value)}
              />
            </label>
            <label className="field">
              Commit message
              <textarea
                rows={3}
                value={body}
                onChange={(e) => describe(e.target.value)}
                placeholder="Optional message…"
              />
            </label>
          </>
        )}
      </div>
    </Dialog>
  )
}
