import { inChatGPT } from '../surface'
import { useEffect } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { TriageChange, WorkItem, Workload } from '../../shared/contracts/triage'
import { call, err } from '../api'
import { cache, q, useApp } from '../core'
import type { Landing } from '../core'

export function useWorkload(visible: boolean, active: boolean) {
  const { profile, open, toast, prefs } = useApp()
  const result = useQuery({
    queryKey: ['workload', profile.host, profile.login],
    queryFn: () => call('workload', undefined),
    enabled: visible,
    networkMode: 'always',
    staleTime: Infinity,
    refetchInterval: (query) =>
      !inChatGPT ? false : query.state.data?.syncing ? 1000 : prefs.autoRefresh ? 30_000 : false,
  })
  useEffect(() => {
    if (visible && active) {
      void call('syncInbox', 'open')
        .then(() => cache.invalidateQueries({ queryKey: ['workload'] }))
        .catch((error: unknown) => toast(err(error), true))
    }
  }, [visible, active, prefs.repos, prefs.orgs, toast])
  useEffect(() => {
    const recover = () => void call('syncInbox', 'recover').catch(() => {})
    window.addEventListener('online', recover)
    return () => window.removeEventListener('online', recover)
  }, [])
  const fail = (error: unknown) => toast(err(error), true)
  const change = (input: TriageChange) => void call('triage', input).catch(fail)
  const refresh = () => void call('syncInbox', 'refresh').catch(fail)
  const follow = (item: WorkItem) => {
    const { action, baseline, head } = item
    let destination: Landing | undefined
    if (action === 'changes' && baseline) {
      destination = { scope: baseline, head }
      // Avoid pinning an older cached pull when coming from a fresh inbox.
      cache.removeQueries({ queryKey: q(item, 'pull'), type: 'inactive' })
      cache.removeQueries({ queryKey: q(item, 'activity'), type: 'inactive' })
    } else if (action === 'discussion' || action === 'checks' || action === 'overview') {
      destination = action
      void cache.invalidateQueries({ queryKey: q(item) })
    }
    open(item, destination)
  }
  const queue: Workload = result.data ?? {
    syncing: result.isPending,
    items: [],
    error: result.error?.message,
  }
  return { queue, change, refresh, follow }
}
