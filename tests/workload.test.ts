import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { z } from 'zod'
import { WorkloadReader } from '../src/main/github/workload'
import { GitHubHTTP } from '../src/main/github/http'
import { detail, facts } from '../src/main/github/triageFacts'
import { defaults, key } from '../src/shared/domain'
import { freshQueue, reconcile, workloadView, updateMark } from '../src/main/domain/workload'
import { project } from '../src/main/domain/triage'

const head = 'a'.repeat(40)
const before = 'b'.repeat(40)
const repo = 'team/widget'
const pageInfo = { hasNextPage: false }
const empty = { nodes: [], pageInfo, issueCount: 0 }
const contexts = {
  checkRunCount: 2,
  checkRunCountsByState: [{ state: 'SUCCESS', count: 2 }],
  statusContextCountsByState: [],
  statusContextCount: 0,
  nodes: [{ id: 'check-1', completedAt: '2026-01-01' }],
}
const requestedReviewer = { login: 'viewer' }
const viewer = { login: 'viewer' }
const settings = { ...defaults, repos: [repo] }
const date = '2026-05-11T01:00:00Z'
const submittedAt = '2026-05-10T01:00:00Z'
const own = {
  nodes: [{ id: 'prior', commit: { oid: before }, submittedAt, viewerDidAuthor: true }],
  pageInfo: { hasPreviousPage: false },
}
function node(n: number) {
  return {
    id: 'pr-' + n,
    number: n,
    title: 'Changes ' + n,
    repository: { nameWithOwner: repo, viewerPermission: 'WRITE' },
    state: 'OPEN',
    isDraft: false,
    author: { login: 'author' },
    updatedAt: date,
    createdAt: date,
    comments: { totalCount: 0 },
    reviewThreads: { totalCount: 0 },
    reviewDecision: null,
    additions: 4,
    deletions: 1,
    labels: { nodes: [] },
    reviewRequests: { nodes: [{ id: 'req-' + n, requestedReviewer }], pageInfo },
    requests: {
      nodes: [{ id: 'event', createdAt: date, requestedReviewer, actor: { login: 'author' } }],
    },
    headRefOid: head,
    mergeStateStatus: 'CLEAN',
    mergeable: 'MERGEABLE',
    baseRef: { branchProtectionRule: null },
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { state: 'SUCCESS', contexts } } }] },
    own: { nodes: [], pageInfo: { hasPreviousPage: false } },
    opinions: empty,
  }
}
const read = (p: unknown) => facts(detail.parse(p), 'viewer', false)
const operation = z.object({ query: z.string(), variables: z.record(z.string(), z.unknown()) })
function fixture(t: TestContext, response: (op: z.infer<typeof operation>) => object, failFirst = 0) {
  const api = new GitHubHTTP('Viewer', async () => 'fixture', 'review.example.test')
  const calls: Array<string> = []
  let comparisons = 0
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    assert.equal(url, 'https://review.example.test/api/graphql')
    const op = operation.parse(JSON.parse(String(opts.body)))
    calls.push(op.query.split('(')[0] || '')
    const data = response(op)
    return 'arrayBuffer' in data ? data : Response.json({ data })
  })
  const reader = new WorkloadReader(api, {
    reviewSummary: async () => {
      comparisons++
      if (comparisons <= failFirst) {
        throw new Error('Unavailable')
      }
      return { commits: 2, total: 2, delta: { additions: 3, deletions: 1 } }
    },
  })
  const state = freshQueue('scope')
  const run = async (manual = false) => {
    const { items, warning } = await reader.read(settings, state, new AbortController().signal, manual)
    reconcile(state, items, settings.triage, Date.now(), Date.now(), warning)
    return workloadView(state, Date.now(), false)
  }
  return { run, calls, api, reader, state, comparisons: () => comparisons }
}

await test('paginate independent searches, coalesce overlaps and batch 123 PRs without per-PR hydration', async (t) => {
  const list = Array.from({ length: 123 }, (_, n) => node(n + 1))
  const { run, calls, comparisons } = fixture(t, ({ query, variables }) => {
    if (query.includes('InboxDiscovery')) {
      assert.match(String(variables.requested), /review-requested:@me repo:team\/widget/)
      if (variables.requestedCursor) {
        assert.equal(variables.requestedCursor, 'next')
        assert.ok(!('mine' in variables))
        return { viewer, requested: { nodes: list.slice(100), issueCount: 123, pageInfo } }
      }
      const overlap = { ...empty, nodes: list.slice(0, 3), issueCount: 3 }
      return {
        viewer,
        reviewed: overlap,
        involved: overlap,
        mine: empty,
        requested: {
          nodes: list.slice(0, 100),
          issueCount: 123,
          pageInfo: { hasNextPage: true, endCursor: 'next' },
        },
      }
    }
    assert.match(query, /InboxDetails/)
    const ids = z.array(z.string()).parse(variables.ids)
    assert.ok(ids.length <= 30)
    return { nodes: ids.map((id) => list.find((p) => p.id === id)) }
  })
  const first = await run()
  assert.equal(first.items.length, 123)
  assert.ok(first.items.every((i) => i.section === 'requested'))
  assert.equal(new Set(first.items.map(key)).size, 123)
  assert.equal(first.warning, undefined)
  assert.equal(calls.length, 7)
  calls.length = 0
  assert.equal((await run()).items.length, 123)
  assert.equal(calls.length, 2)
  assert.equal(comparisons(), 0)
})

await test('review identity, re-requests, reply pagination and incremental totals survive cache refresh', async (t) => {
  const pr = { ...node(9), own, reviewThreads: { totalCount: 45 } }
  const { run, comparisons, calls } = fixture(t, ({ query, variables }) => {
    if (query.includes('InboxDiscovery')) {
      const set = { ...empty, issueCount: 1, nodes: [pr] }
      return { viewer, requested: set, reviewed: set, involved: empty, mine: empty }
    }
    if (query.includes('InboxDetails')) {
      return { nodes: [pr] }
    }
    assert.match(query, /InboxReplies/)
    const previous = variables.c0 === 'prior'
    return {
      p0: {
        id: pr.id,
        reviewThreads: {
          pageInfo: previous
            ? { hasPreviousPage: false }
            : { hasPreviousPage: true, startCursor: 'prior' },
          nodes: [
            {
              isResolved: false,
              comments: {
                pageInfo: { hasPreviousPage: false },
                nodes: [
                  { id: 'c', createdAt: submittedAt, viewerDidAuthor: previous },
                  {
                    id: 'reply',
                    createdAt: date,
                    viewerDidAuthor: false,
                    replyTo: { viewerDidAuthor: previous },
                  },
                ],
              },
            },
          ],
        },
      },
    }
  })
  const { items, warning } = await run()
  assert.equal(warning, undefined)
  const row = items[0]
  assert.equal(row?.section, 'back')
  assert.equal(row?.action, 'changes')
  assert.match(row?.reason || '', /Review requested again · Replied/)
  assert.equal(row?.baseline?.from, before)
  assert.equal(row?.stats?.delta?.additions, 3)
  assert.equal(calls.length, 4)
  await run(true)
  assert.equal(comparisons(), 1)
})

await test('tracked pins and snoozes hydrate even if they leave search, and a closed item leaves the queue', async (t) => {
  let pass = 0
  const pr = node(8)
  const { run, state } = fixture(t, ({ query, variables }) => {
    if (query.includes('InboxDiscovery')) {
      pass++
      return {
        viewer,
        requested: pass === 1 ? { ...empty, nodes: [pr] } : empty,
        mine: empty,
        involved: empty,
        reviewed: empty,
      }
    }
    assert.deepEqual(variables.ids, [pr.id])
    if (pass === 2) {
      return { nodes: [null] }
    }
    return {
      nodes: [pass === 1 ? pr : { ...pr, state: pass === 4 ? 'CLOSED' : 'OPEN', reviewRequests: empty }],
    }
  })
  await run()
  updateMark(state, { ref: { repo, number: 8 }, pin: true }, Date.now())
  assert.match((await run()).warning || '', /incomplete/)
  assert.equal((await run()).items[0]?.pinned, true)
  assert.equal((await run()).items.length, 0)
  assert.deepEqual(state.marks, {})
})

await test('partial search pages are labeled, mismatched logins reject the refresh and quota preserves foreground access', async (t) => {
  let pass = 0
  const { run, reader, calls } = fixture(t, () => {
    pass++
    const batch = { viewer, mine: empty, requested: empty, reviewed: empty, involved: empty }
    if (pass === 1) {
      return { ...batch, requested: { ...empty, issueCount: 1201, pageInfo: { hasNextPage: true } } }
    }
    if (pass === 2) {
      return { ...batch, viewer: { login: 'another' } }
    }
    return Response.json(
      { data: batch },
      {
        headers: {
          'x-ratelimit-remaining': '12',
          'x-ratelimit-reset': String(Math.floor(Date.now() / 1000) + 500),
        },
      },
    )
  })
  assert.match((await run()).warning || '', /incomplete/)
  await assert.rejects(run(), /account changed/)
  await run()
  assert.ok(reader.blockedUntil() > Date.now())
  await assert.rejects(run(), /quota is low/)
  assert.equal(calls.length, 3)
})

await test('incomplete or stale check data cannot mark a PR ready or release CI snoozes', () => {
  const pr = { ...node(7), author: viewer, reviewRequests: empty }
  assert.equal(project(read(pr)).section, 'ready')
  const checked = (oid: string, c: unknown, state = 'SUCCESS') =>
    read({ ...pr, commits: { nodes: [{ commit: { oid, statusCheckRollup: { state, contexts: c } } }] } })
  assert.equal(checked(before, contexts).checksVerified, false)
  assert.equal(checked(head, null).checksVerified, false)
  assert.equal(checked(head, { ...contexts, checkRunCount: 3 }, 'FAILURE').finished, false)
  for (const row of [
    checked(before, contexts),
    checked(head, null),
    read({ ...pr, reviewDecision: undefined }),
    read({ ...pr, baseRef: null }),
    read({ ...pr, baseRef: null, reviewDecision: 'APPROVED' }),
    read({ ...pr, mergeStateStatus: 'UNKNOWN' }),
    read({ ...pr, opinions: { ...empty, pageInfo: { hasNextPage: true } } }),
  ]) {
    assert.equal(project(row).section, 'waiting')
  }
  const approval = { id: 'approval', submittedAt, state: 'APPROVED' }
  assert.equal(read({ ...pr, opinions: { ...empty, nodes: [approval] } }).approval?.id, 'approval')
  assert.equal(
    project(read({ ...pr, opinions: { ...empty, nodes: [{ ...approval, state: 'CHANGES_REQUESTED' }] } }))
      .section,
    'attention',
  )
})

await test('only active direct requests or matching team search membership populate Needs my review', () => {
  const pr = {
    ...node(8),
    reviewRequests: {
      nodes: [{ id: 'team1', requestedReviewer: { slug: 'api', organization: { login: 'org' } } }],
      pageInfo,
    },
  }
  const parsed = detail.parse(pr)
  assert.equal(facts(parsed, 'viewer', false).request, undefined)
  assert.equal(facts(parsed, 'viewer', true).request?.team, 'org/api')
  assert.equal(
    facts(detail.parse({ ...pr, own: { ...own, pageInfo: { hasPreviousPage: true } } }), 'viewer', true)
      .review,
    undefined,
  )
})

await test('multiple teams never borrow another reviewer’s request event', () => {
  const teams = ['other', 'mine'].map((slug) => ({
    id: slug,
    requestedReviewer: { slug, organization: { login: 'org' } },
  }))
  const pr = {
    ...node(12),
    reviewRequests: { nodes: teams, pageInfo },
    requests: { nodes: teams.map((r, i) => ({ ...r, createdAt: i === 0 ? submittedAt : date })) },
    own: { ...own, nodes: own.nodes.map((r) => ({ ...r, commit: { oid: head } })) },
  }
  const known = facts(detail.parse({ ...pr, viewerLatestReviewRequest: { id: 'mine' } }), 'viewer', true)
  assert.equal(known.request?.team, 'org/mine')
  assert.equal(project(known).section, 'back')
  const ambiguous = facts(detail.parse(pr), 'viewer', true)
  assert.equal(ambiguous.request?.at, undefined)
  assert.equal(project(ambiguous).section, 'requested')
  assert.equal(project(ambiguous).reason, 'Requested your team')
})

await test('unrelated involvement is cached briefly, and a new request immediately bypasses it', async (t) => {
  let direct = false
  const pr = node(19)
  const set = { ...empty, nodes: [pr] }
  const { calls, run } = fixture(t, ({ query }) =>
    query.includes('InboxDiscovery')
      ? { viewer, involved: set, mine: empty, requested: direct ? set : empty, reviewed: empty }
      : { nodes: [direct ? pr : { ...pr, reviewRequests: empty }] },
  )
  assert.equal((await run()).items.length, 0)
  assert.equal(calls.length, 2)
  assert.equal((await run()).items.length, 0)
  assert.equal(calls.length, 3)
  direct = true
  assert.equal((await run()).items[0]?.section, 'requested')
  assert.equal(calls.length, 5)
})

await test('six failed comparisons cannot starve the remaining incremental totals', async (t) => {
  const nodes = Array.from({ length: 7 }, (_, n) => ({ ...node(n + 1), own }))
  const { run, comparisons } = fixture(
    t,
    ({ query }) =>
      query.includes('InboxDiscovery')
        ? { viewer, involved: empty, mine: empty, requested: empty, reviewed: { ...empty, nodes } }
        : { nodes },
    6,
  )
  assert.ok((await run()).items.every((row) => !row.stats))
  assert.equal(comparisons(), 6)
  assert.equal((await run()).items.find((row) => row.number === 7)?.stats?.commits, 2)
  assert.equal(comparisons(), 7)
})
