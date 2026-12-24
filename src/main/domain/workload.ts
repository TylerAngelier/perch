import { key } from '../../shared/contracts/common'
import type { Ref } from '../../shared/contracts/common'
import type { AlertKind, TriageChange, TriagePreferences, Workload } from '../../shared/contracts/triage'
import type { Signal, QueueState } from '../../shared/contracts/triageState'
import { defer, project, signals, sortItems, wakes } from './triage'
import type { Alert } from './triage'

export type Delivery = { ref: Ref; event: Alert }

export function freshQueue(scope: string): QueueState {
  return { scope, items: [], marks: {}, seen: {} }
}

export function updateMark(state: QueueState, change: TriageChange, now: number) {
  const id = key(change.ref)
  const s = state.items.find((i) => key(i) === id)
  if (!s) {
    throw new Error('This pull request is no longer in your inbox.')
  }
  const old = state.marks[id] || { pinned: false, nodeId: s.id }
  const next =
    'pin' in change
      ? { ...old, pinned: change.pin }
      : { ...old, snoozed: change.snooze ? defer(s, change.snooze, now) : undefined }
  if (next.snoozed || next.pinned) {
    state.marks[id] = next
  } else {
    delete state.marks[id]
  }
}

function release(state: QueueState, s: Signal, now: number, started: number, localOnly = false) {
  const id = key(s)
  const mark = state.marks[id]
  const z = mark?.snoozed
  if (!z || (localOnly && !('until' in z.condition)) || started < z.at) {
    return
  }
  if (!wakes(s, z, now)) {
    // A same-head rerun can finish at the same result and leave the last
    // context untouched. Remember intervening runs, never a gap in coverage.
    if (
      'event' in z.condition &&
      (z.condition.event === 'success' || z.condition.event === 'complete') &&
      s.checksVerified
    ) {
      mark.snoozed = {
        ...z,
        checksVerified: true,
        checks: s.checks,
        head: s.head,
        finished: s.finished,
        checkId: s.checkId,
      }
    }
    return
  }
  if (mark.pinned) {
    delete mark.snoozed
  } else {
    delete state.marks[id]
  }
  return { id: JSON.stringify([s.id, 'wake', z.at]), kind: 'wake', title: 'Snooze ended' } satisfies Alert
}

// Time-based snoozes end even without a network connection. Other events
// must come from a new GitHub observation, never from the local snapshot.
export function releaseTimers(state: QueueState, now: number, prefs: TriagePreferences) {
  const notices: Array<Delivery> = []
  let changed = false
  for (const s of state.items) {
    const event = release(state, s, now, now, true)
    if (!event) {
      continue
    }
    changed = true
    if (prefs.alerts.includes('wake')) {
      notices.push({ ref: { repo: s.repo, number: s.number }, event })
    }
  }
  return { notices, changed }
}

// Compare evidence only when the previous poll could actually observe that
// condition. Newly available metadata for an old head is a silent baseline.
function observed(s: Signal, kind: AlertKind) {
  if (s.incomplete) {
    return false
  }
  if (kind === 'failure') {
    return s.checksVerified
  }
  if (kind === 'commit') {
    return !!s.review?.commit
  }
  if (kind === 'ready' || kind === 'conflict') {
    return (
      !!s.mergeStatus &&
      s.mergeStatus !== 'UNKNOWN' &&
      !!s.mergeable &&
      s.mergeable !== 'UNKNOWN' &&
      (kind === 'conflict' ||
        (s.checksVerified && (s.reviewRequired !== undefined || s.decision !== null)))
    )
  }
  return true
}

export function reconcile(
  state: QueueState,
  incoming: Array<Signal>,
  prefs: TriagePreferences,
  started: number,
  now: number,
  warning?: string,
): Array<Delivery> {
  const notices: Array<Delivery> = []
  const before = new Map(state.items.map((s) => [s.id, s]))
  const eligible = new Set<AlertKind>(prefs.alerts)
  const first = state.since === undefined
  const since = state.since ?? started
  state.since = since
  const active = new Map<string, Signal>()
  const observedNodes = new Map<string, Signal>()
  for (const s of incoming) {
    observedNodes.set(s.id, s)
    if (s.state === 'open') {
      active.set(key(s), s)
    }
  }
  // Pins and snoozes follow the GitHub node across a repository rename.
  // A new repository reusing the previous name must never inherit them.
  const marks: QueueState['marks'] = {}
  for (const [ref, mark] of Object.entries(state.marks)) {
    const current = observedNodes.get(mark.nodeId)
    if (current?.state === 'open') {
      marks[key(current)] = mark
    } else if (!current && !active.has(ref)) {
      marks[ref] = mark
    }
  }
  state.marks = marks
  for (const s of active.values()) {
    const old = before.get(s.id)
    const wake = release(state, s, now, started)
    const silent = first || !!state.marks[key(s)]?.snoozed || s.incomplete
    const events = signals(s)
    // A PR visible for the first time may be historical, e.g. after a
    // pagination gap, newly granted access or a repository filter change.
    const previous = new Set(old ? signals(old).map((e) => e.id) : [])
    const fresh = events.filter((e) => {
      const duplicate = state.seen[e.id] !== undefined || previous.has(e.id)
      state.seen[e.id] = now
      const date =
        e.at ?? (old ? (s.head !== old.head || observed(old, e.kind) ? now : 0) : Date.parse(s.created))
      return !duplicate && eligible.has(e.kind) && date >= since
    })
    if (silent) {
      continue
    }
    const event = wake && eligible.has('wake') ? wake : fresh[0]
    if (event) {
      notices.push({ ref: { repo: s.repo, number: s.number }, event })
    }
  }
  state.items = [...active.values()]
  state.synced = now
  state.warning = warning
  // Include signals consumed while muted or snoozed. A later preference
  // change must never replay them. Prune old identities without losing
  // deduplication for active PRs (which also have the previous snapshot).
  state.seen = Object.fromEntries(
    Object.entries(state.seen)
      .filter(([, at]) => now - at < 30 * 86_400_000)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10_000),
  )
  return notices
}

export function workloadView(state: QueueState, now: number, syncing: boolean, error?: string): Workload {
  const old = !!state.synced && now - state.synced > 15 * 60_000
  const stale = !!error || old
  const items = state.items.map((s) => project(s, state.marks[key(s)], stale)).sort(sortItems)
  return {
    items,
    synced: state.synced,
    syncing,
    error,
    warning:
      state.warning || (old ? 'Showing an older snapshot. Refresh to confirm merge status.' : undefined),
  }
}
