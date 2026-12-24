import { z } from 'zod'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronUp,
  CircleSlash,
  Copy,
  FileCode2,
  FilePenLine,
  FolderSearch,
  Globe,
  History,
  Lightbulb,
  ListChecks,
  NotebookPen,
  Search,
  Send,
  SquareTerminal,
  Terminal,
  Users,
  Wrench,
} from 'lucide-react'
import { clsx } from 'clsx'
import { WorkLogRow, WorkLogDetails } from '../../../vendor/t3/ui/chat/WorkLog'
import { commandDisplayText, commandProgramName } from '../../../vendor/t3/commandLabel'
import type { AgentItem, AgentSnapshot } from '../../shared/domain'
import { call } from '../api'
import { basename, command, live, rangeName, useApp, useTask } from '../core'
import { IconBtn, Spinner } from '../components'
import { useReview } from '../reviewContext'
import { Markdown } from '../markdown'

const toolArgs = z.object({ section: z.string().optional(), path: z.string().optional() })
function argsOf(item: AgentItem): z.infer<typeof toolArgs> {
  try {
    return toolArgs.parse(JSON.parse(item.args || '{}'))
  } catch {
    return {}
  }
}
function label(item: AgentItem) {
  const args = argsOf(item)
  if (item.type === 'commandExecution') {
    const text = commandDisplayText(item.command || '')
    const action = commandProgramName(text)
    const path = item.paths?.[0]
    if (path && ['cat', 'head', 'tail', 'sed', 'less'].includes(action || '')) {
      return [FileCode2, 'Read ' + basename(path)] as const
    }
    if (['rg', 'grep', 'find', 'ls'].includes(action || '')) {
      return [FolderSearch, text] as const
    }
    return [SquareTerminal, text || 'Run command'] as const
  }
  if (item.type === 'fileChange') {
    return [
      FilePenLine,
      item.paths?.length === 1 && item.paths[0]
        ? 'Edit ' + basename(item.paths[0])
        : 'Edit ' + item.paths?.length + ' files',
    ] as const
  }
  if (item.type === 'webSearch') {
    return [Globe, 'Search web · ' + (item.args || '')] as const
  }
  if (item.type === 'collabAgentToolCall') {
    return [Users, item.tool || 'Subagent'] as const
  }
  if (item.tool === 'perch_context') {
    return [
      Search,
      'Read PR ' + (args.section || 'context') + (args.path ? ' · ' + basename(args.path) : ''),
    ] as const
  }
  if (item.tool === 'perch_draft') {
    return [
      NotebookPen,
      item.status === 'completed' ? 'Saved inline draft' : 'Draft inline comment',
    ] as const
  }
  if (item.tool === 'perch_post') {
    return [Send, 'Post to GitHub'] as const
  }
  return [Wrench, item.tool || item.type] as const
}
function Tool({ item }: { item: AgentItem }) {
  const { go, local, finish, files } = useReview()
  const { copy } = useApp()
  const [show, set] = useState(false)
  const running = ['inProgress', 'running', 'pending', 'started'].includes(item.status || '')
  const failed =
    ['failed', 'declined', 'cancelled', 'interrupted'].includes(item.status || '') || !!item.exitCode
  const [Icon, text] = label(item)
  const cmd = item.command ? commandDisplayText(item.command) : undefined
  const code = cmd || item.args
  const anchor = item.anchor
  const draftId =
    item.tool === 'perch_draft' ? item.output?.match(/Saved local draft ([\w-]+)/)?.[1] : undefined
  const draft = draftId ? local.drafts.comments.find((d) => d.id === draftId) : undefined
  const paths = (item.paths || [])
    .map((p) =>
      local.workspace && p.startsWith(local.workspace.path + '/')
        ? p.slice(local.workspace.path.length + 1)
        : p,
    )
    .filter((p) => files.data?.files.some((f) => f.path === p))
  const toggle = () => set((v) => !v)
  return (
    <div
      className={clsx('tool', show && 'expanded', failed && 'failed')}
      data-tool={item.tool || item.type}
    >
      <WorkLogRow
        icon={<Icon size={14} />}
        label={<span title={text}>{text}</span>}
        trailing={
          <div className="tool-tail">
            {running ? (
              <Spinner size={12} />
            ) : failed ? (
              <AlertCircle size={13} className="danger" />
            ) : (
              <Check size={13} className="success" />
            )}
            {show ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
          </div>
        }
        toggle={{
          role: 'button',
          tabIndex: 0,
          'aria-expanded': show,
          'aria-label': text,
          onClick: toggle,
          onKeyDown: (e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault()
              toggle()
            }
          },
        }}
      >
        {show && (
          <WorkLogDetails followLive={running}>
            <div className="tool-body">
              {code && (
                <div>
                  <div className="spaced">
                    <strong>{cmd ? 'Command' : 'Input'}</strong>
                    <IconBtn label="Copy input" icon={Copy} size={12} onClick={() => copy(code)} />
                  </div>
                  <pre>{code}</pre>
                </div>
              )}
              {!!paths.length && (
                <div className="row wrap">
                  {paths.map((p, i) => (
                    <button
                      type="button"
                      className="link ellipsis"
                      key={i}
                      onClick={() => go({ path: p })}
                    >
                      {basename(p)}
                      <ArrowUpRight size={11} />
                    </button>
                  ))}
                </div>
              )}
              {item.output && (
                <div>
                  <div className="spaced">
                    <strong>Output</strong>
                    <IconBtn
                      label="Copy output"
                      icon={Copy}
                      size={12}
                      onClick={() => copy(item.output || '')}
                    />
                  </div>
                  <pre>{item.output}</pre>
                </div>
              )}
              {!item.output && !code && !running && <p>No additional output.</p>}
              <div className="row muted">
                <span className={failed ? 'danger' : ''}>{item.status || 'Completed'}</span>
                {item.exitCode !== undefined && <span>Exit {item.exitCode}</span>}
                {item.durationMs !== undefined && (
                  <span>
                    {item.durationMs < 1000
                      ? item.durationMs + ' ms'
                      : (item.durationMs / 1000).toFixed(1) + ' s'}
                  </span>
                )}
              </div>
            </div>
          </WorkLogDetails>
        )}
      </WorkLogRow>
      {anchor && (
        <div className="agent-finding">
          <button type="button" className="link" onClick={() => go(anchor)}>
            <FileCode2 size={13} />
            <span className="ellipsis">
              {basename(anchor.path)} · {rangeName(anchor)}
            </span>
            <ArrowUpRight size={11} />
          </button>
          {draft && (
            <>
              <Markdown text={draft.body} />
              <button type="button" className="btn sm" onClick={finish}>
                <FilePenLine size={12} />
                Review draft
              </button>
            </>
          )}
        </div>
      )}
    </div>
  )
}
function UserMessage({ text }: { text: string }) {
  const { copy } = useApp()
  const { go } = useReview()
  const [open, set] = useState(false)
  const attachment = text.match(/\n\n<perch_context label="([^"]*)">\n([\s\S]*)\n<\/perch_context>$/)
  const content = attachment ? text.slice(0, attachment.index) : text
  const anchor = attachment?.[2]?.match(/^(.+?) · (RIGHT|LEFT) lines (\d+)(?:–(\d+))? at [a-f\d]+/)
  return (
    <div className="chat-user">
      <div className="user-bubble">
        {attachment && (
          <button
            type="button"
            className="attached-link"
            onClick={() =>
              anchor?.[1] && (anchor[2] === 'LEFT' || anchor[2] === 'RIGHT')
                ? go({
                    path: anchor[1],
                    line: Number(anchor[4] || anchor[3]),
                    side: anchor[2],
                    startLine: anchor[4] ? Number(anchor[3]) : undefined,
                  })
                : set(!open)
            }
          >
            <FileCode2 size={13} />
            <span className="ellipsis">{attachment[1]}</span>
            {anchor ? <ArrowUpRight size={12} /> : <ChevronDown size={12} />}
          </button>
        )}
        <div>{content.length > 700 && !open ? content.slice(0, 700) + '…' : content}</div>
        {attachment && open && !anchor && <pre>{attachment[2]}</pre>}
        {content.length > 700 && (
          <button type="button" className="link" onClick={() => set(!open)}>
            {open ? 'Show less' : 'Show more'}
          </button>
        )}
      </div>
      <IconBtn label="Copy message" size={12} icon={Copy} onClick={() => copy(text)} />
    </div>
  )
}
const Item = memo(
  function Item({ item, first }: { item: AgentItem; first: boolean }) {
    const { copy } = useApp()
    if (item.type === 'userMessage') {
      return <UserMessage text={item.text || ''} />
    }
    if (item.type === 'notice') {
      return (
        <div className="chat-notice">
          <CircleSlash size={13} />
          {item.text}
        </div>
      )
    }
    const message = item.type === 'agentMessage' || item.type === 'plan'
    return (
      <>
        {first && (
          <div className="agent-name">
            <span className="codex-mark">
              <Terminal size={12} />
            </span>
            Codex
          </div>
        )}
        {message ? (
          <div className={clsx('chat-text', item.phase === 'commentary' && 'commentary')}>
            {item.type === 'plan' && (
              <div className="row sub">
                <ListChecks size={14} />
                Plan
              </div>
            )}
            {item.text && <Markdown agent text={item.text} />}
            {item.text && item.status === 'completed' && item.phase !== 'commentary' && (
              <IconBtn
                icon={Copy}
                label="Copy response"
                size={13}
                onClick={() => copy(item.text || '')}
              />
            )}
          </div>
        ) : (
          <Tool item={item} />
        )}
      </>
    )
  },
  (a, b) => a.first === b.first && JSON.stringify(a.item) === JSON.stringify(b.item),
)
function Elapsed({ since }: { since: number | undefined }) {
  const [now, set] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => set(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const elapsed = Math.max(0, Math.floor((now - (since || now)) / 1000))
  return (
    <span>{elapsed < 60 ? elapsed + 's' : Math.floor(elapsed / 60) + 'm ' + (elapsed % 60) + 's'}</span>
  )
}
export function Timeline({ snapshot: s, connected }: { snapshot: AgentSnapshot; connected: boolean }) {
  const { refId, pr } = useReview()
  const { pending, run } = useTask()
  const root = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const [below, setBelow] = useState(false)
  const work = live(s)
  const bottom = () => {
    if (root.current) {
      root.current.scrollTop = root.current.scrollHeight
      follow.current = true
      setBelow(false)
    }
  }
  useLayoutEffect(() => {
    bottom()
  }, [s.id])
  useLayoutEffect(() => {
    if (follow.current) {
      bottom()
    }
  }, [s.items, s.question, s.plan])
  useEffect(() => {
    const el = root.current?.firstElementChild
    if (!el) {
      return
    }
    const observer = new ResizeObserver(() => {
      if (follow.current) {
        bottom()
      }
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [s.id])
  function more() {
    const el = root.current
    if (!el) {
      return
    }
    const height = el.scrollHeight
    follow.current = false
    void run(async () => {
      await call('more', { ref: refId, id: s.id })
      requestAnimationFrame(() => {
        el.scrollTop += el.scrollHeight - height
      })
    })
  }
  return (
    <div className="conversation">
      <div
        className="chat-scroller"
        ref={root}
        onScroll={(e) => {
          const el = e.currentTarget
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 55
          setBelow(!follow.current)
        }}
      >
        <div className="messages">
          {s.hasMore && connected && (
            <button type="button" className="btn sm ghost" disabled={pending || !!work} onClick={more}>
              <History size={13} />
              Earlier messages
            </button>
          )}
          {!s.items.length && !work && (
            <div className="new-conversation">
              <div className="agent-name">
                <span className="codex-mark">
                  <Terminal size={12} />
                </span>
                Codex
              </div>
              <p>
                Ready to review <strong>#{pr.number}</strong>. Select code in the diff to ask about
                specific lines.
              </p>
              <div className="prompt-ideas">
                {[
                  [
                    'Review for bugs',
                    'Review this PR for correctness, regressions and missing tests. Verify the findings and add concise inline drafts for any actionable issues. Do not post to GitHub.',
                  ],
                  [
                    'Explain these changes',
                    'Walk me through the changes in this PR and identify what I should examine most closely.',
                  ],
                  [
                    'Look at discussions',
                    'Read the existing review threads and tell me which concerns are still unresolved in the latest code.',
                  ],
                ].map(([label, prompt]) => (
                  <button
                    type="button"
                    key={label}
                    className="btn sm"
                    onClick={() => command('prefill', prompt)}
                  >
                    <Lightbulb size={13} />
                    {label}
                  </button>
                ))}
              </div>
            </div>
          )}
          {s.items.map((item, i) => (
            <Item
              item={item}
              first={i === 0 || s.items[i - 1]?.type === 'userMessage'}
              key={item.turn + ':' + item.id}
            />
          ))}
          {work && s.plan?.length ? (
            <div className="chat-plan">
              {s.plan.map((p, i) => (
                <div key={i}>{p}</div>
              ))}
            </div>
          ) : null}
          {work && (
            <div className="chat-progress">
              <Spinner size={13} />
              {s.state === 'waiting'
                ? 'Waiting for input'
                : s.state === 'stopping'
                  ? 'Stopping'
                  : 'Working'}
              <Elapsed since={s.since} />
            </div>
          )}
        </div>
      </div>
      {below && (
        <button type="button" className="to-bottom" aria-label="Jump to latest message" onClick={bottom}>
          <ArrowDown size={15} />
        </button>
      )}
    </div>
  )
}
