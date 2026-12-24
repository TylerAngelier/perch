import { key } from '../../shared/domain'
import type { Ref, Settings, Workspace, WorkspaceInfo, WorkspacePreview } from '../../shared/domain'
import { blocker, cleanupPolicy } from '../domain/workspace'
import type { CheckoutStatus } from '../domain/workspace'
import { Exclusive } from './exclusive'

type Records = {
  local(ref: Ref): { workspace: Workspace | null }
  workspaces(): Array<Workspace>
  workspace(ref: Ref, value: Workspace | null): void
  settings(): Settings
}
type Remote = {
  requireHead(
    ref: Ref,
    head: string,
    allowClosed?: boolean,
  ): Promise<{
    state: string
    base: { repo: { full_name: string } }
    head: { ref: string; repo: { full_name: string } | null }
  }>
  status(ref: Ref): Promise<{ closed: boolean; closedAt: number | undefined }>
}
export interface CheckoutDriver {
  location(ref: Ref): string
  verify(w: Workspace): Promise<void>
  create(ref: Ref, head: string): Promise<string>
  files(w: Workspace): Promise<Array<string>>
  inspect(w: Workspace, size: boolean): Promise<CheckoutStatus>
  update(w: Workspace, head: string, recheck: () => void): Promise<void>
  remove(w: Workspace, recheck: () => void): Promise<void>
  preview(w: Workspace): Promise<WorkspacePreview>
  commit(w: Workspace, title: string, tree: string): Promise<string>
  push(w: Workspace, branch: string, head: string): Promise<void>
}

function unavailable(w: Workspace, busy: boolean, error: unknown): WorkspaceInfo {
  return {
    ...w,
    modified: [],
    commits: 0,
    busy,
    safe: false,
    reason: 'Needs attention',
    error: error instanceof Error ? error.message : String(error),
  }
}

export class Worktrees {
  private readonly ops = new Exclusive()
  busyAgent: (ref: Ref) => boolean = () => false
  onChange: (ref: Ref) => void = () => {}
  private readonly store: Records
  private readonly api: Remote
  private readonly git: CheckoutDriver
  constructor(store: Records, api: Remote, git: CheckoutDriver) {
    this.store = store
    this.api = api
    this.git = git
  }
  private persist(ref: Ref, w: Workspace | null) {
    this.store.workspace(ref, w)
    this.onChange(ref)
  }
  changing(ref: Ref) {
    return this.ops.busy(key(ref))
  }
  busy(ref: Ref) {
    return this.changing(ref) || this.busyAgent(ref)
  }
  private ensureIdle(ref: Ref) {
    if (this.busyAgent(ref)) {
      throw new Error('Wait for the active Codex turn before changing this worktree.')
    }
  }
  touch(ref: Ref) {
    const w = this.store.local(ref).workspace
    if (w) {
      this.store.workspace(ref, { ...w, updated: Date.now() })
    }
  }
  pin(ref: Ref, pinned: boolean) {
    if (this.changing(ref)) {
      throw new Error('Wait for Git to finish before changing the pin.')
    }
    const w = this.current(ref)
    this.persist(ref, { ...w, pinned, updated: Date.now() })
  }
  current(ref: Ref) {
    const w = this.store.local(ref).workspace
    if (!w) {
      throw new Error('Start Codex to create a worktree for this PR.')
    }
    if (this.git.location(ref) !== w.path || key(w) !== key(ref)) {
      throw new Error('Unrecognized worktree location. No files were changed.')
    }
    return w
  }
  async ensure(ref: Ref, head: string): Promise<Workspace> {
    return this.ops.use(key(ref), async () => {
      const prev = this.store.local(ref).workspace
      if (prev) {
        await this.git.verify(this.current(ref))
        if (prev.head !== head) {
          throw new Error(
            'The worktree is on a different revision. Use Update worktree before starting Codex.',
          )
        }
        this.touch(ref)
        return this.current(ref)
      }
      const pr = await this.api.requireHead(ref, head, true)
      const path = await this.git.create(ref, head)
      const w: Workspace = {
        repo: pr.base.repo.full_name,
        number: ref.number,
        path,
        head,
        branch: pr.head.ref,
        updated: Date.now(),
        created: Date.now(),
        pinned: false,
        closedSince: pr.state === 'open' ? undefined : Date.now(),
      }
      this.persist(ref, w)
      await this.git.verify(w)
      return w
    })
  }
  files(ref: Ref) {
    return this.git.files(this.current(ref))
  }
  async status(ref: Ref, size = false): Promise<WorkspaceInfo> {
    const w = this.current(ref)
    const busy = this.busy(ref)
    try {
      const info = await this.git.inspect(w, size)
      const reason = blocker(info, busy)
      return {
        ...w,
        busy,
        modified: info.modified,
        commits: info.commits,
        bytes: info.bytes,
        safe: !reason,
        reason: reason || cleanupPolicy(w, this.store.settings()).reason,
      }
    } catch (error) {
      return unavailable(w, busy, error)
    }
  }
  async all(size = true) {
    const results: Array<WorkspaceInfo> = []
    for (const w of this.store.workspaces()) {
      try {
        results.push(await this.status(w, size))
      } catch (error) {
        results.push(unavailable(w, true, error))
      }
    }
    return results
  }
  // Called immediately before Git changes the checkout, after potentially
  // slow network, ownership and index checks have finished.
  private recheck(snapshot: Workspace) {
    this.ensureIdle(snapshot)
    const current = this.current(snapshot)
    if (
      current.created !== snapshot.created ||
      current.head !== snapshot.head ||
      current.updated !== snapshot.updated
    ) {
      throw new Error('Worktree changed. Check the files again.')
    }
    return current
  }
  async update(ref: Ref, head: string) {
    this.ensureIdle(ref)
    const info = await this.status(ref)
    if (!info.safe) {
      throw new Error('Cannot update · ' + (info.error || info.reason) + '. Preserve local work first.')
    }
    return this.ops.use(key(ref), async () => {
      this.ensureIdle(ref)
      const pr = await this.api.requireHead(ref, head, true)
      const w = this.recheck(info)
      await this.git.update(w, head, () => {
        this.recheck(w)
      })
      const next = { ...w, branch: pr.head.ref, head, updated: Date.now() }
      this.persist(ref, next)
      return next
    })
  }
  async remove(ref: Ref, automatic = false) {
    this.ensureIdle(ref)
    const initial = await this.status(ref)
    if (!initial.safe || initial.pinned) {
      throw new Error('Cannot remove · ' + (initial.pinned ? 'Pinned' : initial.error || initial.reason))
    }
    return this.ops.use(key(ref), async () => {
      this.ensureIdle(ref)
      const w = this.recheck(initial)
      const recheck = () => {
        const current = this.recheck(w)
        if (current.pinned || (automatic && !cleanupPolicy(current, this.store.settings()).eligible)) {
          throw new Error('Worktree was kept.')
        }
      }
      recheck()
      await this.git.remove(w, recheck)
      this.persist(ref, null)
      return true
    })
  }
  async sweep() {
    const prefs = this.store.settings()
    if (!prefs.cleanup) {
      return []
    }
    const removed: Array<string> = []
    for (const w of this.store.workspaces()) {
      if (w.pinned || this.busy(w)) {
        continue
      }
      try {
        const pr = await this.api.status(w)
        const current = this.current(w)
        if (this.busy(w) || current.created !== w.created || current.head !== w.head || current.pinned) {
          continue
        }
        current.closedSince = pr.closed ? (pr.closedAt ?? current.closedSince ?? Date.now()) : undefined
        this.store.workspace(w, current)
        if (cleanupPolicy(current, prefs).eligible) {
          await this.remove(w, true)
          removed.push(key(w))
        }
      } catch {
        /* Missing access, busy workspaces and uncertain status are never deletion signals. */
      }
    }
    return removed
  }
  preview(ref: Ref) {
    return this.git.preview(this.current(ref))
  }
  async commit(ref: Ref, title: string, revision: string) {
    return this.ops.use(key(ref), async () => {
      this.ensureIdle(ref)
      const preview = await this.preview(ref)
      if (preview.revision !== revision || preview.branch) {
        throw new Error('Worktree changed. Check the files before committing.')
      }
      if (!preview.status) {
        throw new Error('There are no local changes to commit.')
      }
      const w = this.current(ref)
      const sha = await this.git.commit(w, title, preview.tree)
      this.touch(ref)
      this.onChange(ref)
      return sha
    })
  }
  async push(ref: Ref, revision: string) {
    return this.ops.use(key(ref), async () => {
      this.ensureIdle(ref)
      const w = this.current(ref)
      const preview = await this.preview(ref)
      if (preview.revision !== revision || preview.branch || preview.status) {
        throw new Error('The worktree changed. Review and commit outstanding edits first.')
      }
      const pr = await this.api.requireHead(ref, w.head)
      if (
        !w.branch ||
        pr.head.repo?.full_name.toLowerCase() !== ref.repo.toLowerCase() ||
        pr.head.ref !== w.branch
      ) {
        throw new Error('Push is only available for the original branch in this repository.')
      }
      await this.git.push(w, w.branch, preview.head)
      w.head = preview.head
      w.updated = Date.now()
      this.persist(ref, w)
      return preview.head
    })
  }
}
