import { inChatGPT } from '../surface'
import { useEffect } from 'react'
import { command, editable } from '../core'
import { Dialog } from '../components'

export function useShortcuts(inReview: boolean) {
  useEffect(() => {
    function press(e: KeyboardEvent) {
      if (e.defaultPrevented || document.querySelector('dialog[open],.menu') || e.isComposing) {
        return
      }
      const mod = e.metaKey || e.ctrlKey
      const k = e.key.toLowerCase()
      if (mod) {
        const a: Record<string, string> = {
          k: 'commands',
          o: 'open',
          r: 'refresh',
          f: 'find',
          p: 'quickOpen',
          t: 'symbols',
          '[': 'codeBack',
          ']': 'codeForward',
          w: 'close',
          ',': 'settings',
          '/': 'shortcuts',
          '1': 'inbox',
        }
        const name = e.shiftKey ? (k === 'c' ? 'codex' : k === 'enter' ? 'finish' : '') : a[k]
        if (name) {
          e.preventDefault()
          command(name)
        }
        return
      }
      if (e.composedPath().some(editable) || e.altKey) {
        return
      }
      if (!getSelection()?.isCollapsed && e.key !== 'Escape') {
        return
      }
      if (e.key === '?' || e.key === '/') {
        e.preventDefault()
        command(e.key === '?' ? 'shortcuts' : inReview ? 'find' : 'search')
        return
      }
      if (!inReview) {
        return
      }
      const actions: Record<string, string> = {
        i: 'inbox',
        c: 'codex',
        j: 'nextFile',
        k: 'prevFile',
        n: 'nextHunk',
        p: 'prevHunk',
        v: 'viewed',
        f: 'filterFiles',
        b: 'tree',
        s: 'split',
        '1': 'overview',
        '2': 'files',
        '3': 'discussion',
        '4': 'checks',
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        command('escape')
      } else if (actions[k]) {
        e.preventDefault()
        command(actions[k])
      }
    }
    window.addEventListener('keydown', press)
    return () => window.removeEventListener('keydown', press)
  }, [inReview])
}

const shortcuts = [
  [
    'Navigation',
    [
      ['⌘ K', 'Search and commands'],
      ['⌘ O', 'Open a pull request'],
      ['⌘ 1', 'Go to inbox'],
      ['⌃ Tab', 'Next tab'],
      ['⌘ W', 'Close PR tab'],
      ['⌘ ,', 'Settings'],
      ['⌘ R', 'Refresh from GitHub'],
    ],
  ],
  [
    'Inbox',
    [
      ['J · K', 'Next or previous pull request'],
      ['P', 'Pin or unpin'],
      ['S', 'Snooze or wake'],
      ['R', 'Suggested action'],
      ['↵', 'Open pull request'],
      ['/', 'Focus search'],
      ['Esc', 'Clear search or exit field'],
    ],
  ],
  [
    'Review',
    [
      ['1 · 2 · 4', 'Overview, files, checks'],
      ['3', 'Jump to discussion in Overview'],
      ['C', inChatGPT ? 'Ask ChatGPT' : 'Toggle Codex'],
      ['⌘ ⇧ ↵', 'Finish review'],
      ['⌘ ↵', 'Save or send in editor'],
      ['I · Esc', 'Back to inbox'],
      ['?', 'Keyboard shortcuts'],
    ],
  ],
  [
    'Files',
    [
      ['J · K', 'Next or previous file'],
      ['N · P', 'Next or previous hunk'],
      ['⇧ click', 'Extend a line range'],
      ['V', 'Mark viewed or unviewed'],
      ['S', 'Switch unified and split'],
      ['B', 'Toggle file tree'],
      ['F', 'Find a file'],
      ['⌘ F · /', 'Search the diff'],
      ['⌘ P · ⌘ T', 'Open repository files or symbols'],
      ['⌘ click', 'Go to definition'],
      ['⌘ [ · ⌘ ]', 'Back or forward in code'],
    ],
  ],
] as const
export function Shortcuts({ close }: { close: () => void }) {
  return (
    <Dialog title="Keyboard shortcuts" close={close} width={690}>
      <div className="shortcut-grid">
        {shortcuts.map(([title, items]) => (
          <div key={title}>
            <h4>{title}</h4>
            {items.map(([k, t]) => (
              <div className="row" key={k}>
                <span className="grow">{t}</span>
                <kbd>{k}</kbd>
              </div>
            ))}
          </div>
        ))}
      </div>
    </Dialog>
  )
}
