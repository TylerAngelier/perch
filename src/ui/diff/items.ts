import { useState } from 'react'
import type { CodeViewItem, DiffLineAnnotation } from '@pierre/diffs/react'
import type {
  Anchor,
  Annotation,
  ChangedFile,
  Conversation,
  Draft,
  FileData,
  FileList,
} from '../../shared/domain'
import { buildSource } from './model'
import type { Source } from './model'
export type Inlay = {
  thread?: Conversation
  draft?: Draft
  ci?: Annotation
  select?: Anchor
  empty?: boolean
  id: string
}
type Input = {
  list: FileList
  pairs: Map<string, FileData>
  whitespace: boolean
  inlays: Map<string, Array<DiffLineAnnotation<Inlay>>>
  collapsed: (file: ChangedFile) => boolean
}
type Row = { source: Source; signature: string; item: CodeViewItem<Inlay> }
type Snapshot = {
  input: Input
  rows: Map<string, Row>
  sources: Map<string, Source>
  items: Array<CodeViewItem<Inlay>>
}

// CodeView only replaces a row when its numeric version changes. Reuse
// unchanged rows and parsed patches without mutating refs during a render.
function reconcile(input: Input, previous?: Snapshot): Snapshot {
  const { list, pairs, whitespace, inlays, collapsed } = input
  const rows = new Map<string, Row>()
  const sources = new Map<string, Source>()
  const items: Array<CodeViewItem<Inlay>> = []
  for (const file of list.files) {
    const id = file.path
    const prior = previous?.rows.get(id)
    const data = pairs.get(id)
    let source = prior?.source
    if (
      !source ||
      previous?.input.whitespace !== whitespace ||
      source.file.patch !== file.patch ||
      source.file.blob !== file.blob ||
      source.file.status !== file.status ||
      source.file.oldPath !== file.oldPath ||
      source.data !== data
    ) {
      source = buildSource(file, data, whitespace, list.head + '-' + list.base)
    } else if (source.file !== file) {
      source = { ...source, file }
    }
    sources.set(id, source)
    const hidden = collapsed(file)
    const lines = inlays.get(id)
    const signature = hidden + JSON.stringify(lines)
    let item: CodeViewItem<Inlay>
    if (prior && prior.source === source && prior.signature === signature) {
      item = prior.item
    } else {
      const common = { id, version: (prior?.item.version ?? 0) + 1, collapsed: hidden }
      item = source.diff
        ? { ...common, type: 'diff', fileDiff: source.diff, ...(lines ? { annotations: lines } : null) }
        : {
            ...common,
            type: 'file',
            file: { name: id, contents: ' ', lang: 'text' },
            annotations: [{ lineNumber: 1, metadata: { empty: true, id: 'preview' } }],
          }
    }
    rows.set(id, { source, signature, item })
    items.push(item)
  }
  return { input, rows, sources, items }
}
export function useDiffItems(input: Input) {
  const [snapshot, update] = useState(() => reconcile(input))
  const prior = snapshot.input
  if (
    prior.list !== input.list ||
    prior.pairs !== input.pairs ||
    prior.inlays !== input.inlays ||
    prior.whitespace !== input.whitespace ||
    prior.collapsed !== input.collapsed
  ) {
    const next = reconcile(input, snapshot)
    update(next)
    return next
  }
  return snapshot
}
