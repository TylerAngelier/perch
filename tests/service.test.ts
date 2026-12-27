import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { startService } from '../src/main/bootstrap/start'
import { GitHubHTTP } from '../src/main/github/http'
import { parseReply } from '../src/shared/contracts/ipc'
import type { Operation, Params } from '../src/shared/contracts/ipc'

const ref = { repo: 'Acme/sample', number: 3 }
const head = 'a'.repeat(40)
const base = 'b'.repeat(40)
const repo = { full_name: ref.repo, permissions: { push: false }, allow_squash_merge: true }
const pull = {
  number: ref.number,
  title: 'Edit one line',
  body: '',
  state: 'open',
  draft: false,
  created_at: '2026-01-01',
  updated_at: '2026-01-02',
  node_id: 'pr',
  changed_files: 1,
  head: { ref: 'topic', sha: head, repo },
  base: { ref: 'main', sha: base, repo },
  user: { login: 'contributor' },
  additions: 1,
  deletions: 1,
  commits: 1,
  comments: 0,
  review_comments: 0,
  labels: [],
  assignees: [],
}
const path = 'sample.txt'
const pageInfo = { hasNextPage: false }
const file = {
  filename: path,
  sha: head,
  status: 'modified',
  additions: 1,
  deletions: 1,
  patch: '@@ -1 +1 @@\n-old\n+new',
}
const reviewURL = 'https://github.com/Acme/sample/pull/3#pullrequestreview-12'
function respond(url: string, options: RequestInit) {
  const { pathname, searchParams } = new URL(url)
  if (pathname === '/graphql') {
    assert.equal(typeof options.body, 'string')
    const { query } = z.object({ query: z.string() }).parse(JSON.parse(String(options.body)))
    if (query.includes('query Inbox')) {
      return Response.json({ data: { search: { issueCount: 0, nodes: [], pageInfo } } })
    }
    return Response.json({
      data: {
        repository: {
          pullRequest: {
            reviews: { nodes: [] },
            files: { nodes: [{ path, viewerViewedState: 'UNVIEWED' }], pageInfo },
          },
        },
      },
    })
  }
  if (pathname.endsWith('/files')) {
    return Response.json([file])
  }
  if (pathname.includes('/compare/')) {
    return Response.json({ merge_base_commit: { sha: base } })
  }
  if (pathname.includes('/contents/')) {
    return new Response(searchParams.get('ref') === head ? 'new' : 'old')
  }
  if (pathname.endsWith('/pulls/3')) {
    return Response.json(pull)
  }
  if (pathname.endsWith('/pulls/3/reviews') && options.method === 'POST') {
    return Response.json({ id: 12, html_url: reviewURL, commit_id: head }, { status: 201 })
  }
  return assert.fail('Unexpected request ' + pathname)
}

await test('ordinary browsing, local drafts and review publishing need neither a checkout nor Codex', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'perch-service-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const client = new GitHubHTTP('reviewer', async () => 'fixture')
  const probes: Array<string> = []
  const request = t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) =>
    respond(url, options),
  )
  const svc = await startService(
    {
      root,
      version: 'test',
      emit: () => {},
      notify: () => {},
      external: async () => {},
      reveal: () => {},
      copy: () => {},
    },
    'github.com',
    {
      connect: async () => ({ client, user: { login: 'reviewer' } }),
      version: async (name) => {
        probes.push(name)
        return name === 'gh' ? 'fixture' : null
      },
    },
  )
  t.after(async () => {
    await svc.agent.shutdown()
    svc.store.close()
  })
  const ensure = t.mock.method(svc.trees, 'ensure', () => assert.fail('Unexpected checkout'))
  const start = t.mock.method(svc.agent, 'open', () => assert.fail('Unexpected agent'))
  const call = async <K extends Exclude<Operation, 'hosts' | 'switchHost'>>(
    method: K,
    params: Params<K>,
  ) => parseReply(method, await svc.dispatch(method, params))
  const init = await call('init', undefined)
  assert.equal(init.profile.login, 'reviewer')
  assert.deepEqual(probes, ['gh'])
  const page = await call('inbox', {
    view: 'mine',
    query: '',
    sort: 'updated',
    order: 'desc',
    state: 'open',
  })
  assert.deepEqual(page.items, [])
  assert.equal((await call('pull', ref)).head, head)
  assert.equal((await call('files', { ref, head, base })).files[0]?.path, path)
  assert.deepEqual(await call('pair', { ref, head, base, path }), {
    kind: 'text',
    before: 'old',
    after: 'new',
  })
  const id = await call('draft', {
    ref,
    draft: {
      kind: 'comment',
      head,
      body: 'Look here',
      code: 'new',
      anchor: { path, line: 1, side: 'RIGHT' },
    },
  })
  const summaryRevision = await call('summary', { ref, head, summary: 'Done', verdict: 'COMMENT' })
  const receipt = await call('publish', {
    ref,
    action: {
      type: 'submit',
      head,
      draftRevisions: [id],
      summary: 'Done',
      summaryRevision,
      verdict: 'COMMENT',
    },
  })
  assert.equal(receipt.url, reviewURL)
  const after = (await call('local', ref)).drafts
  assert.ok(after.summaryRevision && after.summaryRevision !== summaryRevision)
  assert.deepEqual(after, {
    comments: [],
    verdict: 'COMMENT',
    summary: '',
    summaryRevision: after.summaryRevision,
  })
  assert.deepEqual(svc.store.workspaces(), [])
  assert.equal(ensure.mock.callCount(), 0)
  assert.equal(start.mock.callCount(), 0)
  assert.deepEqual(probes, ['gh'])
  assert.equal(await call('codexVersion', undefined), null)
  assert.deepEqual(probes, ['gh', 'codex'])
  const count = request.mock.callCount()
  await assert.rejects(svc.dispatch('publish', { ref, action: { type: 'submit', head: 'malformed' } }))
  await assert.rejects(svc.dispatch('pair', { ref, head, base, path: '../bad' }))
  for (const name of ['toString', '__proto__', 'constructor', 'unknown']) {
    await assert.rejects(svc.dispatch(name, undefined), /Unknown action/)
  }
  assert.equal(request.mock.callCount(), count)
  assert.throws(() => parseReply('init', { profile: { login: 'invalid' } }))
  assert.throws(() => parseReply('pair', { kind: 'text', before: 1, after: 2 }))
})

await test('preflight rejects a mismatched PR, malformed branches and untrusted permission values', async (t) => {
  const api = new GitHubHTTP('reviewer', async () => 'fixture')
  let raw: unknown = pull
  const fetch = t.mock.method(globalThis, 'fetch', async () => Response.json(raw))
  for (raw of [
    { ...pull, number: ref.number + 1 },
    { ...pull, base: { ...pull.base, sha: null } },
    { ...pull, head: { ...pull.head, sha: 'bad' } },
    { ...pull, base: { ...pull.base, repo: { ...repo, permissions: { push: 'false' } } } },
  ]) {
    await assert.rejects(
      api.requireHead(ref, head),
      /Unexpected GitHub pull request|invalid pull request revision/,
    )
  }
  assert.equal(fetch.mock.callCount(), 4)
})
