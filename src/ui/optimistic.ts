import { useCallback } from 'react'
import { skipToken, useQuery } from '@tanstack/react-query'
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import type { Activity, Post } from '../shared/domain'
import type { Write } from '../shared/contracts/write'

type Update<T> = (data: T) => T
const pending = (key: QueryKey) => ['pending', ...key]

// Keep pending edits separate from server data. Refetches and remounts see the
// same edits, and a failure drops only its own change, not a snapshot of the PR.
export function useOptimisticSelect<T>(key: QueryKey) {
  const { data } = useQuery<Array<Update<T>>>({ queryKey: pending(key), queryFn: skipToken })
  return useCallback((base: T) => data?.reduce((value, apply) => apply(value), base) ?? base, [data])
}

export async function optimistic<T, R>(
  cache: QueryClient,
  key: QueryKey,
  apply: Update<T>,
  send: () => Promise<R>,
) {
  const edits = pending(key)
  cache.setQueryData<Array<Update<T>>>(edits, (old = []) => [...old, apply])
  try {
    const result = await send()
    // A read started before the write could otherwise overwrite the receipt.
    void cache.cancelQueries({ queryKey: key, exact: true })
    cache.setQueryData<T>(key, (base) => (base === undefined ? undefined : apply(base)))
    return result
  } catch (error) {
    // A multi-file operation may have partially succeeded.
    void cache.invalidateQueries({ queryKey: key, exact: true }, { cancelRefetch: false })
    throw error
  } finally {
    cache.setQueryData<Array<Update<T>>>(edits, (old) => old?.filter((edit) => edit !== apply))
  }
}

export function discussionEdit(action: Write): Update<Activity> | undefined {
  if (action.type === 'resolve') {
    return (data) => ({
      ...data,
      threads: data.threads.map((t) =>
        t.id === action.threadId ? { ...t, resolved: action.resolved, resolver: undefined } : t,
      ),
    })
  }
  if (action.type !== 'changePost') {
    return
  }
  const update = (posts: Array<Post>) =>
    posts.flatMap((p) => {
      if (p.kind !== action.kind || p.dbid !== action.id) {
        return [p]
      }
      return action.body === null ? [] : [{ ...p, body: action.body }]
    })
  return (data) =>
    action.kind === 'inline'
      ? {
          ...data,
          threads: data.threads.flatMap((t) => {
            const comments = update(t.comments)
            return comments.length ? [{ ...t, comments }] : []
          }),
        }
      : { ...data, posts: update(data.posts) }
}
