import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../src/main/storage/store'
import { test } from 'node:test'
import { ViewedWrites } from '../src/main/application/viewed'
import { markViewed } from '../src/main/github/files'
import { GitHubHTTP } from '../src/main/github/http'
import type { Ref } from '../src/shared/domain'

const ref = { repo: 'owner/repo', number: 3 }
const head = 'a'.repeat(40)
await test('viewed changes debounce across paths and send only the latest state with one head check', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const writes: Array<{ query: string; variables: unknown }> = []
  let checks = 0
  class API extends GitHubHTTP {
    override async requireHead(pr: Ref, sha: string, allowClosed?: boolean) {
      checks++
      assert.deepEqual(pr, ref)
      assert.equal(sha, head)
      assert.equal(allowClosed, true)
      const branch = { sha: head, ref: 'test', repo: { full_name: ref.repo } }
      return {
        number: 3,
        node_id: 'PR',
        changed_files: 2,
        draft: false,
        state: 'open' as const,
        head: branch,
        base: branch,
        user: { login: 'owner' },
      }
    }
    override async graphql(query: string, variables: unknown) {
      writes.push({ query, variables })
      return {}
    }
  }
  const api = new API('owner', async () => {
    throw new Error('Unexpected network request')
  })
  const queue = new ViewedWrites((pr, sha, changes) => markViewed(api, pr, sha, changes))
  const a = queue.mark(ref, head, ['a', 'b'], true)
  t.mock.timers.tick(1500)
  const b = queue.mark(ref, head, ['a'], false)
  assert.equal(a, b)
  t.mock.timers.tick(1999)
  await Promise.resolve()
  assert.equal(checks, 0)
  t.mock.timers.tick(1)
  await a
  assert.equal(checks, 1)
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0]?.variables, { id: 'PR', p0: 'a', p1: 'b' })
  assert.match(writes[0]?.query || '', /m0:unmarkFileAsViewed.*\nm1:markFileAsViewed/)
})

await test('continuous viewing syncs after eight seconds, flush keeps PRs and revisions separate', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const calls: Array<[number, string, number]> = []
  const queue = new ViewedWrites(async (pr, sha, changes) => {
    calls.push([pr.number, sha, changes.size])
  })
  const writes = []
  for (let i = 0; i < 8; i++) {
    writes.push(queue.mark(ref, head, [String(i)], true))
    t.mock.timers.tick(1000)
  }
  await Promise.all(writes)
  assert.deepEqual(calls, [[3, head, 8]])
  const next = [
    queue.mark(ref, 'other', ['1'], true),
    queue.mark({ ...ref, number: 4 }, head, ['1'], false),
  ]
  await queue.flush({ ref, head: 'other' })
  assert.deepEqual(calls, [
    [3, head, 8],
    [3, 'other', 1],
  ])
  await queue.flush()
  await Promise.all(next)
  t.mock.timers.tick(3000)
  assert.deepEqual(calls, [
    [3, head, 8],
    [3, 'other', 1],
    [4, head, 1],
  ])
})

await test('undo waits for an in-flight mark, even if the first batch fails', async () => {
  const started = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const calls: Array<boolean | undefined> = []
  const queue = new ViewedWrites(async (_, __, changes) => {
    calls.push(changes.get('file'))
    if (calls.length === 1) {
      started.resolve()
      await gate.promise
    }
  })
  const failure = assert.rejects(queue.mark(ref, head, ['file'], true), /stale/)
  const first = queue.flush()
  await started.promise
  const undo = queue.mark(ref, head, ['file'], false)
  const last = queue.flush()
  await Promise.resolve()
  assert.deepEqual(calls, [true])
  gate.reject(new Error('stale'))
  await Promise.all([failure, first, last, undo])
  assert.deepEqual(calls, [true, false])
})

await test('independent panels cannot send an older viewed batch after another panel changes it', async () => {
  const root = mkdtempSync(join(tmpdir(), 'perch-viewed-'))
  const a = new Store(root)
  const b = new Store(root)
  const started = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const writes: Array<boolean | undefined> = []
  const queue = new ViewedWrites(async (_, __, changes) => {
    writes.push(changes.get('file'))
    started.resolve()
    await gate.promise
  })
  const mark = (value: boolean) =>
    a.withViewedWrite(ref, head, () => queue.mark(ref, head, ['file'], value))
  const conflict = () => b.withViewedWrite(ref, head, async () => true)
  const pending = [mark(true), mark(false)]
  try {
    await assert.rejects(conflict(), /in progress/)
    await b.withViewedWrite({ ...ref, number: 4 }, head, async () => {})
    const flush = queue.flush()
    await started.promise
    await assert.rejects(conflict(), /in progress/)
    gate.resolve()
    await Promise.all([...pending, flush])
    assert.deepEqual(writes, [false])
    assert.equal(await conflict(), true)
    await assert.rejects(
      a.withViewedWrite(ref, head, async () => {
        throw new Error('offline')
      }),
      /offline/,
    )
    assert.equal(await conflict(), true)
  } finally {
    gate.resolve()
    await queue.flush()
    await Promise.allSettled(pending)
    a.close()
    b.close()
    rmSync(root, { recursive: true, force: true })
  }
})
