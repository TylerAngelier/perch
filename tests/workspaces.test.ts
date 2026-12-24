import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Worktrees } from '../src/main/application/workspaces'
import type { CheckoutDriver } from '../src/main/application/workspaces'
import type { Workspace, Ref } from '../src/shared/domain'
import { defaults, key } from '../src/shared/domain'

const ref = { repo: 'test/app', number: 42 }
const head = 'b'.repeat(40)
const initial: Workspace = {
  ...ref,
  head,
  path: '/managed',
  branch: 'feature',
  created: 1,
  updated: 2,
  pinned: false,
}
const unexpected = async () => assert.fail('Unexpected Git operation')
function setup() {
  let current: Workspace | null = { ...initial }
  const settings = { ...defaults }
  const store = {
    settings: () => settings,
    local: () => ({ workspace: current && { ...current } }),
    workspaces: () => (current ? [{ ...current }] : []),
    workspace: (_ref: Ref, value: Workspace | null) => {
      current = value
    },
  }
  const remote = {
    requireHead: async () => assert.fail('No revision change expected'),
    status: async () => ({ closed: false, closedAt: undefined }),
  }
  const driver: CheckoutDriver = {
    location: () => initial.path,
    verify: unexpected,
    create: unexpected,
    files: unexpected,
    update: unexpected,
    preview: unexpected,
    commit: unexpected,
    push: unexpected,
    inspect: async () => ({ branch: '', commits: 0, modified: [], ignored: false }),
    remove: async (_w, recheck) => {
      recheck()
    },
  }
  const trees = new Worktrees(store, remote, driver)
  return { store, remote, driver, trees, settings }
}

await test('a pin, handoff or replacement during the GitHub lookup cancels automatic cleanup', async () => {
  for (const action of ['pin', 'handoff', 'replace', 'touch']) {
    const { trees, remote, store } = setup()
    remote.status = async () => {
      if (action === 'pin') {
        trees.pin(ref, true)
      } else if (action === 'handoff') {
        trees.busyAgent = () => true
      } else if (action === 'replace') {
        store.workspace(ref, { ...initial, head: 'a'.repeat(40), created: 3 })
      } else {
        trees.touch(ref)
      }
      return { closed: false, closedAt: undefined }
    }
    assert.deepEqual(await trees.sweep(), [])
    assert.ok(store.local().workspace)
  }
})

await test('the final deletion check sees new settings, edits and active sessions', async () => {
  for (const action of ['disable', 'touch', 'session']) {
    const { trees, driver, store, settings } = setup()
    let checked = false
    let removed = false
    driver.remove = async (_w, recheck) => {
      checked = true
      if (action === 'disable') {
        settings.cleanup = false
      } else if (action === 'touch') {
        trees.touch(ref)
      } else {
        trees.busyAgent = () => true
      }
      recheck()
      removed = true
    }
    assert.deepEqual(await trees.sweep(), [])
    assert.equal(checked, true)
    assert.equal(removed, false)
    assert.ok(store.local().workspace)
  }
})

await test('a late status response cannot authorize removing a replacement checkout', async () => {
  const { trees, driver, store } = setup()
  driver.inspect = async () => {
    store.workspace(ref, { ...initial, created: 3 })
    return { branch: '', commits: 0, modified: [], ignored: false }
  }
  await assert.rejects(trees.remove(ref), /Worktree changed/)
  assert.equal(store.local().workspace?.created, 3)
})

await test('automatic cleanup skips access failures and only removes a verified idle checkout', async () => {
  const { trees, store, remote } = setup()
  const before = remote.status
  remote.status = async () => {
    throw new Error('Offline')
  }
  assert.deepEqual(await trees.sweep(), [])
  assert.deepEqual(store.local().workspace, initial)
  remote.status = before
  assert.deepEqual(await trees.sweep(), [key(ref)])
  assert.equal(store.local().workspace, null)
})
