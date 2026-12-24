import { scopes } from '../../shared/inbox'
import { z } from 'zod'
import { repoName } from '../../shared/domain'
import { actor, decode, pageInfo, rollup } from './responses'
import type { InboxFilter, InboxPage, ListItem, Settings } from '../../shared/domain'
import type { GitHubHTTP } from './http'
import { login } from './http'

export const identity = `... on User {login} ... on Bot {login} ... on Team {slug organization{login}} ... on Mannequin {login}`
const requestsFields = `reviewRequests(first:50){nodes{requestedReviewer{${identity}}} pageInfo{hasNextPage}}`
export const fields = `id number title repository{nameWithOwner} state isDraft author{login} updatedAt createdAt comments{totalCount} reviewThreads{totalCount}
 reviewDecision additions deletions labels(first:10){nodes{name}}
 commits(last:1){nodes{commit{statusCheckRollup{state}}}}
 ${requestsFields}`
const requestedEvents = `timelineItems(itemTypes:[REVIEW_REQUESTED_EVENT, REVIEW_REQUEST_REMOVED_EVENT],last:50){
 nodes{ ... on ReviewRequestedEvent { __typename actor{login} requestedReviewer{${identity}} }
 ... on ReviewRequestRemovedEvent { __typename actor{login} requestedReviewer{${identity}} }}
 pageInfo {hasPreviousPage}}`
export const reviewer = z
  .object({
    slug: z.string().optional(),
    organization: z.object({ login: z.string() }).optional(),
    login: z.string().optional(),
  })
  .nullish()
const timelineEvent = z.object({ __typename: z.string(), actor, requestedReviewer: reviewer })
const request = z.object({ requestedReviewer: reviewer })
export const searchNode = z.object({
  id: z.string(),
  number: z.number().int().positive(),
  title: z.string(),
  repository: z.object({ nameWithOwner: repoName }),
  state: z.enum(['OPEN', 'MERGED', 'CLOSED']),
  isDraft: z.boolean(),
  author: actor,
  updatedAt: z.string(),
  createdAt: z.string(),
  comments: z.object({ totalCount: z.number() }),
  reviewThreads: z.object({ totalCount: z.number() }).optional(),
  reviewDecision: z.string().nullish(),
  additions: z.number(),
  deletions: z.number(),
  labels: z.object({ nodes: z.array(z.object({ name: z.string() }).nullable()) }),
  commits: rollup,
  reviewRequests: z.object({ nodes: z.array(request.nullable()), pageInfo }),
  timelineItems: z
    .object({
      nodes: z.array(timelineEvent.nullable()),
      pageInfo: z.object({ hasPreviousPage: z.boolean() }),
    })
    .optional(),
})
const search = z.object({
  search: z.object({ issueCount: z.number(), pageInfo, nodes: z.array(z.unknown()) }),
})
export function displayReviewer(r: z.infer<typeof reviewer>): string {
  return r?.slug && r.organization ? r.organization.login + '/' + r.slug : r?.login || ''
}
export function outstandingFrom(
  viewer: string,
  requests: Array<string>,
  timeline: Array<z.infer<typeof timelineEvent> | null>,
): Array<string> {
  const latest = new Map<string, string>()
  for (const e of timeline) {
    const to = displayReviewer(e?.requestedReviewer)
    if (!e || !to) {
      continue
    }
    if (e.__typename === 'ReviewRequestedEvent') {
      latest.set(to, e.actor?.login || '')
    } else {
      latest.delete(to)
    }
  }
  return requests.filter((r) => latest.get(r)?.toLowerCase() === viewer.toLowerCase())
}
export function toItem(pr: z.infer<typeof searchNode>, viewer: string): ListItem {
  const requested: Array<string> = pr.reviewRequests.nodes
    .map((node) => displayReviewer(node?.requestedReviewer))
    .filter(Boolean)
  return {
    id: pr.id,
    repo: pr.repository.nameWithOwner,
    number: pr.number,
    title: pr.title,
    state: pr.state === 'OPEN' ? 'open' : pr.state === 'MERGED' ? 'merged' : 'closed',
    draft: pr.isDraft,
    author: login(pr.author),
    updated: pr.updatedAt,
    created: pr.createdAt,
    comments: pr.comments.totalCount + (pr.reviewThreads?.totalCount || 0),
    checks: pr.commits.nodes[0]?.commit?.statusCheckRollup?.state || null,
    decision: pr.reviewDecision ?? null,
    additions: pr.additions,
    deletions: pr.deletions,
    labels: pr.labels.nodes.flatMap((l) => (l ? [l.name] : [])),
    requested,
    requestedByMe: pr.timelineItems
      ? outstandingFrom(viewer, requested, pr.timelineItems.nodes)
      : undefined,
  }
}
export function inboxQuery(filter: InboxFilter, prefs: Pick<Settings, 'orgs' | 'repos'>) {
  const { query: q, view } = filter
  const parts = ['is:pr', scopes[view]]
  if (
    !/(^|\s)(state:(open|closed)|is:(merged|unmerged|open|closed))\b/i.test(q) &&
    filter.state !== 'all'
  ) {
    parts.push('is:' + filter.state)
  }
  const scoped = /(^|\s)(repo|org|user):/i.test(q)
  if (!scoped) {
    parts.push(...prefs.repos.map((r) => 'repo:' + r), ...prefs.orgs.map((o) => 'org:' + o))
  }
  if (view === 'byme' && !scoped && !prefs.repos.length && !prefs.orgs.length) {
    parts.push('involves:@me')
  }
  if (q.trim()) {
    parts.push(q.trim())
  }
  if (!/(^|\s)sort:/i.test(q)) {
    parts.push('sort:' + filter.sort + '-' + filter.order)
  }
  return parts.filter(Boolean).join(' ')
}
export async function inbox(api: GitHubHTTP, filter: InboxFilter, prefs: Settings): Promise<InboxPage> {
  const by = filter.view === 'byme'
  const query = inboxQuery(filter, prefs)
  const result: Array<ListItem> = []
  let cursor: string | undefined = filter.cursor,
    total = 0,
    partial = false
  for (let page = 0; page < (by ? 3 : 1); page++) {
    const data = decode(
      search,
      await api.graphql(
        `query Inbox($query:String!, $cursor:String){
    search(type:ISSUE,query:$query,first:${by ? 20 : 35},after:$cursor){
        issueCount pageInfo{hasNextPage endCursor}
        nodes{... on PullRequest {${fields} ${by ? requestedEvents : ''}}}
    }
  }`,
        { query, cursor: cursor || null },
      ),
      'search results',
    )
    total = data.search.issueCount
    for (const raw of data.search.nodes) {
      if (!raw || typeof raw !== 'object' || !('number' in raw)) {
        continue
      }
      const node = decode(searchNode, raw, 'inbox entry')
      const item = toItem(node, api.viewer)
      if (node.reviewRequests.pageInfo.hasNextPage || node.timelineItems?.pageInfo.hasPreviousPage) {
        partial = true
      }
      if (!by || item.requestedByMe?.length) {
        result.push(item)
      }
    }
    cursor = data.search.pageInfo.hasNextPage ? (data.search.pageInfo.endCursor ?? undefined) : undefined
    if (result.length >= 10 || !cursor) {
      break
    }
  }
  return {
    items: result,
    cursor,
    more: Boolean(cursor),
    approxCount: by ? undefined : total,
    coverage: by
      ? 'Active requests you made, from the last 50 request events per PR. ' +
        (query.includes('involves:@me')
          ? 'Searching PRs you’re involved in. Set a repository or organization to widen coverage.'
          : 'Searching scoped PRs.') +
        (partial ? ' Some histories are incomplete.' : '')
      : undefined,
  }
}
