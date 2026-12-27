import { inChatGPT } from '../surface'
import {
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  Bookmark,
  Box,
  Info,
  Plus,
  RefreshCw,
  Search,
  X,
} from 'lucide-react'
import { clsx } from 'clsx'
import { command, useApp } from '../core'
import { IconBtn, Menu, MenuItem } from '../components'
import type { InboxView } from './useInboxView'
import { requestViews } from './views'

const states = [
  ['open', 'Open'],
  ['closed', 'Closed'],
  ['merged', 'Merged'],
  ['all', 'All'],
] as const
const sorts = [
  ['updated', 'Last updated'],
  ['created', 'Date created'],
  ['comments', 'Comments'],
] as const
export function Controls({ model }: { model: InboxView }) {
  const { prefs, open } = useApp()
  const {
    title,
    count,
    local,
    query,
    conversations,
    search,
    text,
    setText,
    target,
    term,
    enter,
    step,
    canSave,
    setName,
    setMaking,
    state,
    setState,
    sort,
    setSort,
    order,
    orderBy,
    view,
    setView,
    page,
  } = model
  return (
    <header className="inbox-head">
      <div className="spaced">
        <div className="row">
          <h1>{title}</h1>
          {count !== undefined && <span className="count">{count.toLocaleString()}</span>}
          {!local && (
            <IconBtn
              label="Refresh  ⌘R"
              size={14}
              disabled={query.isFetching}
              className={query.isFetching ? 'refreshing' : ''}
              onClick={() => void query.refetch()}
              icon={RefreshCw}
            />
          )}
        </div>
        <button type="button" className="btn primary" onClick={() => command('open')}>
          <Plus size={15} />
          Open PR<kbd>⌘ O</kbd>
        </button>
      </div>
      <div className="row controls">
        <div className="searchbox grow">
          <Search size={16} />
          <input
            aria-label="Search pull requests"
            ref={search}
            value={text}
            placeholder={
              conversations
                ? inChatGPT
                  ? 'Search review chats by PR or revision…'
                  : 'Search PRs and Codex thread names…'
                : local
                  ? 'Search local drafts'
                  : 'Search titles, paste a PR link, or use GitHub filters…'
            }
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                if (text) {
                  setText('')
                } else {
                  search.current?.blur()
                }
                e.stopPropagation()
              }
              if (e.key === 'Enter') {
                e.preventDefault()
                if (target) {
                  open(target)
                } else if (term === text.trim() && !query.isFetching) {
                  enter()
                }
              }
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                step(e.key === 'ArrowDown' ? 1 : -1)
              }
            }}
          />
          {text ? (
            <IconBtn
              label="Clear search"
              icon={X}
              size={14}
              onClick={() => {
                setText('')
                search.current?.focus()
              }}
            />
          ) : (
            <kbd>/</kbd>
          )}
        </div>
        {canSave && (
          <IconBtn
            label="Save search"
            icon={Bookmark}
            onClick={() => {
              setName(text.trim().slice(0, 80))
              setMaking(true)
            }}
          />
        )}
        {!local && (
          <>
            <div className="segment">
              {states.map(([v, n]) => (
                <button
                  type="button"
                  key={v}
                  className={clsx(state === v && 'selected')}
                  onClick={() => setState(v)}
                >
                  {n}
                </button>
              ))}
            </div>
            <Menu
              label="Sort pull requests"
              btn="btn"
              trigger={
                <>
                  {order === 'desc' ? <ArrowDownWideNarrow size={15} /> : <ArrowUpWideNarrow size={15} />}
                  {sorts.find((v) => v[0] === sort)?.[1]}
                </>
              }
              caret
            >
              <h4>Sort by</h4>
              {sorts.map(([v, n]) => (
                <MenuItem key={v} active={v === sort} onClick={() => setSort(v)}>
                  {n}
                </MenuItem>
              ))}
              <hr />
              <MenuItem
                active={order === 'desc'}
                icon={ArrowDownWideNarrow}
                onClick={() => orderBy('desc')}
              >
                Descending
              </MenuItem>
              <MenuItem active={order === 'asc'} icon={ArrowUpWideNarrow} onClick={() => orderBy('asc')}>
                Ascending
              </MenuItem>
            </Menu>
          </>
        )}
      </div>
      {requestViews.has(view) && (
        <div className="row request-views">
          {(
            [
              ['requested', 'All requests'],
              ['direct', 'Direct'],
              ['teams', 'Teams'],
            ] as const
          ).map(([v, t]) => (
            <button
              type="button"
              key={v}
              onClick={() => setView(v)}
              className={clsx('btn sm ghost', view === v && 'active')}
            >
              {t}
            </button>
          ))}
        </div>
      )}
      {page?.coverage && (
        <div className="sub row coverage">
          <Info size={14} />
          {page.coverage}
        </div>
      )}
      {!local && (prefs.orgs.length > 0 || prefs.repos.length > 0) && (
        <button type="button" className="sub row coverage" onClick={() => command('settings')}>
          <Box size={14} />
          Scope · {[...prefs.orgs, ...prefs.repos].join(', ')}
        </button>
      )}
    </header>
  )
}
