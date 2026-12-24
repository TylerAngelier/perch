import { publicHost } from '../../shared/host'
import { useEffect, useRef } from 'react'
import {
  AlertCircle,
  Check,
  Inbox as InboxIcon,
  Plus,
  Settings as SettingsIcon,
  X,
  GitPullRequest,
  Search,
} from 'lucide-react'
import { clsx } from 'clsx'
import { command, useApp } from '../core'
import type { ToastNotice } from '../core'
import { Brand } from '../brand'
import { Avatar, IconBtn, Spinner } from '../components'
import { key } from '../../shared/domain'

export function Notices({ notices, hide }: { notices: Array<ToastNotice>; hide: (id: number) => void }) {
  const shown = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (notices.length && shown.current && !shown.current.matches(':popover-open')) {
      shown.current.showPopover()
    }
    if (!notices.length && shown.current?.matches(':popover-open')) {
      shown.current.hidePopover()
    }
  }, [notices])
  return (
    <div popover="manual" ref={shown} className="toasts" aria-live="polite">
      {notices.map((n) => (
        <div key={n.id} className={clsx('toast', n.bad && 'error')} role={n.bad ? 'alert' : 'status'}>
          {n.bad ? <AlertCircle size={16} /> : <Check size={16} />}
          <span>{n.text}</span>
          {n.action && (
            <button type="button" className="bare" onClick={n.action.click}>
              {n.action.label}
            </button>
          )}
          <IconBtn label="Dismiss" icon={X} onClick={() => hide(n.id)} size={14} />
        </div>
      ))}
    </div>
  )
}
export function Top() {
  const { prefs, open, inbox, close, profile, active, recent } = useApp()
  const selected = prefs.current && key(prefs.current)
  const list = useRef<HTMLDivElement>(null)
  useEffect(() => {
    list.current?.querySelector('.selected')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected])
  return (
    <div className="titlebar">
      <button
        type="button"
        className={clsx('home', !selected && 'selected')}
        onClick={inbox}
        title="Inbox  ⌘1"
      >
        <Brand size={21} />
        Perch
        <span className="sep" />
        <InboxIcon size={15} />
        Inbox
      </button>
      <div
        className="tabs"
        ref={list}
        onWheel={(e) => {
          if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
            e.currentTarget.scrollLeft += e.deltaY
          }
        }}
      >
        {prefs.tabs.map((r) => {
          const id = key(r)
          const row = recent.find((v) => key(v) === id)
          const live = active.find((x) => key(x.ref) === id)
          return (
            <div
              className={clsx('tab', id === selected && 'selected')}
              key={id}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  close(r)
                }
              }}
            >
              <button
                type="button"
                className="tab-go"
                title={r.repo + ' #' + r.number + (row ? '\n' + row.title : '')}
                onClick={() => open(r)}
              >
                {live ? (
                  live.state === 'waiting' ? (
                    <AlertCircle size={14} className="warn" />
                  ) : (
                    <Spinner size={13} />
                  )
                ) : (
                  <GitPullRequest size={14} />
                )}
                <span className="ellipsis">{r.repo.split('/')[1]}</span>
                <span className="muted">#{r.number}</span>
              </button>
              <IconBtn label={'Close ' + id} size={13} icon={X} onClick={() => close(r)} />
            </div>
          )
        })}
      </div>
      <IconBtn label="Open pull request  ⌘O" icon={Plus} onClick={() => command('open')} />
      <div className="grow drag" />
      <button
        type="button"
        className="command-btn"
        title="Commands and search"
        onClick={() => command('commands')}
      >
        <Search size={14} /> Jump to… <kbd>⌘ K</kbd>
      </button>
      <IconBtn label="Settings  ⌘," icon={SettingsIcon} onClick={() => command('settings')} />
      {profile.host !== publicHost && (
        <button
          type="button"
          className="btn ghost instance"
          title={profile.host}
          onClick={() => command('github')}
        >
          <span className="ellipsis">{profile.host}</span>
        </button>
      )}
      <button
        type="button"
        className="bare"
        title={'@' + profile.login + ' · ' + profile.host}
        onClick={() => command('github')}
      >
        <Avatar name={profile.login} size={23} />
      </button>
    </div>
  )
}
