import type { Anchor, ChangedFile, DiffScope } from './domain'
// GitHub sometimes returns just the first hunks of a large change.
export function completePatch(file: ChangedFile) {
  if (!file.patch?.startsWith('@@ ')) {
    return false
  }
  let adds = 0,
    dels = 0
  for (const line of file.patch.split('\n')) {
    if (line.startsWith('+')) {
      adds++
    } else if (line.startsWith('-')) {
      dels++
    }
  }
  return adds === file.additions && dels === file.deletions
}

export function insidePatch(patch: string | undefined, a: Anchor) {
  if (!patch) {
    return false
  }
  const start = a.startLine || a.line
  if (start > a.line) {
    return false
  }
  let line: number | undefined,
    found = false
  for (const text of patch.split('\n')) {
    if (text.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
      if (found) {
        return false
      }
      line = m ? Number(m[a.side === 'LEFT' ? 1 : 2]) : undefined
      continue
    }
    if (line === undefined || text[0] === '\\' || !text.length) {
      continue
    }
    if (text[0] === ' ' || text[0] === (a.side === 'LEFT' ? '-' : '+')) {
      if (line === start) {
        found = true
      }
      if (line === a.line) {
        return found
      }
      line++
    }
  }
  return false
}

export function patchSelection(patch: string | undefined, a: Anchor) {
  const start = a.startLine || a.line
  let n = 0
  const lines: Array<string> = []
  for (const row of (patch || '').split('\n')) {
    const header = row.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/)
    if (header) {
      n = Number(header[a.side === 'LEFT' ? 1 : 2])
      continue
    }
    if (row[0] !== ' ' && row[0] !== (a.side === 'LEFT' ? '-' : '+')) {
      continue
    }
    if (n >= start && n <= a.line) {
      lines.push(row.slice(1).replace(/\r$/, ''))
    }
    if (n >= a.line) {
      break
    }
    n++
  }
  return lines.join('\n').slice(0, 45_000)
}

// The old side of an incremental diff is a reviewed head, not the PR base.
// Only current-side coordinates can be shared between these two patches.
export function canAnchor(scope: DiffScope, fullFile: ChangedFile | undefined, a: Anchor) {
  return (
    scope.kind !== 'commit' &&
    (scope.kind === 'full' || a.side === 'RIGHT') &&
    fullFile?.path === a.path &&
    insidePatch(fullFile.patch, a)
  )
}
