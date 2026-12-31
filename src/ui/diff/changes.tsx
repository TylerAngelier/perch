import { codeTheme, codeLineHeight } from './appearance'
import { extension, inChatGPT, useEffectiveTheme } from '../surface'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { CodeView, WorkerPoolContextProvider } from '@pierre/diffs/react'
import type { CodeViewProps } from '@pierre/diffs/react'
import type { SelectedLineRange, WorkerInitializationRenderOptions } from '@pierre/diffs/react'
import type { CodeViewLineSelection } from '@pierre/diffs'
import { AlertCircle, FileX2, Info, TriangleAlert } from 'lucide-react'
import { isFileDiffCollapsed, withFileDiffFold } from '../../../vendor/t3/pullRequestDiffFold'
import type { FileDiffFoldChoices, DiffFoldOverride } from '../../../vendor/t3/pullRequestDiffFold'
import { call, err } from '../api'
import { optimistic } from '../optimistic'
import { cache, command, isElement, useApp, useCommand } from '../core'
import { Empty, Failure, Link, Loading } from '../components'
import { useReview } from '../reviewContext'
import { urlFor, key } from '../../shared/domain'
import type { Anchor, ChangedFile, FileData, FileList } from '../../shared/domain'
import { DraftCard } from '../drafts/card'
import { Selection } from '../drafts/editor'
import { Thread } from '../discussions'
import { Tree } from './tree'
import { RangeDialog, selectedCode } from './range'
import { ReviewComparison } from './reviewComparison'
import { ComparisonPicker, Toolbar } from './toolbar'
import { Header, Placeholder } from './header'
import { generated, rangeFor, rawText, sourcePair, toAnchor } from './model'
import { useDiffItems } from './items'
import type { Inlay } from './items'
import { fileQuery } from './useComparison'
import { fullPR } from '../../shared/domain'
import { revisionKey } from './position'
import { usePosition } from './usePosition'
import { fetchPair } from './pair'
import { useInlays } from './useInlays'
import type { Chosen } from './useInlays'
import { useDiffNavigation } from './useDiffNavigation'
import { useNavigation } from '../navigation/navigation'
import './changes.css'

const pool = {
  workerFactory: () =>
    extension?.worker
      ? new Worker(extension.worker)
      : new Worker(new URL('/worker.js', window.location.href), { type: 'module' }),
  poolSize: 2,
}
const highlighter: WorkerInitializationRenderOptions = {
  useTokenTransformer: true,
  theme: codeTheme,
  preferredHighlighter: 'shiki-js',
  lineDiffType: 'word-alt',
}
const isShadowRoot = (root: Node): root is ShadowRoot =>
  root.nodeType === Node.DOCUMENT_FRAGMENT_NODE && 'host' in root
type Options = NonNullable<CodeViewProps<Inlay, undefined>['options']>

export function Changes() {
  const { pr, scope } = useReview()
  return <Workspace key={key(pr) + ':' + revisionKey(pr.head, pr.base, scope)} />
}
type Navigation = ReturnType<typeof useNavigation>
function Workspace() {
  const { files, tab } = useReview()
  const nav = useNavigation(files.data)
  // Shortcuts can open repository files from Overview. Mount the viewer only
  // at its first visible size, then keep it alive to preserve selection and scroll.
  const [started, setStarted] = useState(tab === 'files')
  if (!started) {
    if (tab === 'files') {
      setStarted(true)
    }
    return null
  }
  const workspace = (
    <div className="nav-frame">
      <div className="nav-stage" inert={nav.covered}>
        {files.data?.files.length ? <Viewer list={files.data} nav={nav} /> : <NoChanges nav={nav} />}
      </div>
      {nav.overlay}
    </div>
  )
  if (inChatGPT && !extension?.worker) {
    return workspace
  }
  return (
    <WorkerPoolContextProvider poolOptions={pool} highlighterOptions={highlighter}>
      {workspace}
    </WorkerPoolContextProvider>
  )
}
function NoChanges({ nav }: { nav: Navigation }) {
  const { files, scope, tab } = useReview()
  const { inbox } = useApp()
  useCommand((name) => {
    if (name === 'diffEscape' && tab === 'files' && !nav.covered) {
      inbox()
    }
  })
  const list = files.data
  return (
    <div className="diff-area">
      <div className="diff-toolbar">
        <ComparisonPicker />
        {nav.trigger}
      </div>
      <ReviewComparison />
      {files.isPending ? (
        <Loading label="Loading files and patches…" />
      ) : !list ? (
        <Failure error={files.error} retry={() => files.refetch()} />
      ) : (
        <Empty
          icon={FileX2}
          title={scope.kind === 'since-review' ? 'No changes since this review' : 'No changed files'}
          detail={
            scope.kind === 'since-review'
              ? 'Both revisions have the same file contents.'
              : 'GitHub returned no files for this comparison.'
          }
        />
      )}
    </div>
  )
}
function Viewer({ list, nav }: { list: FileList; nav: Navigation }) {
  const { pr, refId, local, files, tab, scope, jump, setCommit, newer, activeFileRef } = useReview()
  const { prefs, save, inbox, toast, profile } = useApp()
  const theme = useEffectiveTheme(prefs.theme)
  const layout = useRef<HTMLDivElement>(null)
  const [compact, setCompact] = useState(window.innerWidth < 880)
  const [wideTree, showWide] = useState(true)
  const [smallTree, showSmall] = useState(false)
  const tree = compact ? smallTree : wideTree
  const setTree = compact ? showSmall : showWide
  const overlay = () => inChatGPT && (layout.current?.clientWidth ?? window.innerWidth) <= 720
  useLayoutEffect(() => {
    if (!layout.current) {
      return
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0) {
        setCompact(entry.contentRect.width < 600 + prefs.sidebarWidth)
      }
    })
    observer.observe(layout.current)
    return () => observer.disconnect()
  }, [prefs.sidebarWidth])
  const [allLines, setAll] = useState(false),
    [showThreads, setThreads] = useState(true)
  const [over, override] = useState<DiffFoldOverride>(null)
  const [choices, choose] = useState<FileDiffFoldChoices>(new Map())
  const [pairs, receive] = useState<Map<string, FileData>>(new Map())
  const [highlight, select] = useState<CodeViewLineSelection | null>(null)
  const [chosen, pick] = useState<Chosen>()
  const [rangeDialog, setRangeDialog] = useState<{ file: ChangedFile; anchor?: Anchor | undefined }>()
  const textRoot = useRef<ShadowRoot | null>(null)
  const allowRange = scope.kind !== 'commit' && !newer && pr.state === 'open'
  const canSelectRange = (file: ChangedFile) =>
    allowRange && !!file.patch && (scope.kind === 'full' || file.status !== 'removed')
  const [finder, setFinder] = useState(false)
  const query = useMemo(
    () => ({ ref: refId, head: pr.head, base: pr.base, scope }),
    [refId, pr.head, pr.base, scope],
  )
  const updatePair = useCallback(
    (path: string, data: FileData) =>
      receive((prev) => {
        if (prev.get(path) === data) {
          return prev
        }
        const next = new Map(prev)
        next.set(path, data)
        return next
      }),
    [],
  )
  const inlays = useInlays(showThreads, chosen)
  const fold = useCallback((path: string, v: boolean) => choose((c) => withFileDiffFold(c, path, v)), [])
  const collapsed = useCallback(
    (f: ChangedFile) =>
      isFileDiffCollapsed(
        f.path,
        over,
        choices,
        !!f.viewed || (prefs.hideGenerated && generated(f.path)),
      ),
    [choices, over, prefs.hideGenerated],
  )
  const { sources, items } = useDiffItems({
    list,
    pairs,
    whitespace: prefs.ignoreWhitespace,
    inlays,
    collapsed,
  })
  const position = usePosition({
    refId,
    scope: revisionKey(pr.head, pr.base, scope),
    tab,
    positions: local.positions,
    jumping: !!jump?.path,
    sources,
    collapsed,
  })
  const { viewer, stored, current, currentRef, onScroll } = position
  // Saved positions are shared between panels. Only this viewer knows what is on screen.
  useLayoutEffect(() => {
    activeFileRef.current = nav.covered ? undefined : current
    return () => {
      activeFileRef.current = undefined
    }
  }, [activeFileRef, current, nav.covered])
  const { stepFile, stepHunk, selectFile, navigate } = useDiffNavigation({
    list,
    sources,
    position,
    fold,
    setThreads,
    onSelect: (selection) => {
      pick(undefined)
      select(selection)
    },
  })
  const clear = useCallback(() => {
    pick(undefined)
    select(null)
  }, [])
  const showSelection = useCallback(
    (range: SelectedLineRange | null, id: string, comment = false) => {
      if (!range) {
        clear()
        return
      }
      if (!sources.get(id)?.diff) {
        return
      }
      const anchor = toAnchor(id, range)
      if (!anchor) {
        clear()
        toast('Choose lines on the same side of the diff.', true)
        return
      }
      select({ id, range })
      pick({ anchor, comment })
    },
    [sources, clear, toast],
  )
  const opts = useMemo<Options>(
    () => ({
      ...nav.tokens,
      theme: codeTheme,
      themeType: theme,
      diffStyle: prefs.style,
      lineDiffType: 'word-alt',
      diffIndicators: 'classic',
      lineHoverHighlight: 'both',
      stickyHeaders: true,
      overflow: prefs.wrap ? 'wrap' : 'scroll',
      hunkSeparators: 'line-info',
      enableLineSelection: true,
      enableGutterUtility: true,
      expandUnchanged: allLines,
      expansionLineCount: 20,
      collapsedContextThreshold: 6,
      preferredHighlighter: 'shiki-js',
      maxLineDiffLength: 1400,
      tokenizeMaxLineLength: 5000,
      tokenizeMaxLength: 1_200_000,
      // Match our CSS overrides and let CodeView measure its own default spacing.
      itemMetrics: { diffHeaderHeight: 40, lineHeight: codeLineHeight },
      layout: { paddingTop: 0, paddingBottom: 60, gap: 0 },
      ...(stored
        ? {
            initialScroll: {
              type: 'item' as const,
              id: stored.path,
              viewportOffset: -Math.min(stored.offset, 40),
            },
          }
        : null),
      searchOptions: { disableShortcuts: true },
      onSearchStateChange: (state) => setFinder(!!state),
      // Pierre commits the same selection immediately after the + callback. Open
      // the editor after that commit so a drag on + keeps its comment intent.
      onGutterUtilityClick: (range, ctx) => queueMicrotask(() => showSelection(range, ctx.item.id, true)),
      onLineSelected: (range, ctx) => showSelection(range, ctx.item.id),
      onItemCollapsedChange: (_, item) => fold(item.id, !!item.collapsed),
      loadDiffFiles: async (diff) => {
        const path = diff.name
        const file = sources.get(path)?.file
        if (!file) {
          throw new Error('File no longer exists.')
        }
        const data = await fetchPair({ ...query, path })
        if (data.kind !== 'text') {
          throw new Error(data.kind === 'unavailable' ? data.reason : 'Image file')
        }
        return sourcePair(file, data, list.base + ':' + list.head + ':' + path)
      },
    }),
    [
      theme,
      prefs.style,
      prefs.wrap,
      allLines,
      showSelection,
      fold,
      sources,
      stored,
      query,
      list.head,
      list.base,
      nav.tokens,
    ],
  )

  const find = () => viewer.current?.openSearch({ scope: 'all', mode: 'find' })
  function view(paths: Array<string>, v: boolean) {
    if (scope.kind !== 'full' || newer) {
      toast('Load the current full PR before marking files viewed.', true)
      return
    }
    const next = new Set(paths)
    if (!next.size) {
      return
    }
    const queryKey = fileQuery(refId, pr, fullPR).queryKey
    const apply = (old: FileList) => ({
      ...old,
      files: old.files.map((f) => (next.has(f.path) ? { ...f, viewed: v } : f)),
    })
    void optimistic(cache, queryKey, apply, () =>
      call('viewed', { ref: refId, head: pr.head, paths: [...next], viewed: v }),
    ).catch((error: unknown) => {
      choose((old) => {
        const updated = new Map(old)
        for (const path of next) {
          if (updated.get(path) === v) {
            updated.delete(path)
          }
        }
        return updated
      })
      toast('Could not sync viewed files. ' + err(error), true)
    })
    choose((old) => {
      const updated = new Map(old)
      for (const path of next) {
        updated.set(path, v)
      }
      return updated
    })
    if (v && next.size === 1 && next.has(currentRef.current)) {
      const i = list.files.findIndex((f) => f.path === currentRef.current)
      const file = list.files.slice(i + 1).find((f) => !f.viewed)
      if (file) {
        selectFile(file.path)
      }
    }
  }
  useCommand((name) => {
    if (tab !== 'files' || nav.covered || (name === 'diffEscape' && nav.inspecting)) {
      return
    }
    switch (name) {
      case 'nextFile':
        stepFile(1)
        break
      case 'prevFile':
        stepFile(-1)
        break
      case 'nextHunk':
        stepHunk(1)
        break
      case 'prevHunk':
        stepHunk(-1)
        break
      case 'split':
        save({ style: prefs.style === 'split' ? 'unified' : 'split' })
        break
      case 'viewed':
        if (scope.kind === 'full') {
          const path = currentRef.current
          view([path], !sources.get(path)?.file.viewed)
        }
        break
      case 'tree':
        setTree((v) => !v)
        break
      case 'filterFiles':
        if (!tree) {
          setTree(true)
          setTimeout(() => command('filterFiles'), 100)
        }
        break
      case 'find':
        find()
        break
      case 'diffEscape':
        if (tree && overlay()) {
          setTree(false)
        } else if (finder) {
          viewer.current?.closeSearch()
        } else if (highlight || chosen) {
          clear()
        } else {
          inbox()
        }
    }
  })
  const warnings = files.error?.message || list.viewedWarning
  return (
    <div className="diff-layout" ref={layout}>
      {tree && (
        <Tree
          items={list.files}
          current={current}
          select={(path) => {
            if (overlay()) {
              setTree(false)
            }
            selectFile(path)
          }}
          view={view}
          hide={() => setTree(false)}
        />
      )}
      <section
        className="diff-area"
        onPointerDownCapture={(e) => {
          textRoot.current = null
          if (e.button !== 0 || e.metaKey || e.ctrlKey) {
            return
          }
          const first = e.nativeEvent.composedPath()[0]
          if (!isElement(first) || !first.closest('[data-line]')) {
            return
          }
          const root = first.getRootNode()
          if (isShadowRoot(root) && root.host.matches('diffs-container')) {
            textRoot.current = root
          }
        }}
        onPointerCancel={() => {
          textRoot.current = null
        }}
        onPointerUpCapture={() => {
          const root = textRoot.current
          textRoot.current = null
          if (!root) {
            return
          }
          const block = selectedCode(root)
          if (block === 'mixed') {
            clear()
            toast('Select code from one side of the diff.', true)
          } else if (block) {
            showSelection(rangeFor(block), block.path)
          }
        }}
      >
        {rangeDialog && (
          <RangeDialog
            {...rangeDialog}
            close={() => setRangeDialog(undefined)}
            choose={(a) => {
              setRangeDialog(undefined)
              navigate(a, true)
              showSelection(rangeFor(a), a.path, true)
            }}
          />
        )}
        <Toolbar
          quick={nav.trigger}
          tree={tree}
          show={() => setTree(true)}
          find={find}
          step={stepHunk}
          bulk={(v) => {
            override(v ? 'folded' : 'expanded')
            choose(new Map())
            clear()
          }}
          allLines={allLines}
          setAll={setAll}
          showThreads={showThreads}
          setThreads={setThreads}
        />
        <ReviewComparison />
        {scope.kind === 'commit' && (
          <div className="notice info banner">
            <Info size={14} />
            <span className="grow">
              Single commit · Switch to the full PR to publish inline feedback.
            </span>
            <button type="button" className="link" onClick={() => setCommit()}>
              Full PR
            </button>
          </div>
        )}
        {list.truncated && (
          <div className="notice banner">
            <TriangleAlert size={14} />
            GitHub returned {list.files.length} of {list.total} changed files.
            <Link url={urlFor(pr, profile.host) + '/files'}>Open on GitHub</Link>
          </div>
        )}
        {warnings && <Failure compact error={warnings} retry={() => files.refetch()} />}
        <CodeView<Inlay>
          ref={viewer}
          className="code-view"
          items={items}
          options={opts}
          selectedLines={highlight}
          onSelectedLinesChange={select}
          onScroll={onScroll}
          renderCustomHeader={(item) => {
            const source = sources.get(item.id)
            return source ? (
              <Header
                key={item.id}
                source={source}
                folded={!!item.collapsed}
                toggle={() => fold(item.id, !item.collapsed)}
                view={(v) => view([item.id], v)}
                receive={updatePair}
                selectRange={
                  canSelectRange(source.file) ? () => setRangeDialog({ file: source.file }) : undefined
                }
              />
            ) : null
          }}
          renderAnnotation={(a, _info, item) => {
            const m = a.metadata,
              source = sources.get(item.id)
            if (!m || !source) {
              return null
            }
            if (m.empty) {
              return <Placeholder source={source} />
            }
            return (
              <div className="inlay" key={m.id}>
                {m.draft && <DraftCard draft={m.draft} inline />}
                {m.thread && <Thread data={m.thread} inline focus={jump?.thread === m.thread.id} />}
                {m.ci && (
                  <div className="notice">
                    <AlertCircle size={14} />
                    <span>
                      <strong>{m.ci.title || m.ci.level}</strong> {m.ci.message}
                    </span>
                  </div>
                )}
                {m.select && (
                  <Selection
                    key={JSON.stringify(m.select)}
                    anchor={m.select}
                    code={rawText(source, m.select)}
                    file={source.file}
                    expand={!!chosen?.comment}
                    changeRange={
                      canSelectRange(source.file)
                        ? () => setRangeDialog({ file: source.file, anchor: m.select })
                        : undefined
                    }
                    close={clear}
                  />
                )}
              </div>
            )
          }}
        />
      </section>
    </div>
  )
}
