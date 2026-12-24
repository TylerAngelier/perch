import { useState } from 'react'
import { MessageSquare } from 'lucide-react'
import type { Anchor, ChangedFile } from '../../shared/domain'
import { useReview } from '../reviewContext'
import { canAnchor, insidePatch, patchSelection } from '../../shared/patch'
import { Dialog } from '../components'
import { rangeName, isElement } from '../core'
import { parseLineRange } from './model'

const row = (n: Node) => (isElement(n) ? n : n.parentElement)?.closest<HTMLElement>('[data-line]')
declare global {
  interface ShadowRoot {
    getSelection?(): Selection | null
  }
}
// CodeView keeps code in a shadow tree. Use the actual rows, since wrapping, annotations
// and hidden context make screen coordinates and counting newlines unreliable.
export function selectedCode(root: ShadowRoot): Anchor | 'mixed' | undefined {
  const selection = root.getSelection?.()
  if (!selection || selection.isCollapsed || !selection.rangeCount) {
    return
  }
  const range = selection.getRangeAt(0)
  const first = row(range.startContainer),
    last = row(range.endContainer)
  if (!first || !last || first === last || first.getRootNode() !== root || last.getRootNode() !== root) {
    return
  }
  const col = first.closest('code[data-code]')
  if (!col || last.closest('code[data-code]') !== col) {
    return 'mixed'
  }
  const path = root.host.querySelector<HTMLElement>('.diff-heading')?.dataset.path
  if (!path) {
    return
  }
  const unified = col.hasAttribute('data-unified')
  const deleted = [first, last].some((n) => n.dataset.lineType === 'change-deletion')
  const added = [first, last].some((n) => n.dataset.lineType === 'change-addition')
  if (deleted && added) {
    return 'mixed'
  }
  const old = col.hasAttribute('data-deletions') || (unified && deleted)
  // In unified view the context number is on the new side, with the old number in alt-line.
  const number = (n: HTMLElement) =>
    Number(old && unified && n.dataset.altLine ? n.dataset.altLine : n.dataset.line)
  const a = number(first),
    b = number(last)
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a <= 0 || b < a) {
    return
  }
  return { path, side: old ? 'LEFT' : 'RIGHT', startLine: a === b ? undefined : a, line: b }
}

export function RangeDialog({
  file,
  anchor,
  close,
  choose,
}: {
  file: ChangedFile
  anchor?: Anchor | undefined
  close: () => void
  choose: (a: Anchor) => void
}) {
  const { scope, fullFiles } = useReview()
  const canonical = fullFiles.data?.files.find((f) => f.path === file.path)
  const incremental = scope.kind === 'since-review'
  const [side, setSide] = useState<Anchor['side']>(
    incremental ? 'RIGHT' : anchor?.side || (file.status === 'removed' ? 'LEFT' : 'RIGHT'),
  )
  const [text, write] = useState(
    anchor ? (anchor.startLine ? anchor.startLine + '-' : '') + anchor.line : '',
  )
  const range = parseLineRange(file.path, side, text)
  const valid = range && insidePatch(file.patch, range) && canAnchor(scope, canonical, range)
  const preview = valid ? patchSelection(file.patch, range) : null
  const problem = !text.trim()
    ? null
    : !range
      ? 'Enter a line or range such as 10–17.'
      : !valid
        ? incremental
          ? 'Choose new lines that are also in a single hunk of the full PR.'
          : 'Choose lines on one side of a single GitHub diff hunk.'
        : null
  return (
    <Dialog
      width={475}
      title="Comment on lines"
      subtitle={<span className="break">{file.path}</span>}
      close={close}
      footer={
        <>
          <button type="button" className="btn" onClick={close}>
            Cancel
          </button>
          <button type="submit" form="select-line-range" className="btn primary" disabled={!valid}>
            <MessageSquare size={14} />
            Write comment
          </button>
        </>
      }
    >
      <form
        id="select-line-range"
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) {
            choose(range)
          }
        }}
      >
        <div className="spaced">
          <strong>Line range</strong>
          <div className="segment">
            {(['LEFT', 'RIGHT'] as const).map((s) => (
              <button
                type="button"
                key={s}
                disabled={
                  s === 'LEFT' ? incremental || file.status === 'added' : file.status === 'removed'
                }
                className={s === side ? 'selected' : ''}
                aria-pressed={s === side}
                onClick={() => setSide(s)}
              >
                {s === 'LEFT' ? 'Old' : 'New'}
              </button>
            ))}
          </div>
        </div>
        <input
          className="input"
          data-focus
          aria-label="Line range"
          value={text}
          placeholder="10–17"
          spellCheck={false}
          onFocus={(e) => e.target.select()}
          onChange={(e) => write(e.target.value)}
        />
        {problem ? (
          <p role="status" className="danger sub">
            {problem}
          </p>
        ) : valid ? (
          <>
            <small className="sub">
              {rangeName(range)} · {range.line - (range.startLine || range.line) + 1}{' '}
              {range.startLine ? 'lines' : 'line'}
            </small>
            <pre className="range-preview">{preview}</pre>
          </>
        ) : null}
        <div className="sub">
          You can also drag across the code or line numbers, or click the first number and Shift-click the
          last.
        </div>
      </form>
    </Dialog>
  )
}
