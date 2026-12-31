import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { key, pullPage } from '../../shared/domain'
import type { InboxFilter, Ref } from '../../shared/domain'
import { otherHost } from '../../shared/host'
import { call } from '../api'
import { command, editable, isElement, useApp, useDebounce } from '../core'
import { inChatGPT } from '../surface'
import { directTarget, localRows, remoteRows, selectedIndex } from './model'
import type { Selection } from './model'

export function useResults(
  results: ReadonlyArray<Ref>,
  scope: string,
  visible: boolean,
  onEnter: (ref?: Ref) => void,
  reveal?: (view: HTMLDivElement, index: number) => void,
) {
  const list = useRef<HTMLDivElement>(null)
  const [selection, select] = useState<Selection>()
  const index = selectedIndex(results, scope, selection)
  function setIndex(i: number) {
    const row = results[i]
    select(row ? { scope, id: key(row) } : undefined)
  }
  useEffect(() => {
    list.current?.scrollTo(0, 0)
  }, [scope])
  function step(inc: number) {
    const next = Math.max(0, Math.min(index + inc, results.length - 1))
    setIndex(next)
    if (reveal && list.current) {
      reveal(list.current, next)
    } else {
      list.current?.querySelectorAll('[data-id]')[next]?.scrollIntoView({ block: 'nearest' })
    }
  }
  const enter = () => onEnter(results[index])
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      document.querySelector('dialog[open],.menu') ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.composedPath().some(editable)
    ) {
      return
    }
    if (['ArrowDown', 'ArrowUp', 'j', 'k'].includes(e.key)) {
      e.preventDefault()
      step(e.key === 'j' || e.key === 'ArrowDown' ? 1 : -1)
    } else if (e.key === 'Enter' && !(isElement(e.target) && e.target.matches('button'))) {
      e.preventDefault()
      enter()
    }
  })
  useEffect(() => {
    if (!visible) {
      return
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible])
  return { list, index, setIndex, step, enter }
}

export function useInbox(visible: boolean, filter: InboxFilter) {
  const { profile, prefs, recent, open } = useApp()
  const { view, query: text, state, sort, order } = filter
  const conversations = view === 'conversations'
  const historySearch = inChatGPT && conversations
  const debounced = useDebounce(text.trim(), 300)
  const term = historySearch ? text.trim() : debounced
  const other = otherHost(text, profile.host)
  // The history row can resume or unlink a chat even after GitHub access was lost.
  const target = historySearch ? null : directTarget(text, profile.host, prefs.repos)
  const local = view === 'drafts' || conversations
  const destination: 'codex' | 'drafts' | undefined = conversations
    ? 'codex'
    : view === 'drafts'
      ? 'drafts'
      : undefined
  const queryKey = [
    'inbox',
    profile.host,
    profile.login,
    view,
    term,
    state,
    sort,
    order,
    prefs.repos,
    prefs.orgs,
  ]
  const query = useInfiniteQuery({
    queryKey,
    initialPageParam: filter.cursor,
    queryFn: ({ pageParam }) =>
      call('inbox', { view, query: term, sort, order, state, cursor: pageParam }),
    enabled: visible && !local && !target && !other && !otherHost(term, profile.host),
    getNextPageParam: (p) => p.cursor,
    refetchInterval: visible && prefs.autoRefresh ? 120_000 : false,
  })
  const rows = useMemo(() => remoteRows(query.data?.pages || []), [query.data])
  const recentRows = useMemo(() => {
    const exact = historySearch ? directTarget(term, profile.host, prefs.repos) : null
    return localRows(recent, conversations, term, exact)
  }, [recent, conversations, term, historySearch, profile.host, prefs.repos])
  const selection = useResults(
    local ? recentRows.filtered : rows,
    JSON.stringify(queryKey),
    visible,
    (chosen) => {
      if (other) {
        command('github')
      } else if (target) {
        open(target, pullPage(text))
      } else if (chosen && term === text.trim()) {
        open(chosen, destination)
      }
    },
  )
  return {
    ...selection,
    ...recentRows,
    term,
    query,
    rows,
    other,
    target,
    local,
    conversations,
    destination,
    page: query.data?.pages[0],
  }
}
