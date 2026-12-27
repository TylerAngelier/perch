import {
  ArrowLeft,
  ArrowRight,
  Braces,
  CornerUpLeft,
  ExternalLink,
  Files,
  LockKeyhole,
  PanelLeft,
} from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { Destination } from '../../shared/contracts/navigation'
import { IconBtn } from '../components'
import { FileSymbol } from '../diff/tree'
import { short } from '../core'
import { inChatGPT } from '../surface'
import type { SearchMode } from './search'

export function Reader({
  location,
  sidebar,
  children,
  back,
  forward,
  returnToReview,
  quick,
  editor,
}: {
  location: Destination
  sidebar: ReactNode
  children: ReactNode
  back: () => void
  forward: (() => void) | undefined
  returnToReview: () => void
  quick: (mode: SearchMode) => void
  editor: (() => void) | undefined
}) {
  const reader = useRef<HTMLElement>(null)
  const [compact, setCompact] = useState(() => inChatGPT && window.innerWidth <= 560)
  const [pinned, setPinned] = useState(true)
  const [overlay, setOverlay] = useState(false)
  const show = compact ? overlay : pinned
  const toggle = compact ? setOverlay : setPinned
  // Match the reader's container query. A newly opened file should always
  // be visible, even after moving the panel from fullscreen into a thread.
  useLayoutEffect(() => {
    if (!inChatGPT || !reader.current) {
      return
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) {
        setCompact(entry.contentRect.width <= 560)
        setOverlay(false)
      }
    })
    observer.observe(reader.current)
    return () => observer.disconnect()
  }, [location])
  return (
    <section
      ref={reader}
      className="nav-reader"
      aria-label="Repository file viewer"
      onKeyDown={(event) => {
        if (compact && show && event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          setOverlay(false)
        }
      }}
    >
      <div className="nav-toolbar">
        <IconBtn
          label="Toggle repository files"
          icon={PanelLeft}
          onClick={() => toggle(!show)}
          aria-pressed={show}
        />
        <IconBtn label="Back  ⌘[" icon={ArrowLeft} onClick={back} />
        <IconBtn label="Forward  ⌘]" icon={ArrowRight} onClick={forward} disabled={!forward} />
        <span className="nav-separator" />
        <FileSymbol path={location.path} />
        <strong className="grow ellipsis" title={location.path}>
          {location.path}
        </strong>
        <span className="sub">
          <LockKeyhole size={12} /> Read-only · {short(location.sha)}
        </span>
        {location.provider && (
          <span
            className="nav-quality"
            title={
              location.provider === 'structural'
                ? 'Matched by the local syntax index. Names and imports can be ambiguous.'
                : 'Resolved by the TypeScript language server using isolated source files.'
            }
          >
            {location.provider === 'structural' ? 'Structural' : 'Semantic'}
          </span>
        )}
        {editor && <IconBtn label="Open in external editor" icon={ExternalLink} onClick={editor} />}
        <IconBtn label="Search symbols  ⌘T" icon={Braces} onClick={() => quick('symbols')} />
        <IconBtn label="Quick open  ⌘P" icon={Files} onClick={() => quick('files')} />
        <button type="button" className="btn sm" title="Back to review" onClick={returnToReview}>
          <CornerUpLeft size={14} /> Back to review
        </button>
      </div>
      <div className="nav-body">
        {show && sidebar}
        {children}
      </div>
    </section>
  )
}
