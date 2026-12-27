import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { Session } from '../src/main/chatgpt/session'
import { GitHubHTTP } from '../src/main/github/http'
import { key } from '../src/shared/domain'

await test('account changes retire old credentials after pending calls and invalidate same-head attachments', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'perch-session-'))
  const host = 'github.com'
  let active = 'alice'
  t.mock.method(GitHubHTTP, 'connect', async () => {
    const login = active
    const client = new GitHubHTTP(
      login,
      async () => {
        throw new Error('Unexpected network request')
      },
      host,
    )
    t.mock.method(client, 'hasCurrentCredential', async () => active === login)
    return { client, user: { login } }
  })
  const session = new Session('test', root)
  const gate = Promise.withResolvers<void>()
  const ref = { repo: 'owner/repo', number: 3 }
  const head = 'a'.repeat(40)
  const slot = 'chatgpt:opened:' + key(ref)
  try {
    const first = await session.profile(host)
    first.s.store.putCache(slot, head, 60)
    const oldClose = t.mock.method(first.s.store, 'close')
    const pending = session.track(gate.promise)
    active = 'bob'
    const [second, concurrent] = await Promise.all([session.profile(host), session.profile(host)])
    assert.equal(concurrent, second)
    assert.notEqual(first.profileId, second.profileId)
    assert.equal(oldClose.mock.callCount(), 0)
    second.s.store.putCache(slot, head, 60)
    const select = (profileId: string) => session.selected(host, ref, head, { profileId })
    await assert.rejects(select(first.profileId), /account changed/)
    await assert.rejects(session.selected(host, ref, head, { login: 'alice' }), /account changed/)
    assert.equal(await select(second.profileId), second)
    gate.resolve()
    await pending
    await setImmediate()
    assert.equal(oldClose.mock.callCount(), 1)
    const secondClose = t.mock.method(second.s.store, 'close')
    active = 'alice'
    const restored = await select(first.profileId)
    assert.notEqual(first, restored)
    assert.equal(secondClose.mock.callCount(), 1)
    const lastClose = t.mock.method(restored.s.store, 'close')
    await session.close()
    assert.equal(lastClose.mock.callCount(), 1)
    assert.equal(oldClose.mock.callCount(), 1)
  } finally {
    gate.resolve()
    await session.close()
    rmSync(root, { recursive: true, force: true })
  }
})
