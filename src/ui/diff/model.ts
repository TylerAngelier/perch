import { processFile, parseDiffFromFile, hydratePartialDiff } from '@pierre/diffs'
import type { FileDiffMetadata, SelectedLineRange } from '@pierre/diffs'
import { patchSelection } from '../../shared/patch'
import type { Anchor, ChangedFile, FileData } from '../../shared/domain'

export type Source = {
  file: ChangedFile
  data?: FileData | undefined
  diff?: FileDiffMetadata | undefined
  why?: string
  warning?: string
}
export function generated(path: string) {
  return /(?:^|\/)(?:package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.ya?ml|bun\.lockb?|Cargo\.lock|composer\.lock|Gemfile\.lock|Pipfile\.lock|go\.sum|poetry\.lock|uv\.lock|vendor\/|dist\/|__snapshots__\/)|(?:\.min\.(?:css|js)|\.(?:map|snap|generated\.\w+)|\.(?:pb\.go|g\.cs))$/i.test(
    path,
  )
}
export const imagePath = (path: string) => /\.(png|jpg|jpeg|gif|webp|avif|bmp|ico)$/i.test(path)
export const diffSide = (side?: Anchor['side']) =>
  side === 'LEFT' ? ('deletions' as const) : ('additions' as const)
export function rangeFor(a: Anchor): SelectedLineRange {
  const side = diffSide(a.side)
  return { start: a.startLine || a.line, end: a.line, side, endSide: side }
}
export function toAnchor(path: string, range: SelectedLineRange): Anchor | null {
  if (range.side && range.endSide && range.side !== range.endSide) {
    return null
  }
  const start = Math.min(range.start, range.end)
  const line = Math.max(range.start, range.end)
  if (start <= 0) {
    return null
  }
  return {
    path,
    line,
    startLine: start === line ? undefined : start,
    side: (range.side || range.endSide) === 'deletions' ? 'LEFT' : 'RIGHT',
  }
}
export function rawText(source: Source, a: Anchor) {
  const start = a.startLine || a.line
  if (source.data?.kind === 'text') {
    return (a.side === 'LEFT' ? source.data.before : source.data.after)
      .split('\n')
      .slice(start - 1, a.line)
      .join('\n')
      .replaceAll('\r', '')
      .slice(0, 45_000)
  }
  return patchSelection(source.file.patch, a)
}
export function sourcePair(
  file: ChangedFile,
  data: Extract<FileData, { kind: 'text' }>,
  cacheKey: string,
) {
  return {
    oldFile: { name: file.oldPath || file.path, contents: data.before, cacheKey: 'a:' + cacheKey },
    newFile: { name: file.path, contents: data.after, cacheKey: 'b:' + cacheKey },
  }
}
function partial(f: ChangedFile, cacheKey: string) {
  if (!f.patch) {
    return
  }
  // The REST API supplies a hunk stream. Supply inert headers so paths with spaces,
  // tabs, Unicode or literal newlines cannot be parsed as additional diff headers.
  const old = f.status === 'added' ? '/dev/null' : 'a/base'
  const next = f.status === 'removed' ? '/dev/null' : 'b/base'
  const mode =
    f.status === 'added'
      ? 'new file mode 100644\n'
      : f.status === 'removed'
        ? 'deleted file mode 100644\n'
        : ''
  const text =
    'diff --git a/base b/base\n' + mode + '--- ' + old + '\n+++ ' + next + '\n' + f.patch + '\n'
  const diff = processFile(text, { cacheKey, isGitDiff: true, throwOnError: true })
  if (!diff?.hunks.length) {
    return
  }
  diff.name = f.path
  if (f.oldPath) {
    diff.prevName = f.oldPath
    diff.type = 'rename-changed'
  }
  if (f.status === 'added') {
    diff.type = 'new'
  }
  if (f.status === 'removed') {
    diff.type = 'deleted'
  }
  const adds = diff.hunks.reduce((n, h) => n + h.additionLines, 0)
  const dels = diff.hunks.reduce((n, h) => n + h.deletionLines, 0)
  return { diff, truncated: adds !== f.additions || dels !== f.deletions }
}
export function buildSource(
  file: ChangedFile,
  data: FileData | undefined,
  ws: boolean,
  id: string,
): Source {
  const source: Source = { file, data }
  if (data?.kind === 'image' || imagePath(file.path)) {
    return data?.kind === 'unavailable' ? { ...source, why: data.reason } : source
  }
  if (!file.patch && !file.additions && !file.deletions && file.oldPath && file.status === 'renamed') {
    return { ...source, why: 'Renamed without content changes' }
  }
  const cacheKey = JSON.stringify([id, file.blob, file.path, ws])
  let p
  try {
    p = partial(file, cacheKey)
  } catch {
    /* Fall back to a diff of the full file contents. */
  }
  if (p) {
    source.diff = p.diff
  }
  const truncated = !!p?.truncated
  if (data?.kind === 'unavailable') {
    if (source.diff) {
      source.warning = (truncated ? 'Incomplete patch. ' : '') + data.reason
    } else {
      source.why = data.reason
    }
    return source
  }
  if (!data) {
    if (truncated) {
      source.warning = 'GitHub sent a partial patch. Loading full contents…'
    }
    return source
  }
  const pair = sourcePair(file, data, cacheKey)
  if (p && !truncated && !ws) {
    if (p.diff.isPartial && (p.diff.type === 'change' || p.diff.type === 'rename-changed')) {
      try {
        source.diff = hydratePartialDiff('clone', p.diff, pair)
        return source
      } catch {
        /* The patch can be truncated. Rebuild from the pair below. */
      }
    } else {
      return source
    }
  }
  try {
    if (data.before === data.after) {
      return {
        ...source,
        diff: undefined,
        why:
          file.snapshot?.before &&
          file.snapshot.after &&
          file.snapshot.before.mode !== file.snapshot.after.mode
            ? 'File mode changed'
            : file.oldPath
              ? 'Renamed without content changes'
              : file.status === 'added'
                ? 'Empty file added'
                : file.status === 'removed'
                  ? 'Empty file deleted'
                  : 'The file contents are identical. Check the file mode or path.',
      }
    }
    const diff = parseDiffFromFile(
      file.status === 'added' ? null : pair.oldFile,
      file.status === 'removed' ? null : pair.newFile,
      { ignoreWhitespace: ws, context: 3, preferredDiffLib: '@pierre/patches' },
      true,
    )
    if (!diff.hunks.length && ws) {
      return { ...source, diff: undefined, why: 'Only whitespace changed' }
    }
    source.diff = diff
    if ((!file.patch && !file.snapshot) || truncated) {
      source.warning = 'Reconstructed from the file contents. GitHub omitted part or all of this patch.'
    }
  } catch {
    if (source.diff) {
      source.warning = 'Showing GitHub’s patch. Full context is unavailable.'
    } else {
      source.why = 'Could not render this file. View it on GitHub.'
    }
  }
  return source
}

export function parseLineRange(path: string, side: Anchor['side'], value: string): Anchor | undefined {
  const match = value.trim().match(/^L?([1-9]\d{0,8})(?:\s*[-–—:]\s*L?([1-9]\d{0,8}))?$/i)
  if (!match) {
    return
  }
  const a = Number(match[1]),
    b = Number(match[2] || match[1])
  return { path, side, startLine: a === b ? undefined : Math.min(a, b), line: Math.max(a, b) }
}
