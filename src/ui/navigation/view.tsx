import { codeTheme, codeLineHeight } from '../diff/appearance'
import { useEffectiveTheme } from '../surface'
import { useMemo } from 'react'
import type { RefObject } from 'react'
import { CodeView } from '@pierre/diffs/react'
import type { CodeViewHandle, CodeViewProps } from '@pierre/diffs/react'
import { useQuery } from '@tanstack/react-query'
import { FileText } from 'lucide-react'
import type { Ref } from '../../shared/domain'
import type { Destination, Location } from '../../shared/contracts/navigation'
import { call, err } from '../api'
import { Empty, Loading, Failure } from '../components'
import { useApp } from '../core'
import type { Interaction } from './tokens'
import { useTokens } from './tokens'
import { Reader } from './reader'
import { BrowseTree, useSource } from './queries'
import type { SearchMode } from './search'

export type ReaderHandle = CodeViewHandle<undefined, undefined>
type Options = NonNullable<CodeViewProps<undefined, undefined>['options']>
function Document({
  target,
  text,
  viewer,
  interact,
  top,
}: {
  target: Destination
  text: string
  viewer: RefObject<ReaderHandle | null>
  interact: Interaction
  top: number | undefined
}) {
  const { prefs, profile } = useApp()
  const theme = useEffectiveTheme(prefs.theme)
  const { path, line, sha } = target
  const items = useMemo(
    () => [
      {
        type: 'file' as const,
        id: path,
        file: {
          name: path,
          contents: text,
          cacheKey: JSON.stringify(['reader', profile.host, profile.login, sha, path]),
        },
      },
    ],
    [path, sha, text, profile.host, profile.login],
  )
  const tokens = useTokens(sha, sha, undefined, interact)
  const options = useMemo<Options>(
    () => ({
      ...tokens,
      theme: codeTheme,
      themeType: theme,
      preferredHighlighter: 'shiki-js',
      disableFileHeader: true,
      layout: { paddingTop: 8, paddingBottom: 60, gap: 0 },
      itemMetrics: { lineHeight: codeLineHeight },
      overflow: prefs.wrap ? 'wrap' : 'scroll',
      tokenizeMaxLength: 1_200_000,
      tokenizeMaxLineLength: 5000,
      initialScroll:
        top === undefined
          ? {
              type: 'line',
              id: path,
              lineNumber: line,
              side: undefined,
              viewportOffset: line === 1 ? 0 : 140,
            }
          : { type: 'position', position: top },
      searchOptions: { disableShortcuts: true },
    }),
    [line, path, tokens, top, theme, prefs.wrap],
  )
  return (
    <CodeView
      className="code-view"
      ref={viewer}
      items={items}
      options={options}
      selectedLines={
        line === 1 && target.column === 0 ? null : { id: path, range: { start: line, end: line } }
      }
    />
  )
}

export function ReadOnly({
  target,
  refId,
  open,
  back,
  forward,
  quick,
  review,
  interact,
  viewer,
  top,
  visit,
}: {
  target: Destination
  refId: Ref
  open: (where: Location) => void
  back: () => void
  forward: (() => void) | undefined
  quick: (m: SearchMode) => void
  review: () => void
  interact: Interaction
  viewer: RefObject<ReaderHandle | null>
  top: number | undefined
  visit: number
}) {
  const { toast, profile } = useApp()
  const file = { ref: refId, sha: target.sha, path: target.path }
  const source = useSource(file)
  const editor = useQuery({
    queryKey: ['canOpenEditor', profile.host, profile.login, file],
    queryFn: () => call('editorAvailable', file),
    staleTime: 0,
    networkMode: 'always',
  })
  const launch = () => void call('openEditor', file).catch((error: unknown) => toast(err(error), true))
  return (
    <Reader
      location={target}
      sidebar={<BrowseTree file={file} open={open} />}
      back={back}
      forward={forward}
      returnToReview={review}
      quick={quick}
      editor={editor.data ? launch : undefined}
    >
      {source.isPending ? (
        <Loading label="Opening file…" />
      ) : source.error ? (
        <Failure error={source.error} retry={() => source.refetch()} />
      ) : !source.data ? (
        <Empty icon={FileText} title="Empty file" detail="This file has no content at this revision." />
      ) : (
        <Document
          key={visit}
          target={target}
          text={source.data}
          viewer={viewer}
          interact={interact}
          top={top}
        />
      )}
    </Reader>
  )
}
