import assert from 'node:assert/strict'
import { test } from 'node:test'
import { App } from '@modelcontextprotocol/ext-apps'
import { z } from 'zod'
import { registerReviewTools } from '../src/ui/chatgpt/tools'
import { urlFor } from '../src/shared/domain'
import { base, head, makeFixture, nameFor, ref } from './fixture'

type Context = NonNullable<Parameters<typeof registerReviewTools>[1]>
type Panel = ReturnType<Parameters<typeof registerReviewTools>[2]>
type Tool = Parameters<Context['registerTool']>[0]
const path = nameFor(0)
const anchor = { path, side: 'RIGHT', startLine: 9, line: 10 }
const body = 'Can we handle timeouts?'
const commit = 'a'.repeat(40)
const state = z.object({
  review: z.string(),
  host: z.string(),
  url: z.url(),
  files: z.array(z.object({ path: z.string() })),
  selected: z.string().optional(),
  nextOffset: z.number().optional(),
  total: z.number(),
})

function mount() {
  const { pr, data } = makeFixture(27)
  const jumps: Array<Parameters<Panel['go']>> = []
  const panel: Panel = {
    profile: { host: 'github.com', login: 'private-login' },
    pr,
    scope: { kind: 'full' },
    reviews: [],
    tab: 'files',
    files: data,
    full: data,
    status: 'success',
    stale: false,
    editing: false,
    selected: path,
    go: (...args) => {
      jumps.push(args)
    },
    setTab: (tab) => {
      panel.tab = tab
    },
    setScope: (scope) => {
      panel.scope = scope
    },
  }
  const tools = new Map<string, Tool>()
  const registry: Context = {
    registerTool(tool, { signal }) {
      assert(!tools.has(tool.name))
      tools.set(tool.name, tool)
      signal.addEventListener('abort', () => tools.delete(tool.name), { once: true })
    },
  }
  const calls: Array<unknown> = []
  const app = new App(
    { name: 'test', version: '1' },
    { tools: { listChanged: true } },
    { autoResize: false },
  )
  app.callServerTool = async (request) => {
    calls.push(request)
    return { content: [], _meta: { value: 'private-draft-id' } }
  }
  const dispose = registerReviewTools(app, registry, () => panel, assert.fail)
  function run(name: string, args: unknown) {
    const tool = tools.get(name)
    assert(tool)
    return tool.execute(args)
  }
  const inspect = async (args: unknown = {}) =>
    state.parse(JSON.parse(await run('perch_review_state', args)))
  return { app, registry, tools, run, inspect, panel, data, jumps, calls, dispose }
}

await test('mounted tools expose only a bounded page of PR metadata and expire on close', async () => {
  const { tools, run, inspect, app, dispose } = mount()
  assert.equal(app.onlisttools, undefined)
  assert.deepEqual(
    [...tools.keys()],
    ['perch_review_state', 'perch_show_view', 'perch_show_file', 'perch_add_draft'],
  )
  const tool = tools.get('perch_review_state')
  assert(tool?.annotations.readOnlyHint)
  const raw = await tool.execute({})
  assert.doesNotMatch(raw, /private-login|patch|delay10|Policy changes/)
  const { review, nextOffset, files, selected, total } = state.parse(JSON.parse(raw))
  assert.equal(selected, path)
  assert.equal(nextOffset, 25)
  assert.equal(files.length, 25)
  await assert.rejects(inspect({ offset: nextOffset }), /review token/)
  const page = await inspect({ review, offset: nextOffset })
  assert.equal(page.nextOffset, undefined)
  assert.equal(page.files[0]?.path, nameFor(25))
  assert.equal(page.files.length + files.length, total)
  await assert.rejects(run('perch_review_state', { repo: 'elsewhere/repo' }), /Invalid arguments/)
  dispose()
  assert.equal(tools.size, 0)
  await assert.rejects(tool.execute({}), /closed/)
})

await test('agent links follow the connected host and previous review tokens stop working', async () => {
  const { inspect, panel, run, dispose } = mount()
  const first = await inspect()
  assert.equal(first.url, urlFor(ref, 'github.com'))
  panel.profile.host = 'github.corp.example:8443'
  const second = await inspect()
  assert.equal(second.host, panel.profile.host)
  assert.equal(second.url, urlFor(ref, second.host))
  await assert.rejects(run('perch_show_view', { review: first.review, view: 'files' }), /changed/)
  assert.notEqual(second.review, first.review)
  dispose()
})

await test('navigation validates exact hunk coordinates, active comparison, identity and edits', async () => {
  const { run, inspect, panel, jumps } = mount()
  const { review } = await inspect()
  const show = (args: object) => run('perch_show_file', { review, path, ...args })
  await show({ ...anchor, side: 'LEFT' })
  assert.deepEqual(jumps, [[{ ...anchor, side: 'LEFT' }, panel.scope]])
  for (const args of [
    { path: '../settings' },
    { path: 'private' },
    { line: 0 },
    { side: 'RIGHT' },
    { line: 10, startLine: 11 },
    { startLine: 10, line: 70 },
  ]) {
    await assert.rejects(show(args))
  }
  panel.editing = true
  await assert.rejects(show({}), /edit/)
  panel.editing = false
  panel.status = 'pending'
  await assert.rejects(show({}), /loading/)
  panel.status = 'success'
  for (const mutate of [
    () => {
      panel.profile.profileId = crypto.randomUUID()
    },
    () => {
      panel.profile.login = 'other'
    },
    () => {
      panel.pr.number++
    },
    () => {
      panel.pr.head = commit
    },
    () => {
      panel.pr.base = commit
    },
    () => {
      panel.scope = { kind: 'commit', sha: commit }
    },
  ]) {
    const page = await inspect()
    mutate()
    await assert.rejects(show({ review: page.review }), /changed/)
  }
  assert.equal(jumps.length, 1)
})

await test('incremental reviews require a submitted review and allow only shared new-side draft coordinates', async () => {
  const { run, inspect, panel, data, calls } = mount()
  const { review } = await inspect()
  await run('perch_show_view', { review, view: 'checks' })
  assert.equal(panel.tab, 'checks')
  const since = () => run('perch_show_view', { review, view: 'since-last-review' })
  await assert.rejects(since(), /latest review/)
  panel.reviews = [
    {
      id: 'review_1',
      dbid: 1,
      author: 'a',
      body: 'private-review-body',
      date: '',
      url: '',
      canEdit: false,
      canDelete: false,
      kind: 'review',
      state: 'COMMENTED',
      viewerDidAuthor: true,
      submittedAt: '2026-01-01T00:00:00Z',
      commit,
    },
  ]
  await since()
  assert.deepEqual(panel.scope, { kind: 'since-review', from: commit, reviewId: 'review_1' })
  panel.files = { ...data, base: commit }
  const raw = await run('perch_review_state', {})
  assert.doesNotMatch(raw, /private-review-body/)
  const page = state.parse(JSON.parse(raw))
  const save = (side: string) => run('perch_add_draft', { review: page.review, ...anchor, side, body })
  await assert.rejects(save('LEFT'), /full GitHub patch/)
  panel.full = { ...data, files: [] }
  await assert.rejects(save('RIGHT'), /full GitHub patch/)
  panel.full = data
  await save('RIGHT')
  assert.equal(calls.length, 1)
  await run('perch_show_view', { review: page.review, view: 'full' })
  assert.deepEqual(panel.scope, { kind: 'full' })
})

await test('agent drafts bind to the open PR, never publish and suppress duplicate in-flight writes', async () => {
  const { app, run, inspect, panel, calls, data } = mount()
  const { review } = await inspect()
  const save = (args: object = {}) => run('perch_add_draft', { review, ...anchor, body, ...args })
  await assert.rejects(save({ publish: true }))
  await assert.rejects(save({ body: '  ' }))
  await assert.rejects(save({ startLine: 11 }))
  panel.stale = true
  await assert.rejects(save(), /open PR/)
  panel.stale = false
  panel.pr.state = 'closed'
  await assert.rejects(save(), /open PR/)
  panel.pr.state = 'open'
  panel.full = { ...data, head: commit }
  await assert.rejects(save(), /open PR/)
  panel.full = data
  assert.equal(calls.length, 0)
  const first = save()
  await assert.rejects(save(), /already/)
  assert.deepEqual(JSON.parse(await first), { saved: true, published: false, ...ref, head, anchor })
  assert.deepEqual(calls, [
    { name: 'perch_agent_draft', arguments: { ref, head, base, anchor, body, ...panel.profile } },
  ])
  app.callServerTool = async () => {
    throw new Error('private token')
  }
  await assert.rejects(save(), /Could not verify/)
  app.callServerTool = async () => ({ isError: true, content: [{ type: 'text', text: 'private token' }] })
  await assert.rejects(
    save(),
    /^Error: Could not verify a saved draft. Check the current PR and its local drafts.$/,
  )
  panel.scope = { kind: 'commit', sha: head }
  await assert.rejects(save({ review: (await inspect()).review }), /full GitHub patch/)
})

await test('failed registrations clean up the other tools and never expose host errors', async () => {
  const { app, panel, tools, registry, dispose } = mount()
  dispose()
  for (const delayed of [true, false]) {
    const warnings: Array<string> = []
    const close = registerReviewTools(
      app,
      {
        registerTool(tool, options) {
          if (tool.name === 'perch_show_view') {
            const error = new Error('private path')
            if (delayed) {
              return Promise.reject(error)
            }
            throw error
          }
          return registry.registerTool(tool, options)
        },
      },
      () => panel,
      (s) => warnings.push(s),
    )
    await Promise.resolve()
    assert.equal(tools.size, 0)
    assert.equal(warnings.length, 1)
    assert.doesNotMatch(warnings.join(), /private path/)
    assert.equal(app.onlisttools, undefined)
    close()
  }
})

await test('the SDK tool fallback lists, invokes and removes the same tools when WebMCP is absent', async () => {
  const { app, panel, dispose } = mount()
  dispose()
  const extra = {
    requestId: 1,
    signal: new AbortController().signal,
    sendRequest: async () => assert.fail(),
    sendNotification: async () => assert.fail(),
  }
  for (let i = 0; i < 2; i++) {
    const close = registerReviewTools(app, undefined, () => panel, assert.fail)
    assert(app.onlisttools && app.oncalltool)
    const list = await app.onlisttools({}, extra)
    assert.equal(list.tools.length, 4)
    const result = await app.oncalltool({ name: 'perch_review_state', arguments: {} }, extra)
    const item = result.content[0]
    assert(item?.type === 'text')
    assert.equal(state.parse(JSON.parse(item.text)).selected, path)
    const stale = await app.oncalltool(
      { name: 'perch_show_file', arguments: { review: 'expired', path } },
      extra,
    )
    assert.equal(stale.isError, true)
    assert.match(JSON.stringify(stale.content), /perch_review_state/)
    close()
    assert.equal((await app.onlisttools({}, extra)).tools.length, 0)
  }
})
