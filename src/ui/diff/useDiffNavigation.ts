import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { CodeViewLineSelection, CodeViewScrollTarget } from '@pierre/diffs'
import { useApp } from '../core'
import { useReview } from '../reviewContext'
import type { Jump } from '../reviewContext'
import type { Anchor, FileList } from '../../shared/domain'
import { diffSide, rangeFor } from './model'
import type { Source } from './model'
import type { usePosition } from './usePosition'

type Navigation = {
  list: FileList
  sources: Map<string, Source>
  position: ReturnType<typeof usePosition>
  fold: (path: string, value: boolean) => void
  setThreads: (value: boolean) => void
  onSelect: (selection: CodeViewLineSelection | null) => void
}
type Target = { anchor: Anchor; at?: number }

export function useDiffNavigation({ list, sources, position, fold, setThreads, onSelect }: Navigation) {
  const { jump, tab } = useReview()
  const { toast } = useApp()
  const { cancelRestore, changeCurrent, currentRef, viewer } = position
  const jumpToken = useRef<number>(undefined)
  const hunkTarget = useRef<Target>(undefined)
  const [destination, setDestination] = useState<CodeViewScrollTarget>()
  // Commit the fold changes and the destination together. Scrolling before
  // CodeView has the new item heights can restore the old file's header.
  useLayoutEffect(() => {
    if (!destination) {
      return
    }
    viewer.current?.scrollTo(destination)
    const target = hunkTarget.current
    if (target) {
      // Rapid key presses use the requested hunk until the viewport catches up.
      const frame = requestAnimationFrame(() => {
        target.at = viewer.current?.getInstance()?.getScrollTop() ?? 0
      })
      return () => cancelAnimationFrame(frame)
    }
  }, [destination, viewer])
  const hunks = useMemo<Array<Anchor>>(
    () =>
      [...sources.values()].flatMap((s) =>
        (s.diff?.hunks || []).map((h) => {
          const left = !h.additionCount
          const prefix = h.hunkContent[0]?.type === 'context' ? h.hunkContent[0].lines : 0
          return {
            path: s.file.path,
            line: (left ? h.deletionStart : h.additionStart) + prefix,
            side: left ? ('LEFT' as const) : ('RIGHT' as const),
          }
        }),
      ),
    [sources],
  )
  function navigate(j: Jump, emphasize = false, target?: Target) {
    cancelRestore()
    const { path, line } = j
    const source = sources.get(path)
    if (!source) {
      toast('This path is outside the current diff.', true)
      return
    }
    fold(path, false)
    changeCurrent(path)
    hunkTarget.current = target
    const side = diffSide(j.side)
    if (line && emphasize) {
      onSelect({
        id: path,
        range: rangeFor({ path, line, side: j.side || 'RIGHT', startLine: j.startLine }),
      })
    } else {
      onSelect(null)
    }
    setDestination(
      line && source.diff
        ? { type: 'line', id: path, lineNumber: line, side, align: 'center' }
        : { type: 'item', id: path, align: 'start' },
    )
  }
  function selectFile(path: string) {
    navigate({ path })
  }
  function stepFile(n: number) {
    const i = list.files.findIndex((f) => f.path === currentRef.current)
    const next = list.files[i + n]
    if (next) {
      selectFile(next.path)
    } else {
      toast(n > 0 ? 'Last file' : 'First file')
    }
  }
  function stepHunk(delta: number) {
    const v = viewer.current?.getInstance()
    if (!v || !hunks.length) {
      return
    }
    const y = v.getScrollTop()
    const last = hunkTarget.current
    const prior =
      last && (last.at === undefined || Math.abs(y - last.at) < 4)
        ? hunks.findIndex(
            (h) =>
              h.path === last.anchor.path && h.side === last.anchor.side && h.line === last.anchor.line,
          )
        : -1
    const top = (h: Anchor) =>
      v.getScrollTargetRect({ type: 'line', id: h.path, lineNumber: h.line, side: diffSide(h.side) })
        ?.top ??
      v.getTopForItem(h.path) ??
      0
    const index =
      prior >= 0
        ? prior + delta
        : delta > 0
          ? hunks.findIndex((h) => top(h) > y + 45)
          : hunks.findLastIndex((h) => top(h) < y + 38)
    const hunk = hunks[index]
    if (!hunk) {
      toast(delta > 0 ? 'Last hunk' : 'First hunk')
      return
    }
    navigate(hunk, true, { anchor: hunk })
  }
  const followJump = useEffectEvent((target: Jump) => {
    if (target.thread) {
      setThreads(true)
    }
    navigate(target, true)
  })
  useEffect(() => {
    if (!jump?.path || jump.token === jumpToken.current || tab !== 'files') {
      return
    }
    jumpToken.current = jump.token
    followJump(jump)
  }, [jump, tab])
  return { stepFile, stepHunk, selectFile, navigate }
}
