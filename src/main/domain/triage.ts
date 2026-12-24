import { key } from '../../shared/contracts/common'
import { eventLabels } from '../../shared/contracts/triage'
import type { AlertKind, Section, Snooze, WorkItem } from '../../shared/contracts/triage'
import type { Signal, Marker } from '../../shared/contracts/triageState'

export function defer(s: Signal, condition: Snooze, now: number): NonNullable<Marker['snoozed']> {
  if ('until' in condition && condition.until <= now) {
    throw new Error('Choose a future time to wake this pull request.')
  }
  return {
    condition,
    at: now,
    head: s.head,
    reply: (s.latestReply ?? s.reply)?.id,
    approval: s.approval?.id,
    checks: s.checks,
    checksVerified: s.checksVerified,
    finished: s.finished,
    checkId: s.checkId,
  }
}

export function wakes(s: Signal, prior: NonNullable<Marker['snoozed']>, now: number) {
  const c = prior.condition
  const reply = s.latestReply ?? s.reply
  if ('until' in c) {
    return now >= c.until
  }
  switch (c.event) {
    case 'commit':
      return s.head !== prior.head
    case 'reply':
      return !!reply && reply.id !== prior.reply && reply.at > prior.at
    case 'approval':
      return !!s.approval && s.approval.id !== prior.approval && s.approval.at > prior.at
    case 'complete':
    case 'success': {
      if (
        !s.checksVerified ||
        !s.finished ||
        !s.checks ||
        (!prior.checksVerified && prior.head === s.head)
      ) {
        return false
      }
      if (c.event === 'success' && s.checks !== 'SUCCESS') {
        return false
      }
      return (
        !prior.finished ||
        prior.head !== s.head ||
        s.checks !== prior.checks ||
        (!!s.checkId && !!prior.checkId && s.checkId !== prior.checkId)
      )
    }
  }
}

// A clean rollup on another SHA or an unknown protection rule cannot prove readiness.
// An explicit absence of a rule can permit a PR without reviews or checks.
function ready(s: Signal) {
  return (
    !s.incomplete &&
    !s.draft &&
    s.mine &&
    s.canMerge &&
    s.mergeable === 'MERGEABLE' &&
    s.mergeStatus === 'CLEAN' &&
    (s.decision === 'APPROVED' ||
      (s.decision === null && s.reviewRequired === false && !s.requested.length)) &&
    s.checksVerified &&
    ((s.checks === 'SUCCESS' && s.finished) || (s.checks === null && s.checksRequired === false))
  )
}
function snoozeReason(c: Snooze) {
  if ('until' in c) {
    return (
      'Until ' +
      new Date(c.until).toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      })
    )
  }
  return 'Until ' + eventLabels[c.event].toLowerCase()
}
type Placement = Pick<WorkItem, 'section' | 'reason' | 'action'>
function place(section: Section, reason: string, action: WorkItem['action']): Placement {
  return { section, reason, action }
}
function failure(s: Signal) {
  return s.checksVerified && (s.checks === 'ERROR' || s.checks === 'FAILURE')
}
function conflict(s: Signal) {
  return s.mergeable === 'CONFLICTING' || s.mergeStatus === 'DIRTY'
}
function advanced(s: Signal) {
  return !!s.review?.commit && s.review.commit !== s.head
}
function replied(s: Signal) {
  return !!s.reply?.pending && s.reply.at > (s.review?.at ?? 0)
}
function requestedAgain(s: Signal) {
  return (
    !!s.request &&
    !!s.review &&
    (s.request.at !== undefined ? s.request.at > s.review.at : !s.request.team)
  )
}

// One primary placement. Sorting and user preferences never change priority.
function classify(s: Signal, mark: Marker | undefined, stale: boolean): Placement {
  if (mark?.snoozed) {
    return place('snoozed', snoozeReason(mark.snoozed.condition), 'wake')
  }
  if (s.mine) {
    const problems = [
      failure(s) && 'Checks failed',
      conflict(s) && 'Merge conflicts',
      s.decision === 'CHANGES_REQUESTED' && 'Changes requested',
    ].filter(Boolean)
    if (problems.length) {
      return place(
        'attention',
        problems.join(' · '),
        failure(s) ? 'checks' : s.decision === 'CHANGES_REQUESTED' ? 'discussion' : 'overview',
      )
    }
    if (!stale && ready(s)) {
      return place(
        'ready',
        [s.decision === 'APPROVED' && 'Approved', s.checks === 'SUCCESS' && 'Checks passed']
          .filter(Boolean)
          .join(' · ') || 'Merge requirements met',
        'overview',
      )
    }
    if (s.draft) {
      return place('waiting', 'Draft pull request', 'overview')
    }
    if (stale) {
      return place('waiting', 'Refresh to confirm merge status', 'overview')
    }
    if (s.incomplete) {
      return place('waiting', 'Incomplete GitHub data', 'overview')
    }
    if (s.requested.length) {
      return place('waiting', 'Waiting for ' + s.requested.map((r) => '@' + r).join(', '), 'overview')
    }
    if (s.decision === 'REVIEW_REQUIRED') {
      return place('waiting', 'Review required', 'overview')
    }
    if (s.checksVerified && s.checks && !s.finished) {
      return place('waiting', 'Checks running', 'checks')
    }
    if (s.mergeStatus === 'BLOCKED' || s.mergeStatus === 'BEHIND') {
      return place(
        'waiting',
        s.mergeStatus === 'BEHIND' ? 'Branch is behind' : 'Merge blocked',
        'overview',
      )
    }
    return place(
      'waiting',
      s.canMerge ? 'Merge requirements unconfirmed' : 'Waiting for a maintainer',
      'overview',
    )
  }
  const again = requestedAgain(s)
  const changed = advanced(s)
  const reply = replied(s)
  if (changed || again || reply) {
    const reasons = [
      changed && 'New commits since your review',
      again && 'Review requested again',
      reply && 'Replied to your feedback',
    ]
    return place(
      'back',
      reasons.filter(Boolean).join(' · '),
      changed ? 'changes' : reply ? 'discussion' : 'review',
    )
  }
  if (s.request) {
    return place(
      'requested',
      s.request.team
        ? 'Requested ' + (s.request.team === 'team' ? 'your team' : '@' + s.request.team)
        : 'Requested your review',
      'review',
    )
  }
  return place(
    'waiting',
    s.incomplete
      ? 'Incomplete GitHub data'
      : s.review
        ? 'Waiting for the author'
        : 'Waiting for feedback',
    'open',
  )
}

export function project(s: Signal, mark?: Marker, stale = false): WorkItem {
  const placement = classify(s, mark, stale)
  return {
    repo: s.repo,
    number: s.number,
    id: s.id,
    title: s.title,
    created: s.created,
    updated: s.updated,
    state: s.state,
    draft: s.draft,
    author: s.author,
    comments: s.comments,
    labels: s.labels,
    checks: s.checks,
    decision: s.decision,
    requested: s.requested,
    additions: s.additions,
    deletions: s.deletions,
    head: s.head,
    ...placement,
    pinned: !!mark?.pinned,
    snooze: mark?.snoozed?.condition,
    baseline:
      advanced(s) && s.review?.commit
        ? { kind: 'since-review', from: s.review.commit, reviewId: s.review.id }
        : undefined,
    stats: s.stats,
  }
}

export function sortItems(a: WorkItem, b: WorkItem) {
  return (
    Number(b.pinned) - Number(a.pinned) ||
    Date.parse(b.updated) - Date.parse(a.updated) ||
    key(a).localeCompare(key(b))
  )
}

export type Alert = { kind: AlertKind; id: string; title: string; at?: number | undefined }
export function signals(s: Signal): Array<Alert> {
  const alerts: Array<Alert> = []
  const add = (kind: AlertKind, id: string, title: string, at?: number) =>
    alerts.push({ kind, id: JSON.stringify([s.id, kind, id]), title, at })
  if (s.mine) {
    if (failure(s)) {
      add('failure', s.head, 'Checks failed')
    }
    if (conflict(s)) {
      add('conflict', s.head, 'Merge conflicts')
    }
    if (s.decision === 'CHANGES_REQUESTED') {
      add('changes', s.head, 'Changes requested')
    }
    if (ready(s)) {
      add('ready', s.head, 'Ready to merge')
    }
    if (s.approval) {
      add('approval', s.approval.id, 'Review approved', s.approval.at)
    }
  } else {
    if (s.request) {
      add(
        'request',
        s.request.id,
        requestedAgain(s) ? 'Review requested again' : 'Review requested',
        s.request.at,
      )
    }
    if (advanced(s)) {
      add('commit', s.head, 'New commits since your review')
    }
    if (replied(s) && s.reply) {
      add('reply', s.reply.id, 'New reply to your feedback', s.reply.at)
    }
  }
  return alerts
}
