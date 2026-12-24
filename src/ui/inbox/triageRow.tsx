import { AlarmClock, AlarmClockOff, History, Pin } from 'lucide-react'
import { clsx } from 'clsx'
import { Avatar, CI, Delta, IconBtn, PRIcon } from '../components'
import { fullDate, when } from '../core'
import type { WorkItem } from '../../shared/contracts/triage'
import { key } from '../../shared/domain'
import { rowHeight } from './triageWindow'

const actions = {
  review: 'Review',
  changes: 'Review changes',
  discussion: 'View discussion',
  checks: 'View checks',
  overview: 'View PR',
  open: 'Open',
  wake: 'Unsnooze',
}

export function TriageRow({
  item,
  selected,
  ordinal,
  count,
  choose,
  pin,
  snooze,
  open,
  act,
}: {
  item: WorkItem
  selected: boolean
  ordinal: number
  count: number
  choose: () => void
  pin: () => void
  snooze: () => void
  open: () => void
  act: () => void
}) {
  const { section, reason, stats, action, pinned } = item
  const progress = stats && action === 'changes'
  const changes = action === 'changes' ? stats?.delta : item
  return (
    <div
      className={clsx('pr-row triage-row', selected && 'selected', section)}
      data-id={key(item)}
      role="listitem"
      aria-posinset={ordinal}
      aria-setsize={count}
      style={{ height: rowHeight }}
      onMouseMove={selected ? undefined : choose}
      onFocus={choose}
    >
      <button
        type="button"
        className="pr-main"
        aria-label={item.title + ' #' + item.number}
        onClick={open}
      >
        <div className="pr-status-icon">
          <PRIcon item={item} size={17} />
        </div>
        <div className="grow">
          <div className="row title-row">
            <span className="pr-title ellipsis" title={item.title}>
              {item.title}
            </span>
            {item.draft && <span className="badge">Draft</span>}
          </div>
          <div className="row pr-meta">
            <span className="repo-name ellipsis">
              {item.repo} <span>#{item.number}</span>
            </span>
            <span>·</span>
            <span className="row triage-author">
              <Avatar name={item.author} size={15} />
              {item.author}
            </span>
            <span className="author-separator">·</span>
            <span className="ellipsis triage-reason" title={reason}>
              {reason}
            </span>
          </div>
        </div>
      </button>
      <div className="row triage-stats" title={progress ? 'Since my last review' : 'Entire pull request'}>
        {progress && (
          <span>
            {stats.commits !== undefined &&
              stats.commits + ' commit' + (stats.commits === 1 ? '' : 's') + ' · '}
            {stats.total} file{stats.total === 1 ? '' : 's'}
          </span>
        )}
        {changes && <Delta item={changes} />}
      </div>
      <span
        className="row"
        title={item.checks ? 'Checks · ' + item.checks.toLowerCase() : 'No check data'}
      >
        <CI value={item.checks} size={15} />
      </span>
      <time title={fullDate(item.updated)}>{when(item.updated)}</time>
      <div className="triage-act">
        <button
          type="button"
          className={clsx('btn sm', action === 'changes' ? 'incremental' : 'ghost')}
          onClick={act}
        >
          {action === 'changes' && <History size={13} />}
          {action === 'discussion' && section === 'back' ? 'Read replies' : actions[action]}
        </button>
      </div>
      <div className="row triage-tools">
        <IconBtn
          label={(pinned ? 'Unpin' : 'Pin') + ' #' + item.number}
          icon={Pin}
          aria-pressed={pinned}
          onClick={pin}
          size={15}
        />
        <IconBtn
          label={(item.snooze ? 'End snooze for' : 'Snooze') + ' #' + item.number}
          icon={item.snooze ? AlarmClockOff : AlarmClock}
          onClick={snooze}
          size={16}
        />
      </div>
    </div>
  )
}
