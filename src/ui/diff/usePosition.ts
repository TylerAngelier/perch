import { useCallback, useLayoutEffect, useState, useRef } from 'react'
import type { CodeViewHandle } from '@pierre/diffs/react'
import { call } from '../api'
import { cache, localKey, refOf } from '../core'
import type { Result } from '../api'
import type { ChangedFile, DiffPosition, Ref, PRLocal } from '../../shared/domain'
import type { Inlay } from './items'
import type { Source } from './model'
import { positionWriter, restorePosition } from './position'

type ViewHandle = CodeViewHandle<Inlay, undefined>
function save(ref: Ref, scope: string, position: DiffPosition) {
  cache.setQueryData<Result<'local'>>(
    localKey(ref),
    (old) =>
      old && {
        ...old,
        selectedFile: position.path,
        positions: { ...old.positions, [scope]: position },
      },
  )
  void call('position', { ref, scope, ...position }).catch(() => {
    /* Reading can continue with the cached position. */
  })
}
type Options = {
  refId: Ref
  scope: string
  tab: string
  positions: PRLocal['positions']
  jumping: boolean
  sources: Map<string, Source>
  collapsed: (file: ChangedFile) => boolean
}
export function usePosition({ refId, scope, tab, positions, jumping, sources, collapsed }: Options) {
  const [writer] = useState(() => positionWriter(refOf(refId), scope, save))
  const [stored] = useState(() => {
    const position = !jumping ? restorePosition(positions, scope) : undefined
    return position && sources.has(position.path) ? position : undefined
  })
  const restoring = useRef(!!stored)
  const viewer = useRef<ViewHandle>(null)
  const [current, setCurrent] = useState(stored?.path ?? sources.keys().next().value ?? '')
  const currentRef = useRef(current)
  const changeCurrent = useCallback((id: string) => {
    if (currentRef.current !== id) {
      currentRef.current = id
      setCurrent(id)
    }
  }, [])
  useLayoutEffect(() => writer.flush, [writer])
  const onScroll = useCallback(
    (y: number, v: NonNullable<ReturnType<ViewHandle['getInstance']>>) => {
      if (tab !== 'files' || !v.getHeight()) {
        return
      }
      const visible = v.getRenderedItems()
      const item = visible.findLast((it) => (v.getTopForItem(it.id) ?? Infinity) <= y + 3) || visible[0]
      if (!item) {
        return
      }
      changeCurrent(item.id)
      if (restoring.current) {
        return
      }
      // getScrollAnchor uses this frame's position instead of the last rendered one.
      const pin = v.getScrollAnchor(y)
      const line =
        pin?.type === 'line' && pin.id === item.id
          ? { number: pin.lineNumber, side: pin.side, viewportOffset: pin.viewportOffset }
          : undefined
      writer.record({ path: item.id, offset: y - (v.getTopForItem(item.id) ?? 0), line })
    },
    [tab, changeCurrent, writer],
  )
  // Loading full files may expose leading context that wasn't in GitHub's patch.
  // Anchor one more time after hydration, unless the user already took control.
  useLayoutEffect(() => {
    if (!stored) {
      return
    }
    const cancel = () => {
      restoring.current = false
    }
    const inputs = ['pointerdown', 'wheel', 'touchstart', 'keydown']
    for (const event of inputs) {
      window.addEventListener(event, cancel, true)
    }
    return () => {
      for (const event of inputs) {
        window.removeEventListener(event, cancel, true)
      }
    }
  }, [stored])
  const sourceToRestore = stored && sources.get(stored.path)
  useLayoutEffect(() => {
    if (!restoring.current || !stored) {
      return
    }
    if (!sourceToRestore || collapsed(sourceToRestore.file)) {
      restoring.current = false
      return
    }
    if (!sourceToRestore.data && !sourceToRestore.why) {
      return
    }
    const handle = requestAnimationFrame(() => {
      if (!restoring.current) {
        return
      }
      restoring.current = false
      const { path, offset, line } = stored
      const instance = viewer.current?.getInstance()
      if (!instance) {
        return
      }
      instance.scrollToAnchor(
        line && sourceToRestore.diff
          ? {
              type: 'line',
              id: path,
              lineNumber: line.number,
              side: line.side,
              viewportOffset: line.viewportOffset,
            }
          : { type: 'item', id: path, viewportOffset: -offset },
        'instant',
      )
      requestAnimationFrame(() => {
        if (viewer.current?.getInstance() === instance) {
          onScroll(instance.getScrollTop(), instance)
        }
      })
    })
    return () => cancelAnimationFrame(handle)
  }, [stored, sourceToRestore, collapsed, onScroll])

  const cancelRestore = () => {
    restoring.current = false
  }
  return { viewer, stored, cancelRestore, current, currentRef, changeCurrent, onScroll }
}
