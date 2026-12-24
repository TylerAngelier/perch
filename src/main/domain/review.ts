import type { Verdict, Anchor, Draft } from '../../shared/domain'
export function anchorBody(a: Anchor) {
  const { path, line, side, startLine } = a
  return {
    path,
    line,
    side,
    ...(startLine && startLine < line ? { start_line: startLine, start_side: side } : null),
  }
}
export function prepareReview(
  head: string,
  verdict: Verdict,
  summary: string,
  drafts: Array<Draft>,
  own: boolean,
) {
  if (own && verdict !== 'COMMENT') {
    throw new Error('GitHub does not allow a decision on your own PR. Choose Comment.')
  }
  if (verdict === 'REQUEST_CHANGES' && !summary.trim()) {
    throw new Error('Add a summary to request changes.')
  }
  if (!summary.trim() && verdict === 'COMMENT' && !drafts.length) {
    throw new Error('Write a review summary or add an inline comment.')
  }
  const comments = new Map<string, ReturnType<typeof anchorBody> & { body: string }>()
  for (const d of drafts) {
    if (d.kind === 'note' || d.noteComparison || !d.anchor) {
      throw new Error('Private notes cannot be submitted.')
    }
    if (d.head !== head) {
      throw new Error('A draft belongs to a previous commit. Verify and reattach or remove it first.')
    }
    const data = anchorBody(d.anchor),
      id = JSON.stringify(data)
    const earlier = comments.get(id)
    const body = earlier ? earlier.body + '\n\n' + d.body : d.body
    comments.set(id, { ...data, body })
  }
  return { commit_id: head, event: verdict, body: summary, comments: [...comments.values()] }
}
