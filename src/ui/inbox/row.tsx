import {
  Copy,
  Ellipsis,
  FilePenLine,
  GitPullRequest,
  MessageCircle,
  SquareArrowOutUpRight,
} from 'lucide-react'
import { clsx } from 'clsx'
import { key, urlFor } from '../../shared/domain'
import type { ListItem, PRIndexItem } from '../../shared/domain'
import { fullDate, useApp, when } from '../core'
import { Avatar, CI, Delta, Menu, MenuItem, PRIcon, Spinner } from '../components'

const decision = (v: string | null) =>
  v === 'APPROVED'
    ? ['Approved', 'pass']
    : v === 'CHANGES_REQUESTED'
      ? ['Changes requested', 'fail']
      : v === 'REVIEW_REQUIRED'
        ? ['Review required', 'wait']
        : null

export function Row({
  item,
  local,
  selected,
  choose,
}: {
  item: ListItem
  local: PRIndexItem | undefined
  selected: boolean
  choose: () => void
}) {
  const { open, copy, browse, active, profile } = useApp()
  const unread = local?.seenAt && new Date(local.seenAt) < new Date(item.updated)
  const status = decision(item.decision)
  const running = active.some((a) => key(a.ref) === key(item))
  return (
    <div
      className={clsx('pr-row', selected && 'selected')}
      data-id={key(item)}
      onMouseMove={choose}
      onFocus={choose}
    >
      <button
        type="button"
        className="pr-main"
        aria-label={item.title + ' #' + item.number}
        onClick={() => open(item)}
      >
        <div className="pr-status-icon">
          <PRIcon item={item} size={18} />
        </div>
        <div className="grow">
          <div className="row title-row">
            {unread && <i className="unread" title="Updated since you opened this PR" />}
            <span className="pr-title ellipsis" title={item.title}>
              {item.title}
            </span>
            {item.draft && item.state === 'open' && <span className="badge">Draft</span>}
            {!!local?.count && (
              <span className="badge accent">
                <FilePenLine size={11} />
                {local.count} local
              </span>
            )}
            {running && <Spinner size={13} />}
          </div>
          <div className="row pr-meta">
            <span className="repo-name ellipsis">
              {item.repo} <span>#{item.number}</span>
            </span>
            <span className="middot">·</span>
            <Avatar name={item.author} size={15} />
            <span>{item.author}</span>
            {!!item.requestedByMe?.length && (
              <>
                <span>→</span>
                <span className="ellipsis">{item.requestedByMe.join(', ')}</span>
              </>
            )}
            {item.labels.slice(0, 2).map((l) => (
              <span key={l} className="tag ellipsis">
                {l}
              </span>
            ))}
          </div>
        </div>
        <div className="pr-info">
          {status && <span className={'badge decision ' + status[1]}>{status[0]}</span>}
          <Delta item={item} />
          <span
            className="pr-ci"
            title={item.checks ? 'Checks · ' + item.checks.toLowerCase() : 'No checks'}
          >
            <CI value={item.checks} size={16} />
          </span>
          <span className="row pr-count">
            <MessageCircle size={14} />
            {item.comments}
          </span>
          <time className="time" title={fullDate(item.updated)}>
            {when(item.updated)}
          </time>
        </div>
      </button>
      <Menu label={'More actions for #' + item.number} trigger={<Ellipsis size={16} />}>
        <MenuItem icon={GitPullRequest} onClick={() => open(item)}>
          Open review
        </MenuItem>
        <MenuItem icon={Copy} onClick={() => copy(urlFor(item, profile.host), 'PR link copied')}>
          Copy PR link
        </MenuItem>
        <MenuItem icon={SquareArrowOutUpRight} onClick={() => browse(urlFor(item, profile.host))}>
          Open on GitHub
        </MenuItem>
      </Menu>
    </div>
  )
}
