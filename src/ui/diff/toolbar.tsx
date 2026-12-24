import {
  AlignJustify,
  ChevronsDownUp,
  ChevronsUpDown,
  ChevronDown,
  ChevronUp,
  Columns2,
  FileDiff,
  History,
  GitCommitHorizontal,
  GitCompareArrows,
  PanelLeft,
  Search,
  SlidersHorizontal,
} from 'lucide-react'
import { useReview } from '../reviewContext'
import { reviewScope } from '../../shared/reviews'
import { fullDate, short, useApp, when } from '../core'
import { IconBtn, Menu, MenuItem, Spinner } from '../components'
export function Toolbar({
  quick,
  tree,
  show,
  find,
  step,
  bulk,
  allLines,
  setAll,
  showThreads,
  setThreads,
}: {
  quick: React.ReactNode
  tree: boolean
  show: () => void
  find: () => void
  step: (n: number) => void
  bulk: (fold: boolean) => void
  allLines: boolean
  setAll: (v: boolean) => void
  showThreads: boolean
  setThreads: (v: boolean) => void
}) {
  const { prefs, save } = useApp()
  return (
    <div className="diff-toolbar">
      {!tree && <IconBtn label="Show file tree  B" icon={PanelLeft} onClick={show} />}
      <ComparisonPicker />
      {quick}
      <div className="row compact-actions">
        <IconBtn label="Previous hunk  P" icon={ChevronUp} onClick={() => step(-1)} />
        <IconBtn label="Next hunk  N" icon={ChevronDown} onClick={() => step(1)} />
        <IconBtn label="Search across files  ⌘F" icon={Search} size={15} onClick={find} />
      </div>
      <div className="segment">
        <button
          type="button"
          className={prefs.style === 'unified' ? 'selected' : ''}
          onClick={() => save({ style: 'unified' })}
          title="Unified  S"
        >
          <AlignJustify size={13} />
          Unified
        </button>
        <button
          type="button"
          className={prefs.style === 'split' ? 'selected' : ''}
          onClick={() => save({ style: 'split' })}
          title="Split  S"
        >
          <Columns2 size={13} />
          Split
        </button>
      </div>
      <Menu label="Diff options" trigger={<SlidersHorizontal size={15} />} width={232}>
        <h4>Display</h4>
        <MenuItem active={prefs.wrap} onClick={() => save({ wrap: !prefs.wrap })} keep>
          Wrap long lines
        </MenuItem>
        <MenuItem
          active={prefs.ignoreWhitespace}
          onClick={() => save({ ignoreWhitespace: !prefs.ignoreWhitespace })}
          keep
        >
          Ignore whitespace
        </MenuItem>
        <MenuItem active={allLines} onClick={() => setAll(!allLines)} keep>
          Show full file context
        </MenuItem>
        <MenuItem active={showThreads} onClick={() => setThreads(!showThreads)} keep>
          Show inline discussions
        </MenuItem>
        <MenuItem
          active={prefs.hideGenerated}
          onClick={() => save({ hideGenerated: !prefs.hideGenerated })}
          keep
        >
          Fold generated files
        </MenuItem>
        <hr />
        <MenuItem icon={ChevronsDownUp} onClick={() => bulk(true)}>
          Collapse all files
        </MenuItem>
        <MenuItem icon={ChevronsUpDown} onClick={() => bulk(false)}>
          Expand all files
        </MenuItem>
      </Menu>
    </div>
  )
}

export function ComparisonPicker() {
  const { pr, scope, setCommit, commits, setScope, reviews, activity } = useReview()
  const commit = scope.kind === 'commit' ? scope.sha : undefined
  return (
    <>
      <Menu
        label="Choose comparison"
        trigger={
          <>
            <GitCompareArrows size={15} />
            <span className="ellipsis">
              {commit
                ? short(commit)
                : scope.kind === 'since-review'
                  ? scope.reviewId === reviews[0]?.id
                    ? 'Since my last review'
                    : 'Since earlier review'
                  : 'Full PR'}
            </span>
          </>
        }
        btn="btn sm"
        align="start"
        width={415}
        caret
      >
        <MenuItem
          icon={FileDiff}
          active={scope.kind === 'full'}
          onClick={() => setCommit()}
          hint={short(pr.head)}
        >
          Full pull request
        </MenuItem>
        {(activity.data?.incompleteReviews || activity.error) && (
          <div className="failure compact">Review history unavailable. Refresh to try again.</div>
        )}
        {!!reviews.length && (
          <>
            <hr />
            <h4>My reviews</h4>
          </>
        )}
        {reviews.map((review, index) => {
          const choice = reviewScope(review)
          return (
            <MenuItem
              key={review.id}
              icon={History}
              active={scope.kind === 'since-review' && scope.reviewId === review.id}
              disabled={!choice}
              onClick={() => choice && setScope(choice)}
              title={fullDate(review.submittedAt) + ' · ' + (review.state || '')}
              hint={choice ? short(choice.from) : 'Commit unavailable'}
            >
              {index === 0 ? 'Since my last review' : 'Since ' + fullDate(review.submittedAt)}
              {index === 0 && ' · ' + when(review.submittedAt)}
            </MenuItem>
          )
        })}
        <hr />
        <h4>Individual commits</h4>
        {commits.isFetching && !commits.data && <Spinner />}
        {commits.error && <div className="failure compact">{commits.error.message}</div>}
        {commits.data?.map((c) => (
          <MenuItem
            key={c.sha}
            icon={GitCommitHorizontal}
            title={c.message}
            hint={short(c.sha)}
            active={c.sha === commit}
            onClick={() => setCommit(c.sha)}
          >
            {c.message.split('\n')[0]}
          </MenuItem>
        ))}
      </Menu>
      <div className="grow ellipsis sub compare">
        {commit ? (
          commits.data?.find((c) => c.sha === commit)?.message.split('\n')[0]
        ) : (
          <>
            {scope.kind === 'since-review' ? short(scope.from) : pr.baseName} → {short(pr.head)}
          </>
        )}
      </div>
    </>
  )
}
