import { useContext, isValidElement, memo, useMemo, useRef, useState } from 'react'
import type { ReactNode, KeyboardEvent } from 'react'
import MarkdownView from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { Bold, Code, Copy, FileCode2, ImageIcon, Italic, Link as Chain } from 'lucide-react'
import { clsx } from 'clsx'
import { parsePullLink } from '../shared/domain'
import { useApp } from './core'
import { ReviewData, snippet } from './reviewContext'
import { IconBtn, Link } from './components'
import './markdown.css'

const treeText = (v: ReactNode): string => {
  if (typeof v === 'string' || typeof v === 'number') {
    return String(v)
  }
  if (Array.isArray(v)) {
    return v.map(treeText).join('')
  }
  if (isValidElement<{ children?: ReactNode }>(v)) {
    return treeText(v.props.children)
  }
  return ''
}
function CodeBlock({ children }: { children?: ReactNode }) {
  const { copy } = useApp()
  const name = isValidElement<{ className?: string }>(children)
    ? children.props.className?.replace(/^language-/, '')
    : ''
  const suggestion = name === 'suggestion'
  const text = treeText(children).replace(/\n$/, '')
  return (
    <div className={clsx('code-block', suggestion && 'suggestion')}>
      <div className="spaced">
        <span>{suggestion ? 'Suggested change' : name || 'Code'}</span>
        <IconBtn
          label={suggestion ? 'Copy suggestion' : 'Copy code'}
          icon={Copy}
          size={13}
          onClick={() => copy(text)}
        />
      </div>
      <pre>{children}</pre>
    </div>
  )
}
export const Markdown = memo(function Markdown({
  text,
  className,
  agent = false,
}: {
  text: string
  className?: string
  agent?: boolean
}) {
  const review = useContext(ReviewData)
  const { profile } = useApp()
  const web = 'https://' + profile.host
  const pr = review?.pr
  const paths = useMemo(() => new Set(review?.files.data?.files.map((f) => f.path)), [review?.files.data])
  const resolve = (raw: string) => {
    let url = raw
    try {
      url = decodeURI(url)
    } catch {
      /* Treat unparseable references as ordinary text. */
    }
    const dir = review?.local.workspace?.path
    if (dir && url.startsWith(dir + '/')) {
      url = url.slice(dir.length + 1)
    }
    url = url.replace(/^\.\//, '')
    const anchor = url.match(/^(.*?)(?::|#L)(\d+)(?:[-:]L?(\d+))?$/)
    const path = anchor?.[1] || url
    if (paths.has(path)) {
      return { path, line: anchor ? Number(anchor[2]) : undefined }
    }
  }
  const toWeb = (raw: string) => {
    if (/^https?:\/\//i.test(raw)) {
      return raw
    }
    if (!pr) {
      return ''
    }
    if (raw.startsWith('/') && !raw.startsWith('//')) {
      // Other absolute paths from an agent can refer to files on this Mac.
      return agent ? parsePullLink(raw, profile.host)?.url || '' : web + raw
    }
    if (raw.startsWith('#')) {
      return web + '/' + pr.repo + '/pull/' + pr.number + raw
    }
    if (raw && !/^[a-z-]+:/i.test(raw) && !raw.startsWith('/')) {
      return web + '/' + pr.repo + '/blob/' + pr.head + '/' + raw
    }
    return ''
  }
  return (
    <div className={clsx('markdown', className)}>
      <MarkdownView
        remarkPlugins={[remarkGfm]}
        skipHtml
        urlTransform={(s) => s}
        components={{
          pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
          a: ({ children, href }) => {
            const target = href ? resolve(href) : undefined
            const url = toWeb(href || '')
            if (target) {
              return (
                <button
                  type="button"
                  className="inline-link"
                  title={'Show in diff · ' + target.path}
                  onClick={() => review?.go(target)}
                >
                  {children}
                </button>
              )
            }
            return url ? <Link url={url}>{children}</Link> : <span>{children}</span>
          },
          img: ({ alt, src }) => {
            const url = typeof src === 'string' ? toWeb(src) : ''
            return url ? (
              <Link url={url} icon>
                <ImageIcon size={14} /> {alt || 'Open image'}
              </Link>
            ) : (
              <em>{alt}</em>
            )
          },
          code: ({ children, className }) => {
            const target =
              agent && typeof children === 'string' && !children.includes('\n')
                ? resolve(children)
                : undefined
            return target ? (
              <button type="button" className="inline-link" onClick={() => review?.go(target)}>
                <code>{children}</code>
              </button>
            ) : (
              <code className={className}>{children}</code>
            )
          },
          input: ({ checked }) => <input type="checkbox" checked={checked} readOnly disabled />,
        }}
      >
        {text}
      </MarkdownView>
    </div>
  )
})
type EditorProps = {
  value: string
  onChange: (v: string) => void
  placeholder: string
  actions?: ReactNode
  onSubmit?: () => void
  focus?: boolean
  rows?: number
  suggestion?: string | undefined
  prior?: ReactNode
  children?: ReactNode
  label?: string
  onClose?: () => void
  max?: number
}
export function Editor({
  value,
  onChange,
  placeholder,
  actions,
  onSubmit,
  focus = false,
  rows = 4,
  suggestion,
  prior,
  children,
  label,
  onClose,
  max = 65_000,
}: EditorProps) {
  const [preview, set] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  function insert(left: string, right: string, fallback: string) {
    const el = ref.current
    if (!el) {
      return
    }
    const selected = value.slice(el.selectionStart, el.selectionEnd) || fallback
    const start = el.selectionStart + left.length
    onChange(value.slice(0, el.selectionStart) + left + selected + right + value.slice(el.selectionEnd))
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(start, start + selected.length)
    })
  }
  function suggest() {
    if (suggestion === undefined) {
      return
    }
    const part = snippet(suggestion, 'suggestion')
    const updated = [value.trimEnd(), part].filter(Boolean).join('\n\n')
    onChange(updated)
    requestAnimationFrame(() => {
      const start = updated.length - part.length + part.indexOf('\n') + 1
      ref.current?.focus()
      ref.current?.setSelectionRange(start, start + suggestion.trimEnd().length)
    })
  }
  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.nativeEvent.isComposing) {
      return
    }
    if (e.key === 'Escape' && onClose) {
      e.stopPropagation()
      e.preventDefault()
      onClose()
    }
    if (!e.metaKey && !e.ctrlKey) {
      return
    }
    const k = e.key.toLowerCase()
    if (k === 'enter' && onSubmit) {
      e.preventDefault()
      e.stopPropagation()
      onSubmit()
    }
    if (k === 'b') {
      e.preventDefault()
      insert('**', '**', 'bold')
    }
    if (k === 'i') {
      e.preventDefault()
      insert('_', '_', 'italic')
    }
  }
  return (
    <div className="editor">
      <div className="editor-controls">
        <button
          type="button"
          className={!preview ? 'selected' : ''}
          onClick={() => {
            set(false)
            requestAnimationFrame(() => ref.current?.focus())
          }}
        >
          Write
        </button>
        <button type="button" className={preview ? 'selected' : ''} onClick={() => set(true)}>
          Preview
        </button>
        <div className="grow" />
        {!preview && (
          <>
            <IconBtn icon={Bold} size={13} label="Bold" onClick={() => insert('**', '**', 'bold')} />
            <IconBtn icon={Italic} size={13} label="Italic" onClick={() => insert('_', '_', 'italic')} />
            <IconBtn icon={Code} size={14} label="Inline code" onClick={() => insert('`', '`', 'code')} />
            <IconBtn
              icon={Chain}
              size={13}
              label="Link"
              onClick={() => insert('[', '](https://)', 'text')}
            />
            {suggestion !== undefined && (
              <button
                type="button"
                className="btn sm ghost suggest"
                title="Insert a GitHub suggestion for the selected lines"
                onClick={suggest}
              >
                <FileCode2 size={14} /> Suggest
              </button>
            )}
          </>
        )}
      </div>
      {prior}
      {preview ? (
        <div className="editor-preview">
          {value.trim() ? <Markdown text={value} /> : <span className="muted">Nothing to preview.</span>}
        </div>
      ) : (
        <textarea
          autoFocus={focus}
          data-focus={focus ? '' : undefined}
          ref={ref}
          aria-label={label || placeholder}
          rows={rows}
          placeholder={placeholder}
          maxLength={max}
          value={value}
          onKeyDown={key}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {children}
      {actions && <div className="editor-actions">{actions}</div>}
    </div>
  )
}
