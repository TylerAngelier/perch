import { fullPR } from '../../shared/domain'
import type { DiffScope, DiffPosition, PRLocal, Ref } from '../../shared/domain'

export function revisionKey(head: string, base: string, scope: DiffScope = fullPR) {
  if (scope.kind === 'since-review') {
    return 'since:' + scope.from + ':' + head
  }
  return scope.kind === 'commit' ? 'commit:' + scope.sha : 'pr:' + head + ':' + base
}

export function restorePosition(positions: PRLocal['positions'], scope: string) {
  if (!positions) {
    return
  }
  const saved = positions[scope]
  if (saved) {
    return saved
  }
  // 0.2.0 stored both full reviews and single commits by SHA alone. Only
  // consult that record before we have a more precise position for this head.
  const [kind, sha] = scope.split(':')
  if (
    kind === 'since' ||
    !sha ||
    Object.keys(positions).some((id) => id.startsWith(kind + ':' + sha + ':'))
  ) {
    return
  }
  return positions[sha]
}

type Save = (ref: Ref, scope: string, position: DiffPosition) => void
// One writer per mounted revision. Flushing on unmount must still target
// the prior PR, even after the app has selected another one.
export function positionWriter(ref: Ref, scope: string, save: Save) {
  let pending: DiffPosition | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  function flush() {
    clearTimeout(timer)
    if (!pending) {
      return
    }
    const value = pending
    pending = undefined
    save(ref, scope, value)
  }
  return {
    record(value: DiffPosition) {
      pending = value
      clearTimeout(timer)
      timer = setTimeout(flush, 220)
    },
    flush,
  }
}
