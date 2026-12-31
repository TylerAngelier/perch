import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { defaults, parseRef, pullPage, refSchema, lineSchema, filePath } from '../src/shared/domain'
import type { AgentSnapshot, InboxFilter, ThreadLink } from '../src/shared/domain'
import { inboxQuery, outstandingFrom } from '../src/main/github/inbox'
import { boundedBody } from '../src/main/github/http'
import { codexUrl, resumeCommand, webUrl } from '../src/main/ipc/links'
import { Store } from '../src/main/storage/store'
import { redact } from '../src/main/system'
import { fromItem, mergeItem, progress } from '../src/main/codex/events'
import { cleanupPolicy } from '../src/main/domain/workspace'

const id = randomUUID()
const ref = { repo: 'Acme/Perch', number: 37 }
const head = 'a'.repeat(40)
const snapshot = (): AgentSnapshot => ({ id, ref, items: [], state: 'idle', queue: [], head })
await test('GitHub links, shortened references, untrusted paths and line numbers', () => {
  for (const raw of [
    'https://github.com/Acme/Perch/pull/37/files#diff-ab',
    '  Acme/Perch#37 ',
    'Acme/Perch/pull/37?x=3',
  ]) {
    assert.deepEqual(parseRef(raw), ref)
  }
  for (const raw of [
    'https://github.com.invalid/Acme/Perch/pull/37',
    'hello',
    'Acme/../pull/37',
    'file:///Acme/Perch/pull/37',
    'Acme/repo#0',
  ]) {
    assert.equal(parseRef(raw), null)
  }
  assert.equal(pullPage('https://github.com/Acme/Perch/pull/37/files#diff-ab'), 'files')
  assert.equal(pullPage('Acme/Perch/pull/37/checks?check_run_id=10'), 'checks')
  assert.equal(pullPage('Acme/Perch/pull/37?next=/pull/37/files'), undefined)
  assert.equal(pullPage('Acme/Perch/pull/37#discussion_r123'), undefined)
  assert.equal(refSchema.safeParse({ repo: 'abc/..', number: 9 }).success, false)
  for (const raw of ['../outside', 'foo/../bar', '/root', './x', 'a\0b']) {
    assert.equal(filePath.safeParse(raw).success, false)
  }
  assert.equal(
    lineSchema.safeParse({ path: 'file.ts', line: 3, startLine: 4, side: 'LEFT' }).success,
    false,
  )
  assert.equal(lineSchema.safeParse({ path: 'file.ts', line: 3, side: 'RIGHT' }).success, true)
})
await test('only explicit HTTP(S) links and a validated Codex thread ID can be opened', () => {
  for (const url of [
    'javascript:example',
    'codex://threads/' + id,
    'file:///tmp',
    'https://user:pass@example.com',
    'data:text/plain,hello',
  ]) {
    assert.throws(() => webUrl(url))
  }
  assert.equal(webUrl('https://github.com/Acme/Perch/pull/37'), 'https://github.com/Acme/Perch/pull/37')
  assert.equal(codexUrl(id), 'codex://threads/' + id)
  assert.throws(() => codexUrl('abc#123'))
  assert.throws(() => resumeCommand('/path', 'invalid'))
  assert.equal(
    resumeCommand("/Users/O'Malley/Application Support", id),
    String.raw`codex resume --cd '/Users/O'\''Malley/Application Support' ` + id,
  )
})
await test('filters compose scopes and explicit GitHub search qualifiers', () => {
  const q: InboxFilter = { view: 'mine', query: '', state: 'open', sort: 'updated', order: 'desc' }
  assert.equal(inboxQuery(q, defaults), 'is:pr author:@me is:open sort:updated-desc')
  assert.equal(
    inboxQuery({ ...q, view: 'direct' }, defaults),
    'is:pr user-review-requested:@me is:open sort:updated-desc',
  )
  assert.equal(
    inboxQuery({ ...q, view: 'byme' }, defaults),
    'is:pr is:open involves:@me sort:updated-desc',
  )
  assert.equal(
    inboxQuery({ ...q, view: 'byme' }, { repos: ['org/one'], orgs: [] }),
    'is:pr is:open repo:org/one sort:updated-desc',
  )
  assert.equal(
    inboxQuery(
      { ...q, view: 'search', query: 'repo:acme/perch is:merged sort:created-asc' },
      { repos: [], orgs: ['other'] },
    ),
    'is:pr repo:acme/perch is:merged sort:created-asc',
  )
})
const reviewEvent = (actor: string, who: string, remove = false) => ({
  __typename: remove ? 'ReviewRequestRemovedEvent' : 'ReviewRequestedEvent',
  actor: { login: actor },
  requestedReviewer: who === 'team' ? { organization: { login: 'org' }, slug: 'team' } : { login: who },
})
await test('requested by me uses the actor on the most recent still-open request', () => {
  const events = [
    reviewEvent('me', 'jane'),
    reviewEvent('me', 'sam'),
    reviewEvent('me', 'team'),
    reviewEvent('jane', 'jane', true),
    reviewEvent('me', 'tim'),
    reviewEvent('other', 'tim'),
    reviewEvent('other', 'sam', true),
  ]
  assert.deepEqual(outstandingFrom('Me', ['jane', 'sam', 'org/team', 'tim'], events), ['org/team'])
  assert.deepEqual(outstandingFrom('Other', ['jane', 'sam', 'org/team', 'tim'], events), ['tim'])
})
await test('bounded blobs fail before rendering oversized downloads', async () => {
  assert.equal((await boundedBody(new Response('12345'), 5)).toString(), '12345')
  await assert.rejects(boundedBody(new Response('123456'), 5), /exceeds/)
  await assert.rejects(
    boundedBody(new Response('x', { headers: { 'content-length': '55' } }), 5),
    /exceeds/,
  )
})
await test('credential forms are hidden from transport errors and tool output', () => {
  const secret = 'examplePrivateValue123456'
  for (const msg of [
    'authorization: Bearer ' + secret,
    'Authorization: Basic ' + secret,
    'GH_TOKEN=' + secret,
    'OPENAI_API_KEY="' + secret + '"',
    'Bearer ' + secret,
    'ghp_' + secret,
  ]) {
    assert.ok(!redact(msg).includes(secret))
    assert.ok(
      !fromItem({ id: 't', type: 'commandExecution', aggregatedOutput: msg }, 'turn')?.output?.includes(
        secret,
      ),
    )
  }
})
await test('streaming updates reconcile with a final item and never expose private reasoning', () => {
  const s = snapshot()
  progress(s, 'turn/started', { turn: { id: 'one' } })
  assert.equal(s.state, 'working')
  progress(s, 'item/started', { turnId: 'one', item: { type: 'agentMessage', id: 'part', text: '' } })
  for (const delta of ['First ', 'response']) {
    progress(s, 'item/agentMessage/delta', { turnId: 'one', itemId: 'part', delta })
  }
  assert.equal(s.items[0]?.text, 'First response')
  assert.equal(
    progress(s, 'item/started', { turnId: 'one', item: { type: 'reasoning', id: 'private' } }),
    false,
  )
  progress(s, 'item/completed', {
    turnId: 'one',
    item: { type: 'agentMessage', id: 'part', text: 'Final' },
  })
  assert.equal(s.items.length, 1)
  assert.equal(s.items[0]?.text, 'Final')
  assert.equal(progress(s, 'turn/completed', { turn: { id: 'old', status: 'completed' } }), false)
  assert.equal(s.turn, 'one')
  progress(s, 'turn/completed', { turn: { id: 'one', status: 'interrupted' } })
  assert.equal(s.state, 'idle')
  assert.equal(s.items.at(-1)?.type, 'notice')
})
await test('terminal output, duplicate event handling, plans and usage', () => {
  const s = snapshot()
  const item = { id: 'a', type: 'commandExecution', command: 'node --test' }
  progress(s, 'turn/started', { turn: { id: 't' } })
  progress(s, 'item/started', { item, turnId: 't' })
  progress(s, 'item/commandExecution/outputDelta', { turnId: 't', itemId: 'a', delta: 'Tests passed' })
  const finished = fromItem({ ...item, exitCode: 0 }, 't')
  assert.ok(finished)
  mergeItem(s, finished, true)
  mergeItem(s, finished, true)
  assert.equal(s.items.length, 1)
  assert.equal(s.items[0]?.output, 'Tests passed')
  progress(s, 'turn/plan/updated', { plan: [{ status: 'completed', step: 'Read files' }] })
  assert.equal(s.plan?.[0], '✓ Read files')
  progress(s, 'thread/tokenUsage/updated', {
    tokenUsage: { total: { totalTokens: 25 }, last: { totalTokens: 10 }, modelContextWindow: 150 },
  })
  assert.deepEqual(s.usage, { total: 25, used: 10, window: 150 })
})
await test('the review index survives restart, excludes archived threads and retains no pending requests', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'perch-store-'))
  const store = new Store(dir)
  const link: ThreadLink = { id, head, title: 'Review 1', created: 1, updated: 1, archived: false }
  const next = { ...link, id: randomUUID(), updated: 3, title: 'Performance' }
  store.link(ref, link)
  store.link(ref, next)
  store.saveHistory({
    ...snapshot(),
    state: 'waiting',
    turn: 'live',
    queue: ['secret'],
    question: { id: 'q', method: 'approve', title: 'Confirm', detail: 'msg' },
  })
  store.close()
  const reopened = new Store(dir)
  t.after(() => {
    reopened.close()
    rmSync(dir, { recursive: true, force: true })
  })
  assert.equal(reopened.history(id)?.state, 'released')
  assert.equal(reopened.history(id)?.turn, undefined)
  assert.equal(reopened.history(id)?.question, undefined)
  assert.deepEqual(reopened.history(id)?.queue, [])
  assert.equal(reopened.local({ ...ref, repo: ref.repo.toLowerCase() }).active, next.id)
  const index = reopened.index()[0]
  assert.ok(index)
  assert.equal(index.threads, 2)
  assert.equal(index.activeThread, next.title)
  assert.equal(index.lastMessage, 3)
  assert.deepEqual(index.threadTitles, ['Performance', 'Review 1'])
  assert.equal(index.hasWorkspace, false)
  reopened.link(ref, { ...next, archived: true })
  assert.equal(reopened.index()[0]?.threads, 1)
  assert.equal(reopened.local(ref).active, id)
  assert.throws(() => reopened.thread({ ...ref, number: 8 }, id), /does not belong/)
})
await test('cleanup respects pin, disabled state, last activity and closed dates', () => {
  const day = 86_400_000,
    now = day * 30
  const w = {
    ...ref,
    path: 'dir',
    created: 1,
    updated: now - 14 * day,
    branch: null,
    head,
    pinned: false,
  }
  assert.equal(cleanupPolicy(w, defaults, now).reason, 'Eligible for cleanup')
  assert.equal(cleanupPolicy({ ...w, pinned: true }, defaults, now).reason, 'Pinned')
  assert.equal(
    cleanupPolicy(w, { ...defaults, cleanup: false }, now).reason,
    'Automatic cleanup disabled',
  )
  assert.match(cleanupPolicy({ ...w, updated: now - 13 * day }, defaults, now).reason, /^Active/)
  assert.match(
    cleanupPolicy({ ...w, updated: now - 3600, closedSince: now - 7 * day }, defaults, now).reason,
    /^Closed/,
  )
  assert.equal(
    cleanupPolicy({ ...w, closedSince: now - day }, defaults, now).reason,
    'Eligible for cleanup',
  )
})
