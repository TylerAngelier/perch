import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Files } from 'lucide-react'
import type { FileList } from '../../shared/domain'
import type { Location, Lookup } from '../../shared/contracts/navigation'
import { useCommand, isElement } from '../core'
import { useReview } from '../reviewContext'
import { Inspect } from './inspect'
import { ReadOnly } from './view'
import type { ReaderHandle } from './view'
import { Palette } from './queries'
import type { SearchMode } from './search'
import type { Action } from './history'
import { atReview, travel } from './history'
import type { Interaction, SymbolTarget } from './tokens'
import { useTokens } from './tokens'

type Card = { spot: SymbolTarget; stamp: number }

export function useNavigation(list: FileList | undefined) {
  const { tab, refId, jump, pr, scope, setTab } = useReview()
  const active = tab === 'files'
  const [history, setHistory] = useState(atReview)
  const entry = history.entries[history.index]
  const [dialog, show] = useState<SearchMode>()
  const [card, inspect] = useState<Card>()
  const stamp = useRef(0)
  const entering = useRef<number>(0)
  const leaving = useRef<number>(0)
  const pinned = useRef(false)
  const clicked = useRef<{ element: HTMLElement; rect: DOMRect } | undefined>(undefined)
  const viewer = useRef<ReaderHandle>(null)
  const lastJump = useRef(jump)
  const clear = useCallback(() => {
    clearTimeout(entering.current)
    clearTimeout(leaving.current)
  }, [])
  const close = useCallback(() => {
    clear()
    pinned.current = false
    clicked.current = undefined
    inspect(undefined)
  }, [clear])
  const hold = useCallback(() => clear(), [clear])
  const leave = useCallback(() => {
    clear()
    if (!pinned.current) {
      leaving.current = window.setTimeout(close, 240)
    }
  }, [clear, close])
  const interaction = useMemo<Interaction>(
    () => ({
      enter(spot, element) {
        if ((!spot.direct && pinned.current) || document.querySelector('dialog[open],.menu')) {
          return
        }
        clear()
        const open = () => {
          const rect = element.getClientRects()[0]
          if (!element.isConnected || !rect) {
            return
          }
          pinned.current = spot.direct
          clicked.current = spot.direct ? { element, rect } : undefined
          inspect({ spot, stamp: ++stamp.current })
        }
        if (spot.direct) {
          open()
        } else {
          entering.current = window.setTimeout(open, 470)
        }
      },
      leave,
    }),
    [clear, leave],
  )
  // The new side is immutable even while patches are loading. Never
  // substitute the target branch for a missing merge base or commit parent.
  const head = list?.head ?? (scope.kind === 'commit' ? scope.sha : pr.head)
  const base = list?.base ?? (scope.kind === 'since-review' ? scope.from : '')
  const tokens = useTokens(head, base, list?.files, interaction)
  const move = useCallback(
    (action: Action) => {
      close()
      show(undefined)
      const top = viewer.current?.getInstance()?.getScrollTop()
      setHistory((previous) => travel(previous, action, top))
    },
    [close],
  )
  const open = (sha: string, row: Location, provider?: Lookup['provider']) =>
    move({ open: { path: row.path, line: row.line, column: row.column, sha, provider } })
  const quick = useCallback(
    (mode: SearchMode) => {
      close()
      if (head) {
        show(mode)
      }
    },
    [close, head],
  )
  const covered = !!entry
  const forward = history.index + 1 < history.entries.length
  useLayoutEffect(() => clear, [clear])
  useEffect(() => {
    function dismiss(event: Event) {
      const target = event.target
      if (isElement(target) && target.closest('.nav-card')) {
        return
      }
      if (event.type === 'scroll') {
        if (!isElement(target) || !target.closest('.code-view')) {
          return
        }
        // Focus can queue a scroll notification before a Command-click and
        // deliver it during lookup. Dismiss only if the clicked token moved.
        const origin = clicked.current
        const rect = origin?.element.getClientRects()[0]
        if (origin && rect && rect.x === origin.rect.x && rect.y === origin.rect.y) {
          return
        }
      }
      close()
    }
    window.addEventListener('scroll', dismiss, true)
    window.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('blur', dismiss)
    return () => {
      window.removeEventListener('scroll', dismiss, true)
      window.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('blur', dismiss)
    }
  }, [close])
  useEffect(() => {
    if (!active || !jump || lastJump.current === jump) {
      return
    }
    const task = requestAnimationFrame(() => {
      lastJump.current = jump
      move('review')
    })
    return () => cancelAnimationFrame(task)
  }, [jump, move, active])
  useCommand((name) => {
    if (document.querySelector('dialog[open],.menu')) {
      return
    }
    if (name === 'quickOpen' || name === 'symbols') {
      setTab('files')
      quick(name === 'symbols' ? 'symbols' : 'files')
    }
    if (!active) {
      return
    }
    if (name === 'codeBack' && covered) {
      move('back')
    }
    if (name === 'codeForward' && forward) {
      move('forward')
    }
    if (name === 'find' && covered) {
      viewer.current?.openSearch({ mode: 'find' })
    }
    if (name === 'diffEscape') {
      if (card) {
        close()
      } else if (viewer.current?.isSearchOpen()) {
        viewer.current.closeSearch()
      } else if (covered) {
        move('back')
      }
    }
  })
  const trigger = (
    <button
      type="button"
      className="nav-launch"
      aria-label="Quick open"
      title="Open a repository file  ⌘P"
      onClick={() => quick('files')}
      disabled={!head}
    >
      <Files size={15} />
      <span>Quick open</span>
      <kbd>⌘ P</kbd>
    </button>
  )
  const overlay = (
    <>
      {entry && (
        <ReadOnly
          refId={refId}
          target={entry.target}
          open={(row) => open(entry.target.sha, row)}
          back={() => move('back')}
          forward={forward ? () => move('forward') : undefined}
          quick={quick}
          review={() => move('review')}
          interact={interaction}
          viewer={viewer}
          top={entry.top}
          visit={entry.id}
        />
      )}
      {active && dialog && (
        <Palette
          initial={{ ref: refId, sha: entry?.target.sha ?? head }}
          head={head}
          base={base}
          start={dialog}
          close={() => show(undefined)}
          open={open}
        />
      )}
      {active && card && (
        <Inspect
          key={card.stamp}
          refId={refId}
          spot={card.spot}
          open={(row, provider) => open(card.spot.sha, row, provider)}
          hold={hold}
          leave={leave}
          close={close}
          pin={() => {
            pinned.current = true
            clear()
          }}
        />
      )}
    </>
  )
  return { trigger, tokens, covered, inspecting: !!card, overlay }
}
