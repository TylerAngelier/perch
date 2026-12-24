import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { clsx } from 'clsx'
import {
  ArrowUp,
  AtSign,
  CircleGauge,
  CornerDownLeft,
  FileCode2,
  ListEnd,
  Plus,
  ShieldAlert,
  Slash,
  Square,
  WandSparkles,
  X,
} from 'lucide-react'
import { agentPrompt, key } from '../../shared/domain'
import type { AgentCatalog, AgentPrompt, AgentQuestion, AgentSnapshot } from '../../shared/domain'
import { call, err } from '../api'
import { basename, live, useApp, useCommand, useComposer, useTask } from '../core'
import { useReview } from '../reviewContext'
import type { Attachment } from '../reviewContext'
import { IconBtn, Menu, MenuItem, Spinner } from '../components'

export function Approval({ id, question: q }: { id: string; question: AgentQuestion }) {
  const { pending, run } = useTask()
  const [answers, set] = useState<Record<string, string>>({})
  const answer = (decision: 'accept' | 'decline') =>
    run(() => call('respond', { threadId: id, id: q.id, decision, answers }))
  const publish = q.method === 'perch_post'
  return (
    <article className={clsx('approval', publish && 'publish')} role="region" aria-label="Codex request">
      <div className="row">
        <ShieldAlert size={16} />
        <strong>{q.title}</strong>
      </div>
      {q.detail && <pre>{q.detail}</pre>}
      {q.questions?.map((entry) => (
        <div key={entry.id} className="prompt-question">
          <h4>{entry.question}</h4>
          {entry.options?.map((o) => (
            <button
              type="button"
              className={clsx('choice', answers[entry.id] === o.label && 'chosen')}
              title={o.description}
              key={o.label}
              onClick={() => set({ ...answers, [entry.id]: o.label })}
            >
              <strong>{o.label}</strong>
              {o.description && <span>{o.description}</span>}
            </button>
          ))}
          <input
            aria-label={entry.question}
            type={entry.secret ? 'password' : 'text'}
            autoComplete="off"
            placeholder="Your reply…"
            value={answers[entry.id] || ''}
            onChange={(e) => set({ ...answers, [entry.id]: e.target.value })}
          />
        </div>
      ))}
      <div className="approval-actions">
        <button
          type="button"
          className="btn sm"
          onClick={() => void answer('decline')}
          disabled={pending}
        >
          Decline
        </button>
        <button
          type="button"
          className="btn sm primary"
          onClick={() => void answer('accept')}
          disabled={pending || !!q.questions?.some((entry) => !answers[entry.id]?.trim())}
        >
          {pending && <Spinner size={12} />}
          {q.choices?.find((c) => c.value === 'accept')?.label || 'Send response'}
        </button>
      </div>
    </article>
  )
}
const compact = (v: number) =>
  Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(v).toLowerCase()
export function Composer({
  session: s,
  catalog,
  attachment,
  clear,
}: {
  session: AgentSnapshot
  catalog: AgentCatalog | undefined
  attachment: Attachment | undefined
  clear: () => void
}) {
  const { refId, local, newer } = useReview()
  const { prefs, save, toast } = useApp()
  const area = useRef<HTMLTextAreaElement>(null)
  const review = attachment?.review
  const [text, setText] = useComposer(
    refId,
    'chat:' + s.id + (review ? ':review:' + review.id + ':' + review.head : ''),
    attachment?.prompt,
  )
  const staleReview = !!review && (!!newer || review.head !== s.head)
  const [sending, setSending] = useState(false)
  const [skill, chooseSkill] = useState<string>()
  const [how, mode] = useState<'queue' | 'steer'>('queue')
  const [cursor, setCursor] = useState(0)
  const [highlight, highlightChoice] = useState({ query: '', index: 0 })
  const [suppress, hide] = useState(false)
  const { pending, run } = useTask()
  const work = !!live(s)
  const selectedSkill = catalog?.skills.find((a) => a.path === skill)
  const model =
    catalog?.models.find((m) => m.id === prefs.model) ||
    catalog?.models.find((m) => m.default) ||
    catalog?.models[0]
  const effort = model?.efforts.includes(prefs.effort) ? prefs.effort : model?.defaultEffort
  const models = catalog?.models || []
  const focus = () => {
    area.current?.focus()
    const end = area.current?.value.length || 0
    area.current?.setSelectionRange(end, end)
    setCursor(end)
  }
  useEffect(() => {
    if (!s.question) {
      requestAnimationFrame(focus)
    }
  }, [attachment, s.question])
  useLayoutEffect(() => {
    const el = area.current
    if (!el) {
      return
    }
    el.style.height = 'auto'
    el.style.height = Math.min(182, Math.max(58, el.scrollHeight + 1)) + 'px'
  }, [text])
  useCommand((name, value) => {
    if (name === 'prefill') {
      setText(value)
      requestAnimationFrame(focus)
    }
  })
  const query = !suppress && text.slice(0, cursor).match(/(?:^|\s)([@/])([^\s@]*)$/)
  const prefix = query && query[1]
  const search = ((query && query[2]) || '').toLowerCase()
  const fileList = useQuery({
    queryKey: ['work', key(refId), 'filenames'],
    queryFn: () => call('workFiles', refId),
    enabled: prefix === '@' && !!local.workspace,
    staleTime: 60_000,
  })
  const choices = useMemo(() => {
    if (!prefix) {
      return []
    }
    if (prefix === '@') {
      return (fileList.data || [])
        .filter((p) => p.toLowerCase().includes(search))
        .slice(0, 150)
        .sort(
          (a, b) =>
            Number(basename(b).toLowerCase().startsWith(search)) -
            Number(basename(a).toLowerCase().startsWith(search)),
        )
        .slice(0, 10)
        .map((path) => ({ name: basename(path), detail: path, path }))
    }
    return (catalog?.skills || [])
      .filter((sk) => sk.name.toLowerCase().includes(search))
      .slice(0, 10)
      .map((sk) => ({ name: sk.name, detail: sk.description, path: sk.path }))
  }, [prefix, search, fileList.data, catalog])
  const term = (prefix || '') + search
  const index = highlight.query === term ? Math.min(highlight.index, Math.max(0, choices.length - 1)) : 0
  const pick = (index: number) => highlightChoice({ query: term, index })
  function choose(i: number) {
    if (!query || !choices[i]) {
      return
    }
    const entry = choices[i]
    const start = cursor - (query[2]?.length ?? 0) - 1
    const insertion =
      prefix === '@'
        ? entry.path.includes(' ')
          ? '`' + entry.path + '` '
          : '@' + entry.path + ' '
        : '$' + entry.name + ' '
    if (prefix === '/') {
      chooseSkill(entry.path)
    }
    setText(text.slice(0, start) + insertion + text.slice(cursor))
    hide(true)
    requestAnimationFrame(() => {
      area.current?.focus()
      area.current?.setSelectionRange(start + insertion.length, start + insertion.length)
      setCursor(start + insertion.length)
    })
  }
  function add(prefix: string) {
    const val = text + (text && !/\s$/.test(text) ? ' ' : '') + prefix
    setText(val)
    setCursor(val.length)
    hide(false)
    requestAnimationFrame(focus)
  }
  async function send(action: AgentPrompt['how']) {
    if (sending || staleReview || !text.trim() || s.state === 'stopping') {
      return
    }
    const body =
      text.trim() +
      (attachment
        ? '\n\n<perch_context label="' +
          attachment.label.replaceAll(/[<>"\n]/g, '') +
          '">\n' +
          attachment.text +
          '\n</perch_context>'
        : '')
    if (body.length > 65_536) {
      toast('Shorten your message or attach a smaller selection.', true)
      return
    }
    setSending(true)
    try {
      const input = agentPrompt.parse({
        threadId: s.id,
        text: body,
        how: action,
        model: model?.id,
        effort,
        skill,
      })
      await call('prompt', { ref: refId, input })
      setText('')
      setCursor(0)
      clear()
      chooseSkill(undefined)
      requestAnimationFrame(focus)
    } catch (error) {
      toast(err(error), true)
    } finally {
      setSending(false)
    }
  }
  function keydown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) {
      return
    }
    if (prefix && e.key === 'Escape') {
      e.preventDefault()
      hide(true)
      return
    }
    if (choices.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        pick((index + choices.length + (e.key === 'ArrowDown' ? 1 : -1)) % choices.length)
        return
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault()
        choose(index)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void send(work ? (e.metaKey || e.ctrlKey ? 'steer' : how) : 'send')
    }
    if (e.key === 'Escape') {
      e.currentTarget.blur()
    }
  }
  const usage = s.usage
  const percent = usage?.window ? Math.min(100, Math.round((usage.used / usage.window) * 100)) : 0
  const stop = () => run(() => call('stop', { ref: refId, id: s.id }))
  return (
    <div className="composer-area">
      {!!s.queue.length && (
        <div className="message-queue">
          {s.queue.map((line, i) => (
            <div className="row" key={i}>
              <ListEnd size={14} />
              <span className="grow ellipsis" title={line}>
                {line}
              </span>
              <IconBtn
                size={13}
                label="Remove queued message"
                icon={X}
                onClick={() => void run(() => call('dequeue', { ref: refId, id: s.id, index: i }))}
              />
            </div>
          ))}
        </div>
      )}
      {staleReview && (
        <div className="notice">Load the current revision and select the review again.</div>
      )}
      <div className="chat-input">
        {prefix && (
          <div className="completion-list">
            <h4>{prefix === '@' ? 'Worktree files' : 'Skills'}</h4>
            {choices.length ? (
              choices.map((item, i) => (
                <button
                  type="button"
                  className={clsx(index === i && 'selected')}
                  key={item.path}
                  onMouseMove={() => pick(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(i)}
                >
                  {prefix === '@' ? <FileCode2 size={14} /> : <WandSparkles size={14} />}
                  <span className="grow">
                    <strong className="ellipsis">{item.name}</strong>
                    <small className="ellipsis">{item.detail}</small>
                  </span>
                  {i === index && <CornerDownLeft size={13} />}
                </button>
              ))
            ) : (
              <p className="sub">
                {fileList.isFetching ? 'Reading files…' : fileList.error?.message || 'No matches'}
              </p>
            )}
          </div>
        )}
        {(attachment || selectedSkill) && (
          <div className="chat-attachments">
            {attachment && (
              <div className="attach-pill">
                <FileCode2 size={13} />
                <span className="ellipsis">{attachment.label}</span>
                <IconBtn size={12} label="Remove attachment" icon={X} onClick={clear} />
              </div>
            )}
            {selectedSkill && (
              <div className="attach-pill">
                <WandSparkles size={13} />
                <span className="ellipsis">{selectedSkill.name}</span>
                <IconBtn
                  size={12}
                  label="Remove skill"
                  icon={X}
                  onClick={() => {
                    chooseSkill(undefined)
                    setText(text.replace('$' + selectedSkill.name + ' ', ''))
                  }}
                />
              </div>
            )}
          </div>
        )}
        <textarea
          ref={area}
          spellCheck={false}
          aria-label="Message Codex"
          placeholder={work ? 'Follow up while Codex works…' : 'Ask about this PR…'}
          value={text}
          rows={2}
          maxLength={65_536}
          readOnly={sending}
          onChange={(e) => {
            setText(e.target.value)
            setCursor(e.target.selectionStart)
            hide(false)
          }}
          onSelect={(e) => setCursor(e.currentTarget.selectionStart)}
          onKeyDown={keydown}
        />
        <div className="chat-controls">
          <Menu label="Add context" trigger={<Plus size={16} />} align="start" width={205}>
            <MenuItem icon={AtSign} hint="@" onClick={() => add('@')}>
              Mention file
            </MenuItem>
            <MenuItem icon={Slash} hint="/" onClick={() => add('/')}>
              Use a skill
            </MenuItem>
          </Menu>
          <div className="grow" />
          {work && (
            <Menu
              label="Follow-up behavior"
              trigger={how === 'queue' ? 'Queue' : 'Steer'}
              caret
              btn="bare"
              width={212}
            >
              <MenuItem icon={ListEnd} active={how === 'queue'} onClick={() => mode('queue')}>
                Queue after this turn
              </MenuItem>
              <MenuItem icon={CornerDownLeft} active={how === 'steer'} onClick={() => mode('steer')}>
                Steer current turn
              </MenuItem>
            </Menu>
          )}
          {work && (
            <IconBtn
              label="Stop Codex"
              icon={Square}
              className="stop-turn"
              disabled={pending || !s.turn || s.state === 'stopping'}
              onClick={() => void stop()}
              size={12}
            />
          )}
          {(!work || !!text.trim()) && (
            <button
              type="button"
              className="send-turn"
              aria-label={work ? (how === 'queue' ? 'Queue message' : 'Steer Codex') : 'Send message'}
              title={work ? 'Enter to ' + how + ' · ⌘Enter to steer' : 'Send  ↵'}
              onClick={() => void send(work ? how : 'send')}
              disabled={sending || staleReview || !text.trim() || s.state === 'stopping'}
            >
              {sending ? (
                <Spinner size={14} />
              ) : work && how === 'queue' ? (
                <ListEnd size={15} />
              ) : (
                <ArrowUp size={16} />
              )}
            </button>
          )}
        </div>
      </div>
      <div className="model-bar">
        <Menu
          label="Choose model"
          width={253}
          align="start"
          btn="model-choice"
          caret
          disabled={!models.length}
          trigger={<span className="ellipsis">{model?.name || 'Default model'}</span>}
        >
          <h4>Codex model</h4>
          {models.map((m) => (
            <MenuItem
              key={m.id}
              active={model?.id === m.id}
              onClick={() =>
                save({
                  model: m.id,
                  effort: m.efforts.includes(prefs.effort) ? prefs.effort : m.defaultEffort,
                })
              }
            >
              {m.name}
            </MenuItem>
          ))}
        </Menu>
        {model && model.efforts.length > 0 && (
          <Menu label="Reasoning effort" trigger={effort} caret btn="bare effort" width={170}>
            <h4>Reasoning effort</h4>
            {model.efforts.map((e) => (
              <MenuItem key={e} active={e === effort} onClick={() => save({ effort: e })}>
                {e}
              </MenuItem>
            ))}
          </Menu>
        )}
        <div className="grow" />
        {usage && (
          <span
            className="usage"
            title={
              usage.used.toLocaleString() +
              ' tokens in last turn · ' +
              usage.total.toLocaleString() +
              ' total' +
              (usage.window ? ' · ' + usage.window.toLocaleString() + ' context window' : '')
            }
          >
            <CircleGauge size={13} />
            {usage.window ? percent + '%' : compact(usage.total)}
          </span>
        )}
      </div>
    </div>
  )
}
