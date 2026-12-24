import { Keyboard } from 'lucide-react'
import { command, useApp } from '../core'
import { Dialog } from '../components'
import { Sidebar } from './sidebar'
import { Controls } from './controls'
import { Results } from './results'
import { useInboxView } from './useInboxView'
import './inbox.css'
import { useWorkload } from './useWorkload'
import { Triage } from './triage'
import { actionable } from '../../shared/contracts/triage'

export function Inbox({ visible }: { visible: boolean }) {
  const { profile, prefs } = useApp()
  const model = useInboxView(visible)
  const triage = model.view === 'inbox'
  const work = useWorkload(visible, triage)
  const { local, query, making, setMaking, name, setName, create, title, text } = model
  return (
    <div className="inbox-wrap">
      <div className="inbox-body">
        <Sidebar model={model} activeCount={actionable(work.queue.items, prefs.triage.hidden)} />
        <section className="inbox-content">
          {triage ? (
            <Triage model={model} visible={visible} {...work} />
          ) : (
            <>
              <Controls model={model} />
              <Results model={model} />
            </>
          )}
        </section>
      </div>
      <footer className="statusbar">
        <span className="row">
          <i className="online" hidden={triage && !!work.queue.error} />@{profile.login}
        </span>
        <span className="sep" />
        {triage
          ? work.queue.error
            ? work.queue.synced
              ? 'Sync paused · Saved inbox'
              : 'Sync paused'
            : work.queue.syncing
              ? 'Syncing GitHub…'
              : work.queue.synced
                ? 'Updated ' +
                  new Date(work.queue.synced).toLocaleTimeString(undefined, {
                    hour: 'numeric',
                    minute: '2-digit',
                  })
                : 'GitHub'
          : local
            ? 'Stored on this Mac'
            : query.isFetching
              ? 'Syncing GitHub…'
              : query.dataUpdatedAt
                ? 'Updated ' +
                  new Date(query.dataUpdatedAt).toLocaleTimeString(undefined, {
                    hour: 'numeric',
                    minute: '2-digit',
                  })
                : 'GitHub'}
        <span className="grow" />
        {triage && (
          <>
            <span>
              <kbd>P</kbd> Pin
            </span>
            <span>
              <kbd>S</kbd> Snooze
            </span>
            <span>
              <kbd>R</kbd> Action
            </span>
          </>
        )}
        <span>
          <kbd>J</kbd> <kbd>K</kbd> Navigate
        </span>
        <span>
          <kbd>↵</kbd> Open
        </span>
        <button type="button" className="bare" onClick={() => command('shortcuts')}>
          <Keyboard size={14} /> Shortcuts
        </button>
      </footer>
      {making && (
        <Dialog
          title="Save search"
          width={415}
          close={() => setMaking(false)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setMaking(false)}>
                Cancel
              </button>
              <button type="button" className="btn primary" disabled={!name.trim()} onClick={create}>
                Save search
              </button>
            </>
          }
        >
          <label className="field">
            Name
            <input
              data-focus
              maxLength={80}
              value={name}
              onFocus={(e) => e.target.select()}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && name.trim()) {
                  create()
                }
              }}
            />
            <small>
              {title} · {text}
            </small>
          </label>
        </Dialog>
      )}
    </div>
  )
}
