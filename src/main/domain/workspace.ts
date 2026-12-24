import type { Settings, Workspace } from '../../shared/domain'

const day = 86_400_000
export function cleanupPolicy(w: Workspace, settings: Settings, now = Date.now()) {
  if (w.pinned) {
    return { eligible: false, reason: 'Pinned' }
  }
  if (!settings.cleanup) {
    return { eligible: false, reason: 'Automatic cleanup disabled' }
  }
  const closed = w.closedSince !== undefined
  const lastUse = Math.max(w.closedSince ?? 0, w.updated)
  const due = lastUse + (closed ? settings.closedDays : settings.idleDays) * day
  const eligible = now >= due
  const label = closed ? 'Closed' : 'Active'
  return {
    eligible,
    reason: eligible
      ? 'Eligible for cleanup'
      : label + ' · eligible ' + new Date(due).toLocaleDateString(),
  }
}

export type CheckoutStatus = {
  branch: string
  commits: number
  modified: Array<string>
  ignored: boolean
  bytes?: number | undefined
}

export function blocker(status: CheckoutStatus, busy: boolean) {
  if (busy) {
    return 'Codex or Git is active'
  }
  if (status.branch) {
    return 'Local branch checked out'
  }
  if (status.commits) {
    return 'Local commits or changed HEAD'
  }
  if (status.modified.length) {
    return 'Uncommitted or untracked files'
  }
  return status.ignored ? 'Ignored files present' : ''
}
