import { setImmediate as nextTick } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { InboxSync } from '../src/main/application/inboxSync'
import { Store } from '../src/main/storage/store'
import { accountRoot } from '../src/main/github/hosts'
import { defaults } from '../src/shared/domain'
import { initialTriage } from '../src/shared/contracts/triage'
import { signal } from '../src/shared/contracts/triageState'
import type { Signal } from '../src/shared/contracts/triageState'
import type { Delivery } from '../src/main/domain/workload'
import { queueFixture } from './workloadFixture'

const item = signal.parse({
  ...queueFixture()[0],
  mine: true,
  canMerge: true,
  mergeStatus: 'CLEAN',
  mergeable: 'MERGEABLE',
  decision: 'APPROVED',
  checksVerified: true,
  finished: true,
  incomplete: false,
})
const failed = { ...item, checks: 'FAILURE' }
const prefs = { ...defaults, autoRefresh: false }
const initialResponse = async () => [item]
function setup(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'perch-sync-'))
  const primary = accountRoot(path, 'github.com', 'alice')
  const store = new Store(primary)
  store.set('settings', prefs)
  const alerts: Array<Delivery> = []
  const counts: Array<number> = []
  const messages: Array<number> = []
  let response: (manual: boolean) => Promise<Array<Signal>> = initialResponse
  let blocked = 0
  let calls = 0
  const make = (database = store) =>
    new InboxSync(
      database,
      {
        blockedUntil: () => blocked,
        read: async (_prefs, _prior, _signal, manual) => {
          calls++
          return { items: await response(manual) }
        },
      },
      {
        notify: (e) => alerts.push(e),
        changed: () => messages.push(Date.now()),
        badge: (n) => counts.push(n),
      },
    )
  const sync = make()
  sync.start()
  t.after(() => {
    sync.stop()
    store.close()
    rmSync(path, { recursive: true, force: true })
  })
  return {
    sync,
    make,
    store,
    path,
    alerts,
    counts,
    messages,
    calls: () => calls,
    block: (n: number) => {
      blocked = n
    },
    load: (fn: typeof response) => {
      response = fn
    },
  }
}
await test('separate panel processes merge triage with an outstanding inbox refresh', async (t) => {
  const { sync, make, store, load } = setup(t)
  await sync.sync()
  const peerStore = new Store(store.root)
  const peer = make(peerStore)
  try {
    peer.start()
    const paused = Promise.withResolvers<Array<Signal>>()
    load(() => paused.promise)
    const reading = sync.sync()
    peer.change({ ref: item, pin: true })
    sync.change({ ref: item, snooze: { event: 'commit' } })
    paused.resolve([failed])
    await reading
    assert.equal(sync.view().items[0]?.pinned, true)
    assert.equal(sync.view().items[0]?.section, 'snoozed')
    peer.refreshLocal()
    assert.equal(peer.view().items[0]?.section, 'snoozed')
    peer.change({ ref: item, pin: false })
    sync.refreshLocal()
    assert.equal(sync.view().items[0]?.pinned, false)
    assert.equal(sync.view().items[0]?.section, 'snoozed')
    const stale = Promise.withResolvers<Array<Signal>>()
    load(() => stale.promise)
    const pending = peer.sync()
    sync.configure(store.patchSettings({ repos: ['other/project'] }))
    const afterFilter = store.queue()
    stale.resolve([failed])
    await pending
    assert.deepEqual(peerStore.queue(), afterFilter)
    peer.refreshLocal()
    assert.equal(peer.view().items.length, 0)
  } finally {
    peer.stop()
    peerStore.close()
  }
})
await test('overlapping panel polls keep the later observation in either completion order', async (t) => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { sync, make, store, load } = setup(t)
  const peerStore = new Store(store.root)
  const peer = make(peerStore)
  try {
    peer.start()
    for (const newerFirst of [false, true]) {
      // The two polls start within one clock tick on separate connections.
      const first = Promise.withResolvers<Array<Signal>>()
      const second = Promise.withResolvers<Array<Signal>>()
      load(() => first.promise)
      const older = sync.sync()
      load(() => second.promise)
      const newer = peer.sync(true)
      if (newerFirst) {
        second.resolve([])
        await newer
        const latest = peerStore.queue()
        now++
        first.resolve([item])
        await older
        assert.deepEqual(store.queue(), latest)
        assert.equal(sync.view().items.length, 0)
      } else {
        now++
        first.resolve([item])
        await older
        assert.equal(store.queue()?.items.length, 1)
        now++
        second.resolve([])
        await newer
        assert.equal(peer.view().items.length, 0)
        assert.equal(store.queue()?.synced, now)
      }
    }
  } finally {
    peer.stop()
    peerStore.close()
  }
})
await test('sync persists marks, badge and event deduplication per account and host', async (t) => {
  const { sync, make, load, alerts, counts, path } = setup(t)
  await sync.sync()
  assert.equal(counts.at(-1), 1)
  assert.equal(alerts.length, 0)
  load(async () => [failed])
  await sync.sync()
  assert.equal(alerts[0]?.event.kind, 'failure')
  sync.change({ ref: item, pin: true })
  sync.change({ ref: item, snooze: { event: 'commit' } })
  assert.equal(counts.at(-1), 0)
  sync.stop()
  const next = make()
  try {
    next.start()
    assert.equal(next.view().items[0]?.pinned, true)
    assert.equal(next.view().items[0]?.section, 'snoozed')
    await next.sync()
    next.change({ ref: item, snooze: null })
    await next.sync()
    assert.equal(alerts.length, 1)
    assert.equal(counts.at(-1), 1)
    next.configure({ ...prefs, triage: { ...initialTriage, badge: false } })
    assert.equal(counts.at(-1), 0)
    for (const [host, user] of [
      ['enterprise.example.test', 'alice'],
      ['github.com', 'bob'],
    ] as const) {
      const other = new Store(accountRoot(path, host, user))
      try {
        assert.equal(other.queue(), undefined)
      } finally {
        other.close()
      }
    }
  } finally {
    next.stop()
  }
})

await test('offline sync keeps local rows, suppresses stale readiness and recovers on wake', async (t) => {
  const { sync, load, block, calls, alerts } = setup(t)
  await sync.sync()
  assert.equal(sync.view().items[0]?.section, 'ready')
  load(async () => {
    throw new Error('Offline')
  })
  await sync.sync()
  assert.equal(sync.view().error, 'Offline')
  assert.equal(sync.view().items[0]?.section, 'waiting')
  sync.change({ ref: item, pin: true })
  block(Date.now() + 60_000)
  await sync.sync()
  assert.match(sync.view().error || '', /quota/)
  assert.equal(calls(), 2)
  block(0)
  const complete = Promise.withResolvers<void>()
  load(async () => {
    complete.resolve()
    return [item]
  })
  sync.configure({ ...prefs, autoRefresh: true })
  await complete.promise
  await nextTick()
  assert.equal(sync.view().error, undefined)
  assert.equal(sync.view().items[0]?.pinned, true)
  assert.equal(sync.view().items[0]?.section, 'ready')
  sync.wake()
  await nextTick()
  assert.equal(calls(), 4)
  assert.equal(alerts.length, 0)
})

await test('coalesces concurrent refresh, preserves user edits mid-flight and drops late account and scope results', async (t) => {
  const { sync, load, calls, alerts, store, messages } = setup(t)
  await sync.sync()
  const paused = Promise.withResolvers<Array<Signal>>()
  load(() => paused.promise)
  const reading = sync.sync()
  await sync.sync(true)
  assert.equal(calls(), 2)
  sync.change({ ref: item, pin: true })
  paused.resolve([failed])
  await reading
  assert.equal(sync.view().items[0]?.pinned, true)
  const stale = Promise.withResolvers<Array<Signal>>()
  load(() => stale.promise)
  const old = sync.sync()
  sync.configure({ ...prefs, repos: ['org/different'] })
  stale.resolve([item])
  await old
  assert.equal(sync.view().items.length, 0)
  const late = Promise.withResolvers<Array<Signal>>()
  load(() => late.promise)
  const last = sync.sync()
  sync.stop()
  const previous = messages.length
  late.resolve([item])
  await last
  assert.equal(messages.length, previous)
  assert.equal(alerts.length, 1)
  assert.equal(store.queue()?.items.length, 0)
})

await test('a verified write during a poll invalidates that response and rechecks even with polling disabled', async (t) => {
  const { sync, load, calls, alerts, counts } = setup(t)
  await sync.sync()
  const paused = Promise.withResolvers<Array<Signal>>()
  load(() => paused.promise)
  const read = sync.sync()
  sync.afterWrite()
  sync.afterWrite()
  load(async () => [])
  paused.resolve([failed])
  await read
  await nextTick()
  assert.equal(calls(), 3)
  assert.equal(counts.at(-1), 0)
  assert.equal(sync.view().items.length, 0)
  assert.equal(alerts.length, 0)
})

await test('writes while idle force one refresh on resume with polling disabled', async (t) => {
  const { sync, load, calls } = setup(t)
  await sync.sync()
  sync.stop()
  const refreshes: Array<boolean> = []
  load(async (manual) => {
    refreshes.push(manual)
    return []
  })
  sync.afterWrite()
  sync.afterWrite()
  assert.equal(calls(), 1)
  sync.refreshLocal()
  sync.start()
  sync.open()
  await nextTick()
  assert.deepEqual(refreshes, [true])
  assert.equal(sync.view().items.length, 0)
  sync.stop()
  sync.start()
  sync.open()
  assert.equal(calls(), 2)
})
