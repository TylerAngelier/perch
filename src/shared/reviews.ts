import { shaSchema, uid } from './domain'
import type { Activity, Conversation, DiffScope, Draft, FileList, Post } from './domain'

export function visibleThread(scope: DiffScope, t: Conversation) {
  return (
    !t.outdated &&
    (scope.kind === 'full' || (scope.kind === 'since-review' && t.side === 'RIGHT' && !!t.line))
  )
}

export function visibleDraft(scope: DiffScope, head: string, d: Draft) {
  if (!d.anchor || d.head !== head || scope.kind === 'commit') {
    return false
  }
  return d.noteComparison
    ? scope.kind === 'since-review' &&
        scope.from === d.noteComparison.from &&
        scope.reviewId === d.noteComparison.reviewId
    : scope.kind === 'full' || d.anchor.side === 'RIGHT'
}

const submitted = new Set(['APPROVED', 'CHANGES_REQUESTED', 'COMMENTED', 'DISMISSED'])
export const isSubmittedReviewState = (state?: string) => submitted.has(state || '')

export type SubmittedReview = Post & { submittedAt: string }

// createdAt can precede submission by days for a pending web review. Keep
// reviews with missing commits visible so an older one never silently wins.
export function myReviews(activity?: Activity): Array<SubmittedReview> {
  if (!activity || activity.incompleteReviews) {
    return []
  }
  return activity.posts
    .filter(
      (p): p is SubmittedReview =>
        p.kind === 'review' &&
        !!p.viewerDidAuthor &&
        isSubmittedReviewState(p.state) &&
        !!p.submittedAt &&
        Number.isFinite(Date.parse(p.submittedAt)),
    )
    .sort((a, b) => Date.parse(b.submittedAt) - Date.parse(a.submittedAt) || b.dbid - a.dbid)
}

export function reviewScope(
  review?: SubmittedReview,
): Extract<DiffScope, { kind: 'since-review' }> | undefined {
  if (review?.commit && shaSchema.safeParse(review.commit).success && uid.safeParse(review.id).success) {
    return { kind: 'since-review', from: review.commit, reviewId: review.id }
  }
}

// Only removed lines in the reviewed revision prove that the exact range
// was touched. An outdated thread or a change elsewhere is weaker evidence.
function touched(patch: string, start: number, end: number) {
  let line: number | undefined
  for (const row of patch.split('\n')) {
    if (row.startsWith('@@')) {
      const match = /^@@ -(\d+)/.exec(row)
      line = match ? Number(match[1]) : undefined
    } else if (line !== undefined && (row.startsWith('-') || row.startsWith(' '))) {
      if (row.startsWith('-') && line >= start && line <= end) {
        return true
      }
      line++
    }
  }
  return false
}

export function previousFeedback(review: SubmittedReview, threads: Array<Conversation>, list: FileList) {
  const byPath = new Map(list.files.map((f) => [f.oldPath || f.path, f]))
  return threads.flatMap((thread) => {
    const first = thread.comments.find((comment) => comment.reviewId === review.id)
    if (!first) {
      return []
    }
    const file = byPath.get(thread.path)
    const changed =
      file?.patch &&
      thread.comments[0]?.commit === list.base &&
      thread.side === 'RIGHT' &&
      thread.originalLine &&
      touched(file.patch, thread.originalStartLine || thread.originalLine, thread.originalLine)
    const status = thread.resolved
      ? 'Resolved'
      : file?.status === 'removed'
        ? 'File removed'
        : changed
          ? 'Code changed'
          : thread.outdated
            ? 'Outdated'
            : file
              ? 'File changed'
              : 'Unresolved'
    return [{ thread, first, status }]
  })
}

export function comparisonStats(files: FileList['files'], comparison: FileList['comparison']) {
  const delta =
    comparison?.method === 'compare' && files.length ? { additions: 0, deletions: 0 } : undefined
  if (delta) {
    for (const file of files) {
      delta.additions += file.additions
      delta.deletions += file.deletions
    }
  }
  return { commits: comparison?.commits, total: files.length, delta }
}
