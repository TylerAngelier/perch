import { agentName } from '../surface'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  AlertTriangle,
  ChevronRight,
  ChevronDown,
  Copy,
  Ellipsis,
  ExternalLink,
  FileText,
  Link2,
  MessageCircle,
  MessageSquarePlus,
} from 'lucide-react'
import { clsx } from 'clsx'
import type { FileData } from '../../shared/domain'
import { visibleThread } from '../../shared/reviews'
import { useReview } from '../reviewContext'
import { basename, folder, useApp } from '../core'
import { Delta, IconBtn, Link, Menu, MenuItem, Spinner } from '../components'
import { pairQuery } from './pair'
import { FileSymbol } from './tree'
import { generated } from './model'
import type { Source } from './model'

function fileURL(host: string, repo: string, sha: string, path: string) {
  return (
    'https://' +
    host +
    '/' +
    repo +
    '/blob/' +
    sha +
    '/' +
    path.split('/').map(encodeURIComponent).join('/')
  )
}
type HeaderProps = {
  source: Source
  folded: boolean
  toggle: () => void
  view: (v: boolean) => void
  receive: (path: string, data: FileData) => void
  selectRange?: (() => void) | undefined
}
export function Header({ source, folded, toggle, view, receive, selectRange }: HeaderProps) {
  const { pr, refId, scope, ask, files, activity } = useReview()
  const { browse, copy, profile } = useApp()
  const f = source.file,
    path = f.path
  const pair = useQuery({
    ...pairQuery({ ref: refId, head: pr.head, base: pr.base, path, scope }),
    enabled: !folded && !source.data && !source.why,
  })
  useEffect(() => {
    if (pair.data) {
      receive(path, pair.data)
    } else if (pair.error) {
      receive(path, { kind: 'unavailable', reason: pair.error.message })
    }
  }, [path, pair.data, pair.error, receive])
  const url = fileURL(
    profile.host,
    pr.repo,
    f.status === 'removed' ? files.data?.base || pr.base : files.data?.head || pr.head,
    path,
  )
  const n =
    activity.data?.threads.filter((t) => t.path === path && !t.resolved && visibleThread(scope, t))
      .length || 0
  return (
    <div
      className={clsx('diff-heading', folded && 'folded')}
      data-path={path}
      aria-busy={!folded && !source.data && !source.why}
    >
      <button
        type="button"
        className="fold"
        onClick={toggle}
        aria-expanded={!folded}
        title={folded ? 'Expand ' + path : 'Collapse ' + path}
      >
        {folded ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
      </button>
      <FileSymbol path={path} />
      <button
        type="button"
        className="path-btn"
        title={f.oldPath ? f.oldPath + ' → ' + path : path}
        onClick={toggle}
      >
        {f.oldPath && <span className="muted ellipsis old-name">{f.oldPath} → </span>}
        {folder(path) && <span className="muted ellipsis">{folder(path)}/</span>}
        <strong>{basename(path)}</strong>
      </button>
      <IconBtn
        label="Copy file path"
        className="copy-path"
        icon={Copy}
        size={13}
        onClick={() => copy(path, 'File path copied')}
      />
      <div className="grow" />
      {source.warning && (
        <span title={source.warning} className="warn">
          <AlertTriangle size={14} />
        </span>
      )}
      {generated(path) && <span className="tag">Generated</span>}
      {n > 0 && scope.kind !== 'commit' && (
        <span className="row thread-num">
          <MessageCircle size={12} />
          {n}
        </span>
      )}
      {f.previouslyChanged !== undefined && (
        <span className="tag">{f.previouslyChanged ? 'Changed again' : 'New change'}</span>
      )}
      {f.snapshot?.before && f.snapshot.after && f.snapshot.before.mode !== f.snapshot.after.mode && (
        <code>
          {f.snapshot.before.mode} → {f.snapshot.after.mode}
        </code>
      )}
      {!f.snapshot && <Delta item={f} />}
      {scope.kind === 'full' && (
        <label className="viewed" title="Toggle viewed on GitHub  V">
          <input
            type="checkbox"
            aria-label={'Viewed ' + path}
            checked={!!f.viewed}
            disabled={f.viewed === undefined}
            onChange={(e) => view(e.target.checked)}
          />
          <span>Viewed</span>
        </label>
      )}
      <Menu label={'File actions for ' + path} trigger={<Ellipsis size={16} />}>
        {selectRange && (
          <MenuItem icon={MessageSquarePlus} onClick={selectRange}>
            Comment on lines…
          </MenuItem>
        )}
        <MenuItem
          icon={MessageCircle}
          onClick={() =>
            ask({
              label: basename(path),
              text:
                'Review the changes to ' +
                path +
                (scope.kind === 'since-review' ? ' from ' + scope.from + ' to ' : ' at ') +
                (files.data?.head || pr.head) +
                '.',
            })
          }
        >
          Ask {agentName} about file
        </MenuItem>
        <MenuItem icon={Copy} onClick={() => copy(path)}>
          Copy path
        </MenuItem>
        <MenuItem icon={Link2} onClick={() => copy(url, 'File link copied')}>
          Copy GitHub link
        </MenuItem>
        <MenuItem icon={ExternalLink} onClick={() => browse(url)}>
          View file on GitHub
        </MenuItem>
      </Menu>
    </div>
  )
}
export function Placeholder({ source }: { source: Source }) {
  const { pr, files } = useReview()
  const { profile } = useApp()
  const { file: f, data, why } = source
  if (data?.kind === 'image') {
    return <Images data={data} />
  }
  if (!why) {
    return (
      <div className="file-placeholder">
        <Spinner /> Loading contents…
      </div>
    )
  }
  const url = fileURL(
    profile.host,
    pr.repo,
    f.status === 'removed' ? files.data?.base || pr.base : files.data?.head || pr.head,
    f.path,
  )
  return (
    <div className="file-placeholder">
      <FileText size={16} />
      {why}
      <Link url={url} icon>
        Open on GitHub
      </Link>
    </div>
  )
}
function Images({ data }: { data: Extract<FileData, { kind: 'image' }> }) {
  const [mode, set] = useState<'Split' | 'Wipe'>('Split')
  const [position, move] = useState(50)
  const [dimensions, record] = useState<Record<string, string>>({})
  const both = !!data.before && !!data.after
  return (
    <div className="images">
      {both && (
        <div className="segment">
          {(['Split', 'Wipe'] as const).map((m) => (
            <button type="button" key={m} className={mode === m ? 'selected' : ''} onClick={() => set(m)}>
              {m}
            </button>
          ))}
        </div>
      )}
      <div className={clsx('image-pair', mode === 'Wipe' && 'wipe')}>
        {(['before', 'after'] as const).map(
          (s) =>
            data[s] && (
              <div
                className={'image-panel ' + s}
                key={s}
                style={
                  mode === 'Wipe' && s === 'after'
                    ? { clipPath: 'inset(0 ' + (100 - position) + '% 0 0)' }
                    : {}
                }
              >
                <div className="image-preview">
                  <img
                    src={data[s]}
                    alt={s}
                    onLoad={(e) => {
                      const i = e.currentTarget
                      record((v) => ({ ...v, [s]: i.naturalWidth + ' × ' + i.naturalHeight }))
                    }}
                  />
                </div>
                {mode === 'Split' && (
                  <span className="sub">
                    {s === 'before' ? 'Before' : 'After'} · {dimensions[s]}
                  </span>
                )}
              </div>
            ),
        )}
      </div>
      {mode === 'Wipe' && (
        <label className="row">
          Before
          <input
            className="grow"
            type="range"
            min="0"
            max="100"
            value={position}
            onChange={(e) => move(Number(e.target.value))}
          />
          After
        </label>
      )}
    </div>
  )
}
