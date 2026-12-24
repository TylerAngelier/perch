import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextTick } from 'node:timers/promises'
import { handoff } from '../src/main/application/sessions'
import { Codex } from '../src/main/codex/agent'
import { decodeRpc } from '../src/main/codex/protocol'
import type { Method } from '../src/main/codex/protocol'
import type { Handlers } from '../src/main/codex/transport'
import { Store } from '../src/main/storage/store'

const ref = { repo: 'Acme/perch', number: 37 }
const head = 'a'.repeat(40)
const threadId = 'original'
const project = { id: 'reviews', name: 'perch-reviews' }
const prompt = { threadId, text: 'Read the patch', how: 'send' } as const
const request = {
  id: 1,
  method: 'item/commandExecution/requestApproval',
  params: { threadId, itemId: 'cmd', command: 'npm test' },
}

function fixture(t: TestContext, beforeReply?: (method: Method) => Promise<void>) {
  const root = mkdtempSync(join(tmpdir(), 'perch-agent-'))
  const store = new Store(root)
  const calls: Array<{ method: Method; params: unknown }> = []
  const connections: Array<Handlers> = []
  const notices: Array<string> = []
  const server = {
    projects: [project],
    nextProjects: Array<{ id: string; name: string }>(),
    membership: project.id as string | null,
    history: [{ id: 'last', status: 'completed' }],
    activeWriter: false,
    resumeId: threadId,
    forkId: 'fork',
    unavailable: false,
    turn: 0,
    malformed: false,
    closed: 0,
  }
  const trees = {
    busyAgent: () => false,
    changing: () => false,
    touch: () => {},
    current: () => ({ path: root }),
    ensure: () => Promise.resolve({ path: root }),
  }
  const agent = new Codex(
    store,
    trees,
    { host: 'github.com', invoke: () => assert.fail('Unexpected tool call') },
    () => {},
    (_ref, title) => notices.push(title),
    (handlers) => {
      connections.push(handlers)
      return Promise.resolve({
        close() {
          server.closed++
          return Promise.resolve()
        },
        async call<M extends Method>(method: M, params: unknown) {
          calls.push({ method, params })
          if (beforeReply) {
            await beforeReply(method)
          }
          if (server.malformed) {
            return decodeRpc(method, { thread: { id: 12 }, turn: { id: null } })
          }
          switch (method) {
            case 'project/list': {
              const more =
                params && typeof params === 'object' && 'cursor' in params && params.cursor === 'more'
              return decodeRpc(method, {
                data: more ? server.nextProjects : server.projects,
                nextCursor: !more && server.nextProjects.length ? 'more' : null,
              })
            }
            case 'project/create':
              return decodeRpc(method, { project })
            case 'thread/metadata/update': {
              assert.ok(params && typeof params === 'object' && 'threadId' in params)
              return decodeRpc(method, { thread: { id: params.threadId, projectId: project.id } })
            }
            case 'model/list':
              return decodeRpc(method, {
                data: [
                  {
                    id: 'active',
                    model: 'sample',
                    displayName: 'Sample',
                    defaultReasoningEffort: 'low',
                    isDefault: true,
                  },
                  { id: 'other', hidden: true, defaultReasoningEffort: 'none' },
                ],
              })
            case 'skills/list':
              return decodeRpc(method, {
                data: [
                  {
                    skills: [
                      { name: 'review', path: '/tmp/example-review', description: 'Examine the patch' },
                      { name: 'disabled', path: '/tmp/example-disabled', enabled: false },
                    ],
                  },
                ],
              })
            case 'thread/resume':
              if (server.activeWriter) {
                throw new Error('active writer')
              }
              return decodeRpc(method, { thread: { id: server.resumeId, projectId: server.membership } })
            case 'thread/start':
              return decodeRpc(method, { thread: { id: threadId, projectId: server.membership } })
            case 'thread/fork':
              return decodeRpc(method, { thread: { id: server.forkId, projectId: server.membership } })
            case 'thread/turns/list':
              if (server.unavailable) {
                throw new Error('History unavailable')
              }
              return decodeRpc(method, { data: server.history })
            case 'thread/unsubscribe':
              return decodeRpc(method, { status: 'notLoaded' })
            case 'turn/start':
              return decodeRpc(method, { turn: { id: 'turn-' + ++server.turn } })
            default:
              return decodeRpc(method, {})
          }
        },
      })
    },
  )
  t.after(async () => {
    await agent.shutdown()
    store.close()
    rmSync(root, { recursive: true, force: true })
  })
  function current() {
    const client = connections.at(-1)
    assert.ok(client)
    return client
  }
  const finish = (status: string, turn = server.turn) =>
    current().notification('turn/completed', { threadId, turn: { id: 'turn-' + turn, status } })
  return { agent, store, server, calls, current, notices, finish }
}
await test('new reviews create one folderless project and keep the PR working directory', async (t) => {
  const { agent, store, server, calls } = fixture(t)
  server.projects = [{ name: 'perch', id: 'repo' }]
  await agent.open(ref, head)
  assert.deepEqual(calls.find((c) => c.method === 'project/create')?.params, {
    name: 'perch-reviews',
    roots: [],
    idempotencyKey: 'perch-reviews-v1',
  })
  assert.partialDeepStrictEqual(calls.find((c) => c.method === 'thread/start')?.params, {
    cwd: store.root,
    projectId: project.id,
    sandbox: 'workspace-write',
  })
  assert.ok(!calls.some((c) => c.method === 'thread/metadata/update'))
})

await test('reviews find an existing project on a later page and repair a legacy resume', async (t) => {
  const { agent, server, calls } = fixture(t)
  server.projects = [{ id: 'another', name: 'perch-reviews-old' }]
  server.nextProjects = [project]
  await agent.open(ref, head)
  assert.deepEqual(calls[1]?.params, { cursor: 'more', limit: 100 })
  await agent.release(ref, threadId, true)
  server.membership = null
  const resumed = await agent.open(ref, head, threadId)
  assert.equal(resumed.error, undefined)
  assert.ok(!calls.some((c) => c.method === 'project/create'))
  assert.deepEqual(
    calls.filter((c) => c.method === 'thread/metadata/update'),
    [{ method: 'thread/metadata/update', params: { threadId, projectId: project.id } }],
  )
})

await test('project failures keep the review linked without replaying a start or resume', async (t) => {
  let unsupported = true
  const { agent, store, server, calls } = fixture(t, (method) => {
    if ((unsupported && method === 'project/list') || method === 'thread/metadata/update') {
      throw new Error('Unavailable')
    }
    return Promise.resolve()
  })
  server.membership = null
  const s = await agent.open(ref, head)
  assert.match(s.error || '', /perch-reviews/)
  assert.equal(store.local(ref).active, s.id)
  await agent.release(ref, threadId, true)
  unsupported = false
  const resumed = await agent.open(ref, head, threadId)
  assert.match(resumed.error || '', /perch-reviews/)
  assert.equal(calls.filter((c) => c.method === 'thread/start').length, 1)
  assert.equal(calls.filter((c) => c.method === 'thread/resume').length, 1)
})

await test('disconnect declines approvals and clears queued prompts, including after the same server ID is reused', async (t) => {
  const { agent, store, current, server } = fixture(t)
  await agent.open(ref, head)
  const s = await agent.prompt(ref, prompt)
  const old = current()
  const answer = old.request(request)
  assert.equal(s.state, 'waiting')
  const expired = s.question?.id
  assert.ok(expired)
  await agent.prompt(ref, { ...prompt, how: 'queue', text: 'do not replay' })
  old.terminated('Closed')
  assert.deepEqual(await answer, { decision: 'decline' })
  assert.equal(s.state, 'released')
  assert.equal(s.question, undefined)
  assert.deepEqual(s.queue, [])
  assert.deepEqual(store.history(threadId)?.queue, [])
  assert.equal(agent.hasActivity(), false)
  await agent.open(ref, head, threadId)
  const resumed = await agent.prompt(ref, prompt)
  const active = current().request(request)
  const id = resumed.question?.id
  assert.ok(id)
  assert.notEqual(id, expired)
  old.notification('thread/closed', { threadId })
  old.terminated('late disconnect')
  assert.equal(resumed.state, 'waiting')
  assert.throws(() => agent.reply(threadId, { id: expired, decision: 'accept' }), /no longer active/)
  agent.reply(threadId, { id, decision: 'accept' })
  assert.deepEqual(await active, { decision: 'accept' })
  assert.equal(server.turn, 2)
  assert.equal(server.closed, 1)
})
await test('queues run once in order on successful completion and stop on failure', async (t) => {
  const { agent, server, finish, calls } = fixture(t)
  await agent.open(ref, head)
  const s = await agent.prompt(ref, prompt)
  for (const text of ['first', 'remove', 'last']) {
    await agent.prompt(ref, { ...prompt, how: 'queue', text })
  }
  agent.dequeue(ref, threadId, 1)
  assert.deepEqual(s.queue, ['first', 'last'])
  finish('completed')
  finish('completed')
  await nextTick()
  assert.equal(s.turn, 'turn-2')
  assert.equal(server.turn, 2)
  assert.deepEqual(s.queue, ['last'])
  assert.match(JSON.stringify(calls.at(-1)?.params), /first/)
  finish('completed', 1)
  assert.equal(s.turn, 'turn-2')
  finish('failed')
  await nextTick()
  assert.equal(s.state, 'failed')
  assert.deepEqual(s.queue, [])
  assert.equal(server.turn, 2)
})
await test('malformed events and foreign approvals cannot change a live turn', async (t) => {
  const { agent, current, finish } = fixture(t)
  await agent.open(ref, head)
  const s = await agent.prompt(ref, prompt)
  const client = current()
  client.notification('turn/completed', { threadId, turn: { id: s.turn, status: 42 } })
  client.notification('turn/started', { threadId, turn: { id: 'different' } })
  client.notification('item/completed', {
    threadId,
    item: { id: 'bad', type: 'fileChange', changes: [null] },
    turnId: s.turn,
  })
  assert.equal(s.turn, 'turn-1')
  assert.deepEqual(s.items, [])
  await assert.rejects(
    client.request({ ...request, params: { ...request.params, turnId: 'other' } }),
    /No matching/,
  )
  const first = client.request(request)
  const second = client.request({ ...request, id: 2 })
  client.notification('serverRequest/resolved', { threadId, requestId: 1 })
  assert.deepEqual(await first, { decision: 'decline' })
  assert.equal(s.state, 'waiting')
  finish('interrupted')
  assert.deepEqual(await second, { decision: 'decline' })
  assert.equal(s.question, undefined)
  assert.equal(s.state, 'idle')
})
await test('an unexpected thread close never replays a queued message or leaves an unanswered approval', async (t) => {
  const { agent, current, server } = fixture(t)
  await agent.open(ref, head)
  const s = await agent.prompt(ref, prompt)
  const answer = current().request(request)
  await agent.prompt(ref, { ...prompt, how: 'queue' })
  current().notification('thread/closed', { threadId })
  assert.deepEqual(await answer, { decision: 'decline' })
  assert.equal(s.state, 'released')
  assert.equal(s.turn, undefined)
  assert.deepEqual(s.queue, [])
  assert.equal(server.turn, 1)
})
await test('malformed server replies cannot bind a thread or leave a turn busy', async (t) => {
  const { agent, store, server } = fixture(t)
  server.malformed = true
  await assert.rejects(agent.open(ref, head), /Invalid Codex response/)
  assert.deepEqual(store.local(ref).threads, [])
  server.malformed = false
  await agent.open(ref, head)
  server.malformed = true
  await assert.rejects(agent.prompt(ref, prompt), /Invalid Codex response/)
  assert.equal(agent.hasActivity(), false)
})
await test('external handoff rechecks the last finished turn before forking and preserves its original thread', async (t) => {
  const { agent, store, server, calls } = fixture(t)
  await agent.open(ref, head)
  await agent.release(ref, threadId, true)
  assert.ok(agent.external(ref))
  server.activeWriter = true
  server.history.unshift({ id: 'partial', status: 'interrupted' })
  const s = await agent.open(ref, head, threadId)
  assert.deepEqual(s.handoff, { throughTurn: 'last', skipped: true })
  server.history.unshift({ id: 'newer', status: 'completed' })
  await assert.rejects(agent.open(ref, head, threadId, undefined, 'last'), /conversation changed/)
  assert.ok(!calls.some((c) => c.method === 'thread/fork'))
  server.membership = null
  const fork = await agent.open(ref, head, threadId, undefined, 'newer')
  assert.equal(fork.error, undefined)
  assert.deepEqual(
    calls.filter((c) => c.method === 'thread/metadata/update'),
    [{ method: 'thread/metadata/update', params: { threadId: 'fork', projectId: project.id } }],
  )
  assert.equal(fork.id, 'fork')
  assert.equal(agent.external(ref), false)
  assert.equal(store.thread(ref, 'fork').continuedFrom, threadId)
  assert.equal(store.local(ref).threads.length, 2)
  assert.match(
    JSON.stringify(calls.find((c) => c.method === 'thread/fork')?.params),
    /"lastTurnId":"newer"/,
  )
})
await test('an unreadable external history stays locked until the original writer releases it', async (t) => {
  const { agent, server } = fixture(t)
  await agent.open(ref, head)
  await agent.release(ref, threadId, true)
  server.activeWriter = true
  server.unavailable = true
  const s = await agent.open(ref, head, threadId)
  assert.ok(s.handoff?.unavailable)
  await assert.rejects(agent.open(ref, head, threadId, undefined, 'last'), /handoff changed/)
  await assert.rejects(agent.open(ref, head), /original thread/)
  server.activeWriter = false
  server.unavailable = false
  assert.equal((await agent.open(ref, head, threadId)).state, 'idle')
  assert.equal(agent.external(ref), false)
})

await test('handoff refuses a running turn and releases its lock if the desktop transfer fails', async (t) => {
  const { agent, finish, store, calls } = fixture(t)
  await agent.open(ref, head)
  await agent.prompt(ref, prompt)
  const transfer = t.mock.fn(() => {
    assert.ok(store.external(ref))
  })
  await assert.rejects(handoff(agent, ref, threadId, transfer), /idle/)
  assert.equal(transfer.mock.callCount(), 0)
  assert.equal(store.external(ref), false)
  finish('completed')
  await assert.rejects(
    handoff(agent, ref, threadId, async () => {
      transfer()
      throw new Error('No URL handler')
    }),
    /No URL handler/,
  )
  assert.equal(store.external(ref), false)
  assert.equal((await agent.open(ref, head, threadId)).state, 'idle')
  await handoff(agent, ref, threadId, transfer)
  assert.equal(store.external(ref), true)
  assert.equal(transfer.mock.callCount(), 2)
  assert.equal(calls.filter((c) => c.method === 'thread/unsubscribe').length, 2)
})

await test('a pending handoff holds the PR until Codex releases the original thread', async (t) => {
  const started = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  const { agent, server } = fixture(t, async (method) => {
    if (method === 'thread/unsubscribe') {
      started.resolve()
      await unblock.promise
    }
  })
  await agent.open(ref, head)
  const outgoing = agent.release(ref, threadId, true)
  await started.promise
  try {
    await assert.rejects(agent.prompt(ref, prompt), /Wait/)
    await assert.rejects(agent.open(ref, head, threadId), /already running/)
  } finally {
    unblock.resolve()
    await outgoing
  }
  assert.equal(server.turn, 0)
  assert.ok(agent.external(ref))
})

await test('an old turn response cannot revive a session after reconnecting with the same ID', async (t) => {
  const started = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  const { agent, current, server } = fixture(t, async (method) => {
    if (method === 'turn/start' && !server.closed) {
      started.resolve()
      await unblock.promise
    }
  })
  await agent.open(ref, head)
  const outgoing = agent.prompt(ref, prompt)
  await started.promise
  current().terminated('Client closed')
  const replacement = await agent.open(ref, head, threadId)
  const active = await agent.prompt(ref, prompt)
  assert.equal(active, replacement)
  assert.equal(active.turn, 'turn-1')
  unblock.resolve()
  await assert.rejects(outgoing, /disconnected/)
  assert.equal(active.turn, 'turn-1')
  assert.equal(active.state, 'working')
  assert.equal(active.error, undefined)
})

await test('catalog discovery filters hidden entries without acquiring a thread or a checkout', async (t) => {
  const { agent, store, calls } = fixture(t)
  const catalog = await agent.catalog(ref)
  assert.deepEqual(catalog.models, [
    { id: 'sample', name: 'Sample', defaultEffort: 'low', default: true, efforts: [] },
  ])
  assert.deepEqual(catalog.skills, [
    { name: 'review', path: '/tmp/example-review', description: 'Examine the patch' },
  ])
  assert.deepEqual(
    calls.map((c) => c.method),
    ['model/list', 'skills/list'],
  )
  assert.equal(store.local(ref).workspace, null)
  await agent.open(ref, head)
  await assert.rejects(
    agent.prompt(ref, { ...prompt, skill: '/tmp/example-disabled' }),
    /no longer available/,
  )
  assert.ok(!calls.some((c) => c.method === 'turn/start'))
})
await test('resuming a different thread is rejected without changing external ownership', async (t) => {
  const { agent, server, store } = fixture(t)
  await agent.open(ref, head)
  await agent.release(ref, threadId, true)
  server.resumeId = 'unrelated'
  await assert.rejects(agent.open(ref, head, threadId), /different thread/)
  assert.ok(agent.external(ref))
  assert.equal(store.local(ref).active, threadId)
  assert.equal(store.local(ref).threads.length, 1)
})
