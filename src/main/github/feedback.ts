import { z } from 'zod'
import type { Signal } from '../../shared/contracts/triageState'
import { decode } from './responses'
import type { GitHubHTTP } from './http'

const comment = z.object({
  id: z.string(),
  createdAt: z.string(),
  viewerDidAuthor: z.boolean(),
  replyTo: z.object({ viewerDidAuthor: z.boolean() }).nullish(),
})
const previous = z.object({ hasPreviousPage: z.boolean(), startCursor: z.string().nullish() })
const thread = z.object({
  isResolved: z.boolean(),
  comments: z.object({ nodes: z.array(comment.nullable()), pageInfo: previous }),
})
const page = z.object({
  id: z.string(),
  reviewThreads: z.object({ nodes: z.array(thread.nullable()), pageInfo: previous }),
})
const replies = z.record(z.string(), page.nullable())

function applyThread(s: Signal, t: z.infer<typeof thread>) {
  let participated = false
  let last: Signal['reply']
  for (const c of t.comments.nodes) {
    if (!c) {
      s.incomplete = true
      continue
    }
    if (c.viewerDidAuthor) {
      participated = true
      if (last) {
        last.pending = false
      }
    } else if (participated || c.replyTo?.viewerDidAuthor) {
      last = { id: c.id, at: Date.parse(c.createdAt), pending: !t.isResolved }
    }
  }
  if (t.comments.pageInfo.hasPreviousPage && !participated) {
    s.incomplete = true
  }
  // A resolved thread may have a newer reply than an unanswered one.
  // Keep the newest pending one in the queue, preferring a later event
  // for a reply snooze even when the thread was subsequently resolved.
  if (last) {
    if (!s.latestReply || last.at > s.latestReply.at) {
      s.latestReply = { id: last.id, at: last.at }
    }
    if (
      !s.reply ||
      (last.pending && !s.reply.pending) ||
      (last.pending === s.reply.pending && last.at > s.reply.at)
    ) {
      s.reply = last
    }
  }
}

// Paginate threads independently, batching cursors in aliases to avoid a
// request per PR. A truncated comment history is never treated as complete.
export async function readReplies(api: GitHubHTTP, rows: Array<Signal>, guard: () => void) {
  const pending = rows.map((s) => ({ s, cursor: null as string | null }))
  for (let i = 0; pending.length && i < 40; i++) {
    guard()
    const batch = pending.splice(0, 10)
    const params = batch.map((_, n) => '$id' + n + ':ID!,$c' + n + ':String').join(',')
    const fields = batch
      .map(
        (_, n) => `p${n}:node(id:$id${n}){... on PullRequest{
   id reviewThreads(last:40,before:$c${n}){
     nodes{isResolved comments(last:20){nodes{id createdAt viewerDidAuthor replyTo{viewerDidAuthor}} pageInfo{hasPreviousPage}}}
     pageInfo{hasPreviousPage startCursor}
   }
  }}`,
      )
      .join('\n')
    const variables: Record<string, string | null> = {}
    batch.forEach(({ s, cursor }, n) => {
      variables['id' + n] = s.id
      variables['c' + n] = cursor
    })
    const response = decode(
      replies,
      await api.graphql('query InboxReplies(' + params + '){' + fields + '}', variables),
      'reply history',
    )
    for (const [n, { s, cursor }] of batch.entries()) {
      const value = response['p' + n]
      if (!value || value.id !== s.id) {
        s.incomplete = true
        continue
      }
      const { nodes, pageInfo } = value.reviewThreads
      for (const node of nodes) {
        if (node) {
          applyThread(s, node)
        } else {
          s.incomplete = true
        }
      }
      if (pageInfo.hasPreviousPage) {
        if (!pageInfo.startCursor || cursor === pageInfo.startCursor) {
          s.incomplete = true
        } else {
          pending.push({ s, cursor: pageInfo.startCursor })
        }
      }
    }
  }
  for (const { s } of pending) {
    s.incomplete = true
  }
}
