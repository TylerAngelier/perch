import { z } from 'zod'
import { key, shaSchema } from '../../shared/contracts/common'
import type { Settings } from '../../shared/contracts/settings'
import type { QueueState, Signal } from '../../shared/contracts/triageState'
import { scopes } from '../../shared/inbox'
import { detail, detailFields, facts } from './triageFacts'
import { decode, pageInfo } from './responses'
import type { GitHubHTTP } from './http'
import type { Files } from './files'
import { readReplies } from './feedback'

const match = z.object({ id: z.string(), updatedAt: z.string(), headRefOid: shaSchema })
const page = z.object({ issueCount: z.number(), pageInfo, nodes: z.array(match.nullable()) })
const who = z.object({ viewer: z.object({ login: z.string() }) })
const hydration = z.object({ nodes: z.array(z.unknown()) })
const searches = ['requested', 'mine', 'reviewed', 'involved'] as const
type Search = (typeof searches)[number]
type Hit = z.infer<typeof match> & { requested: boolean; involvedOnly: boolean }

async function discover(api: GitHubHTTP, prefs: Settings, guard: () => void) {
  const scope = [...prefs.repos.map((r) => 'repo:' + r), ...prefs.orgs.map((o) => 'org:' + o)]
  const hits = new Map<string, Hit>()
  const cursors = new Map<Search, string | null>(searches.map((q) => [q, null]))
  let incomplete = false
  // Search connections are capped by GitHub at 1,000 results per query.
  for (let round = 0; cursors.size && round < 10; round++) {
    guard()
    const keys = [...cursors.keys()]
    const args = keys.map((q) => '$' + q + ':String!,$' + q + 'Cursor:String').join(',')
    const aliases = keys
      .map(
        (q) => `${q}:search(type:ISSUE,query:$${q},first:100,after:$${q}Cursor){
   issueCount pageInfo{hasNextPage endCursor} nodes{... on PullRequest{id updatedAt headRefOid}}
  }`,
      )
      .join('\n')
    const variables: Record<string, string | null> = {}
    for (const q of keys) {
      variables[q] = ['is:pr', 'is:open', scopes[q], ...scope, 'sort:updated-desc'].join(' ')
      variables[q + 'Cursor'] = cursors.get(q) ?? null
    }
    const data = await api.graphql(
      'query InboxDiscovery(' + args + '){viewer{login} ' + aliases + '}',
      variables,
    )
    const viewer = decode(who, data, 'inbox account').viewer.login
    if (viewer.toLowerCase() !== api.auth) {
      throw new Error('GitHub account changed. Reconnect before syncing the inbox.')
    }
    const response = decode(z.record(z.string(), z.unknown()), data, 'inbox searches')
    for (const q of keys) {
      const { nodes, pageInfo, issueCount } = decode(page, response[q], 'inbox page')
      if (issueCount > 1000 || nodes.includes(null)) {
        incomplete = true
      }
      for (const node of nodes) {
        if (!node) {
          continue
        }
        const old = hits.get(node.id)
        hits.set(node.id, {
          ...node,
          requested: q === 'requested' || !!old?.requested,
          involvedOnly: q === 'involved' && (old?.involvedOnly ?? true),
        })
      }
      if (!pageInfo.hasNextPage) {
        cursors.delete(q)
      } else if (pageInfo.endCursor && pageInfo.endCursor !== cursors.get(q)) {
        cursors.set(q, pageInfo.endCursor)
      } else {
        incomplete = true
        cursors.delete(q)
      }
    }
  }
  return { hits, incomplete: incomplete || !!cursors.size }
}

const hydrate = `query InboxDetails($ids:[ID!]!,$viewer:String!){
 nodes(ids:$ids){... on PullRequest{${detailFields}}}
}`

const keyFor = (row: Signal) => [row.id, row.review?.commit, row.head].join('/')
export class WorkloadReader {
  private readonly api: GitHubHTTP
  private readonly files: Pick<Files, 'reviewSummary'>
  private refreshed = new Map<string, number>()
  private ignored = new Map<string, { at: number; updated: string; head: string }>()
  private attempts = new Map<string, number>()
  private summaries = new Map<string, Signal['stats'] | null>()
  constructor(api: GitHubHTTP, files: Pick<Files, 'reviewSummary'>) {
    this.api = api
    this.files = files
  }
  blockedUntil() {
    return this.api.pauseUntil('graphql')
  }

  async read(prefs: Settings, prior: QueueState, cancel: AbortSignal, manual = false) {
    const api = this.api
    const guard = () => {
      cancel.throwIfAborted()
      if (this.blockedUntil() > Date.now()) {
        throw new Error('GitHub quota is low. Inbox sync will resume after the rate limit resets.')
      }
    }
    const { hits, incomplete } = await discover(api, prefs, guard)
    const old = new Map(prior.items.map((i) => [i.id, i]))
    const needs: Array<string> = []
    const rows: Array<Signal> = []
    const toRead: Array<Signal> = []
    const now = Date.now()
    const previous = this.refreshed
    const refreshed = new Map<string, number>()
    const ignored = new Map<string, { at: number; updated: string; head: string }>()
    let partial = incomplete
    // An explicit pin or snooze keeps a PR tracked even when GitHub drops it
    // from search because a review request was cancelled or reassigned.
    const marked = new Set(Object.values(prior.marks).map((m) => m.nodeId))
    const tracked = new Set<string>()
    for (const [ref, mark] of Object.entries(prior.marks)) {
      const repo = ref.split('#')[0] || ''
      const relevant =
        (!prefs.repos.length && !prefs.orgs.length) ||
        prefs.repos.some((r) => r.toLowerCase() === repo) ||
        prefs.orgs.some((o) => repo.startsWith(o.toLowerCase() + '/'))
      if (relevant && !hits.has(mark.nodeId)) {
        tracked.add(mark.nodeId)
      }
    }
    needs.push(...tracked)
    for (const hit of hits.values()) {
      // An unchanged mention can be ruled out without refetching every
      // review and check. A request, a pin or any revision change bypasses it.
      const skip = this.ignored.get(hit.id)
      if (
        !manual &&
        hit.involvedOnly &&
        !marked.has(hit.id) &&
        skip &&
        now - skip.at < 300_000 &&
        skip.updated === hit.updatedAt &&
        skip.head === hit.headRefOid
      ) {
        ignored.set(hit.id, skip)
        continue
      }
      const cached = old.get(hit.id)
      const checked = previous.get(hit.id)
      if (
        !manual &&
        cached &&
        checked &&
        now - checked < 300_000 &&
        !cached.incomplete &&
        !cached.mine &&
        !prior.marks[key(cached)] &&
        cached.updated === hit.updatedAt &&
        cached.head === hit.headRefOid &&
        !!cached.request === hit.requested &&
        cached.finished
      ) {
        rows.push({ ...cached })
        refreshed.set(hit.id, checked)
      } else {
        needs.push(hit.id)
      }
    }
    // Dynamic checks and mergeability can change without a PR updatedAt change.
    for (let start = 0; start < needs.length; start += 30) {
      guard()
      const ids = needs.slice(start, start + 30)
      const { nodes } = decode(
        hydration,
        await api.graphql(hydrate, { ids, viewer: api.viewer }),
        'inbox pull requests',
      )
      if (nodes.length !== ids.length) {
        partial = true
      }
      for (const [index, node] of nodes.entries()) {
        const parsed = detail.safeParse(node)
        if (!parsed.success || parsed.data.id !== ids[index]) {
          partial = true
          continue
        }
        const p = parsed.data
        const hit = hits.get(p.id)
        const row = facts(p, api.viewer, !!hit?.requested)
        if (p.state !== 'OPEN') {
          if (marked.has(row.id)) {
            rows.push(row)
          }
          continue
        }
        if (
          hit?.involvedOnly &&
          !row.mine &&
          !row.review &&
          !row.request &&
          !row.requestedByMe?.length &&
          !marked.has(row.id)
        ) {
          if (!row.incomplete) {
            ignored.set(row.id, { at: now, updated: row.updated, head: row.head })
          }
          continue
        }
        const cached = old.get(row.id)
        if (p.reviewThreads?.totalCount) {
          if (
            !manual &&
            cached &&
            !cached.incomplete &&
            cached.updated === row.updated &&
            cached.head === row.head &&
            now - (previous.get(row.id) || 0) < 300_000
          ) {
            row.reply = cached.reply
            row.latestReply = cached.latestReply
            refreshed.set(row.id, previous.get(row.id) || now)
          } else {
            toRead.push(row)
          }
        }
        rows.push(row)
        if (!refreshed.has(row.id)) {
          refreshed.set(row.id, now)
        }
      }
    }
    await readReplies(api, toRead, guard)
    cancel.throwIfAborted()
    this.refreshed = refreshed
    this.ignored = ignored
    if (rows.some((i) => i.incomplete)) {
      partial = true
    }
    await this.summarize(rows, old, cancel)
    return {
      items: rows,
      warning: partial
        ? 'Some GitHub results or histories are incomplete. Narrow the scope or open a PR to check details.'
        : undefined,
    }
  }

  // GitHub exposes changed-file statistics only on individual REST comparisons.
  // Limit cold comparisons per sync and reuse immutable results by SHA on every other poll.
  private async summarize(rows: Array<Signal>, old: Map<string, Signal>, cancel: AbortSignal) {
    let budget = 6
    const pending: Array<Promise<void>> = []
    // Prioritize comparisons we have never attempted so a persistent error
    // on the first six PRs cannot starve all later rows.
    const priority = (row: Signal) => this.attempts.get(keyFor(row)) || 0
    const candidates = rows.filter((r) => r.review?.commit && r.head !== r.review.commit)
    const attempts = new Map<string, number>()
    for (const row of candidates.sort((a, b) => priority(a) - priority(b))) {
      const from = row.review?.commit
      if (row.state !== 'open' || !from || row.mine || from === row.head) {
        continue
      }
      const id = keyFor(row)
      const previous = old.get(row.id)
      if (previous?.head === row.head && previous.review?.commit === from && previous.stats) {
        row.stats = previous.stats
        continue
      }
      if (this.summaries.has(id)) {
        row.stats = this.summaries.get(id) ?? undefined
        continue
      }
      const last = this.attempts.get(id)
      if (last) {
        attempts.set(id, last)
      }
      if (!budget || this.api.pauseUntil('rest') > Date.now() || (last && Date.now() - last < 300_000)) {
        continue
      }
      cancel.throwIfAborted()
      budget--
      const ref = { repo: row.repo, number: row.number }
      pending.push(
        this.files
          .reviewSummary(ref, row.head, from)
          .then((stats) => {
            if (this.summaries.size >= 1000) {
              this.summaries.clear()
            }
            this.summaries.set(id, stats)
            row.stats = stats ?? undefined
          })
          .catch(() => {
            attempts.set(id, Date.now())
          }),
      )
      if (pending.length === 2) {
        await Promise.all(pending)
        pending.length = 0
      }
    }
    await Promise.all(pending)
    this.attempts = attempts
  }
}
