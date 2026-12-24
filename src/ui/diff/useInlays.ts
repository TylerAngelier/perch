import { useMemo } from 'react'
import { useQueries } from '@tanstack/react-query'
import type { DiffLineAnnotation } from '@pierre/diffs/react'
import { call } from '../api'
import { q } from '../core'
import { anchorOf, useReview } from '../reviewContext'
import type { Anchor, Annotation } from '../../shared/domain'
import { visibleDraft, visibleThread } from '../../shared/reviews'
import { diffSide } from './model'
import type { Inlay } from './items'

const combineAnnotations = (results: ReadonlyArray<{ data: Array<Annotation> | undefined }>) =>
  results.flatMap((a) => a.data || [])
export type Chosen = { anchor: Anchor; comment: boolean }

export function useInlays(showThreads: boolean, chosen?: Chosen) {
  const { scope, checks, refId, pr, local, activity } = useReview()
  const checkItems = useQueries({
    combine: combineAnnotations,
    queries:
      scope.kind === 'commit'
        ? []
        : (checks.data?.checks || [])
            .filter((c) => c.annotationCount && Number.isSafeInteger(Number(c.id)))
            .slice(0, 20)
            .map((c) => ({
              queryKey: q(refId, 'annotations', c.id),
              queryFn: () => call('annotations', { ref: refId, id: Number(c.id) }),
              staleTime: 300_000,
            })),
  })
  return useMemo(() => {
    const m = new Map<string, Array<DiffLineAnnotation<Inlay>>>()
    function put(a: Anchor, metadata: Inlay) {
      const arr = m.get(a.path) || []
      arr.push({ side: diffSide(a.side), lineNumber: a.line, metadata })
      m.set(a.path, arr)
    }
    if (scope.kind !== 'commit') {
      if (showThreads) {
        for (const t of activity.data?.threads || []) {
          const a = anchorOf(t)
          if (a && visibleThread(scope, t)) {
            put(a, { id: t.id, thread: t })
          }
        }
      }
      for (const d of local.drafts.comments) {
        if (d.anchor && visibleDraft(scope, pr.head, d)) {
          put(d.anchor, { id: d.id, draft: d })
        }
      }
      checkItems.forEach((ci, i) =>
        put({ path: ci.path, side: 'RIGHT', line: ci.line }, { ci, id: 'ci' + i }),
      )
    }
    if (chosen) {
      put(chosen.anchor, { id: 'selection', select: chosen.anchor })
    }
    return m
  }, [scope, showThreads, activity.data, local.drafts, chosen, checkItems, pr.head])
}
