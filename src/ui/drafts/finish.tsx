import { useRef, useState } from 'react'
import {
  ArrowRight,
  ArrowRightLeft,
  Check,
  MessageCircle,
  Send,
  ShieldCheck,
  StickyNote,
} from 'lucide-react'
import { clsx } from 'clsx'
import { draftRevision } from '../../shared/domain'
import type { Draft, Verdict } from '../../shared/domain'
import { call, err } from '../api'
import { localChanged, rangeName, short, useApp, usePublisher } from '../core'
import { useReview } from '../reviewContext'
import { Avatar, Dialog, Spinner } from '../components'
import { Editor, Markdown } from '../markdown'
import { DraftCard } from './card'

const choices = [
  ['COMMENT', 'Comment', 'Leave feedback without a decision', MessageCircle],
  ['APPROVE', 'Approve', 'Approve the proposed changes', Check],
  ['REQUEST_CHANGES', 'Request changes', 'Ask for changes before merging', ArrowRightLeft],
] as const
export function Finish({ close }: { close: () => void }) {
  const { pr, refId, local, newer, scope, editDraft } = useReview()
  const { profile, toast } = useApp()
  const { pending, write } = usePublisher(refId)
  const { drafts } = local
  const [summary, setSummary] = useState(drafts.summary)
  const [verdict, setVerdict] = useState<Verdict>(pr.canReview ? drafts.verdict : 'COMMENT')
  const [savedAt, setSavedAt] = useState(drafts.summaryHead)
  const [revision, setRevision] = useState(drafts.summaryRevision)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const saves = useRef(Promise.resolve(drafts.summaryRevision))
  const [included, setIncluded] = useState(
    () =>
      new Set(drafts.comments.filter((c) => c.kind === 'comment' && c.head === pr.head).map((d) => d.id)),
  )
  const [preview, setPreview] = useState<{
    head: string
    comments: Array<Draft>
    revision: string | undefined
  }>()
  const notes = drafts.comments.filter((c) => c.kind === 'note')
  const comments = drafts.comments.filter((c) => c.kind === 'comment')
  const selected = comments.filter((c) => included.has(c.id))
  const send = preview?.comments ?? selected
  const startPreview = () => {
    if (!saving) {
      setPreview({ head: pr.head, comments: selected, revision })
    }
  }
  const changed =
    preview &&
    (preview.head !== pr.head ||
      send.length !== selected.length ||
      send.some((d, i) => {
        const current = selected[i]
        return !current || draftRevision(current) !== draftRevision(d)
      }))
  const stale = (!!summary.trim() || verdict !== 'COMMENT') && !!savedAt && savedAt !== pr.head
  const conflict = !saving && revision !== drafts.summaryRevision
  const reason =
    saveError ||
    (conflict
      ? 'This summary or verdict changed in another panel. Copy your edits and reopen the review.'
      : changed
        ? 'The review changed after preview. Go back and check it again.'
        : newer
          ? 'Load the latest PR to finish your review.'
          : pr.state !== 'open'
            ? 'This pull request is ' + pr.state + '.'
            : stale
              ? 'Your summary was written for another revision. Check the current changes and confirm it below.'
              : send.some((d) => d.head !== pr.head)
                ? 'Reattach comments on earlier revisions, or uncheck them to keep them locally.'
                : verdict === 'REQUEST_CHANGES' && !summary.trim()
                  ? 'Add a summary explaining the requested changes.'
                  : verdict === 'COMMENT' && !summary.trim() && !send.length
                    ? 'Write a summary or include at least one comment.'
                    : '')
  const save = (body: string, decision: Verdict, head = pr.head) => {
    setSummary(body)
    setVerdict(decision)
    setSavedAt(head)
    // Every keystroke must build on this editor's last acknowledged save.
    // Never adopt another panel's revision behind an open editor or preview.
    setSaving(true)
    const request = saves.current.then((summaryRevision) =>
      call('summary', { ref: refId, head, summary: body, verdict: decision, summaryRevision }),
    )
    saves.current = request
    void request.then(
      (next) => {
        if (request === saves.current) {
          setRevision(next)
          setSaving(false)
        }
      },
      (error: unknown) => {
        if (request === saves.current) {
          setSaving(false)
          setSaveError(err(error))
          toast(err(error), true)
          localChanged(refId)
        }
      },
    )
  }
  function submit() {
    if (!preview || reason || pending || saving) {
      return
    }
    void write(
      {
        type: 'submit',
        draftRevisions: preview.comments.map(draftRevision),
        summaryRevision: preview.revision,
        summary,
        verdict,
        head: preview.head,
      },
      close,
    )
  }
  return (
    <Dialog
      title={preview ? 'Submit review to GitHub' : 'Finish review'}
      subtitle={pr.repo + ' #' + pr.number + ' · ' + short(pr.head)}
      width={695}
      className="finish"
      close={close}
      busy={pending || saving}
      footer={
        <>
          <div className="row grow sub">
            <Avatar name={profile.login} size={20} />@{profile.login}
            <span className="middot">·</span>
            {send.length} inline
          </div>
          <button
            type="button"
            className="btn"
            disabled={pending || saving}
            onClick={() => (preview ? setPreview(undefined) : close())}
          >
            {preview ? 'Back' : saveError || conflict ? 'Close' : 'Save and close'}
          </button>
          <button
            type="button"
            className={clsx('btn', preview && verdict === 'REQUEST_CHANGES' ? 'destructive' : 'primary')}
            disabled={pending || saving || !!reason}
            onClick={preview ? submit : startPreview}
          >
            {pending ? <Spinner /> : preview ? <Send size={14} /> : null}
            {preview
              ? verdict === 'APPROVE'
                ? 'Approve PR'
                : verdict === 'REQUEST_CHANGES'
                  ? 'Request changes'
                  : 'Submit review'
              : 'Preview review'}
            {!preview && <ArrowRight size={14} />}
          </button>
        </>
      }
    >
      <div className="stack">
        {scope.kind === 'since-review' && (
          <div className="notice info">
            <ShieldCheck size={15} />
            Your review applies to the entire PR at {short(pr.head)}, including changes outside this
            comparison.
          </div>
        )}
        {preview ? (
          <div className="stack">
            <div className="notice info">
              <ShieldCheck size={16} />
              Posting a review as @{profile.login} on {profile.host} ·{' '}
              {choices.find((c) => c[0] === verdict)?.[1]}
            </div>
            {summary && <Markdown text={summary} />}
            {send.map((d) => (
              <div key={d.id} className="box stack">
                <code>
                  {d.anchor?.path} · {d.anchor && rangeName(d.anchor)}
                </code>
                <Markdown text={d.body} />
              </div>
            ))}
            <small>
              Only these items will be posted. Private notes and unchecked drafts stay on this Mac.
            </small>
          </div>
        ) : (
          <>
            <div className="spaced">
              <h3>Review summary</h3>
              <span className="sub">
                {saving ? 'Saving…' : saveError || conflict ? 'Check changes' : 'Saved locally'}
              </span>
            </div>
            <Editor
              value={summary}
              onChange={(v) => save(v, verdict)}
              placeholder="Summarize your review…"
              rows={4}
              focus
              onSubmit={() => {
                if (!reason) {
                  startPreview()
                }
              }}
            />
            <div className="verdicts">
              {choices.map(([value, title, detail, Icon]) => (
                <button
                  type="button"
                  key={value}
                  className={clsx(verdict === value && 'selected')}
                  disabled={value !== 'COMMENT' && !pr.canReview}
                  aria-pressed={value === verdict}
                  title={
                    value !== 'COMMENT' && !pr.canReview
                      ? 'GitHub does not allow this on your own PR.'
                      : detail
                  }
                  onClick={() => save(summary, value, savedAt || pr.head)}
                >
                  <Icon size={15} />
                  {title}
                </button>
              ))}
            </div>
            {!pr.canReview && (
              <small>
                GitHub allows comments on your own pull request. Only another reviewer can approve or
                request changes.
              </small>
            )}
            {!!comments.length && (
              <>
                <div className="spaced">
                  <h3>Inline comments</h3>
                  <span className="sub">
                    {send.length} of {comments.length} included
                  </span>
                </div>
                {comments.map((d) => (
                  <DraftCard
                    key={d.id}
                    draft={d}
                    include={{
                      checked: included.has(d.id),
                      set: (v) =>
                        setIncluded((prev) => {
                          const next = new Set(prev)
                          if (v) {
                            next.add(d.id)
                          } else {
                            next.delete(d.id)
                          }
                          return next
                        }),
                    }}
                  />
                ))}
              </>
            )}
            <div className="spaced">
              <h3>Private notes</h3>
              <button type="button" className="bare sub" onClick={() => editDraft({ kind: 'note' })}>
                <StickyNote size={13} />
                Add note
              </button>
            </div>
            {notes.length ? (
              notes.map((d) => <DraftCard key={d.id} draft={d} />)
            ) : (
              <small>Private notes are never included in a GitHub review.</small>
            )}
          </>
        )}
        {!!reason && (
          <div
            className={
              changed || newer || stale || send.some((d) => d.head !== pr.head) ? 'notice' : 'sub'
            }
          >
            {reason}
            {stale && !newer && (
              <button type="button" className="btn sm" onClick={() => save(summary, verdict)}>
                Use on {short(pr.head)}
              </button>
            )}
          </div>
        )}
      </div>
    </Dialog>
  )
}
