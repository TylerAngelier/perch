import { agentName } from './surface'
import { useState } from 'react'
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Clock3,
  Copy,
  ExternalLink,
  FileDiff,
  GitCommitHorizontal,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  MessageCircle,
  PanelRight,
  Pencil,
  RotateCcw,
  UserPlus,
  X,
} from 'lucide-react'
import { useReview } from './reviewContext'
import { fullDate, short, useApp, useCommand, usePublisher, when } from './core'
import { Avatar, CI, Delta, Failure, IconBtn, Link, Loading, checkState } from './components'
import { Markdown } from './markdown'
import { EditPull, Merge, RequestReview } from './author'
import './overview.css'
export { Checks } from './checks'

export function Overview() {
  const { pr, commits, refId, activity, checks, setTab, setCommit, ask, chooseThread, newer } =
    useReview()
  const { copy, browse, confirm } = useApp()
  const [edit, setEdit] = useState(false),
    [request, setRequest] = useState(false),
    [merge, setMerge] = useState(false)
  const [all, expand] = useState(false)
  const { pending, write } = usePublisher(refId)
  useCommand((n) => {
    if (n === 'editPR' && pr.canEdit) {
      setEdit(true)
    }
  })
  const open = pr.state === 'open'
  const ci = checks.data?.checks || []
  const failed = ci.filter((c) => checkState(c.status) === 'fail')
  const waiting = ci.filter((c) => checkState(c.status) === 'wait')
  const unresolved = activity.data?.threads.filter((t) => !t.resolved) || []
  const reviewers = pr.reviewers.flatMap((reviewer) => {
    const [name, state] = reviewer.split(' · ')
    return name && !pr.requested.includes(name) ? [[name, state] as const] : []
  })
  const drafts = pr.draft && open
  const dirty = pr.mergeable === false || pr.mergeState === 'DIRTY'
  const canMerge = pr.canMerge && open && !pr.draft && pr.mergeMethods.length > 0
  const visibility =
    pr.state === 'merged'
      ? 'Merged into ' + pr.baseName
      : !open
        ? 'This pull request is closed'
        : dirty
          ? 'Merge conflicts'
          : drafts
            ? 'Draft pull request'
            : pr.mergeState === 'BLOCKED'
              ? 'Merge blocked by repository rules'
              : pr.mergeState === 'BEHIND'
                ? 'Branch is behind ' + pr.baseName
                : pr.mergeable
                  ? 'No merge conflicts'
                  : 'Checking mergeability'
  async function toggleDraft() {
    const title = pr.draft ? 'Mark ready for review?' : 'Convert this PR to a draft?'
    if (
      await confirm({
        title,
        body: (
          <p>
            {pr.draft
              ? 'GitHub may notify reviewers and code owners.'
              : 'Merging is disabled while this PR is a draft.'}
          </p>
        ),
        confirm: pr.draft ? 'Mark ready' : 'Convert to draft',
      })
    ) {
      void write({ type: 'ready', draft: !pr.draft })
    }
  }
  async function changeState() {
    const title = open ? 'Close pull request' : 'Reopen pull request'
    if (
      await confirm({
        title: title + ' #' + pr.number + '?',
        body: (
          <p>
            {pr.title}
            <br />
            {open
              ? 'The branch and discussions will remain on GitHub.'
              : 'GitHub will reopen this review.'}
          </p>
        ),
        confirm: title,
        danger: open,
      })
    ) {
      void write({ type: 'state', state: open ? 'closed' : 'open' })
    }
  }
  async function changeReview(name: string, remove = false) {
    if (
      await confirm({
        title: remove ? 'Remove review request?' : 'Request another review?',
        body: remove
          ? 'Remove the pending request for ' + name + ' on #' + pr.number + '?'
          : 'GitHub will notify ' + name + ' of your request on #' + pr.number + '.',
        confirm: remove ? 'Remove request' : 'Request review',
        danger: remove,
      })
    ) {
      void write({ type: 'request', reviewers: [name], remove })
    }
  }
  return (
    <section className="page-scroll overview">
      <div className="overview-grid">
        <div className="overview-main">
          <article className="sheet">
            <div className="sheet-head">
              <Avatar name={pr.author} size={24} />
              <strong>{pr.author}</strong>
              <span className="sub ellipsis" title={fullDate(pr.created)}>
                opened {when(pr.created)}
              </span>
              <span className="grow" />
              <IconBtn
                label={'Ask ' + agentName + ' about description'}
                icon={PanelRight}
                size={15}
                onClick={() =>
                  ask({
                    label: 'PR description',
                    text: 'Review the PR description and check whether the changes match the stated intent.',
                  })
                }
              />
              {pr.canEdit && (
                <button type="button" className="btn sm" onClick={() => setEdit(true)}>
                  <Pencil size={13} />
                  Edit
                </button>
              )}
            </div>
            <div className="description">
              {pr.body ? <Markdown text={pr.body} /> : <p className="sub">No description provided.</p>}
            </div>
          </article>
          <article className="sheet readiness">
            <div className="sheet-head">
              <h3 className="grow">Review status</h3>
              {pr.decision && (
                <span className="badge">{pr.decision.toLowerCase().replaceAll('_', ' ')}</span>
              )}
            </div>
            <button type="button" className="sheet-row" onClick={() => setTab('checks')}>
              <CI
                value={
                  failed.length ? 'failure' : waiting.length ? 'pending' : ci.length ? 'success' : null
                }
                size={17}
              />
              <div className="grow">
                <strong>
                  {checks.isPending
                    ? 'Loading checks…'
                    : checks.error
                      ? 'Could not load checks'
                      : failed.length
                        ? failed.length + ' checks failed'
                        : waiting.length
                          ? waiting.length + ' checks pending'
                          : ci.length
                            ? 'Checks complete'
                            : 'No checks reported'}
                </strong>
                {ci.length > 0 && (
                  <p className="sub ellipsis">
                    {failed.length
                      ? failed.map((c) => c.name).join(', ')
                      : ci.map((c) => c.name).join(', ')}
                  </p>
                )}
              </div>
              <ChevronRight size={16} />
            </button>
            <button type="button" className="sheet-row" onClick={() => setTab('discussion')}>
              <MessageCircle size={16} />
              <strong className="grow">
                {unresolved.length
                  ? unresolved.length +
                    ' unresolved ' +
                    (unresolved.length === 1 ? 'discussion' : 'discussions')
                  : activity.error || activity.isPending
                    ? 'Discussions'
                    : 'No unresolved discussions'}
              </strong>
              <ChevronRight size={16} />
            </button>
            {unresolved.slice(0, 3).map((t) => (
              <button type="button" className="outstanding" key={t.id} onClick={() => chooseThread(t)}>
                <span className="ellipsis">
                  {t.comments[0]?.author} · {t.comments[0]?.body}
                </span>
                <span className="mono ellipsis">
                  {t.path.split('/').pop()}
                  {t.line ? '#L' + t.line : ''}
                </span>
              </button>
            ))}
            <div className="sheet-row">
              {dirty ? <AlertTriangle size={17} className="warn" /> : <GitMerge size={17} />}
              <div className="grow">
                <strong>{visibility}</strong>
                <div className="sub">
                  Updated {when(pr.updated)} · {short(pr.head)}
                </div>
              </div>
              {drafts && pr.canEdit && (
                <button
                  type="button"
                  className="btn sm primary"
                  onClick={() => void toggleDraft()}
                  disabled={pending}
                >
                  Ready for review
                </button>
              )}
              {canMerge && (
                <button
                  type="button"
                  className="btn merge-primary"
                  onClick={() => setMerge(true)}
                  disabled={pending || !!newer || dirty}
                >
                  <GitMerge size={14} />
                  Merge…
                </button>
              )}
            </div>
          </article>
          <article className="sheet">
            <div className="sheet-head">
              <GitCommitHorizontal size={17} />
              <h3>Commits</h3>
              <span className="count">{pr.commits}</span>
              <span className="grow" />
              <button type="button" className="link" onClick={() => setCommit()}>
                Full diff
                <ArrowRight size={13} />
              </button>
            </div>
            {commits.error && <Failure error={commits.error} retry={() => commits.refetch()} />}
            {commits.isPending && <Loading />}
            {commits.data
              ?.slice()
              .reverse()
              .slice(0, all ? undefined : 6)
              .map((c) => (
                <div key={c.sha} className="commit-line">
                  <Avatar name={c.author} size={21} />
                  <button
                    type="button"
                    className="grow commit-title"
                    onClick={() => setCommit(c.sha)}
                    title={c.message}
                  >
                    <span className="ellipsis">{c.message.split('\n')[0]}</span>
                    <small>
                      {c.author} · {when(c.date)}
                    </small>
                  </button>
                  <button type="button" className="bare mono" onClick={() => setCommit(c.sha)}>
                    {short(c.sha)}
                  </button>
                  <IconBtn label="Copy commit SHA" icon={Copy} size={13} onClick={() => copy(c.sha)} />
                  <IconBtn
                    label="Open commit on GitHub"
                    icon={ExternalLink}
                    size={13}
                    onClick={() => browse(c.url)}
                  />
                </div>
              ))}
            {(commits.data?.length || 0) > 6 && (
              <button type="button" className="sheet-row" onClick={() => expand(!all)}>
                {all ? 'Show fewer commits' : 'Show all ' + commits.data?.length + ' commits'}
                {all ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
              </button>
            )}
            {commits.data && pr.commits > commits.data.length && (
              <div className="notice">GitHub returned only the first {commits.data.length} commits.</div>
            )}
          </article>
          {pr.canEdit && pr.state !== 'merged' && (
            <div className="row">
              {open && !pr.draft && (
                <button
                  type="button"
                  disabled={pending}
                  className="btn sm"
                  onClick={() => void toggleDraft()}
                >
                  <GitPullRequestDraft size={13} />
                  Convert to draft
                </button>
              )}
              <span className="grow" />
              <button
                type="button"
                disabled={pending}
                className={'btn sm ' + (open ? 'danger' : '')}
                onClick={() => void changeState()}
              >
                {open ? <GitPullRequestClosed size={13} /> : <GitPullRequest size={13} />}
                {open ? 'Close PR' : 'Reopen PR'}
              </button>
            </div>
          )}
        </div>
        <aside className="meta-panel">
          <section>
            <h4>Changes</h4>
            <div className="row branches">
              <button
                type="button"
                className="branch-pill"
                onClick={() => copy(pr.headName)}
                title={'Copy ' + pr.headName}
              >
                <code className="ellipsis">{pr.headName}</code>
              </button>
              <ArrowRight size={13} />
              <button
                type="button"
                className="branch-pill"
                title={'Copy ' + pr.baseName}
                onClick={() => copy(pr.baseName)}
              >
                <code className="ellipsis">{pr.baseName}</code>
              </button>
            </div>
            {pr.headRepo && pr.headRepo !== pr.repo && <p className="sub">From {pr.headRepo}</p>}
            <button type="button" className="spaced" onClick={() => setCommit()}>
              <span className="row sub">
                <FileDiff size={14} />
                {pr.changedFiles} files
              </span>
              <Delta item={pr} />
            </button>
          </section>
          <section>
            <div className="spaced">
              <h4>Reviewers</h4>
              {open && pr.canEdit && (
                <IconBtn
                  label="Request reviews"
                  icon={UserPlus}
                  size={15}
                  onClick={() => setRequest(true)}
                />
              )}
            </div>
            {pr.requested.map((name) => (
              <div className="row reviewer" key={name}>
                <Avatar name={name} />
                <span className="grow ellipsis">{name}</span>
                <Clock3 size={14} className="warn" />
                {pr.canEdit && open && (
                  <IconBtn
                    label={'Remove request for ' + name}
                    icon={X}
                    size={13}
                    disabled={pending}
                    onClick={() => void changeReview(name, true)}
                  />
                )}
              </div>
            ))}
            {reviewers.map(([name, state]) => (
              <div className="row reviewer" key={name} title={state}>
                <Avatar name={name} />
                <span className="grow ellipsis">{name}</span>
                {state === 'approved' ? (
                  <Check className="success" size={15} />
                ) : state === 'changes requested' ? (
                  <AlertTriangle className="danger" size={14} />
                ) : (
                  <MessageCircle size={13} className="muted" />
                )}
                {pr.canEdit && open && name !== pr.author && (
                  <IconBtn
                    label={'Re-request review from ' + name}
                    icon={RotateCcw}
                    disabled={pending}
                    size={13}
                    onClick={() => void changeReview(name)}
                  />
                )}
              </div>
            ))}
            {!pr.requested.length && !reviewers.length && <div className="sub">No reviewers yet</div>}
            {open && pr.canEdit && (
              <button type="button" className="link" onClick={() => setRequest(true)}>
                Request review…
              </button>
            )}
          </section>
          <section>
            <h4>Assignees</h4>
            {!pr.assignees.length ? (
              <p className="sub">Unassigned</p>
            ) : (
              pr.assignees.map((n) => (
                <span key={n} className="row">
                  <Avatar name={n} />
                  {n}
                </span>
              ))
            )}
          </section>
          <section>
            <h4>Labels</h4>
            {pr.labels.length ? (
              <div className="row wrap">
                {pr.labels.map((l) => (
                  <span className="tag" key={l}>
                    {l}
                  </span>
                ))}
              </div>
            ) : (
              <p className="sub">No labels</p>
            )}
          </section>
          {pr.milestone && (
            <section>
              <h4>Milestone</h4>
              {pr.milestone}
            </section>
          )}
          {!!pr.links.length && (
            <section>
              <h4>Linked issues</h4>
              {pr.links.map((issue) => (
                <Link url={issue.url} key={issue.url} icon>
                  #{issue.number} {issue.title}
                </Link>
              ))}
            </section>
          )}
        </aside>
      </div>
      {edit && <EditPull close={() => setEdit(false)} />}
      {request && <RequestReview close={() => setRequest(false)} />}
      {merge && <Merge close={() => setMerge(false)} />}
    </section>
  )
}
