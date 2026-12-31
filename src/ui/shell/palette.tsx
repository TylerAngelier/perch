import { inChatGPT } from '../surface'
import { otherHost } from '../../shared/host'
import { useEffect, useRef, useState } from 'react'
import {
  Check,
  Inbox as InboxIcon,
  Keyboard,
  RefreshCw,
  Settings as SettingsIcon,
  ArrowRight,
  GitPullRequest,
  Search,
  ArrowUpRight,
  MessageSquareCode,
  FileDiff,
  MessageSquare,
  Layers,
  SquareCheck,
  PanelLeft,
  FolderGit2,
} from 'lucide-react'
import { command, useApp } from '../core'
import { Dialog } from '../components'
import { key, parseRef, pullPage } from '../../shared/domain'

export function Palette({ mode, close }: { mode: 'commands' | 'open'; close: () => void }) {
  const { open, prefs, recent, inbox, profile } = useApp()
  const [text, set] = useState(''),
    [index, pick] = useState(0)
  const direct = parseRef(text, profile.host)
  const other = otherHost(text, profile.host)
  const named =
    prefs.current && /^#?\d+$/.test(text.trim())
      ? parseRef(prefs.current.repo + '#' + text.trim().replace('#', ''))
      : null
  const list = useRef<HTMLDivElement>(null)
  const actions: Array<readonly [string, string, typeof Search, string]> = [
    ['inbox', 'Go to inbox', InboxIcon, '⌘ 1'],
    ['refresh', 'Refresh from GitHub', RefreshCw, '⌘ R'],
    ...(prefs.current
      ? ([
          ['files', 'Files changed', FileDiff, '2'],
          ['overview', 'Overview', Layers, '1'],
          ['discussion', 'Jump to discussion in Overview', MessageSquare, '3'],
          ['checks', 'Checks', SquareCheck, '4'],
          ['finish', 'Finish review', Check, '⌘ ⇧ ↵'],
          ['find', 'Search this diff', Search, '⌘ F'],
          ['quickOpen', 'Open a repository file', FolderGit2, '⌘ P'],
          ['symbols', 'Search repository symbols', Search, '⌘ T'],
          ['tree', 'Toggle file tree', PanelLeft, 'B'],
          ['split', 'Switch diff layout', FileDiff, 'S'],
          ['codex', inChatGPT ? 'Ask ChatGPT' : 'Toggle Codex', MessageSquareCode, 'C'],
          ['copyURL', 'Copy pull request URL', ArrowRight, ''],
          ['browser', 'Open PR on GitHub', ArrowUpRight, ''],
        ] as const)
      : []),
    ['workspaces', 'Manage worktrees', FolderGit2, ''],
    ['settings', 'Settings', SettingsIcon, '⌘ ,'],
    ['shortcuts', 'Keyboard shortcuts', Keyboard, '?'],
  ]
  const matches = (title: string) => title.toLowerCase().includes(text.trim().toLowerCase())
  const target = direct || named
  const rows = other
    ? [
        {
          name: 'Switch GitHub host to open links from ' + other,
          run: () => {
            close()
            setTimeout(() => command('github'))
          },
          icon: SettingsIcon,
          info: 'Settings',
        },
      ]
    : target
      ? [
          {
            name: 'Open ' + target.repo + ' #' + target.number,
            run: () => open(target, pullPage(text) ?? 'overview'),
            icon: GitPullRequest,
            info: '↵',
          },
        ]
      : [
          ...recent
            .filter((r) => matches(r.title + ' ' + key(r)))
            .slice(0, text || mode === 'open' ? 16 : 5)
            .map((r) => ({
              name: r.title,
              info: r.repo + ' #' + r.number,
              run: () => open(r),
              icon: GitPullRequest,
            })),
          ...(text.trim()
            ? [
                {
                  name: 'Search GitHub for “' + text.trim() + '”',
                  icon: Search,
                  info: 'Pull requests',
                  run: () => {
                    inbox()
                    setTimeout(() => command('searchQuery', text.trim()))
                  },
                },
              ]
            : []),
          ...(mode === 'commands'
            ? actions.flatMap(([name, title, icon, info]) =>
                matches(title) && (!inChatGPT || name !== 'workspaces')
                  ? [
                      {
                        name: title,
                        run: () => {
                          close()
                          setTimeout(() => command(name))
                        },
                        icon,
                        info,
                      },
                    ]
                  : [],
              )
            : []),
        ]
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [index])
  return (
    <Dialog
      className="palette"
      title={mode === 'open' ? 'Open pull request' : 'Jump to'}
      close={close}
      width={620}
    >
      <div className="searchbox">
        <Search size={17} />
        <input
          data-focus
          placeholder={
            mode === 'open'
              ? 'Paste a GitHub URL or type owner/repo#123'
              : 'Search recent PRs and commands, or paste a PR URL'
          }
          value={text}
          onChange={(e) => {
            set(e.target.value)
            pick(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault()
              pick((index + rows.length + (e.key === 'ArrowDown' ? 1 : -1)) % Math.max(1, rows.length))
            }
            if (e.key === 'Enter') {
              e.preventDefault()
              e.stopPropagation()
              rows[index]?.run()
            }
          }}
        />
      </div>
      <div ref={list} className="palette-list" role="listbox">
        {rows.map(({ name, info, run, icon: Icon }, i) => (
          <button
            type="button"
            key={i}
            role="option"
            aria-selected={index === i}
            onMouseMove={() => pick(i)}
            onClick={run}
          >
            <Icon size={16} />
            <span className="ellipsis grow">{name}</span>
            <span className="sub">{info}</span>
          </button>
        ))}
        {!rows.length && <p className="sub">Use a PR link or search for a title.</p>}
      </div>
    </Dialog>
  )
}
