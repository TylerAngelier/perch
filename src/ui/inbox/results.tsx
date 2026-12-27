import { extension, inChatGPT } from '../surface'
import {
  Bot,
  ChevronRight,
  FilePenLine,
  FolderGit2,
  GitPullRequest,
  MessagesSquare,
  Inbox as Tray,
  Search,
  Settings2,
} from 'lucide-react'
import { clsx } from 'clsx'
import { key } from '../../shared/domain'
import { command, useApp, when } from '../core'
import { Empty, Failure, Loading, Spinner } from '../components'
import type { InboxView } from './useInboxView'
import { Row } from './row'
import { requestViews } from './views'

export function Results({ model }: { model: InboxView }) {
  const { active, open } = useApp()
  const {
    list,
    term,
    text,
    query,
    other,
    target,
    local,
    filtered,
    conversations,
    index,
    setIndex,
    destination,
    rows,
    view,
    setText,
    choose,
    locals,
  } = model
  return (
    <div className="inbox-list" ref={list} aria-busy={term !== text.trim() || query.isFetching}>
      {other ? (
        <button type="button" className="direct-open row" onClick={() => command('github')}>
          <Settings2 size={16} /> Switch GitHub host to open links from {other} <span className="grow" />
          <kbd>↵</kbd>
        </button>
      ) : target ? (
        <button type="button" className="direct-open row" onClick={() => open(target)}>
          <GitPullRequest size={17} />
          <strong>
            Open {target.repo} #{target.number}
          </strong>
          <span className="grow" />
          <kbd>↵</kbd>
        </button>
      ) : local ? (
        !filtered.length ? (
          <Empty
            icon={conversations ? Bot : FilePenLine}
            title={
              conversations
                ? text
                  ? 'No matching threads'
                  : inChatGPT
                    ? 'No review chats yet'
                    : 'No Codex reviews yet'
                : text
                  ? 'No drafts found'
                  : 'No local drafts yet'
            }
            detail={
              conversations
                ? inChatGPT
                  ? 'Open a pull request and choose Ask ChatGPT. Linked reviews will appear here.'
                  : 'Start a Codex review on a pull request to continue it from here.'
                : 'Inline drafts, pending reviews and private notes will appear here.'
            }
          />
        ) : (
          filtered.map((p, i) =>
            extension && conversations ? (
              <div
                key={key(p)}
                className={clsx('local-row chat-row', index === i && 'selected')}
                data-id={key(p)}
                onMouseMove={() => setIndex(i)}
              >
                <button type="button" className="row grow" onClick={() => open(p, destination)}>
                  <MessagesSquare size={17} />
                  <span className="grow">
                    <span className="pr-title ellipsis">{p.title}</span>
                    <span className="pr-meta ellipsis">
                      {p.repo} #{p.number} · {p.threads} {p.threads === 1 ? 'chat' : 'chats'} ·{' '}
                      {when(p.lastMessage || p.updated)}
                    </span>
                  </span>
                </button>
                <extension.Resume pull={p} history />
              </div>
            ) : (
              <button
                type="button"
                data-id={key(p)}
                key={key(p)}
                className={clsx('local-row', index === i && 'selected')}
                onClick={() => open(p, destination)}
                onMouseMove={() => setIndex(i)}
              >
                {conversations ? <Bot size={17} /> : <FilePenLine size={17} />}
                <div className="grow">
                  <div className="pr-title ellipsis">{p.title}</div>
                  <div className="pr-meta ellipsis">
                    {p.repo} #{p.number}
                    {conversations && p.activeThread ? ' · ' + p.activeThread : ''}
                  </div>
                </div>
                {conversations && active.some((a) => key(a.ref) === key(p)) && <Spinner size={14} />}
                {conversations && p.hasWorkspace && (
                  <span className="row sub">
                    <FolderGit2 size={14} /> Worktree
                  </span>
                )}
                {conversations ? (
                  <span className="badge accent">
                    {p.threads} {p.threads === 1 ? 'thread' : 'threads'}
                  </span>
                ) : (
                  <span className="badge accent">{p.count} local</span>
                )}
                <span className="sub">
                  {when(conversations ? p.lastMessage || p.updated : p.updated)}
                </span>
                <ChevronRight size={16} />
              </button>
            ),
          )
        )
      ) : (
        <>
          {query.error && <Failure error={query.error} retry={() => query.refetch()} />}
          {query.isPending ? (
            <Loading label="Fetching pull requests…" />
          ) : !query.error && !rows.length ? (
            <Empty
              icon={requestViews.has(view) || view === 'byme' ? Tray : Search}
              title={
                text
                  ? 'No matching pull requests'
                  : requestViews.has(view)
                    ? 'No reviews waiting'
                    : 'No pull requests here'
              }
              detail={
                text
                  ? 'Try a different search or change the filters.'
                  : 'Choose a different view or paste a GitHub pull request URL.'
              }
            >
              <div className="row">
                {text && (
                  <button type="button" className="btn sm" onClick={() => setText('')}>
                    Clear search
                  </button>
                )}
                {view !== 'mine' && (
                  <button type="button" className="btn sm" onClick={() => choose('mine')}>
                    My pull requests
                  </button>
                )}
                <button type="button" className="btn sm" onClick={() => command('open')}>
                  Open by URL
                </button>
              </div>
            </Empty>
          ) : (
            rows.map((p, i) => (
              <Row
                item={p}
                local={locals.get(key(p))}
                key={key(p)}
                selected={index === i}
                choose={() => {
                  if (i !== index) {
                    setIndex(i)
                  }
                }}
              />
            ))
          )}
          {query.hasNextPage && (
            <div className="more-results">
              <button
                type="button"
                className="btn"
                onClick={() => void query.fetchNextPage()}
                disabled={query.isFetching}
              >
                {query.isFetchingNextPage && <Spinner />}
                {view === 'byme' ? 'Search more PRs' : 'Load more'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  )
}
