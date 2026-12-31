import { codeTheme, codeLineHeight } from '../diff/appearance'
import { useEffect, useMemo, useRef, useState } from 'react'
import type {
  OpenAIExtensions,
  OpenAIResources,
  OpenAIFileEntrypointInput,
} from '@openai/mcp-extensions/app'
import { parsePatchFiles } from '@pierre/diffs'
import type { FileDiffMetadata } from '@pierre/diffs'
import { CodeView, WorkerPoolContextProvider } from '@pierre/diffs/react'
import type { CodeViewItem } from '@pierre/diffs/react'
import { ChevronLeft, ChevronRight, FileDiff, RefreshCw, WrapText } from 'lucide-react'
import { Brand } from '../brand'
import { useEffectiveTheme } from '../surface'

type FileInput = OpenAIFileEntrypointInput['file']
type ResourceReader = Pick<OpenAIResources, 'read' | 'subscribe' | 'unsubscribe' | 'addUpdateHandler'>
type PatchResult =
  { files: Array<FileDiffMetadata>; additions: number; deletions: number } | { error: string }
const malformed = 'This file doesn’t contain a complete Git or unified diff. Check the file and refresh.'
const tooLarge =
  'This patch is too large to preview. Open a smaller patch or split it into individual files.'

export function parsePatch(text: string): PatchResult {
  // Limit untrusted input before constructing the render tree. A small file can
  // still contain hundreds of thousands of very short lines.
  if (text.length > 8_000_000) {
    return { error: tooLarge }
  }
  if (text.includes('\u0000')) {
    return { error: 'This file contains binary data. Open a UTF-8 text patch.' }
  }
  let lines = 0
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\n' && ++lines > 120_000) {
      return { error: tooLarge }
    }
  }
  const source = text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n')
  try {
    const files = parsePatchFiles(source, { throwOnError: true }).flatMap((p) => p.files)
    if (!files.length || files.some((f) => !f.name)) {
      return { error: malformed }
    }
    if (files.length > 5000) {
      return { error: tooLarge }
    }
    let additions = 0
    let deletions = 0
    for (const file of files) {
      if (!Number.isSafeInteger(file.unifiedLineCount)) {
        return { error: malformed }
      }
      for (const hunk of file.hunks) {
        if (!Number.isSafeInteger(hunk.deletionStart) || !Number.isSafeInteger(hunk.additionStart)) {
          return { error: malformed }
        }
        additions += hunk.additionLines
        deletions += hunk.deletionLines
      }
    }
    return { files, additions, deletions }
  } catch {
    return { error: malformed }
  }
}

// Read only the opaque handle passed by ChatGPT. Never resolve paths from
// patch headers, use server-side file access, or attach the patch to chat.
export function watchPatch(
  resources: ResourceReader | undefined,
  file: FileInput,
  show: (data: PatchResult) => void,
) {
  const uri = file.resourceUri
  if (!/\.(?:patch|diff)$/i.test(file.name) || !uri.trim()) {
    show({ error: 'Open a .diff or .patch file in Perch.' })
    return
  }
  if (!resources) {
    show({
      error: 'This ChatGPT version can’t share files with Perch. Update ChatGPT and reopen the patch.',
    })
    return
  }
  let generation = 0
  let closed = false
  const read = async () => {
    if (closed) {
      return
    }
    const request = ++generation
    const result = await resources.read({ uri, representation: 'text' }).catch(() => undefined)
    if (closed || request !== generation) {
      return
    }
    const content = result?.contents.find((c) => c.uri === uri)
    if (!content) {
      show({
        error: 'Perch couldn’t read this file. Reopen it in ChatGPT and allow access to this patch.',
      })
    } else if (!('text' in content) || typeof content.text !== 'string') {
      show({ error: 'This patch is unavailable as text. Open a UTF-8 text patch.' })
    } else {
      show(parsePatch(content.text))
    }
  }
  const remove = resources.addUpdateHandler(({ params }) => {
    if (!closed && params.uri === uri) {
      return read()
    }
  })
  // A host can support reads without supporting subscriptions. The refresh
  // action stays available and the initial render never waits on subscribe.
  const subscription = resources.subscribe({ uri }).then(
    () => true,
    () => false,
  )
  void read()
  return {
    read,
    close() {
      closed = true
      remove()
      void subscription
        .then(async (active) => {
          if (active) {
            await resources.unsubscribe({ uri })
          }
        })
        .catch(() => {})
    },
  }
}

type Props = { extensions: OpenAIExtensions; file: FileInput; worker: string | undefined }
export function PatchViewer(props: Props) {
  return <PatchDocument key={props.file.resourceUri} {...props} />
}

function PatchDocument({ extensions, file, worker }: Props) {
  const [{ data, version }, show] = useState<{ data?: PatchResult; version: number }>({ version: 0 })
  const watch = useRef<ReturnType<typeof watchPatch>>(undefined)
  const [selected, select] = useState(0)
  const [style, setStyle] = useState<'unified' | 'split'>('unified')
  const [wrap, setWrap] = useState(false)
  const theme = useEffectiveTheme('system')
  const { name, resourceUri } = file
  useEffect(() => {
    document.title = name + ' — Perch'
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    function update() {
      document.documentElement.dataset.theme =
        theme === 'system' ? (media.matches ? 'dark' : 'light') : theme
    }
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [name, theme])
  useEffect(() => {
    const current = watchPatch(extensions.resources, { name, resourceUri }, (next) =>
      show((last) => ({ data: next, version: last.version + 1 })),
    )
    watch.current = current
    return () => current?.close()
  }, [extensions, name, resourceUri])
  const patch = data && 'files' in data ? data : undefined
  const files = patch?.files
  const current = files?.[selected] ? selected : 0
  const diff = files?.[current]
  const items = useMemo<Array<CodeViewItem<undefined>>>(
    () => (diff ? [{ type: 'diff', id: diff.name, fileDiff: diff, version }] : []),
    [diff, version],
  )
  const viewer = (
    <CodeView
      key={current}
      className="code-view"
      items={items}
      options={{
        theme: codeTheme,
        themeType: theme,
        diffStyle: style,
        overflow: wrap ? 'wrap' : 'scroll',
        hunkSeparators: 'line-info',
        lineDiffType: 'word-alt',
        diffIndicators: 'classic',
        preferredHighlighter: 'shiki-js',
        tokenizeMaxLineLength: 5000,
        tokenizeMaxLength: 1_200_000,
        maxLineDiffLength: 1400,
        itemMetrics: { lineHeight: codeLineHeight },
        layout: { paddingTop: 0, paddingBottom: 28, gap: 0 },
      }}
    />
  )
  return (
    <main className="patch-viewer">
      <header className="row">
        <Brand size={19} />
        <strong className="grow ellipsis" title={name}>
          {name}
        </strong>
        <span className="sub">Read only</span>
        <button
          type="button"
          className="icon-btn"
          title="Refresh patch"
          aria-label="Refresh patch"
          disabled={!extensions.resources}
          onClick={() => void watch.current?.read()}
        >
          <RefreshCw size={15} />
        </button>
      </header>
      {patch && files && diff ? (
        <>
          <div className="spaced patch-summary">
            <div className="row">
              <strong>
                {files.length} {files.length === 1 ? 'file' : 'files'}
              </strong>
              <span className="success">+{patch.additions.toLocaleString()}</span>
              <span className="danger">−{patch.deletions.toLocaleString()}</span>
            </div>
            <div className="row">
              <div className="segment">
                {(['unified', 'split'] as const).map((value) => (
                  <button
                    type="button"
                    key={value}
                    aria-pressed={value === style}
                    className={value === style ? 'selected' : ''}
                    onClick={() => setStyle(value)}
                  >
                    {value === 'split' ? 'Split' : 'Unified'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className={'icon-btn' + (wrap ? ' active' : '')}
                aria-label="Wrap long lines"
                aria-pressed={wrap}
                title="Wrap long lines"
                onClick={() => setWrap(!wrap)}
              >
                <WrapText size={15} />
              </button>
            </div>
          </div>
          {files.length > 1 && (
            <nav className="row" aria-label="Changed files">
              <select
                className="input grow"
                aria-label="Changed file"
                title={diff.name}
                value={current}
                onChange={(e) => select(Number(e.target.value))}
              >
                {files.map((item, i) => (
                  <option value={i} key={i}>
                    {i + 1}. {item.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="icon-btn"
                title="Previous file"
                aria-label="Previous file"
                disabled={!current}
                onClick={() => select(current - 1)}
              >
                <ChevronLeft size={16} />
              </button>
              <button
                type="button"
                className="icon-btn"
                title="Next file"
                aria-label="Next file"
                disabled={current === files.length - 1}
                onClick={() => select(current + 1)}
              >
                <ChevronRight size={16} />
              </button>
            </nav>
          )}
          {diff.hunks.length ? (
            worker ? (
              <WorkerPoolContextProvider
                poolOptions={{ workerFactory: () => new Worker(worker), poolSize: 2 }}
                highlighterOptions={{
                  preferredHighlighter: 'shiki-js',
                  useTokenTransformer: true,
                  theme: codeTheme,
                  lineDiffType: 'word-alt',
                }}
              >
                {viewer}
              </WorkerPoolContextProvider>
            ) : (
              viewer
            )
          ) : (
            <div className="patch-message" role="status">
              <FileDiff size={24} />
              <strong className="break">
                {diff.prevName && diff.prevName + ' → '}
                {diff.name}
              </strong>
              {diff.type === 'rename-pure'
                ? 'Renamed without text changes.'
                : diff.prevMode && diff.mode
                  ? 'Mode changed from ' + diff.prevMode + ' to ' + diff.mode + '.'
                  : 'The patch has no text changes to display for this file.'}
            </div>
          )}
        </>
      ) : (
        <div className="patch-message" role="status">
          <FileDiff size={24} />
          {data && 'error' in data ? data.error : 'Reading patch…'}
        </div>
      )}
    </main>
  )
}
