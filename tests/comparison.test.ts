import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { Publisher } from '../src/main/application/publisher'
import { ReviewTools } from '../src/main/codex/tools'
import { githubWrites } from '../src/main/github/write'
import { Files } from '../src/main/github/files'
import { GitHubHTTP } from '../src/main/github/http'
import { activity, pull } from '../src/main/github/pull'
import { Store } from '../src/main/storage/store'
import { parseReply, operations } from '../src/shared/contracts/ipc'
import type { Conversation, FileList, Post } from '../src/shared/domain'
import {
  myReviews,
  previousFeedback,
  reviewScope,
  visibleDraft,
  visibleThread,
} from '../src/shared/reviews'
import { canAnchor } from '../src/shared/patch'
import { codeAttachment } from '../src/ui/reviewContext'

const head = 'a'.repeat(40),
  base = 'b'.repeat(40),
  from = 'c'.repeat(40)
const left = '1'.repeat(40),
  right = '2'.repeat(40),
  blob = '3'.repeat(40),
  blob2 = '4'.repeat(40)
const ref = { repo: 'acme/reviews', number: 6 }
const scope = { kind: 'since-review', from, reviewId: 'PRR_1' } as const
const file = {
  filename: 'src/a.ts',
  sha: blob,
  status: 'modified',
  patch: '@@ -1 +1 @@\n-old\n+new',
  additions: 1,
  deletions: 1,
}
const post: Post = {
  id: scope.reviewId,
  dbid: 1,
  author: 'me',
  body: 'Please retry',
  date: '2026-01-10',
  submittedAt: '2026-01-13T20:00:00Z',
  url: '',
  canEdit: false,
  canDelete: false,
  kind: 'review',
  state: 'CHANGES_REQUESTED',
  commit: from,
  viewerDidAuthor: true,
}
const pageInfo = { hasNextPage: false }

await test('the viewer’s latest submitted review wins by submission time, including dismissed and comment reviews', () => {
  const earlier = {
    ...post,
    id: 'earlier',
    date: '2026-01-12',
    submittedAt: '2026-01-12',
    state: 'DISMISSED',
  }
  const newest = {
    ...post,
    id: 'missing',
    submittedAt: '2026-01-15',
    state: 'COMMENTED',
    commit: undefined,
  }
  const data = {
    posts: [
      earlier,
      post,
      newest,
      { ...newest, kind: 'issue' as const },
      { ...newest, state: 'PENDING' },
      { ...newest, viewerDidAuthor: false },
      { ...newest, submittedAt: undefined },
      { ...newest, submittedAt: 'invalid' },
    ],
    threads: [],
    warnings: [],
  }
  assert.deepEqual(
    myReviews(data).map((p) => p.id),
    ['missing', scope.reviewId, 'earlier'],
  )
  assert.equal(reviewScope(myReviews(data)[0]), undefined)
  assert.deepEqual(reviewScope(myReviews(data)[1]), scope)
  assert.deepEqual(myReviews({ ...data, incompleteReviews: true }), [])
})

await test('review history paginates and retains exact thread membership, with no fallback on an incomplete page', async (t) => {
  const api = new GitHubHTTP('me', async () => 'fixture')
  let fail = false
  t.mock.method(globalThis, 'fetch', async (_url: string, opts: RequestInit) => {
    const body = String(opts.body)
    const inline = {
      id: 'C_1',
      databaseId: 2,
      author: { login: 'me' },
      createdAt: '2026-01-11',
      url: '',
      body: 'Retry?',
      pullRequestReview: { id: scope.reviewId },
      originalCommit: { oid: from },
    }
    const row = {
      ...inline,
      id: scope.reviewId,
      createdAt: post.date,
      submittedAt: post.submittedAt,
      viewerDidAuthor: true,
      state: 'APPROVED',
      commit: { oid: from },
    }
    const next = body.includes('cursor2')
    if (body.includes('reviews(')) {
      assert.match(body, /submittedAt viewerDidAuthor/)
      if (next && fail) {
        return Response.json({ errors: [{ message: 'Review failure' }] })
      }
    }
    return Response.json({
      data: {
        repository: {
          pullRequest: {
            reviews: {
              nodes: next ? [row] : [],
              pageInfo: next ? pageInfo : { hasNextPage: true, endCursor: 'cursor2' },
            },
            comments: { nodes: [], pageInfo },
            reviewThreads: {
              nodes: [
                {
                  id: 'T_1',
                  path: file.filename,
                  diffSide: 'RIGHT',
                  line: 1,
                  originalLine: 1,
                  isOutdated: false,
                  isResolved: false,
                  viewerCanResolve: true,
                  viewerCanUnresolve: false,
                  comments: { nodes: [inline], pageInfo },
                },
              ],
              pageInfo,
            },
          },
        },
      },
    })
  })
  const result = parseReply('activity', await activity(api, ref))
  assert.deepEqual(reviewScope(myReviews(result)[0]), scope)
  assert.equal(result.threads[0]?.comments[0]?.reviewId, scope.reviewId)
  fail = true
  assert.equal((await activity(api, ref)).incompleteReviews, true)
})

function fixture(
  t: TestContext,
  respond: (path: string) => Response | ReturnType<typeof tree> | ReturnType<typeof compare>,
) {
  const dir = mkdtempSync(join(tmpdir(), 'perch-comparison-'))
  const store = new Store(dir)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const api = new GitHubHTTP('reviewer', async () => 'fixture')
  const calls: Array<string> = []
  const repo = { full_name: ref.repo, permissions: { push: false }, allow_squash_merge: true }
  const pr = {
    number: ref.number,
    node_id: 'pr',
    title: 'Retry policy',
    body: '',
    created_at: post.date,
    updated_at: post.date,
    additions: 1,
    deletions: 1,
    commits: 1,
    comments: 1,
    review_comments: 1,
    labels: [],
    assignees: [],
    changed_files: 1,
    head: { ref: 'feature', repo, sha: head },
    base: { ref: 'main', repo, sha: base },
    state: 'open',
    user: { login: 'writer' },
  }
  t.mock.method(globalThis, 'fetch', async (url: string, opts: RequestInit) => {
    const path = url.split('/repos/' + ref.repo + '/')[1] || new URL(url).pathname
    calls.push(path)
    assert.equal(opts.method, 'GET')
    if (path === 'pulls/6') {
      return Response.json(pr)
    }
    if (path.startsWith('compare/' + base + '...' + from)) {
      return Response.json(compare(base, [file]))
    }
    if (path === 'git/commits/' + from) {
      return Response.json({ sha: from, tree: { sha: left } })
    }
    if (path === 'git/commits/' + head) {
      return Response.json({ sha: head, tree: { sha: right } })
    }
    const result = respond(path)
    return 'arrayBuffer' in result ? result : Response.json(result)
  })
  const files = new Files(api, store)
  const list = async () => parseReply('files', await files.withViews(ref, head, base, scope))
  return { files, list, calls, pr, api, store }
}
function compare(start: string, files: Array<typeof file>, ancestor = start) {
  return { base_commit: { sha: start }, merge_base_commit: { sha: ancestor }, total_commits: 2, files }
}
function tree(
  sha: string,
  entries: Array<{ path: string; sha: string; mode?: string; type?: string }>,
  truncated = false,
) {
  return { sha, tree: entries.map((e) => ({ mode: '100644', type: 'blob', ...e })), truncated }
}
await test('linear review uses the reviewed SHA, no viewed-state request and loads rename contents on demand', async (t) => {
  const renamed = { ...file, status: 'renamed', previous_filename: file.filename, filename: 'src/b.ts' }
  const { list, files, calls } = fixture(t, (path) => {
    if (path === 'compare/' + from + '...' + head + '?per_page=1') {
      return compare(from, [renamed, { ...file, filename: 'new.ts' }])
    }
    if (path === 'contents/src/a.ts?ref=' + from) {
      return new Response('old')
    }
    if (path === 'contents/src/b.ts?ref=' + head) {
      return new Response('new')
    }
    return assert.fail(path)
  })
  assert.deepEqual(parseReply('reviewSummary', await files.reviewSummary(ref, head, from)), {
    commits: 2,
    total: 2,
    delta: { additions: 2, deletions: 2 },
  })
  assert.equal(calls.length, 1)
  const data = await list()
  assert.equal(data.base, from)
  assert.deepEqual(data.comparison, { method: 'compare', commits: 2 })
  assert.deepEqual(
    data.files.map((f) => f.previouslyChanged),
    [true, false],
  )
  assert.equal(calls.length, 3)
  assert.deepEqual(await files.pair(ref, head, base, 'src/b.ts', scope), {
    kind: 'text',
    before: 'old',
    after: 'new',
  })
  assert.equal(calls.length, 5)
  await assert.rejects(files.pair(ref, head, base, 'unrelated', scope), /not in/)
  assert.throws(() =>
    operations.files.input.parse({ ref, head, base, scope: { ...scope, from: '../other' } }),
  )
})

await test('transient failures retry the direct comparison without walking trees', async (t) => {
  let attempt = 0
  const { files, list, calls } = fixture(t, (path) => {
    assert.match(path, /^compare\//)
    if (++attempt === 1) {
      return new Response('unavailable', { status: 503 })
    }
    if (attempt === 2) {
      throw new Error('Offline')
    }
    return compare(from, [file])
  })
  await assert.rejects(files.reviewSummary(ref, head, from))
  await assert.rejects(list())
  assert.equal((await list()).comparison?.method, 'compare')
  assert.equal(attempt, 3)
  assert.ok(!calls.some((c) => c.startsWith('git/')))
})

for (const reason of ['rewritten', 'capped', 'unavailable'] as const) {
  await test(
    reason + ' comparisons use immutable trees and raw blobs, including mode changes and removed paths',
    async (t) => {
      const { list, files, calls } = fixture(t, (path) => {
        if (path.startsWith('compare/')) {
          if (reason === 'unavailable') {
            return new Response('', { status: 404 })
          }
          return reason === 'capped'
            ? compare(
                from,
                Array.from({ length: 300 }, () => file),
              )
            : compare(from, [file], base)
        }
        if (path === 'git/trees/' + left + '?recursive=1') {
          return tree(left, [
            { path: 'gone', sha: blob },
            { path: 'edit', sha: blob },
            { path: 'mode', sha: blob },
            { path: 'same', sha: blob },
          ])
        }
        if (path === 'git/trees/' + right + '?recursive=1') {
          return tree(right, [
            { path: 'added', sha: blob2 },
            { path: 'edit', sha: blob2 },
            { path: 'mode', sha: blob, mode: '100755' },
            { path: 'same', sha: blob },
          ])
        }
        if (path === 'git/blobs/' + blob) {
          return new Response('before')
        }
        if (path === 'git/blobs/' + blob2) {
          return new Response('after')
        }
        return assert.fail(path)
      })
      assert.equal(await files.reviewSummary(ref, head, from), null)
      assert.equal(calls.length, 1, 'The banner must not walk file trees')
      const result = await list()
      assert.equal(result.comparison?.method, 'snapshots')
      assert.equal(result.comparison?.commits, reason === 'capped' ? 2 : undefined)
      assert.deepEqual(
        result.files.map((f) => [f.path, f.status]),
        [
          ['added', 'added'],
          ['edit', 'modified'],
          ['gone', 'removed'],
          ['mode', 'modified'],
        ],
      )
      assert.equal(calls.filter((p) => p.includes('/blobs/')).length, 0)
      assert.deepEqual(await files.pair(ref, head, base, 'edit', scope), {
        kind: 'text',
        before: 'before',
        after: 'after',
      })
      assert.deepEqual(await files.pair(ref, head, base, 'gone', scope), {
        kind: 'text',
        before: 'before',
        after: '',
      })
    },
  )
}

await test('a truncated recursive tree is discarded, unchanged subtrees are skipped, incomplete walks fail closed', async (t) => {
  let fail = true
  const { list, calls } = fixture(t, (path) => {
    if (path.startsWith('compare/')) {
      return compare(from, [], base)
    }
    if (path.includes('?recursive')) {
      return tree(path.includes(left) ? left : right, [{ path: 'bogus', sha: blob }], true)
    }
    if (path === 'git/trees/' + blob2) {
      return tree(blob2, [{ path: 'file', sha: blob }], fail)
    }
    const same = { path: 'ignored', type: 'tree', mode: '040000', sha: blob }
    if (path === 'git/trees/' + left) {
      return tree(left, [same])
    }
    if (path === 'git/trees/' + right) {
      return tree(right, [same, { ...same, path: 'src', sha: blob2 }])
    }
    return assert.fail(path)
  })
  await assert.rejects(list(), /complete file tree/)
  fail = false
  assert.deepEqual(
    (await list()).files.map((f) => f.path),
    ['src/file'],
  )
  assert.ok(!calls.includes('git/trees/' + blob))
})

await test('head and base are rechecked, identical revisions do not request a diff', async (t) => {
  const { list, pr, files, calls } = fixture(t, () => compare(from, [file]))
  pr.base.sha = left
  await assert.rejects(list(), /base branch moved/)
  pr.base.sha = base
  pr.head.sha = right
  await assert.rejects(list(), /PR changed/)
  pr.head.sha = head
  calls.length = 0
  assert.equal((await files.list(ref, head, base, { ...scope, from: head })).total, 0)
  assert.deepEqual(calls, ['pulls/6'])
})

await test('feedback requires the exact review and distinguishes a changed range from a changed file', () => {
  const review = myReviews({ posts: [post], warnings: [], threads: [] })[0]
  assert.ok(review)
  const list: FileList = {
    head,
    base: from,
    total: 1,
    truncated: false,
    files: [
      { path: file.filename, blob, patch: file.patch, additions: 1, deletions: 1, status: 'modified' },
    ],
  }
  const thread: Conversation = {
    id: '1',
    path: file.filename,
    side: 'RIGHT',
    line: null,
    originalLine: 1,
    resolved: false,
    outdated: true,
    canResolve: true,
    canReopen: false,
    comments: [{ ...post, kind: 'inline', reviewId: post.id }],
  }
  assert.equal(visibleThread(scope, { ...thread, outdated: false, line: 1, side: 'LEFT' }), false)
  assert.equal(visibleThread(scope, { ...thread, outdated: false, line: 1 }), true)
  const rows = previousFeedback(
    review,
    [
      thread,
      { ...thread, resolved: true },
      { ...thread, originalLine: 2, outdated: false },
      { ...thread, comments: [{ ...post, reviewId: 'other' }] },
      { ...thread, side: 'LEFT' },
      { ...thread, comments: [{ ...post, reviewId: 'earlier', commit: base }, ...thread.comments] },
    ],
    list,
  )
  assert.deepEqual(
    rows.map((r) => r.status),
    ['Code changed', 'Resolved', 'File changed', 'Outdated', 'Outdated'],
  )
  const anchor = { path: file.filename, side: 'RIGHT', line: 1 } as const
  const attachment = codeAttachment({ ...anchor, side: 'LEFT' }, from, 'old code', 'src/old.ts')
  assert.equal(attachment.anchor?.path, file.filename)
  assert.match(attachment.text, /^src\/old.ts · LEFT lines 1 at c{40}/)
  assert.ok(canAnchor(scope, list.files[0], anchor))
  assert.equal(canAnchor(scope, list.files[0], { ...anchor, side: 'LEFT' }), false)
  assert.equal(canAnchor(scope, undefined, anchor), false)
  assert.equal(canAnchor(scope, list.files[0], { ...anchor, line: 2, startLine: 1 }), false)
})

function reviewActivity(t: TestContext, api: GitHubHTTP) {
  const review = {
    id: scope.reviewId,
    databaseId: 5,
    author: { login: 'reviewer' },
    viewerDidAuthor: true,
    createdAt: post.date,
    submittedAt: post.submittedAt,
    url: '',
    state: 'COMMENTED',
    body: 'Recheck timeout',
    commit: { oid: from },
  }
  const pending = { ...review, id: 'PRR_3', state: 'PENDING', body: 'Hidden summary', submittedAt: null }
  const inline = {
    id: 'c',
    databaseId: 8,
    author: review.author,
    createdAt: post.date,
    url: '',
    state: 'SUBMITTED',
    body: 'Inline concern',
    originalCommit: { oid: from },
    pullRequestReview: { id: scope.reviewId },
  }
  const draft = {
    ...inline,
    id: 'draft',
    state: 'PENDING',
    body: 'Hidden inline comment',
    pullRequestReview: { id: pending.id },
  }
  const thread = {
    id: 't',
    path: file.filename,
    diffSide: 'RIGHT',
    line: null,
    originalLine: 1,
    isOutdated: true,
    isResolved: false,
    viewerCanResolve: false,
    viewerCanUnresolve: false,
    comments: { nodes: [inline], pageInfo: { hasNextPage: true, endCursor: 'next' } },
  }
  t.mock.method(api, 'graphql', async (query: string) => {
    assert.match(query, /\bstate\b/)
    return {
      node: {
        comments: {
          nodes: [
            { ...draft, id: 'reply1', body: 'Hidden reply' },
            { ...inline, id: 'reply2', body: 'Published reply' },
            { ...inline, id: 'reply3', state: null, body: 'Hidden unknown state' },
          ],
          pageInfo,
        },
      },
    }
  })
  return t.mock.method(api, 'pr', async (_ref: unknown, fields: string) => {
    if (fields.startsWith('reviewThreads(')) {
      assert.match(fields, /\bstate\b/)
    }
    return {
      latestReviews: { nodes: [review, pending] },
      reviews: { nodes: [review, { ...review, id: 'PRR_2', viewerDidAuthor: false }, pending], pageInfo },
      comments: { nodes: [{ ...inline, id: 'issue', state: null, body: 'Issue comment' }], pageInfo },
      reviewThreads: {
        nodes: [thread, { ...thread, id: 'private-thread', comments: { nodes: [draft], pageInfo } }],
        pageInfo,
      },
    }
  })
}

await test('GitHub drafts stay in the panel and out of agent context, including paginated replies', async (t) => {
  const { api, store, files } = fixture(t, () => compare(from, [file]))
  reviewActivity(t, api)
  const panel = await activity(api, ref)
  assert.equal(panel.posts.find((p) => p.state === 'PENDING')?.body, 'Hidden summary')
  assert.equal(panel.threads[0]?.comments[1]?.body, 'Hidden reply')
  assert.equal(panel.threads[1]?.comments[0]?.body, 'Hidden inline comment')
  assert.ok((await pull(api, ref)).reviewers.includes('reviewer · pending'))
  const publisher = new Publisher(githubWrites(api), store, files)
  const tools = new ReviewTools(api, files, publisher, store, () => assert.fail('Unexpected write'))
  for (const source of ['worktree', 'panel'] as const) {
    const overview = await tools.context(ref, head, { section: 'overview' }, source)
    assert.match(overview.contentItems[0]?.text || '', /reviewer · commented/)
    assert.doesNotMatch(overview.contentItems[0]?.text || '', /pending/i)
    for (const section of ['discussions', 'sinceReview']) {
      const result = await tools.context(ref, head, { section, reviewId: scope.reviewId }, source)
      const context = result.contentItems[0]?.text || ''
      assert.match(context, /Recheck timeout/)
      assert.match(context, /Inline concern/)
      assert.match(context, /Published reply/)
      assert.doesNotMatch(context, /Hidden|private-thread|PRR_3|PENDING/)
      if (section === 'discussions') {
        assert.match(context, /Issue comment/)
      }
    }
  }
})

await test('Codex can read only a submitted review for this viewer, with its own files and no local notes', async (t) => {
  const partial = { ...file, filename: 'partial.ts', additions: 2 }
  const { api, store, files, pr, calls } = fixture(t, (path) => {
    if (path.startsWith('contents/partial.ts?ref=')) {
      return new Response(path.endsWith(head) ? 'new content' : 'before'.repeat(40_000))
    }
    if (path.startsWith('compare/')) {
      return compare(from, [file, partial])
    }
    return assert.fail(path)
  })
  const activityRead = reviewActivity(t, api)
  store.draft(ref, {
    kind: 'note',
    body: 'Hidden note',
    code: 'secret local code',
    noteComparison: scope,
    head,
    anchor: { side: 'LEFT', line: 1, path: file.filename },
  })
  const note = store.local(ref).drafts.comments[0]
  assert.ok(note)
  assert.deepEqual(note.noteComparison, scope)
  assert.equal(visibleDraft(scope, head, note), true)
  assert.equal(visibleDraft({ ...scope, reviewId: 'another' }, head, note), false)
  assert.equal(visibleDraft({ kind: 'full' }, head, note), false)
  assert.equal(visibleDraft(scope, base, note), false)
  const publisher = new Publisher(githubWrites(api), store, files)
  const tools = new ReviewTools(api, files, publisher, store, () => assert.fail('Unexpected write'))
  const read = (reviewId: string, path?: string, offset = 0) =>
    tools.invoke(
      ref,
      head,
      'perch_context',
      { section: 'sinceReview', reviewId, path, offset },
      async () => assert.fail('Unexpected write'),
    )
  assert.equal((await read('PRR_2')).success, false)
  assert.equal((await read('PRR_3')).success, false)
  const details = await read(scope.reviewId)
  assert.equal(details.success, true)
  const context = details.contentItems[0]?.text || ''
  assert.match(context, /Recheck timeout/)
  assert.match(context, /Inline concern/)
  assert.match(context, /Code changed/)
  assert.doesNotMatch(context, /Hidden note|secret local code/)
  const reads = activityRead.mock.callCount()
  const patch = await read(scope.reviewId, file.filename)
  assert.ok(patch.success)
  assert.match(patch.contentItems[0]?.text || '', /\+new/)
  assert.equal(activityRead.mock.callCount(), reads)
  const page = await read(scope.reviewId, partial.filename)
  assert.match(page.contentItems[0]?.text || '', /beforebefore/)
  assert.match(page.contentItems[0]?.text || '', /offset 28000/)
  const second = await read(scope.reviewId, partial.filename, 28_000)
  assert.match(second.contentItems[0]?.text || '', /beforebefore/)
  assert.equal(calls.filter((p) => p.startsWith('contents/')).length, 2)
  assert.equal((await read(scope.reviewId, 'other')).success, false)
  pr.head.sha = right
  assert.equal((await read(scope.reviewId, file.filename)).success, false)
  assert.equal((await read(scope.reviewId, partial.filename, 28_000)).success, false)
})
