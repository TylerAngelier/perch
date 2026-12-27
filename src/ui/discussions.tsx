import { agentName } from './surface'
import { useEffect, useMemo, useRef, useState } from 'react'
import { clsx } from 'clsx'
import {
  AlertCircle,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  Copy,
  Ellipsis,
  ExternalLink,
  MessageSquare,
  MessagesSquare,
  PanelRight,
  Pencil,
  Quote,
  Reply,
  RotateCcw,
  Search,
  Send,
  Trash2,
} from 'lucide-react'
import type { Conversation, Post } from '../shared/domain'

import { fullDate, rangeName, short, useApp, useComposer, usePublisher, when } from './core'
import { anchorOf, useReview } from './reviewContext'
import { Avatar, Empty, Failure, IconBtn, Loading, Menu, MenuItem, Spinner } from './components'
import { Editor, Markdown } from './markdown'
import './discussions.css'

function reviewLabel(state?: string) {
  return state === 'APPROVED'
    ? 'Approved'
    : state === 'CHANGES_REQUESTED'
      ? 'Requested changes'
      : state === 'DISMISSED'
        ? 'Dismissed'
        : state === 'PENDING'
          ? 'Pending on GitHub'
          : 'Reviewed'
}
function Comment({ post, quote }: { post: Post; quote?: (text: string) => void }) {
  const { refId, pr, ask } = useReview()
  const { profile, confirm, browse, copy } = useApp()
  const { write, pending } = usePublisher(refId)
  const [edit, setEdit] = useState(false)
  const [body, setBody] = useComposer(refId, 'edit:' + post.id, post.body)
  const own = profile.login.toLowerCase() === post.author.toLowerCase()
  function change(text: string | null) {
    if (text !== null && !text.trim()) {
      return
    }
    setEdit(false)
    void write({ type: 'changePost', kind: post.kind, id: post.dbid, body: text }, () => setBody(''))
  }
  async function remove() {
    if (
      await confirm({
        title: 'Delete your GitHub comment?',
        body: <Markdown text={post.body} />,
        confirm: 'Delete comment',
        danger: true,
      })
    ) {
      change(null)
    }
  }
  return (
    <article className="post" id={'post-' + post.id}>
      <div className="row post-meta">
        <Avatar name={post.author} size={21} />
        <strong>{post.author}</strong>
        {post.author === pr.author && <span className="badge">Author</span>}
        {post.kind === 'review' && (
          <span
            className={clsx(
              'badge',
              post.state === 'APPROVED' && 'pass',
              post.state === 'CHANGES_REQUESTED' && 'fail',
            )}
          >
            {reviewLabel(post.state)}
          </span>
        )}
        <button
          type="button"
          title={fullDate(post.date)}
          className="post-time ellipsis"
          onClick={() => browse(post.url)}
        >
          {when(post.date)}
        </button>
        <span className="grow" />
        <Menu label={'Actions for ' + post.author + '’s comment'} trigger={<Ellipsis size={15} />}>
          <MenuItem icon={Copy} onClick={() => copy(post.url, 'Comment link copied')}>
            Copy link
          </MenuItem>
          <MenuItem icon={ExternalLink} onClick={() => browse(post.url)}>
            View on GitHub
          </MenuItem>
          {quote && post.body && (
            <MenuItem icon={Quote} onClick={() => quote(post.body)}>
              Quote reply
            </MenuItem>
          )}
          <MenuItem
            icon={PanelRight}
            onClick={() =>
              ask({
                label: '@' + post.author + '’s comment',
                text: post.url + '\n@' + post.author + ' wrote:\n' + post.body,
              })
            }
          >
            Ask {agentName}
          </MenuItem>
          {own && !pending && post.canEdit && (
            <>
              <hr />
              <MenuItem
                icon={Pencil}
                onClick={() => {
                  if (!body) {
                    setBody(post.body)
                  }
                  setEdit(true)
                }}
              >
                Edit comment
              </MenuItem>
            </>
          )}
          {own && !pending && post.canDelete && post.kind !== 'review' && (
            <MenuItem danger icon={Trash2} onClick={() => void remove()}>
              Delete comment
            </MenuItem>
          )}
        </Menu>
      </div>
      {edit ? (
        <Editor
          focus
          rows={3}
          value={body}
          onChange={setBody}
          onSubmit={() => change(body)}
          onClose={() => setEdit(false)}
          placeholder="Edit comment…"
          actions={
            <>
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  setEdit(false)
                  setBody(post.body)
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={pending || !body.trim()}
                onClick={() => change(body)}
              >
                Update comment
              </button>
            </>
          }
        />
      ) : post.body ? (
        <Markdown text={post.body} />
      ) : null}
    </article>
  )
}
const quoteBody = (text: string) =>
  text
    .split('\n')
    .map((s) => '> ' + s)
    .join('\n') + '\n\n'
export function Thread({
  data: t,
  inline = false,
  focus = false,
}: {
  data: Conversation
  inline?: boolean
  focus?: boolean
}) {
  const { refId, go, ask } = useReview()
  const { profile } = useApp()
  const { write, pending } = usePublisher(refId)
  const [expanded, set] = useState(focus || (!t.resolved && !inline))
  const [reply, setReply] = useState(false)
  const [value, setValue] = useComposer(refId, 'reply:' + t.id)
  const anchor = anchorOf(t)
  const first = t.comments[0]
  const [focused, setFocused] = useState(focus)
  if (focused !== focus) {
    setFocused(focus)
    if (focus) {
      set(true)
    }
  }
  const send = () => {
    if (value.trim()) {
      void write({ type: 'reply', threadId: t.id, body: value }, () => {
        setValue('')
        setReply(false)
      })
    }
  }
  const flip = () =>
    void write({ type: 'resolve', threadId: t.id, resolved: !t.resolved }, () => {
      if (!t.resolved) {
        set(false)
      }
    })
  const askThread = () =>
    ask({
      label: t.path.split('/').pop() + ' · Discussion',
      text:
        'Review thread ' +
        t.id +
        ' on ' +
        t.path +
        (anchor ? ' ' + rangeName(anchor) : ' (earlier revision)') +
        '\n' +
        t.comments.map((p) => '@' + p.author + ': ' + p.body).join('\n\n'),
    })
  if (!first) {
    return null
  }
  return (
    <div
      className={clsx(
        'thread',
        t.resolved && 'resolved',
        focus && 'focused',
        expanded && 'expanded',
        inline && 'inline',
      )}
      data-thread={t.id}
    >
      <div className="thread-title">
        <button
          type="button"
          className="thread-open"
          onClick={() => set((v) => !v)}
          aria-expanded={expanded}
          title={expanded ? 'Collapse discussion' : 'Expand discussion'}
        >
          {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          {t.resolved ? <CircleCheck size={15} className="success" /> : <MessageSquare size={14} />}
          {inline && !expanded ? (
            <>
              <strong>{first.author}</strong>
              <span className="ellipsis thread-blurb">{first.body.slice(0, 240)}</span>
            </>
          ) : (
            <span className="ellipsis mono">
              {inline ? 'Discussion' : t.path}
              {!inline && anchor ? ' · ' + rangeName(anchor) : ''}
            </span>
          )}
        </button>
        {t.outdated && <span className="badge warn">Outdated</span>}
        {t.resolved && (
          <span className="badge pass" title={'Resolved' + (t.resolver ? ' by ' + t.resolver : '')}>
            Resolved
          </span>
        )}
        <span className="count" title="Comments">
          {t.comments.length}
        </span>
        {!inline && anchor && (
          <button type="button" className="link" onClick={() => go({ ...anchor, thread: t.id })}>
            Show diff
            <ArrowUpRight size={13} />
          </button>
        )}
        <IconBtn
          label={'Ask ' + agentName + ' about this discussion'}
          icon={PanelRight}
          size={14}
          onClick={askThread}
        />
      </div>
      {expanded && (
        <>
          {!inline && first.diffHunk && (
            <details className="diff-context" open={t.outdated || undefined}>
              <summary>Original context {first.commit && '· ' + short(first.commit)}</summary>
              <pre>
                {first.diffHunk
                  .split('\n')
                  .slice(-14)
                  .map((l, i) => (
                    <span key={i} className={l.startsWith('+') ? 'add' : l.startsWith('-') ? 'del' : ''}>
                      {l + '\n'}
                    </span>
                  ))}
              </pre>
            </details>
          )}
          {t.comments.map((p) => (
            <Comment
              post={p}
              key={p.id}
              quote={(s) => {
                setValue(value + quoteBody(s))
                setReply(true)
              }}
            />
          ))}
          {reply ? (
            <div className="reply-form">
              <Editor
                focus
                rows={3}
                value={value}
                onChange={setValue}
                onSubmit={send}
                onClose={() => setReply(false)}
                placeholder="Reply to this discussion…"
                actions={
                  <>
                    <span className="sub grow">@{profile.login}</span>
                    <button type="button" className="btn ghost" onClick={() => setReply(false)}>
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={pending || !value.trim()}
                      onClick={send}
                    >
                      {pending && <Spinner />}Reply
                    </button>
                  </>
                }
              />
            </div>
          ) : (
            <div className="thread-actions">
              <button type="button" className="reply-button" onClick={() => setReply(true)}>
                <Reply size={14} />
                <span className="ellipsis">{value || 'Reply…'}</span>
              </button>
              {((t.resolved && t.canReopen) || (!t.resolved && t.canResolve)) && (
                <button type="button" className="btn sm" onClick={flip} disabled={pending}>
                  {t.resolved ? <RotateCcw size={13} /> : <Check size={13} />}
                  {t.resolved ? 'Reopen' : 'Resolve'}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}
export function Discussion() {
  const { activity, refId, pr, discussId } = useReview()
  const { profile } = useApp()
  const [filter, choose] = useState('All')
  const [term, search] = useState('')
  const [value, setValue] = useComposer(refId, 'general')
  const { write, pending } = usePublisher(refId)
  const composer = useRef<HTMLDivElement>(null)
  const send = () => {
    if (value.trim()) {
      void write({ type: 'post', body: value, head: pr.head }, () => setValue(''))
    }
  }
  const { data } = activity
  const entries = useMemo(() => {
    if (!data) {
      return []
    }
    const posts = data.posts
      .filter((p) => p.body || p.state !== 'COMMENTED')
      .map((p) => ({ date: p.date, post: p, thread: null }))
    const threads = data.threads.map((t) => ({ date: t.comments[0]?.date || '', thread: t, post: null }))
    return [...posts, ...threads].sort((a, b) => a.date.localeCompare(b.date))
  }, [data])
  const ready = !!data
  useEffect(() => {
    if (discussId && ready) {
      document
        .querySelector<HTMLElement>('[data-thread="' + CSS.escape(discussId) + '"]:not(.inline)')
        ?.scrollIntoView({ block: 'center' })
    }
  }, [discussId, ready])
  if (!data) {
    return activity.isPending ? (
      <Loading label="Loading discussions…" />
    ) : (
      <Failure error={activity.error} retry={() => activity.refetch()} />
    )
  }
  const rows = entries.filter(({ post, thread: t }) => {
    if (filter === 'Unresolved' && (!t || t.resolved)) {
      return false
    }
    if (filter === 'Resolved' && !t?.resolved) {
      return false
    }
    if (filter === 'Outdated' && !t?.outdated) {
      return false
    }
    if (filter === 'Comments' && !post) {
      return false
    }
    const text = post
      ? post.body + ' ' + post.author
      : t.path + ' ' + t.comments.map((p) => p.body + ' ' + p.author).join(' ')
    return !term || text.toLowerCase().includes(term.toLowerCase())
  })
  return (
    <section className="page-scroll">
      <div className="timeline">
        <div className="spaced wrap timeline-filters">
          <div className="segment">
            {['All', 'Unresolved', 'Resolved', 'Outdated', 'Comments'].map((v) => (
              <button
                type="button"
                key={v}
                className={clsx(filter === v && 'selected')}
                onClick={() => choose(v)}
              >
                {v}
              </button>
            ))}
          </div>
          <div className="searchbox grow">
            <Search size={14} />
            <input placeholder="Find comments" value={term} onChange={(e) => search(e.target.value)} />
          </div>
        </div>
        {data.warnings.map((w) => (
          <div key={w} className="notice">
            <AlertCircle size={14} />
            {w}
          </div>
        ))}
        {activity.error && <Failure compact error={activity.error} retry={() => activity.refetch()} />}
        {rows.length ? (
          rows.map(({ post, thread: t }) =>
            post ? (
              <div className="post-card" key={post.id}>
                <Comment
                  post={post}
                  quote={(s) => {
                    setValue(value + quoteBody(s))
                    composer.current?.querySelector('textarea')?.focus()
                  }}
                />
              </div>
            ) : (
              <Thread data={t} key={t.id} focus={t.id === discussId} />
            ),
          )
        ) : (
          <Empty
            title={!entries.length ? 'No comments yet' : 'No matching conversations'}
            icon={MessagesSquare}
          />
        )}
        <div className="stack composer" ref={composer}>
          <div className="row">
            <Avatar name={profile.login} />
            <strong>Comment as @{profile.login}</strong>
          </div>
          <Editor
            value={value}
            onChange={setValue}
            placeholder="Leave a comment on the pull request…"
            onSubmit={send}
            actions={
              <>
                <span className="sub grow">Posts to GitHub</span>
                <button
                  type="button"
                  className="btn primary"
                  disabled={pending || !value.trim()}
                  onClick={send}
                >
                  {pending ? <Spinner /> : <Send size={13} />}Post comment
                </button>
              </>
            }
          />
        </div>
      </div>
    </section>
  )
}
