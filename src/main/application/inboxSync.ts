import type { Settings } from '../../shared/contracts/settings'
import type { TriageChange } from '../../shared/contracts/triage'
import { actionable } from '../../shared/contracts/triage'
import type { QueueState, Signal } from '../../shared/contracts/triageState'
import { freshQueue, reconcile, releaseTimers, updateMark, workloadView } from '../domain/workload'
import type { Delivery } from '../domain/workload'

type Reader = {
  blockedUntil: () => number
  read: (
    prefs: Settings,
    prior: QueueState,
    signal: AbortSignal,
    manual: boolean,
  ) => Promise<{ items: Array<Signal>; warning?: string | undefined }>
}
type Storage = {
  settings: () => Settings
  queue: () => QueueState | undefined
  updateQueue: (
    update: (saved: QueueState | undefined) => QueueState | undefined,
  ) => QueueState | undefined
}
type Output = {
  changed: () => void
  notify: (event: Delivery) => void
  badge: (count: number) => void
}
const scopeOf = (prefs: Settings) => JSON.stringify([[...prefs.repos].sort(), [...prefs.orgs].sort()])
export function pollDelay(items: Array<Signal>, failures: number, unchanged: number) {
  if (failures) {
    return Math.min(900_000, 30_000 * 2 ** Math.min(failures - 1, 5))
  }
  if (items.some((i) => i.checksVerified && i.checks && !i.finished)) {
    return 60_000
  }
  return !items.length || unchanged > 4 ? 300_000 : 120_000
}

export class InboxSync {
  private readonly storage: Storage
  private readonly reader: Reader
  private readonly output: Output
  private prefs: Settings
  private state: QueueState
  private timer: ReturnType<typeof setTimeout> | undefined
  private due = 0
  private errors = 0
  private unchanged = 0
  private running: AbortController | undefined
  private enabled = false
  private error: string | undefined
  private tried = false
  private dirty = false
  constructor(storage: Storage, reader: Reader, output: Output) {
    this.storage = storage
    this.reader = reader
    this.output = output
    this.prefs = storage.settings()
    const scope = scopeOf(this.prefs)
    const previous = storage.queue()
    this.state =
      previous?.scope === scope ? previous : { ...freshQueue(scope), marks: previous?.marks ?? {} }
  }

  start() {
    if (this.enabled) {
      return
    }
    this.enabled = true
    this.wake()
  }
  stop() {
    this.enabled = false
    clearTimeout(this.timer)
    this.running?.abort()
    this.running = undefined
    this.output.badge(0)
  }
  view() {
    return workloadView(this.state, Date.now(), !!this.running, this.error)
  }
  // Other panels may be served by independent processes. Read their last
  // committed changes on a UI refresh and again inside every write transaction.
  refreshLocal() {
    this.configure(this.storage.settings())
    const saved = this.storage.queue()
    if (saved?.scope === this.state.scope) {
      this.state = saved
    }
  }
  private update(change: (latest: QueueState) => boolean, scope = this.state.scope) {
    const saved = this.storage.updateQueue((prior) => {
      if (
        prior &&
        prior.scope !== scope &&
        this.state.scope === scope &&
        scopeOf(this.storage.settings()) !== scope
      ) {
        // Another window changed the repository filter while this poll was in flight.
        return undefined
      }
      const state =
        prior?.scope === scope
          ? prior
          : {
              ...freshQueue(scope),
              marks: prior?.marks ?? {},
              // Invalidate outstanding polls even if a filter is later changed back.
              poll: prior?.poll,
              appliedPoll: prior?.poll,
            }
      return change(state) ? state : undefined
    })
    if (saved && saved.scope !== scope) {
      return false
    }
    if (saved) {
      this.state = saved
    }
    return true
  }
  configure(prefs: Settings) {
    const prior = this.prefs
    this.prefs = prefs
    const scope = scopeOf(prefs)
    const changed = scope !== this.state.scope
    if (changed) {
      this.update(() => true, scope)
      this.error = undefined
    }
    if (!this.enabled) {
      return
    }
    if (changed || prior.autoRefresh !== prefs.autoRefresh) {
      this.running?.abort()
      this.running = undefined
      this.tried = false
      this.due = 0
      this.wake()
    } else if (JSON.stringify(prior.triage) !== JSON.stringify(prefs.triage)) {
      this.publish()
    }
  }
  change(input: TriageChange) {
    const applied = this.update((state) => {
      updateMark(state, input, Date.now())
      return true
    })
    if (!applied) {
      throw new Error('The inbox scope changed. Refresh before updating this pull request.')
    }
    this.publish()
    this.schedule()
  }
  wake() {
    if (!this.enabled) {
      return
    }
    this.timers()
    if (this.prefs.autoRefresh || this.dirty) {
      void this.sync(this.dirty)
    } else {
      this.publish()
      this.schedule()
    }
  }
  afterWrite() {
    // An idle panel must recheck on resume even with periodic polling disabled.
    // A running poll predates this mutation and must also be replaced.
    if (!this.enabled || this.running) {
      this.dirty = true
    } else {
      void this.sync(true)
    }
  }
  open() {
    if (!this.tried) {
      void this.sync()
    }
  }

  async sync(manual = false) {
    if (!this.enabled || this.running) {
      return
    }
    const started = Date.now()
    const controller = new AbortController()
    this.dirty = false
    this.running = controller
    this.tried = true
    this.publish()
    try {
      if (this.reader.blockedUntil() > started) {
        throw new Error('GitHub quota is low. Inbox sync will resume after the rate limit resets.')
      }
      // Allocate the start order atomically across processes. Even two polls
      // in the same millisecond must agree on which observation is newer.
      let poll = 0
      const reserved = this.update((state) => {
        poll = (state.poll ?? 0) + 1
        state.poll = poll
        return true
      })
      if (!reserved) {
        return
      }
      const { items, warning } = await this.reader.read(this.prefs, this.state, controller.signal, manual)
      if (controller.signal.aborted || this.dirty) {
        return
      }
      const notices: Array<Delivery> = []
      const previous = this.state.items
      // Reconcile against the latest pins, snoozes and deduplication ledger.
      // Never let a slow response replace a newer completed GitHub observation.
      const applied = this.update((state) => {
        if ((state.appliedPoll ?? 0) >= poll) {
          return false
        }
        state.appliedPoll = poll
        notices.push(...reconcile(state, items, this.prefs.triage, started, Date.now(), warning))
        return true
      })
      if (!applied) {
        return
      }
      this.unchanged =
        JSON.stringify(this.state.items) === JSON.stringify(previous) ? this.unchanged + 1 : 0
      this.errors = 0
      this.error = undefined
      for (const n of notices) {
        this.output.notify(n)
      }
    } catch (error) {
      if (controller.signal.aborted || this.dirty) {
        return
      }
      this.errors++
      this.error = error instanceof Error ? error.message : 'Could not refresh the inbox.'
    } finally {
      if (!controller.signal.aborted) {
        this.running = undefined
        if (this.dirty) {
          void this.sync(true)
        } else {
          this.due = Date.now() + pollDelay(this.state.items, this.errors, this.unchanged)
          this.timers()
          this.publish()
          this.schedule()
        }
      }
    }
  }
  private publish() {
    const count = this.prefs.triage.badge ? actionable(this.view().items, this.prefs.triage.hidden) : 0
    this.output.badge(count)
    this.output.changed()
  }
  private timers() {
    let changed = false
    const notices: Array<Delivery> = []
    this.update((state) => {
      const result = releaseTimers(state, Date.now(), this.prefs.triage)
      changed = result.changed
      notices.push(...result.notices)
      return changed
    })
    if (changed) {
      for (const n of notices) {
        this.output.notify(n)
      }
      this.publish()
    }
  }
  private schedule() {
    clearTimeout(this.timer)
    if (!this.enabled) {
      return
    }
    const now = Date.now()
    const next =
      this.prefs.autoRefresh && !this.running ? Math.max(this.due, this.reader.blockedUntil()) : Infinity
    let deadline = next
    for (const mark of Object.values(this.state.marks)) {
      const condition = mark.snoozed?.condition
      if (condition && 'until' in condition && condition.until > now) {
        deadline = Math.min(deadline, condition.until)
      }
    }
    if (this.state.synced && this.state.synced + 900_001 > now) {
      deadline = Math.min(deadline, this.state.synced + 900_001)
    }
    if (!Number.isFinite(deadline)) {
      return
    }
    this.timer = setTimeout(
      () => {
        if (!this.enabled) {
          return
        }
        this.timers()
        if (Date.now() >= next) {
          void this.sync()
        } else {
          this.publish()
          this.schedule()
        }
      },
      Math.min(2_147_483_647, Math.max(1, deadline - now)),
    )
    this.timer.unref()
  }
}
