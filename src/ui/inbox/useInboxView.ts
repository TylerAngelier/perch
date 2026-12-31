import { useRef, useState } from 'react'
import { useInbox } from './useInbox'
import { scopes } from '../../shared/inbox'
import type { View, InboxFilter } from '../../shared/domain'
import { useApp, useCommand } from '../core'
import { views, requestViews } from './views'

export function useInboxView(visible: boolean) {
  const { prefs, save, confirm, inbox } = useApp()
  const [view, setView] = useState<View>(prefs.lastView === 'saved' ? 'mine' : prefs.lastView)
  const [saved, setSaved] = useState<number>()
  const [text, setText] = useState('')
  const [state, setState] = useState<InboxFilter['state']>('open')
  const [sort, setSort] = useState<InboxFilter['sort']>('updated')
  const [order, orderBy] = useState<InboxFilter['order']>('desc')
  const [making, setMaking] = useState(false)
  const [name, setName] = useState('')
  const search = useRef<HTMLInputElement>(null)
  const data = useInbox(visible && view !== 'inbox', { view, query: text, state, sort, order })
  const { setIndex, target, other, local, filtered, page } = data
  const title =
    view === 'saved' && saved !== undefined
      ? prefs.saved[saved]?.name
      : views.find((v) => v[0] === (requestViews.has(view) ? 'requested' : view))?.[1]
  const count = local ? filtered.length : page?.approxCount
  const choose = (v: View, t = '', s?: number) => {
    setSaved(s)
    setText(t)
    setView(v)
    setState(s === undefined ? 'open' : prefs.saved[s]?.state || 'open')
    save({ lastView: v === 'saved' ? 'mine' : v })
    setIndex(0)
  }
  const focusSearch = () => {
    search.current?.focus()
    search.current?.select()
  }
  useCommand((n, value) => {
    if (n === 'inboxView' && (value === 'conversations' || value === 'inbox')) {
      if (!visible) {
        inbox()
      }
      choose(value)
    }
    if (n === 'searchQuery') {
      choose('search', value)
      setTimeout(focusSearch)
    }
    if (visible && ['search', 'find'].includes(n)) {
      focusSearch()
    }
  })
  const savedQuery = [scopes[view], text.trim()].filter(Boolean).join(' ')
  function create() {
    const query = savedQuery
    const entry = { name: name.trim(), query, state }
    save({ saved: [...prefs.saved, entry] })
    setMaking(false)
    setSaved(prefs.saved.length)
    setView('saved')
    setText(query)
  }
  const remove = async (i: number) => {
    const entry = prefs.saved[i]
    if (!entry) {
      return
    }
    if (
      await confirm({
        title: 'Remove saved search?',
        body: '“' + entry.name + '” will be removed from your sidebar.',
        confirm: 'Remove',
        danger: true,
      })
    ) {
      save({ saved: prefs.saved.filter((_, n) => n !== i) })
      if (saved === i) {
        choose('mine')
      } else if (saved !== undefined && saved > i) {
        setSaved(saved - 1)
      }
    }
  }
  const canSave =
    !!text.trim() &&
    !other &&
    !local &&
    view !== 'byme' &&
    !target &&
    prefs.saved.length < 100 &&
    savedQuery.length <= 1500
  return {
    ...data,
    title,
    count,
    choose,
    remove,
    view,
    setView,
    saved,
    search,
    text,
    setText,
    state,
    setState,
    sort,
    setSort,
    order,
    orderBy,
    canSave,
    making,
    setMaking,
    name,
    setName,
    create,
  }
}
export type InboxView = ReturnType<typeof useInboxView>
