import { z } from 'zod'
import { draftRevision, localState } from '../src/shared/contracts/local'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { Store } from '../src/main/storage/store'
import { GitHubHTTP, GitHubError } from '../src/main/github/http'
import { Files } from '../src/main/github/files'
import { Publisher } from '../src/main/application/publisher'
import { githubWrites } from '../src/main/github/write'
import { prepareReview } from '../src/main/domain/review'
import type { Write } from '../src/shared/contracts/write'
import { ReviewTools } from '../src/main/codex/tools'
import { insidePatch, patchSelection } from '../src/shared/patch'
import type { Ref, Anchor, Draft, DraftInput } from '../src/shared/domain'

const ref = { repo: 'fixture/cascade', number: 1 }
const head = 'a'.repeat(40)
const base = 'b'.repeat(40)
const patch =
  '@@ -4,3 +4,4 @@\n ctx\n-before\n+after\n+extra\n final\n@@ -44 +45 @@\n-last\n+result\n\\ No newline at end of file'
const anchor: Anchor = { path: 'a b/ß.ts', side: 'RIGHT', line: 6, startLine: 5 }
const input: DraftInput = { anchor, body: 'Change this', kind: 'comment', head, code: 'after\nextra' }
const draft: Draft = { ...input, id: randomUUID(), origin: 'you', created: 1 }
const submit = (store: Store, draftRevisions: Array<string>): Extract<Write, { type: 'submit' }> => {
  const { summary, verdict, summaryRevision } = store.local(ref).drafts
  return { type: 'submit', head, verdict, draftRevisions, summary, summaryRevision }
}
class FakeAPI extends GitHubHTTP {
  pending = false
  current = head
  author = 'someone-else'
  writes: Array<{ path: string; method: string; body: unknown }> = []
  error?: Error
  onWrite?: () => void
  onValidate?: () => void
  constructor() {
    super('ReviewReader', async () => {
      throw new Error('Unexpected network request')
    })
  }
  override async pr() {
    return { reviews: { nodes: this.pending ? [{ author: { login: 'reviewreader' } }] : [] } }
  }
  override async requireHead(_: Ref, sha: string) {
    assert.equal(sha, this.current, 'stale HEAD')
    this.onValidate?.()
    const repo = { full_name: ref.repo }
    return {
      number: ref.number,
      node_id: 'pr',
      changed_files: 1,
      draft: false,
      state: 'open' as const,
      head: { sha: this.current, ref: 'topic', repo },
      base: { sha: base, ref: 'different', repo },
      user: { login: this.author },
    }
  }
  override async write(
    path: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT',
    body?: unknown,
  ): ReturnType<GitHubHTTP['write']> {
    this.writes.push({ path, method, body })
    this.onWrite?.()
    if (this.error) {
      throw this.error
    }
    return { id: 1, html_url: 'https://github.com/fixture/cascade/pull/1' }
  }
}
function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'perch-review-'))
  const store = new Store(dir)
  t.after(() => {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const api = new FakeAPI()
  const files = new Files(api, store)
  files.list = async () => ({
    head,
    base,
    total: 1,
    truncated: false,
    files: [{ path: anchor.path, patch, status: 'modified', blob: head, additions: 3, deletions: 2 }],
  })
  const publisher = new Publisher(githubWrites(api), store, files)
  const agent = new ReviewTools(api, files, publisher, store, () => {})
  return { store, api, publisher, agent }
}
await test('anchor sides, multi-line selection, CRLF, patch boundaries and EOF', () => {
  assert.ok(insidePatch(patch, anchor))
  assert.equal(patchSelection(patch, anchor), 'after\nextra')
  assert.equal(
    patchSelection(patch.replaceAll('\n', '\r\n'), { ...anchor, side: 'LEFT' }),
    'before\nfinal',
  )
  assert.equal(patchSelection(patch, { ...anchor, startLine: undefined, line: 45 }), 'result')
  assert.equal(insidePatch(patch, { ...anchor, line: 45 }), false)
  assert.equal(insidePatch(patch, { ...anchor, line: 44, startLine: undefined }), false)
  assert.equal(insidePatch(patch, { ...anchor, side: 'LEFT', line: 44, startLine: undefined }), true)
  assert.equal(insidePatch(undefined, anchor), false)
})
await test('GitHub review object preserves both sides and coalesces duplicate anchors', () => {
  const p = prepareReview(
    head,
    'APPROVE',
    '',
    [
      draft,
      { ...draft, id: randomUUID(), body: 'Also here' },
      { ...draft, anchor: { ...anchor, side: 'LEFT', startLine: undefined } },
    ],
    false,
  )
  assert.deepEqual(p, {
    event: 'APPROVE',
    body: '',
    commit_id: head,
    comments: [
      {
        path: anchor.path,
        line: 6,
        side: 'RIGHT',
        start_line: 5,
        start_side: 'RIGHT',
        body: 'Change this\n\nAlso here',
      },
      { path: anchor.path, line: 6, side: 'LEFT', body: 'Change this' },
    ],
  })
})
await test('empty verdicts, self decisions, notes and stale drafts fail closed', () => {
  for (const v of ['APPROVE', 'REQUEST_CHANGES'] as const) {
    assert.throws(() => prepareReview(head, v, 'hello', [], true), /own PR/)
  }
  assert.throws(() => prepareReview(head, 'REQUEST_CHANGES', '  ', [draft], false), /summary/)
  assert.throws(() => prepareReview(head, 'COMMENT', '', [], false), /summary/)
  assert.throws(() => prepareReview(head, 'COMMENT', '', [{ ...draft, kind: 'note' }], false), /Private/)
  assert.throws(() => prepareReview(base, 'COMMENT', '', [draft], false), /previous commit/)
})
await test('submission removes only unchanged, selected comments and retains private notes', async (t) => {
  const { store, publisher, api } = setup(t)
  const sent = store.draft(ref, input)
  const kept = store.draft(ref, { ...input, body: 'later' })
  const note = store.draft(ref, { ...input, kind: 'note', body: 'only on my Mac' })
  store.summary(ref, head, 'Review summary', 'COMMENT')
  await publisher.write(ref, submit(store, [sent]))
  assert.equal(api.writes.length, 1)
  assert.equal(api.writes[0]?.path, '/repos/fixture/cascade/pulls/1/reviews')
  const payload = z
    .object({ comments: z.array(z.object({ body: z.string() })) })
    .parse(api.writes[0]?.body)
  assert.deepEqual(payload.comments, [{ body: input.body }])
  assert.deepEqual(
    store.local(ref).drafts.comments.map((d) => d.id),
    [kept, note],
  )
  assert.equal(store.local(ref).drafts.summary, '')
  await assert.rejects(publisher.write(ref, submit(store, [note])), /Private notes/)
  assert.equal(api.writes.length, 1)
})
await test('submission rejects stale commits and pre-existing pending GitHub reviews', async (t) => {
  const { store, publisher, api } = setup(t)
  const id = store.draft(ref, input)
  api.pending = true
  await assert.rejects(publisher.write(ref, submit(store, [id])), /pending review/)
  api.pending = false
  api.current = base
  await assert.rejects(publisher.write(ref, submit(store, [id])), /stale HEAD/)
  api.current = head
  api.author = 'REVIEWREADER'
  store.summary(ref, head, '', 'APPROVE')
  await assert.rejects(publisher.write(ref, submit(store, [id])), /own PR/)
  const invalid = store.draft(ref, { ...input, anchor: { ...anchor, line: 40 } })
  await assert.rejects(publisher.write(ref, submit(store, [invalid])), /could not be verified/)
  assert.equal(api.writes.length, 0)
  assert.equal(store.local(ref).drafts.comments.length, 2)
})
await test('a changed draft cannot be posted using a stale review preview', async (t) => {
  const { store, publisher, api } = setup(t)
  const id = store.draft(ref, input)
  const preview = submit(store, [id])
  store.draft(ref, { ...input, id, body: 'Revised comment' })
  const updated = store.local(ref).drafts.comments[0]
  assert.ok(updated)
  assert.equal(updated.id, id)
  assert.notEqual(draftRevision(updated), id)
  await assert.rejects(publisher.write(ref, preview), /Drafts changed/)
  assert.equal(api.writes.length, 0)
  assert.deepEqual(store.local(ref).drafts.comments, [updated])
  await publisher.write(ref, submit(store, [draftRevision(updated)]))
  assert.equal(api.writes.length, 1)
  assert.match(JSON.stringify(api.writes[0]?.body), /Revised comment/)
  assert.deepEqual(store.local(ref).drafts.comments, [])
})
await test('an edit during validation prevents publishing the wrong content', async (t) => {
  const { store, publisher, api } = setup(t)
  const id = store.draft(ref, input)
  api.onValidate = () => store.draft(ref, { ...input, id, body: 'newer' })
  await assert.rejects(publisher.write(ref, submit(store, [id])), /changed during/)
  assert.equal(api.writes.length, 0)
  assert.equal(store.local(ref).drafts.comments[0]?.body, 'newer')
})
await test('edits during a remote write survive cleanup', async (t) => {
  const { store, publisher, api } = setup(t)
  const id = store.draft(ref, input)
  const saved = store.summary(ref, head, 'Review summary', 'COMMENT')
  api.onWrite = () => {
    store.draft(ref, { ...input, id, body: 'replacement' })
    store.summary(ref, head, 'Still working', 'REQUEST_CHANGES', saved)
  }
  await publisher.write(ref, submit(store, [id]))
  const kept = store.local(ref).drafts
  assert.equal(kept.summary, 'Still working')
  assert.equal(kept.comments[0]?.body, 'replacement')
})
await test('converting a comparison note to an inline comment drops omitted note metadata', async (t) => {
  const { store, publisher, api } = setup(t)
  const id = store.draft(ref, {
    ...input,
    kind: 'note',
    noteComparison: { kind: 'since-review', from: base, reviewId: 'previous' },
  })
  store.draft(ref, { ...input, id, revision: id })
  const saved = store.local(ref).drafts.comments[0]
  assert.ok(saved)
  assert.equal(saved.noteComparison, undefined)
  await publisher.write(ref, submit(store, [draftRevision(saved)]))
  assert.equal(api.writes.length, 1)
})
await test('a stale editor cannot overwrite, discard, or post a newer draft from another panel', async (t) => {
  const { store, publisher, api } = setup(t)
  const other = new Store(store.root)
  t.after(() => other.close())
  const id = store.draft(ref, input)
  const old = { ...input, id, revision: id }
  other.draft(ref, { ...old, body: 'Second panel' })
  assert.throws(() => store.draft(ref, old), /changed in another panel/)
  assert.equal(store.removeDraft(ref, id, id), false)
  const post = { type: 'post' as const, head, anchor, body: 'Send this', draft: { id, revision: id } }
  await assert.rejects(publisher.write(ref, post), /draft changed/)
  assert.equal(api.writes.length, 0)
  const saved = store.local(ref).drafts.comments[0]
  assert.ok(saved)
  assert.equal(saved.body, 'Second panel')
  api.onWrite = () => other.draft(ref, { ...saved, body: 'Edited while posting' })
  const sent = await publisher.write(ref, { ...post, draft: { id, revision: draftRevision(saved) } })
  assert.match(sent.message, /preserved/)
  assert.equal(api.writes.length, 1)
  const latest = other.local(ref).drafts.comments[0]
  assert.ok(latest)
  assert.equal(latest.body, 'Edited while posting')
  assert.equal(other.removeDraft(ref, id, draftRevision(latest)), true)
  assert.deepEqual(store.local(ref).drafts.comments, [])
})
await test('only one panel can submit a summary-only preview or empty approval', async (t) => {
  const { store, publisher, api } = setup(t)
  const other = new Store(store.root)
  t.after(() => other.close())
  let expected: string | undefined
  for (const verdict of ['COMMENT', 'APPROVE'] as const) {
    const body = verdict === 'COMMENT' ? 'No inline feedback' : ''
    const saved = store.summary(ref, head, body, verdict, expected)
    const preview = submit(other, [])
    assert.throws(
      () => other.summary(ref, head, 'Stale text', 'COMMENT', expected),
      /changed in another panel/,
    )
    await publisher.write(ref, preview)
    expected = other.local(ref).drafts.summaryRevision
    assert.ok(expected && expected !== saved)
    await assert.rejects(publisher.write(ref, preview), /summary or verdict changed/)
    // Re-typing identical text must not re-authorize the old preview.
    expected = store.summary(ref, head, body, verdict, expected)
    await assert.rejects(publisher.write(ref, preview), /summary or verdict changed/)
  }
  assert.equal(api.writes.length, 2)
})
await test('a lost response never auto-resubmits or erases a review', async (t) => {
  const { store, publisher, api } = setup(t)
  const id = store.draft(ref, input)
  api.error = new GitHubError(0, 'Unknown result', true)
  await assert.rejects(
    publisher.write(ref, submit(store, [id])),
    /Unknown result.*Refresh and verify before trying again/,
  )
  assert.equal(api.writes.length, 1)
  assert.equal(store.local(ref).drafts.comments.length, 1)
})
await test('a second concurrent submission is blocked', async (t) => {
  const { store, publisher, api } = setup(t)
  const id = store.draft(ref, input)
  const send = () => publisher.write(ref, submit(store, [id]))
  const results = await Promise.allSettled([send(), send()])
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  assert.equal(api.writes.length, 1)
})
const ask = async () => {
  throw new Error('Unexpected approval')
}
await test('Codex draft tools preserve side, selected code and deduplicate without exposing notes', async (t) => {
  const { store, agent, api } = setup(t)
  store.draft(ref, { ...input, kind: 'note', body: 'private' })
  for (const side of ['RIGHT', 'RIGHT', 'LEFT']) {
    const result = await agent.invoke(ref, head, 'perch_draft', { ...anchor, body: 'Sample', side }, ask)
    assert.ok(result.success, result.contentItems[0]?.text)
  }
  const ctx = await agent.invoke(ref, head, 'perch_context', { section: 'drafts' }, ask)
  const stated = localState.shape.drafts
    .pick({ comments: true })
    .parse(JSON.parse(ctx.contentItems[0]?.text ?? 'null'))
  assert.deepEqual(
    stated.comments.map((d: Draft) => [d.origin, d.code]),
    [
      ['codex', 'after\nextra'],
      ['codex', 'before\nfinal'],
    ],
  )
  assert.equal(store.local(ref).drafts.comments.length, 3)
  assert.equal(api.writes.length, 0)
})
await test('Codex posting requires an approved exact target and rechecks the PR head', async (t) => {
  const { agent, api } = setup(t)
  const args = { ...anchor, body: 'Review text' }
  const decline = await agent.invoke(ref, head, 'perch_post', args, async (q) => {
    assert.match(q.detail, /RIGHT 5–6/)
    assert.ok(q.detail.endsWith('Review text'))
    return 'decline'
  })
  assert.equal(decline.success, false)
  const invalid = await agent.invoke(
    ref,
    head,
    'perch_post',
    { body: 'Agree', side: 'LEFT' },
    async () => 'accept',
  )
  assert.equal(invalid.success, false)
  const changed = await agent.invoke(ref, head, 'perch_post', args, async () => {
    api.current = base
    return 'accept'
  })
  assert.equal(changed.success, false)
  api.current = head
  assert.equal(
    (await agent.invoke(ref, head, 'perch_post', { body: 'X', verdict: 'APPROVE' }, async () => 'accept'))
      .success,
    false,
  )
  assert.equal(
    (await agent.invoke(ref, head, 'perch_approve', args, async () => 'accept')).success,
    false,
  )
  assert.equal(api.writes.length, 0)
  const yes = await agent.invoke(ref, head, 'perch_post', args, async () => 'accept')
  assert.equal(yes.success, true)
  assert.equal(api.writes.length, 1)
  const payload = z.object({ start_line: z.number(), commit_id: z.string() }).parse(api.writes[0]?.body)
  assert.deepEqual(payload, { start_line: 5, commit_id: head })
})

await test('author actions recheck the destination and detect intervening edits', async (t) => {
  const { publisher, api } = setup(t)
  api.get = async () => ({ title: 'Changed elsewhere', body: 'Description' })
  await assert.rejects(
    publisher.write(ref, {
      type: 'edit',
      title: 'New title',
      body: 'New description',
      expected: { title: 'Original', body: 'Description' },
    }),
    /edited on GitHub/,
  )
  // FakeAPI has no matching base ref, even though this PR still has the right head and base SHAs.
  await assert.rejects(
    publisher.write(ref, { type: 'merge', base, baseName: 'main', head, method: 'squash' }),
    /target branch/,
  )
  assert.equal(api.writes.length, 0)
})

const reviewReceipt = { id: 1, html_url: 'https://github.com/fixture/cascade/pull/1#pullrequestreview-1' }
for (const [description, body] of [
  ['empty', null],
  ['pending review', JSON.stringify({ ...reviewReceipt, state: 'PENDING' })],
  ['different decision', JSON.stringify({ ...reviewReceipt, state: 'APPROVED' })],
  ['different reviewer', JSON.stringify({ ...reviewReceipt, user: { login: 'other' } })],
  ['mismatched review link', JSON.stringify({ ...reviewReceipt, id: 2 })],
  ['null', 'null'],
  ['incomplete', '{}'],
  ['malformed', '{'],
  ['missing review identity', '{"html_url":"https://github.com/review"}'],
  ['different PR', JSON.stringify({ id: 1, html_url: 'https://github.com/fixture/cascade/pull/9' })],
  ['different host', JSON.stringify({ id: 1, html_url: 'https://wrong.example/fixture/cascade/pull/1' })],
  [
    'wrong revision',
    JSON.stringify({ id: 1, html_url: 'https://github.com/fixture/cascade/pull/1', commit_id: base }),
  ],
] as const) {
  await test('preserves drafts on a ' + description + ' review acknowledgement', async (t) => {
    const { store, api, publisher } = setup(t)
    const http = new GitHubHTTP('ReviewReader', async () => 'fixture')
    const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(body, { status: 201 }))
    api.write = http.write.bind(http)
    const id = store.draft(ref, input)
    store.summary(ref, head, 'Review summary', 'COMMENT')
    const before = store.local(ref).drafts
    await assert.rejects(
      publisher.write(ref, submit(store, [id])),
      /Refresh and verify before trying again/,
    )
    assert.equal(fetch.mock.callCount(), 1)
    assert.deepEqual(store.local(ref).drafts, before)
  })
}

await test('a summary re-saved against a different revision survives the original submission', async (t) => {
  const { store, publisher, api } = setup(t)
  const saved = store.summary(ref, head, 'Review summary', 'COMMENT')
  api.onWrite = () => store.summary(ref, base, 'Review summary', 'COMMENT', saved)
  await publisher.write(ref, submit(store, []))
  assert.equal(store.local(ref).drafts.summaryHead, base)
  assert.equal(store.local(ref).drafts.summary, 'Review summary')
})

await test('a successful comment deletion accepts an empty 204 response', async (t) => {
  const http = new GitHubHTTP('ReviewReader', async () => 'fixture')
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 204 }))
  assert.equal(await http.write('/repos/fixture/cascade/issues/comments/12', 'DELETE'), null)
  assert.equal(fetch.mock.callCount(), 1)
})

await test('successive discussion edits wait for one another and are attempted once even after rejection', async (t) => {
  const { store, api } = setup(t)
  const first = Promise.withResolvers<void>()
  const seen: Array<number> = []
  const publisher = new Publisher(
    {
      ...githubWrites(api),
      async perform(_, action) {
        assert.ok(action.type === 'changePost')
        seen.push(action.id)
        if (action.id === 1) {
          await first.promise
        }
        return { message: 'done' }
      },
    },
    store,
    new Files(api, store),
  )
  const remove = (id: number) =>
    publisher.write(ref, { type: 'changePost', kind: 'issue', id, body: null })
  const denied = assert.rejects(remove(1), /denied/)
  const deleted = remove(2)
  assert.deepEqual(seen, [1])
  first.reject(new Error('denied'))
  await Promise.all([denied, deleted, publisher.drainEdits()])
  assert.deepEqual(seen, [1, 2])
})
