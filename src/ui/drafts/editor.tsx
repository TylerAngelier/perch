import { agentName } from '../surface'
import { useState } from 'react'
import {
  AlertTriangle,
  ArrowRightLeft,
  Copy,
  LockKeyhole,
  MessageSquare,
  PanelRight,
  Pencil,
  X,
} from 'lucide-react'
import { clsx } from 'clsx'
import { canAnchor } from '../../shared/patch'
import type { Anchor, ChangedFile, Draft } from '../../shared/domain'
import { draftRevision } from '../../shared/domain'
import { call } from '../api'
import { basename, rangeName, short, useApp, useComposer, useTask } from '../core'
import { codeAttachment, useReview } from '../reviewContext'
import type { FocusEditor } from '../reviewContext'
import { Dialog, IconBtn, Spinner } from '../components'
import { Editor, Markdown } from '../markdown'

import './drafts.css'

export function Selection({
  anchor,
  code,
  file,
  expand,
  changeRange,
  close,
}: {
  anchor: Anchor
  code: string
  file: ChangedFile
  expand: boolean
  changeRange?: (() => void) | undefined
  close: () => void
}) {
  const { pr, scope, ask, go, files, fullFiles, newer, moveDraft, reattach, editDraft } = useReview()
  const { copy } = useApp()
  const [selected, change] = useState<Draft['kind']>()
  const commit = scope.kind === 'commit' ? scope.sha : undefined
  const canonical = fullFiles.data?.files.find((f) => f.path === file.path)
  const canComment = !newer && pr.state === 'open' && canAnchor(scope, canonical, anchor)
  const mode = selected ?? (expand && !reattach ? (canComment ? 'comment' : 'note') : undefined)
  if (mode) {
    return <DraftEditor inline data={{ anchor, kind: mode, code }} close={close} />
  }
  const historical = scope.kind === 'since-review' && anchor.side === 'LEFT'
  const help = historical
    ? 'The old side belongs to your earlier review. Save a private note or switch to the full PR.'
    : commit
      ? 'Switch to Full PR to draft a comment.'
      : newer
        ? 'Refresh this PR to draft comments.'
        : pr.state !== 'open'
          ? 'This PR is closed.'
          : 'Choose a line in GitHub’s patch for an inline comment.'
  return (
    <div className="selection" data-anchor={anchor.path + '#' + anchor.line}>
      {changeRange ? (
        <button
          type="button"
          className="btn ghost sm range-link"
          title="Change line range"
          aria-label="Change line range"
          onClick={changeRange}
        >
          <strong>{rangeName(anchor)}</strong>
          <Pencil size={11} />
        </button>
      ) : (
        <strong>{rangeName(anchor)}</strong>
      )}
      {reattach ? (
        <button
          type="button"
          className="btn primary sm"
          disabled={!canComment}
          title={!canComment ? help : ''}
          onClick={() => {
            moveDraft()
            editDraft({ draft: reattach, anchor, code, kind: 'comment' })
            close()
          }}
        >
          <ArrowRightLeft size={13} />
          Reattach here
        </button>
      ) : (
        <>
          <button
            type="button"
            className="btn primary sm"
            title={!canComment ? help : 'Draft an inline comment'}
            disabled={!canComment}
            onClick={() => change('comment')}
          >
            <MessageSquare size={13} />
            Comment
          </button>
          <button type="button" className="btn sm" onClick={() => change('note')}>
            <LockKeyhole size={12} />
            Private note
          </button>
          <button
            type="button"
            className="btn sm ghost"
            onClick={() => {
              ask(
                codeAttachment(
                  anchor,
                  anchor.side === 'LEFT' ? files.data?.base || 'unknown base' : commit || pr.head,
                  code,
                  anchor.side === 'LEFT' ? file.oldPath : undefined,
                ),
              )
              close()
            }}
          >
            <PanelRight size={13} />
            Ask {agentName}
          </button>
          {scope.kind === 'since-review' && canonical && (
            <button
              type="button"
              className="btn sm ghost"
              onClick={() => go(canComment ? anchor : { path: canonical.path })}
            >
              Show in full PR
            </button>
          )}
          <IconBtn label="Copy lines" icon={Copy} size={13} onClick={() => copy(code, 'Lines copied')} />
        </>
      )}
      <span className="grow" />
      <IconBtn label="Clear selection" icon={X} size={14} onClick={close} />
      {!canComment ? (
        <small className="reason">{help}</small>
      ) : (
        !anchor.startLine &&
        !reattach && (
          <small className="reason">
            Drag line numbers or Shift-click another line to select a range.
          </small>
        )
      )}
    </div>
  )
}
function DraftEditor({
  data,
  close,
  inline = false,
}: {
  data: FocusEditor
  close: () => void
  inline?: boolean
}) {
  const { pr, refId, newer, scope, fullFiles } = useReview()
  const { profile, toast, confirm } = useApp()
  const { run, pending } = useTask()
  const { draft: d } = data
  const anchor = data.anchor || d?.anchor
  const code = data.code ?? d?.code ?? ''
  const head = data.anchor ? (scope.kind === 'commit' ? scope.sha : pr.head) : d?.head || pr.head
  const [kind, setKind] = useState(data.kind || d?.kind || 'comment')
  const note = kind === 'note'
  const stale = head !== pr.head
  const path = fullFiles.data?.files.find((f) => f.path === anchor?.path)
  const noteComparison = data.anchor
    ? scope.kind === 'since-review'
      ? scope
      : undefined
    : d?.noteComparison
  const canPublish =
    !(noteComparison && anchor?.side === 'LEFT') &&
    !!anchor &&
    !stale &&
    !newer &&
    pr.state === 'open' &&
    canAnchor(scope, path, anchor)
  const draftKey = [
    'inline',
    d ? draftRevision(d) : '',
    head,
    data.kind || d?.kind || '',
    JSON.stringify(anchor || {}),
    ...(noteComparison ? [noteComparison.from] : []),
  ].join('|')
  const [body, write] = useComposer(refId, draftKey, d?.body || '')
  const disabled = !body.trim() || pending
  function save() {
    if (disabled) {
      return
    }
    void run(
      async () => {
        await call('draft', {
          ref: refId,
          draft: {
            id: d?.id,
            revision: d && draftRevision(d),
            anchor,
            head,
            body: body.trim(),
            code,
            kind,
            noteComparison: note ? noteComparison : undefined,
          },
        })
        write('')
        close()
      },
      note ? 'Private note saved' : 'Draft saved to your review',
    )
  }
  async function post() {
    if (disabled || !canPublish || !anchor) {
      return
    }
    if (
      !(await confirm({
        title: 'Post comment as @' + profile.login + ' on ' + profile.host + '?',
        body: (
          <div className="stack">
            <code>
              {anchor.path} · {rangeName(anchor)} · {short(head)}
            </code>
            <Markdown text={body} />
            <small>This will be visible on GitHub immediately.</small>
          </div>
        ),
        confirm: 'Post to GitHub',
      }))
    ) {
      return
    }
    void run(async () => {
      const result = await call('publish', {
        ref: refId,
        action: {
          type: 'post',
          anchor,
          head,
          body,
          draft: d && { id: d.id, revision: draftRevision(d) },
        },
      })
      write('')
      close()
      toast(result.message)
    })
  }
  return (
    <div className="draft-editor stack">
      <div className="row">
        <div className="segment">
          <button
            type="button"
            className={clsx(!note && 'selected')}
            disabled={!canPublish && note}
            onClick={() => setKind('comment')}
          >
            <MessageSquare size={13} />
            Review comment
          </button>
          <button type="button" className={clsx(note && 'selected')} onClick={() => setKind('note')}>
            <LockKeyhole size={12} />
            Private note
          </button>
        </div>
        {anchor && (
          <code className="sub ellipsis">
            {inline ? '' : basename(anchor.path) + ' · '}
            {rangeName(anchor)}
          </code>
        )}
      </div>
      {!inline && d && data.anchor && (
        <div className="notice info">
          <ArrowRightLeft size={16} />
          <span>
            Move this draft from {d.anchor?.path} {d.anchor && rangeName(d.anchor)} at {short(d.head)} to{' '}
            {anchor?.path} at {short(head)}.
          </span>
        </div>
      )}
      {!inline && code && <pre className="original">{code}</pre>}
      {!note && stale && (
        <div className="notice">
          <AlertTriangle size={14} />
          Reattach this draft to the current PR before submitting.
        </div>
      )}
      <Editor
        focus
        value={body}
        onChange={write}
        onSubmit={save}
        rows={inline ? 3 : 5}
        placeholder={note ? 'Leave a note for yourself…' : 'Write a review comment…'}
        onClose={close}
        suggestion={!note && canPublish && anchor?.side === 'RIGHT' ? code : undefined}
        actions={
          <>
            <span className="sub grow">{note ? 'Only on this Mac' : 'Local until submitted'}</span>
            <button type="button" className="btn sm ghost" disabled={pending} onClick={close}>
              Cancel
            </button>
            {!note && canPublish && (
              <button type="button" className="btn sm" disabled={disabled} onClick={() => void post()}>
                Post now
              </button>
            )}
            <button type="button" className="btn sm primary" disabled={disabled} onClick={save}>
              {pending && <Spinner size={13} />}
              {note ? 'Save note' : d ? 'Save draft' : 'Add to review'}
            </button>
          </>
        }
      />
    </div>
  )
}
export function DraftDialog({ data, close }: { data: FocusEditor; close: () => void }) {
  return (
    <Dialog
      title={data.draft ? 'Edit draft' : data.kind === 'note' ? 'Private note' : 'Draft comment'}
      subtitle={data.anchor?.path || data.draft?.anchor?.path}
      width={610}
      close={close}
    >
      <DraftEditor data={data} close={close} />
    </Dialog>
  )
}
