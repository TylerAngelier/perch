import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  File,
  FileCode2,
  FileImage,
  FileJson2,
  FileText,
  Folder,
  ListFilter,
  MessageSquare,
  PanelLeftClose,
  Search,
  X,
} from 'lucide-react'
import { clsx } from 'clsx'
import type { ChangedFile } from '../../shared/domain'
import { visibleDraft, visibleThread } from '../../shared/reviews'
import { basename, folder, useApp, useCommand } from '../core'
import { IconBtn, Menu, MenuItem, Resize } from '../components'
import { useReview } from '../reviewContext'
import { imagePath } from './model'

const rowHeight = 30
const overscan = 12
// Tree rows have a fixed height. Keep the rendered window bounded even for
// a 3,000-file PR, and scroll only when the active row leaves the viewport.
function useTreeWindow(
  container: React.RefObject<HTMLDivElement | null>,
  selected: number,
  visible: boolean,
) {
  const [range, set] = useState({ first: 0, last: overscan * 2 })
  useLayoutEffect(() => {
    const element = container.current
    if (!element || !visible) {
      return
    }
    const update = () => {
      const first = Math.max(0, Math.floor(element.scrollTop / rowHeight) - overscan)
      const last = Math.ceil((element.scrollTop + element.clientHeight) / rowHeight) + overscan
      set((previous) => (first === previous.first && last === previous.last ? previous : { first, last }))
    }
    const observer = new ResizeObserver(update)
    observer.observe(element)
    element.addEventListener('scroll', update, { passive: true })
    return () => {
      observer.disconnect()
      element.removeEventListener('scroll', update)
    }
  }, [container, visible])
  useLayoutEffect(() => {
    const element = container.current
    if (!element || selected < 0 || !visible) {
      return
    }
    const top = selected * rowHeight
    if (top < element.scrollTop) {
      element.scrollTo({ top })
    } else if (top + rowHeight > element.scrollTop + element.clientHeight) {
      element.scrollTo({ top: top + rowHeight - element.clientHeight })
    }
  }, [container, selected, visible])
  return range
}

type Dir = {
  name: string
  path: string
  dirs: Map<string, Dir>
  files: Array<ChangedFile>
  under: Array<ChangedFile>
}
const directory = (name: string, path: string): Dir => ({
  name,
  path,
  dirs: new Map(),
  files: [],
  under: [],
})
function makeTree(files: Array<ChangedFile>) {
  const root = directory('', '')
  for (const f of files) {
    const parts = f.path.split('/').slice(0, -1)
    let level = root
    for (const part of parts) {
      let d = level.dirs.get(part)
      if (!d) {
        d = directory(part, level.path ? level.path + '/' + part : part)
        level.dirs.set(part, d)
      }
      d.under.push(f)
      level = d
    }
    level.files.push(f)
  }
  return root
}
type TreeRow =
  | { type: 'folder'; dir: Dir; name: string; depth: number }
  | { type: 'file'; file: ChangedFile; depth: number }
function flatten(root: Dir, collapsed: Set<string>) {
  const result: Array<TreeRow> = []
  function visit(dir: Dir, depth: number) {
    for (const entry of dir.dirs.values()) {
      let d = entry,
        name = entry.name
      while (!d.files.length && d.dirs.size === 1) {
        const child = d.dirs.values().next().value
        if (!child) {
          break
        }
        d = child
        name += '/' + d.name
      }
      result.push({ type: 'folder', dir: d, name, depth })
      if (!collapsed.has(d.path)) {
        visit(d, depth + 1)
      }
    }
    for (const file of dir.files) {
      result.push({ type: 'file', file, depth })
    }
  }
  visit(root, 0)
  return result
}
const colors: Record<string, string> = {
  ts: '#2672c6',
  tsx: '#2285bd',
  js: '#ae7906',
  jsx: '#b17906',
  mjs: '#b17906',
  css: '#8456b1',
  html: '#c7552e',
  go: '#188da5',
  rs: '#b55f41',
  py: '#4a85ad',
  rb: '#be3a46',
  java: '#ca6844',
  kt: '#9161c7',
  md: '#557285',
  sh: '#27856a',
  swift: '#e05f34',
  json: '#a87a32',
  yml: '#b7586c',
  yaml: '#b7586c',
}
export function FileSymbol({ path }: { path: string }) {
  const ext = path.split('.').at(-1)?.toLowerCase() || ''
  const color = colors[ext]
  const Icon = imagePath(path)
    ? FileImage
    : ext === 'json'
      ? FileJson2
      : ext === 'md' || ext === 'txt'
        ? FileText
        : color
          ? FileCode2
          : File
  return <Icon className="type-icon" size={15} style={{ color: color || 'var(--muted)' }} />
}
export function Tree({
  items,
  current,
  select,
  view,
  hide,
}: {
  items: Array<ChangedFile>
  current: string
  select: (path: string) => void
  view: (paths: Array<string>, v: boolean) => void
  hide: () => void
}) {
  const { prefs, save } = useApp()
  const { tab, scope, activity, local, pr } = useReview()
  const [text, setText] = useState('')
  const [filter, setFilter] = useState<'all' | 'unviewed' | 'threads' | 'drafts' | 'again' | 'new'>('all')
  const [closed, collapse] = useState(new Set<string>())
  const [flat, setFlat] = useState(false)
  const container = useRef<HTMLDivElement>(null),
    search = useRef<HTMLInputElement>(null)
  const seen = items.filter((f) => f.viewed).length
  const byPath = useMemo(() => {
    const map = new Map<string, number>()
    for (const t of activity.data?.threads || []) {
      if (!t.resolved && visibleThread(scope, t)) {
        map.set(t.path, (map.get(t.path) || 0) + 1)
      }
    }
    return map
  }, [activity.data, scope])
  const draftPaths = useMemo(
    () =>
      new Set(
        local.drafts.comments.filter((d) => visibleDraft(scope, pr.head, d)).map((d) => d.anchor?.path),
      ),
    [local.drafts, scope, pr.head],
  )
  const filtered = useMemo(
    () =>
      items.filter((f) => {
        if (
          text &&
          ![f.path, f.oldPath || ''].some((s) => s.toLowerCase().includes(text.trim().toLowerCase()))
        ) {
          return false
        }
        return (
          filter === 'all' ||
          (filter === 'again' && f.previouslyChanged === true) ||
          (filter === 'new' && f.previouslyChanged === false) ||
          (filter === 'unviewed' && !f.viewed) ||
          (filter === 'threads' && byPath.has(f.path)) ||
          (filter === 'drafts' && draftPaths.has(f.path))
        )
      }),
    [items, text, filter, byPath, draftPaths],
  )
  const root = useMemo(() => makeTree(filtered), [filtered])
  const rows = useMemo<Array<TreeRow>>(
    () =>
      flat
        ? filtered.map((file) => ({ type: 'file', file, depth: 0 }))
        : flatten(root, text ? new Set() : closed),
    [root, text, closed, flat, filtered],
  )
  const selected = rows.findIndex((v) => v.type === 'file' && v.file.path === current)
  const { first, last } = useTreeWindow(container, selected, tab === 'files')
  useCommand((n) => {
    if (tab === 'files' && n === 'filterFiles') {
      search.current?.focus()
      search.current?.select()
    }
  })
  function toggle(path: string) {
    const next = new Set(closed)
    if (next.has(path)) {
      next.delete(path)
    } else {
      next.add(path)
    }
    collapse(next)
  }
  const width = Math.min(prefs.sidebarWidth, window.innerWidth * 0.36)
  return (
    <aside className="file-tree" style={{ width }}>
      <Resize
        label="Resize file tree"
        value={width}
        min={175}
        max={Math.min(window.innerWidth * 0.36, 500)}
        onChange={(sidebarWidth) => save({ sidebarWidth })}
      />
      <div className="file-tree-head">
        <div className="row">
          <h4 className="grow">Files</h4>
          {scope.kind === 'full' && (
            <span className="tiny muted">
              {seen} / {items.length} viewed
            </span>
          )}
          <IconBtn label="Hide file tree  B" icon={PanelLeftClose} size={15} onClick={hide} />
        </div>
        {scope.kind === 'full' && (
          <div className="progress">
            <div style={{ width: (100 * seen) / Math.max(1, items.length) + '%' }} />
          </div>
        )}
        <div className="row">
          <div className="searchbox grow">
            <Search size={13} />
            <input
              ref={search}
              aria-label="Filter files"
              placeholder="Filter files"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setText('')
                  e.currentTarget.blur()
                }
                if (e.key === 'Enter' && filtered[0]) {
                  select(filtered[0].path)
                  e.currentTarget.blur()
                }
              }}
            />
            {text ? (
              <IconBtn size={13} label="Clear file filter" icon={X} onClick={() => setText('')} />
            ) : (
              <kbd>F</kbd>
            )}
          </div>
          <Menu
            label="File filters and layout"
            btn={clsx('icon-btn', filter !== 'all' && 'active')}
            trigger={<ListFilter size={16} />}
          >
            <h4>Show</h4>
            <MenuItem active={filter === 'all'} onClick={() => setFilter('all')}>
              All files
            </MenuItem>
            {scope.kind === 'full' && (
              <MenuItem active={filter === 'unviewed'} onClick={() => setFilter('unviewed')}>
                Unviewed
              </MenuItem>
            )}
            {scope.kind === 'since-review' && items.some((f) => f.previouslyChanged !== undefined) && (
              <>
                <MenuItem active={filter === 'again'} onClick={() => setFilter('again')}>
                  Changed again
                </MenuItem>
                <MenuItem active={filter === 'new'} onClick={() => setFilter('new')}>
                  New changes
                </MenuItem>
              </>
            )}
            <MenuItem active={filter === 'threads'} onClick={() => setFilter('threads')}>
              Unresolved threads
            </MenuItem>
            <MenuItem active={filter === 'drafts'} onClick={() => setFilter('drafts')}>
              Local drafts
            </MenuItem>
            <hr />
            <MenuItem active={flat} onClick={() => setFlat((v) => !v)}>
              Flat list
            </MenuItem>
            {!flat && (
              <>
                <MenuItem
                  icon={ChevronsDownUp}
                  onClick={() =>
                    collapse(
                      new Set(
                        flatten(root, new Set()).flatMap((v) =>
                          v.type === 'folder' ? [v.dir.path] : [],
                        ),
                      ),
                    )
                  }
                >
                  Collapse folders
                </MenuItem>
                <MenuItem icon={ChevronsUpDown} onClick={() => collapse(new Set())}>
                  Expand folders
                </MenuItem>
              </>
            )}
          </Menu>
        </div>
        {filter !== 'all' && (
          <button type="button" className="link tiny" onClick={() => setFilter('all')}>
            {filtered.length} matching · Clear filter
            <X size={12} />
          </button>
        )}
      </div>
      <div ref={container} className="tree-scroll">
        <div style={{ height: rows.length * rowHeight, position: 'relative' }}>
          {rows.slice(first, last).map((entry, i) => {
            const rowKey = entry.type === 'file' ? entry.file.path : entry.dir.path + '/'
            const style = {
              transform: 'translateY(' + (first + i) * rowHeight + 'px)',
              height: rowHeight,
              paddingLeft: 6 + Math.min(entry.depth * 12, width * 0.3),
            }
            if (entry.type === 'folder') {
              const { dir, name } = entry
              const open = !closed.has(dir.path) || !!text
              const all = dir.under.every((f) => f.viewed)
              return (
                <div className="tree-line folder-line" key={rowKey} style={style}>
                  <button
                    type="button"
                    className="tree-label"
                    title={dir.path}
                    aria-expanded={open}
                    onClick={() => toggle(dir.path)}
                  >
                    {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                    <Folder size={14} />
                    <span className="ellipsis">{name}</span>
                  </button>
                  {scope.kind === 'full' && (
                    <button
                      type="button"
                      className={clsx('tree-view', all && 'checked')}
                      title={(all ? 'Unmark' : 'Mark') + ' folder as viewed'}
                      onClick={() =>
                        view(
                          dir.under.map((f) => f.path),
                          !all,
                        )
                      }
                    >
                      <Check size={12} />
                    </button>
                  )}
                </div>
              )
            }
            const { file: f } = entry
            const n = byPath.get(f.path) || 0
            return (
              <div
                key={rowKey}
                style={style}
                className={clsx('tree-line', current === f.path && 'selected', f.viewed && 'is-viewed')}
              >
                <button
                  type="button"
                  title={
                    (f.oldPath ? f.oldPath + ' → ' : '') +
                    f.path +
                    (f.snapshot ? '' : ' · +' + f.additions + ' −' + f.deletions)
                  }
                  className="tree-label file-label"
                  onClick={() => select(f.path)}
                  data-file={f.path}
                >
                  <FileSymbol path={f.path} />
                  <span className="ellipsis grow">
                    {basename(f.path)}
                    {flat && <small> {folder(f.path)}</small>}
                  </span>
                  {n > 0 && (
                    <span className="thread-num">
                      <MessageSquare size={11} />
                      {n}
                    </span>
                  )}
                  {draftPaths.has(f.path) && <i title="Local draft" className="unread" />}
                </button>
                <div className="file-mark">
                  {!f.viewed && (
                    <span className={'file-status ' + f.status}>
                      {f.status === 'added' ? 'A' : f.status === 'removed' ? 'D' : f.oldPath ? 'R' : 'M'}
                    </span>
                  )}
                  {scope.kind === 'full' && (
                    <button
                      type="button"
                      className={clsx('tree-view', f.viewed && 'checked')}
                      title={f.viewed ? 'Unmark viewed' : 'Mark viewed'}
                      onClick={() => view([f.path], !f.viewed)}
                    >
                      <Check size={12} />
                    </button>
                  )}
                </div>
              </div>
            )
          })}
        </div>
        {!rows.length && <p className="sub empty-filter">No files match this filter.</p>}
      </div>
    </aside>
  )
}
