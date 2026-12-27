import { useLayoutEffect, useRef } from 'react'
import { ArrowUpRight, Braces, ChevronLeft, Crosshair, Eye, ListTree, X } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Location, Lookup, Match } from '../../shared/contracts/navigation'
import { IconBtn, Loading, popupBounds } from '../components'
import { short } from '../core'
import { Coverage } from './search'

export type InspectMode = 'definition' | 'peek' | 'references'
type InspectorProps = {
  anchor: DOMRect
  name: string
  sha: string
  mode: InspectMode
  lookup: Lookup | undefined
  peek: string | undefined
  busy: boolean
  failure?: ReactNode
  open: (target: Location) => void
  change: (mode: InspectMode, match?: Match) => void
  close: () => void
  more: () => void
  pause: (() => void) | undefined
  hold: () => void
  leave: () => void
}

function Excerpt({ target, source }: { target: Match; source: string }) {
  const start = Math.max(0, target.line - 4)
  const lines = source.split('\n', start + 12).slice(start)
  return (
    <pre className="nav-excerpt">
      {lines.map((line, i) => (
        <span key={i} className={start + i + 1 === target.line ? 'current' : ''}>
          <span>{start + i + 1}</span>
          {line + '\n'}
        </span>
      ))}
    </pre>
  )
}

export function Inspector({
  anchor,
  name,
  mode,
  sha,
  lookup,
  peek,
  busy,
  failure,
  open,
  change,
  close,
  more,
  pause,
  hold,
  leave,
}: InspectorProps) {
  const el = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const box = el.current
    if (!box) {
      return
    }
    const place = () => {
      const w = box.offsetWidth,
        h = box.offsetHeight
      const bounds = popupBounds()
      const available = bounds.bottom - anchor.bottom - 16
      box.style.left =
        Math.max(bounds.left + 12, Math.min(anchor.left - 14, bounds.right - w - 12)) + 'px'
      box.style.top =
        Math.max(
          bounds.top + 12,
          available >= h
            ? anchor.bottom + 5
            : anchor.top - 5 >= h + bounds.top + 12
              ? Math.min(anchor.top - 5, bounds.bottom - 12) - h
              : bounds.bottom - h - 12,
        ) + 'px'
    }
    const observer = new ResizeObserver(place)
    observer.observe(box)
    window.addEventListener('resize', place)
    window.addEventListener('perch-theme', place)
    place()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
      window.removeEventListener('perch-theme', place)
    }
  }, [anchor])
  const refs = mode === 'references'
  const target = !refs && lookup?.results.length === 1 ? lookup.results[0] : undefined
  return (
    <div
      ref={el}
      role="dialog"
      aria-label={'Code navigation for ' + name}
      className={'nav-card nav-' + mode}
      onPointerEnter={hold}
      onPointerLeave={leave}
      onFocus={hold}
    >
      <header>
        {mode !== 'definition' && (
          <IconBtn
            label="Back to definition"
            icon={ChevronLeft}
            size={14}
            onClick={() => change('definition')}
          />
        )}
        {refs ? <ListTree size={16} /> : <Braces className="nav-symbol" size={16} />}
        <strong className="ellipsis">
          {refs ? (lookup?.provider === 'structural' ? 'Possible references to ' : 'References to ') : ''}
          {name}
        </strong>
        <span className="grow ellipsis sub">{refs ? lookup?.results.length : target?.kind}</span>
        {lookup && (
          <span className="nav-quality">
            {lookup.provider === 'semantic' ? 'Semantic' : 'Structural'}
            {!refs && (lookup.results.length === 1 ? ' match' : ' candidates')}
          </span>
        )}
        <IconBtn label="Close code navigation" icon={X} size={14} onClick={close} />
      </header>
      {failure ||
        (!lookup ? (
          <Loading label="Looking up symbol…" />
        ) : target ? (
          <>
            <div className="nav-detail">
              <code>{target.signature}</code>
              {target.documentation && <p>{target.documentation}</p>}
              <div className="row sub">
                <span className="ellipsis">
                  {target.path}:{target.line}
                </span>{' '}
                · {short(sha)}
              </div>
            </div>
            {mode === 'peek' &&
              (peek === undefined ? (
                <Loading label="Opening definition…" />
              ) : (
                <Excerpt target={target} source={peek} />
              ))}
          </>
        ) : (
          <div className="nav-choices">
            {!lookup.results.length ? (
              <div className="nav-blank">
                No {refs ? 'references' : 'definitions'} found in the indexed files.
              </div>
            ) : (
              lookup.results.map((row, i) => (
                <button type="button" key={i} onClick={() => open(row)}>
                  <span className="ellipsis">
                    {row.path}:{row.line}
                  </span>
                  <code className="ellipsis">{row.signature}</code>
                </button>
              ))
            )}
          </div>
        ))}
      {lookup?.fallback && <div className="nav-coverage">{lookup.fallback}</div>}
      {lookup && (refs || !target || lookup.warning || lookup.more) && (
        <Coverage lookup={lookup} busy={busy} more={more} pause={pause} />
      )}
      {!refs && lookup && (
        <footer>
          {target && (
            <button type="button" onClick={() => open(target)}>
              <ArrowUpRight size={14} /> Definition
            </button>
          )}
          {target && mode !== 'peek' && (
            <button type="button" onClick={() => change('peek', target)}>
              <Eye size={14} /> Peek
            </button>
          )}
          <button type="button" onClick={() => change('references')}>
            <Crosshair size={14} /> Find references
          </button>
        </footer>
      )}
    </div>
  )
}
