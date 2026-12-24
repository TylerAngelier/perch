import type { Destination } from '../../shared/contracts/navigation'

type Visit = { target: Destination; id: number; top?: number }
export type History = { entries: Array<Visit>; index: number; latest: number }
export const atReview: History = { entries: [], index: -1, latest: 0 }
export type Action = { open: Destination } | 'back' | 'forward' | 'review'
export function travel(state: History, action: Action, top?: number): History {
  if (top !== undefined && state.index >= 0) {
    state = {
      ...state,
      entries: state.entries.map((row, i) => (i === state.index ? { ...row, top } : row)),
    }
  }
  if (action === 'review') {
    return { ...state, index: -1 }
  }
  if (action === 'back') {
    return { ...state, index: Math.max(-1, state.index - 1) }
  }
  if (action === 'forward') {
    return { ...state, index: Math.min(state.entries.length - 1, state.index + 1) }
  }
  const latest = state.latest + 1
  const entries = [...state.entries.slice(0, state.index + 1), { id: latest, target: action.open }].slice(
    -48,
  )
  return { entries, index: entries.length - 1, latest }
}
