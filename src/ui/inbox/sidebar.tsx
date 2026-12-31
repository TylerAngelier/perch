import { inChatGPT } from '../surface'
import { Bookmark, FolderGit2, GitPullRequest, Settings2, X } from 'lucide-react'
import { clsx } from 'clsx'
import { key } from '../../shared/domain'
import { command, useApp } from '../core'
import { IconBtn, Spinner } from '../components'
import type { InboxView } from './useInboxView'
import { views, requestViews } from './views'

export function Sidebar({ model, activeCount }: { model: InboxView; activeCount: number }) {
  const { prefs, recent, open, active } = useApp()
  const { view, saved, chats, drafts, choose, remove } = model
  return (
    <aside className="inbox-rail">
      <div className="inbox-nav">
        <h4>Pull requests</h4>
        {views.map(([v, name, Icon]) => (
          <button
            type="button"
            className={clsx(
              'nav-item',
              v === 'conversations' && 'chat-nav',
              (v === view || (v === 'requested' && requestViews.has(view))) && 'selected',
            )}
            key={v}
            onClick={() => choose(v)}
          >
            <Icon size={16} />
            <span className="grow">{name}</span>
            {v === 'inbox' && activeCount > 0 && <span className="count">{activeCount}</span>}
            {v === 'drafts' && drafts.length > 0 && <span className="count">{drafts.length}</span>}
            {v === 'conversations' && chats.length > 0 && <span className="count">{chats.length}</span>}
          </button>
        ))}
        {prefs.saved.length > 0 && (
          <>
            <h4>Saved searches</h4>
            {prefs.saved.map((s, i) => (
              <div key={i} className="saved-row">
                <button
                  type="button"
                  className={clsx('nav-item', i === saved && 'selected')}
                  title={s.query}
                  onClick={() => choose('saved', s.query, i)}
                >
                  <Bookmark size={15} />
                  <span className="grow ellipsis">{s.name}</span>
                </button>
                <IconBtn label={'Remove ' + s.name} icon={X} size={13} onClick={() => void remove(i)} />
              </div>
            ))}
          </>
        )}
        {recent.length > 0 && (
          <>
            <h4>Recent</h4>
            {recent.slice(0, 8).map((p) => (
              <button
                type="button"
                key={key(p)}
                className="nav-item recent"
                onClick={() => open(p)}
                title={p.repo + ' #' + p.number + '\n' + p.title}
              >
                {active.some((a) => key(a.ref) === key(p)) ? (
                  <Spinner size={14} />
                ) : (
                  <GitPullRequest size={15} />
                )}
                <span className="ellipsis">{p.repo.split('/')[1]}</span>
                <span className="muted">#{p.number}</span>
              </button>
            ))}
          </>
        )}
      </div>
      <div className="nav-bottom">
        {!inChatGPT && (
          <button type="button" className="nav-item" onClick={() => command('workspaces')}>
            <FolderGit2 size={16} />
            Worktrees
          </button>
        )}
        <button type="button" className="nav-item" onClick={() => command('settings')}>
          <Settings2 size={16} />
          Preferences
        </button>
      </div>
    </aside>
  )
}
