import { useMemo, useState } from 'react'
import { useQuery, skipToken } from '@tanstack/react-query'
import { fullPR } from '../../shared/domain'
import type { FileList, Activity, DiffScope, Pull, Ref } from '../../shared/domain'
import { myReviews, reviewScope } from '../../shared/reviews'
import { call } from '../api'
import { q } from '../core'
import { useOptimisticSelect } from '../optimistic'

export function fileQuery(ref: Ref, { head, base }: Pull, scope: DiffScope) {
  return {
    queryKey: q(ref, 'files', head, base, scope),
    queryFn: () => call('files', { ref, head, base, scope }),
    staleTime: 120_000,
  }
}

export function useComparison(
  ref: Ref,
  pr: Pull,
  activity: Activity | undefined,
  newer: boolean,
  initial: DiffScope,
) {
  const [scope, selectScope] = useState<DiffScope>(initial)
  const reviews = useMemo(() => myReviews(activity), [activity])
  const latest = reviewScope(reviews[0])
  const [dismissed, dismiss] = useState<string>()
  const offer =
    latest &&
    latest.from !== pr.head &&
    scope.kind === 'full' &&
    !newer &&
    dismissed !== latest.reviewId + pr.head
      ? latest
      : undefined
  // Keep GitHub's actual PR patches available for editing and validating
  // feedback. Only fetch the full comparison when it is selected.
  const full = fileQuery(ref, pr, fullPR)
  const fullFiles = useQuery({ ...full, select: useOptimisticSelect<FileList>(full.queryKey) })
  const comparison = useQuery({
    ...fileQuery(ref, pr, scope),
    enabled: scope.kind !== 'full',
  })
  const summary = useQuery({
    queryKey: q(ref, 'reviewSummary', pr.head, offer?.from),
    queryFn: offer ? () => call('reviewSummary', { ref, head: pr.head, from: offer.from }) : skipToken,
    staleTime: Infinity,
  })
  return {
    scope,
    selectScope,
    reviews,
    fullFiles,
    files: scope.kind === 'full' ? fullFiles : comparison,
    offer: offer && {
      scope: offer,
      result: summary,
      dismiss: () => dismiss(offer.reviewId + pr.head),
    },
  }
}
