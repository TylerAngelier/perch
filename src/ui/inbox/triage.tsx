import { useEffect, useEffectEvent, useMemo, useState } from 'react'
import {
  ChevronDown,
  ChevronRight,
  Inbox,
  ListFilter,
  Pin,
  Plus,
  RefreshCw,
  Search,
  TriangleAlert,
  X,
} from 'lucide-react'
import { clsx } from 'clsx'
import type { Section, TriageChange, WorkItem, Workload } from '../../shared/contracts/triage'
import { sectionTitle, actionable } from '../../shared/contracts/triage'
import { key } from '../../shared/domain'
import { command, editable, useApp, useCommand } from '../core'
import { Empty, IconBtn, Loading } from '../components'
import { Finch } from '../brand'
import { useTriageWindow, revealRow, headingHeight } from './triageWindow'
import { useResults } from './useInbox'
import type { InboxView } from './useInboxView'
import { TriageRow } from './triageRow'
import { SnoozeDialog, InboxOptions } from './triageDialogs'
import './triage.css'

export function Triage({
  model,
  visible,
  queue,
  change,
  refresh,
  follow,
}: {
  model: InboxView
  visible: boolean
  queue: Workload
  change: (input: TriageChange) => void
  refresh: () => void
  follow: (item: WorkItem) => void
}) {
  const { prefs, save, open } = useApp()
  const { text, setText, search, other, target } = model
  const { items, syncing, synced, error, warning } = queue
  const { order, hidden, collapsed } = prefs.triage
  const [pinned, setPinned] = useState(false)
  const [snoozing, snooze] = useState<WorkItem>()
  const [config, show] = useState(false)
  const term = text.trim().toLowerCase()
  const filtering = !!term || pinned
  const groups = useMemo(() => {
    const matches = items.filter(
      (i) =>
        (!pinned || i.pinned) &&
        (!term ||
          [i.title, key(i), i.reason, i.author, ...i.labels].join(' ').toLowerCase().includes(term)),
    )
    let start = 0
    return order
      .filter((id) => !hidden.includes(id))
      .map((id) => ({
        id,
        rows: matches.filter((i) => i.section === id),
        folded: !filtering && collapsed.includes(id),
      }))
      .filter((g) => !filtering || g.rows.length)
      .map((g) => {
        const current = { ...g, start }
        if (!g.folded) {
          start += g.rows.length
        }
        return current
      })
  }, [order, hidden, items, collapsed, filtering, pinned, term])
  const rows = useMemo(() => groups.flatMap((g) => (g.folded ? [] : g.rows)), [groups])
  const { list, index, setIndex, step, enter } = useResults(
    rows,
    term + String(pinned),
    visible,
    (chosen) => {
      if (chosen) {
        open(chosen)
      }
    },
    revealRow,
  )
  const visibleRows = useTriageWindow(list, visible)
  const selected = rows[index]
  const toggle = (id: Section) =>
    save({
      triage: {
        ...prefs.triage,
        collapsed: collapsed.includes(id) ? collapsed.filter((x) => x !== id) : [...collapsed, id],
      },
    })
  const pin = (i: WorkItem) => change({ ref: i, pin: !i.pinned })
  const wake = (i: WorkItem) => change({ ref: i, snooze: null })
  const defer = (i: WorkItem) => (i.snooze ? wake(i) : snooze(i))
  const act = (i: WorkItem) => (i.action === 'wake' ? wake(i) : follow(i))
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (
      !selected ||
      e.defaultPrevented ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.shiftKey ||
      e.isComposing ||
      document.querySelector('dialog[open],.menu') ||
      e.composedPath().some(editable)
    ) {
      return
    }
    switch (e.key.toLowerCase()) {
      case 'p':
        pin(selected)
        break
      case 's':
        defer(selected)
        break
      case 'r':
        act(selected)
        break
      default:
        return
    }
    e.preventDefault()
  })
  useEffect(() => {
    if (!visible) {
      return
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [visible])
  useCommand((n) => {
    if (visible && n === 'refresh') {
      refresh()
    }
  })
  const active = actionable(items, hidden)
  const showDirect = !!other || !!target
  const direct = showDirect ? model.enter : enter
  return (
    <>
      <header className="inbox-head triage-head">
        <div className="spaced">
          <div className="inbox-intro">
            <div className="row">
              <h1>Inbox</h1>
              <IconBtn
                label="Refresh inbox  ⌘R"
                size={14}
                disabled={syncing}
                className={syncing ? 'refreshing' : ''}
                onClick={refresh}
                icon={RefreshCw}
              />
            </div>
            <p className="triage-count">
              {active === 1
                ? '1 pull request needs your attention.'
                : active + ' pull requests need your attention.'}
            </p>
          </div>
          <Finch />
        </div>
        <div className="row controls">
          <div className="searchbox grow">
            <Search size={16} />
            <input
              aria-label="Search pull requests"
              placeholder="Filter by title, repository or author, or paste a PR link…"
              ref={search}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  if (text) {
                    setText('')
                  } else {
                    search.current?.blur()
                  }
                }
                if (e.key === 'Enter') {
                  e.preventDefault()
                  direct()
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
          <button
            type="button"
            className={clsx('btn', pinned && 'active')}
            title="Pinned"
            aria-pressed={pinned}
            onClick={() => setPinned(!pinned)}
          >
            <Pin size={14} />
            Pinned
          </button>
          <button type="button" className="btn" title="Inbox settings" onClick={() => show(true)}>
            <ListFilter size={15} />
            Inbox settings
          </button>
          <button
            type="button"
            className="btn primary"
            title="Open PR  ⌘O"
            aria-label="Open PR"
            onClick={() => command('open')}
          >
            <Plus size={17} />
            Open PR
          </button>
        </div>
        {(error || warning) && (
          <div className="row coverage warn" role="status">
            <TriangleAlert size={14} />
            {error || warning}
            <button className="link" type="button" disabled={syncing} onClick={refresh}>
              Retry
            </button>
          </div>
        )}
      </header>
      <div ref={list} className="inbox-list triage-list" aria-busy={syncing}>
        {showDirect ? (
          <button type="button" className="direct-open row" onClick={direct}>
            {other ? 'Switch GitHub host to open links from ' + other : 'Open ' + (target && key(target))}
            <span className="grow" />
            <kbd>↵</kbd>
          </button>
        ) : !synced && syncing ? (
          <Loading label="Checking your review requests…" />
        ) : !groups.some((g) => g.rows.length) ? (
          <Empty
            icon={Inbox}
            title={
              filtering
                ? 'No matching pull requests'
                : error
                  ? 'Inbox unavailable'
                  : warning
                    ? 'No items in the available results'
                    : 'You’re caught up'
            }
            detail={
              filtering
                ? 'Try changing the filter or searching all pull requests.'
                : error
                  ? 'Refresh to try GitHub again.'
                  : 'No open pull requests in your visible sections.'
            }
          >
            {term && (
              <button className="btn" type="button" onClick={() => model.choose('search', text)}>
                Search GitHub
              </button>
            )}
          </Empty>
        ) : (
          groups.map(({ id, rows: group, folded, start }, groupIndex) => {
            const { first, last, before, after } = visibleRows(groupIndex, start, group.length)
            return (
              <section
                data-first={folded || !group.length ? undefined : start}
                key={id}
                className="triage-section"
                aria-label={sectionTitle[id]}
              >
                <h2 style={{ height: headingHeight }}>
                  <button
                    type="button"
                    className="row group-heading"
                    aria-expanded={!folded && !!group.length}
                    disabled={filtering || !group.length}
                    onClick={() => toggle(id)}
                  >
                    {folded || !group.length ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                    {sectionTitle[id]}
                    <span className="count">{group.length}</span>
                  </button>
                </h2>
                {!folded && (
                  <div role="list" aria-label={sectionTitle[id]}>
                    <div style={{ height: before }} />
                    {group.slice(first, last).map((i, n) => (
                      <TriageRow
                        key={key(i)}
                        item={i}
                        selected={key(i) === (selected && key(selected))}
                        ordinal={first + n + 1}
                        count={group.length}
                        choose={() => setIndex(start + first + n)}
                        pin={() => pin(i)}
                        snooze={() => defer(i)}
                        open={() => open(i)}
                        act={() => act(i)}
                      />
                    ))}
                    <div style={{ height: after }} />
                  </div>
                )}
              </section>
            )
          })
        )}
      </div>
      {snoozing && (
        <SnoozeDialog
          item={snoozing}
          close={() => snooze(undefined)}
          choose={(s) => {
            change({ ref: snoozing, snooze: s })
            snooze(undefined)
          }}
        />
      )}
      {config && <InboxOptions close={() => show(false)} />}
    </>
  )
}
