import { useId, useLayoutEffect, useRef, useState } from 'react'
import { BookOpen, Braces, Files, GitCommitHorizontal, Search } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Location, Lookup, Match } from '../../shared/contracts/navigation'
import { basename, folder, short } from '../core'
import { Dialog, Spinner } from '../components'
import { FileSymbol } from '../diff/tree'
import './navigation.css'

export type SearchMode = 'files' | 'symbols'
type Results = {
  matches: Array<Match | string>
  busy: boolean
  hint?: ReactNode
  open: (where: Location) => void
}

export function Coverage({
  lookup,
  busy,
  more,
  pause,
}: {
  lookup: Lookup
  busy: boolean
  more: () => void
  pause: (() => void) | undefined
}) {
  return (
    <div className="nav-coverage" role="status">
      <span className="grow">
        {lookup.scanned < lookup.total || lookup.warning ? 'Partial · ' : ''}
        {lookup.scanned.toLocaleString()} of {lookup.total.toLocaleString()} source files
        {lookup.warning && ' · ' + lookup.warning}
      </span>
      {pause ? (
        <>
          <Spinner size={13} />
          <button type="button" className="link" onClick={pause}>
            Pause indexing
          </button>
        </>
      ) : busy ? (
        <Spinner size={13} />
      ) : (
        lookup.more && (
          <button type="button" className="link" onClick={more}>
            Continue indexing
          </button>
        )
      )}
    </div>
  )
}

function FileSearch({
  matches,
  busy,
  hint,
  open,
  mode,
  query,
  search,
  activePath,
  compact = false,
}: Results & {
  mode: SearchMode
  query: string
  search: (value: string) => void
  activePath?: string
  compact?: boolean
}) {
  const id = useId()
  const [at, pick] = useState(0)
  const [scroll, move] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const height = compact ? 44 : 36
  const start = Math.max(0, Math.floor(scroll / height) - 6)
  const end = Math.min(matches.length, start + 48)
  const selected = Math.min(at, matches.length - 1)
  useLayoutEffect(() => {
    if (!compact) {
      input.current?.focus()
    }
    list.current?.scrollTo(0, 0)
  }, [mode, query, compact])
  function choose(row: string | Match) {
    open(typeof row === 'string' ? { path: row, line: 1, column: 0 } : row)
  }
  const label = mode === 'files' ? 'Search repository files' : 'Search symbols'
  return (
    <>
      <div className="searchbox">
        {busy ? <Spinner /> : <Search size={15} />}
        <input
          ref={input}
          data-focus={!compact || undefined}
          autoComplete="off"
          spellCheck={false}
          role="combobox"
          aria-expanded="true"
          aria-label={label}
          aria-controls={id}
          aria-activedescendant={selected >= start && selected < end ? id + '-' + selected : undefined}
          placeholder={
            mode === 'files' ? 'Search files by name or path…' : 'Search functions, types, methods…'
          }
          value={query}
          maxLength={256}
          onChange={(e) => {
            pick(0)
            search(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) {
              return
            }
            if (compact && e.key === 'Escape') {
              e.preventDefault()
              if (query) {
                pick(0)
                search('')
              } else {
                e.currentTarget.blur()
              }
              return
            }
            if (!matches.length) {
              return
            }
            if (e.key === 'Enter') {
              const row = matches[selected]
              if (row) {
                choose(row)
              }
            } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
              const next = (selected + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length
              pick(next)
              const el = list.current
              if (el) {
                if (el.scrollTop > next * height) {
                  el.scrollTop = next * height
                } else if (el.scrollTop + el.clientHeight < (next + 1) * height) {
                  el.scrollTop = (next + 1) * height - el.clientHeight
                }
              }
            } else {
              return
            }
            e.preventDefault()
          }}
        />
      </div>
      {hint}
      <div
        className="nav-results"
        id={id}
        ref={list}
        role="listbox"
        aria-label={label}
        onScroll={(e) => move(e.currentTarget.scrollTop)}
      >
        {!matches.length && <div className="nav-blank">{busy ? 'Searching…' : 'No matches'}</div>}
        <div style={{ height: matches.length * height, position: 'relative' }}>
          {matches.slice(start, end).map((row, i) => {
            const index = start + i
            const path = typeof row === 'string' ? row : row.path
            const file = typeof row === 'string'
            return (
              <button
                type="button"
                role="option"
                tabIndex={-1}
                key={index}
                id={id + '-' + index}
                aria-selected={compact && !query ? path === activePath : index === selected}
                aria-setsize={matches.length}
                aria-posinset={index + 1}
                title={file ? path : row.signature}
                style={{ height, top: index * height }}
                onClick={() => choose(row)}
              >
                {file ? <FileSymbol path={path} /> : <Braces size={15} className="nav-symbol" />}
                <span className="nav-result-text">
                  <span className="ellipsis">{file ? basename(path) : row.name}</span>
                  <span className="ellipsis sub">
                    {file ? folder(path) || '/' : path + ':' + row.line}
                  </span>
                </span>
                {!file && <span className="sub">{row.kind}</span>}
              </button>
            )
          })}
        </div>
      </div>
    </>
  )
}

export function QuickOpen({
  base,
  head,
  sha,
  revision,
  mode,
  switchMode,
  close,
  ...results
}: Results & {
  base: string
  head: string
  sha: string
  revision: (s: string) => void
  mode: SearchMode
  switchMode: (m: SearchMode) => void
  close: () => void
  query: string
  search: (q: string) => void
}) {
  return (
    <Dialog
      width={640}
      className="nav-quick"
      title="Quick open"
      close={close}
      footer={
        <>
          <span className="grow">
            {results.matches.length.toLocaleString()}{' '}
            {results.matches.length === 1 ? mode.slice(0, -1) : mode}
          </span>
          <kbd>↑</kbd>
          <kbd>↓</kbd> Navigate <kbd>↵</kbd> Open <kbd>esc</kbd> Close
        </>
      }
    >
      <div className="row nav-tabs">
        <div className="segment">
          <button
            type="button"
            className={mode === 'files' ? 'selected' : ''}
            aria-pressed={mode === 'files'}
            onClick={() => switchMode('files')}
          >
            <Files size={14} /> Files
          </button>
          <button
            type="button"
            className={mode === 'symbols' ? 'selected' : ''}
            aria-pressed={mode === 'symbols'}
            onClick={() => switchMode('symbols')}
          >
            <Braces size={14} /> Symbols
          </button>
        </div>
        <span className="grow" />
        <GitCommitHorizontal size={16} />
        <select aria-label="Repository revision" value={sha} onChange={(e) => revision(e.target.value)}>
          <option value={head}>After · {short(head)}</option>
          {base && base !== head && <option value={base}>Before · {short(base)}</option>}
        </select>
      </div>
      <FileSearch key={sha + mode} {...results} mode={mode} />
    </Dialog>
  )
}

export function Repository({
  sha,
  ...props
}: Results & { sha: string; query: string; search: (q: string) => void; activePath: string }) {
  return (
    <aside className="nav-tree">
      <div className="row">
        <BookOpen size={15} />
        <strong className="grow">Repository</strong>
        <span className="sub">{short(sha)}</span>
      </div>
      <FileSearch {...props} mode="files" compact />
    </aside>
  )
}
