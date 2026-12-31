import type { Attachment } from './surface'
import { createContext, useContext } from 'react'
import type { RefObject } from 'react'
import type { UseQueryResult } from '@tanstack/react-query'
import type {
  Activity,
  Anchor,
  CheckResult,
  Commit,
  Conversation,
  Draft,
  DiffScope,
  Pull,
  Ref,
} from '../shared/domain'
import type { useComparison } from './diff/useComparison'
import type { Result } from './api'

export type View = 'overview' | 'files' | 'discussion' | 'checks'
// Discussion is a deep link into Overview, including for existing ChatGPT tools.
export type OverviewTarget = { section: 'overview' | 'discussion' | 'unresolved'; thread?: string }
export type Jump = {
  path: string
  line?: number | undefined
  startLine?: number | undefined
  side?: Anchor['side'] | undefined
  thread?: string
  find?: boolean
  token?: number
}
export type FocusEditor = { draft?: Draft; anchor?: Anchor; code?: string; kind?: Draft['kind'] }
export type ReviewModel = Omit<ReturnType<typeof useComparison>, 'selectScope'> & {
  refId: Ref
  activeFileRef: RefObject<string | undefined>
  pr: Pull
  newer: Pull | undefined
  setScope: (scope: DiffScope) => void
  setCommit: (sha?: string) => void
  tab: View
  setTab: (tab: View) => void
  jump: Jump | undefined
  go: (target: Jump, scope?: DiffScope) => void
  chooseThread: (thread: Conversation) => void
  ask: (ctx: Attachment) => void
  finish: () => void
  editDraft: (d: FocusEditor) => void
  reattach: Draft | undefined
  moveDraft: (d?: Draft) => void
  local: Result<'local'>
  activity: UseQueryResult<Activity>
  checks: UseQueryResult<CheckResult>
  commits: UseQueryResult<Array<Commit>>
}
export const ReviewData = createContext<ReviewModel | null>(null)
export function useReview() {
  const data = useContext(ReviewData)
  if (!data) {
    throw new Error('Missing review provider.')
  }
  return data
}
export const anchorOf = (t: Conversation): Anchor | undefined =>
  t.line && !t.outdated ? { path: t.path, line: t.line, startLine: t.startLine, side: t.side } : undefined
export function snippet(fence: string, lang = '') {
  const delimiter = '`'.repeat(Math.max(3, ...(fence.match(/`+/g) || []).map((m) => m.length + 1)))
  return delimiter + lang + '\n' + fence.trimEnd() + '\n' + delimiter
}
export function codeAttachment(a: Anchor, sha: string, code: string, path = a.path): Attachment {
  const range = (a.startLine && a.startLine !== a.line ? a.startLine + '–' : '') + a.line
  return {
    anchor: a,
    label: path.split('/').at(-1) + ' · L' + range,
    text: [path + ' · ' + a.side + ' lines ' + range + ' at ' + sha, code ? snippet(code) : ''].join(
      '\n',
    ),
  }
}
