import { agentName } from '../surface'
import { ArrowUpRight, ArrowRightLeft, FilePenLine, LockKeyhole, Pencil, Trash2 } from 'lucide-react'
import { clsx } from 'clsx'
import type { Draft } from '../../shared/domain'
import { draftRevision } from '../../shared/domain'
import { call, err } from '../api'
import { rangeName, short, useApp } from '../core'
import { useReview } from '../reviewContext'
import { IconBtn } from '../components'
import { Markdown } from '../markdown'

export function DraftCard({
  draft: d,
  inline,
  include,
}: {
  draft: Draft
  inline?: boolean
  include?: { checked: boolean; set: (v: boolean) => void }
}) {
  const { pr, refId, go, editDraft, moveDraft } = useReview()
  const { confirm, toast } = useApp()
  const note = d.kind === 'note'
  const stale = d.head !== pr.head
  const a = d.anchor
  const remove = async () => {
    if (
      !(await confirm({
        title: note ? 'Delete private note?' : 'Discard draft?',
        body: <Markdown text={d.body} />,
        confirm: note ? 'Delete note' : 'Discard draft',
        danger: true,
      }))
    ) {
      return
    }
    try {
      await call('drop', { ref: refId, id: d.id, revision: draftRevision(d) })
    } catch (error) {
      toast(err(error), true)
    }
  }
  return (
    <div className={clsx('draft-card', note && 'note', stale && 'stale', inline && 'inline')}>
      <div className="row">
        {include && !note && (
          <input
            type="checkbox"
            checked={include.checked}
            onChange={(e) => include.set(e.target.checked)}
            aria-label={'Include comment ' + (a ? rangeName(a) : '')}
          />
        )}
        <span className={clsx('badge', note ? 'warn' : 'accent')}>
          {note ? <LockKeyhole size={11} /> : <FilePenLine size={11} />}
          {note ? 'Private note' : d.origin === 'codex' ? agentName + ' draft' : 'Draft'}
        </span>
        {a && (
          <button
            type="button"
            className="draft-path"
            disabled={stale}
            title={a.path}
            onClick={() => go(a, d.noteComparison)}
          >
            <span className="ellipsis">
              {inline ? '' : a.path + ' · '}
              {rangeName(a)}
              {d.noteComparison && ' · since ' + short(d.noteComparison.from)}
            </span>
            {!inline && !stale && <ArrowUpRight size={12} />}
          </button>
        )}
        {stale && <span className="badge warn">{short(d.head)} · Earlier revision</span>}
        <span className="grow" />
        {!inline && a && !note && (
          <button type="button" className="bare" onClick={() => moveDraft(d)} title="Select another line">
            <ArrowRightLeft size={13} />
            Reattach
          </button>
        )}
        <IconBtn label="Edit draft" icon={Pencil} size={13} onClick={() => editDraft({ draft: d })} />
        <IconBtn
          label={note ? 'Delete note' : 'Discard draft'}
          icon={Trash2}
          size={13}
          onClick={() => void remove()}
        />
      </div>
      {(stale || d.noteComparison) && d.code && (
        <details>
          <summary>Original code</summary>
          <pre className="original">{d.code}</pre>
        </details>
      )}
      <Markdown text={d.body} />
    </div>
  )
}
