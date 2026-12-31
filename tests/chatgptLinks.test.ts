import assert from 'node:assert/strict'
import { test } from 'node:test'
import { App } from '@modelcontextprotocol/ext-apps'
import { instructions } from '../src/main/codex/tools'
import { defaults, parsePullLink, urlFor } from '../src/shared/domain'
import type { AgentEvent } from '../src/shared/domain'
import { connectPanel } from '../src/ui/chatgpt/bridge'

const ref = { repo: 'Acme/project', number: 12 }
const path = '/Acme/project/pull/12'
const host = 'code.example.test:8443'

await test('Perch agent and browser links use the web origin of the selected host', () => {
  for (const name of [host, 'org.ghe.com', 'github.com']) {
    const url = 'https://' + name + path
    assert.equal(urlFor(ref, name), url)
    assert.ok(instructions(ref, 'a'.repeat(40), name).includes(url))
    assert.deepEqual(parsePullLink(url, name), { ref, url })
    assert.deepEqual(parsePullLink(path, name), { ref, url })
    const suffix = '/files?diff=split#diff-abc'
    assert.deepEqual(parsePullLink(path + suffix, name), { ref, url: url + suffix })
    assert.deepEqual(parsePullLink(url + suffix, name), { ref, url: url + suffix })
  }
})

await test('ChatGPT links must target an HTTPS pull request on the connected host and port', () => {
  for (const value of [
    'https://github.com' + path,
    'https://code.example.test' + path,
    'https://code.example.test:8444' + path,
    'https://user@' + host + path,
    'https://' + host + '@github.com' + path,
    'http://' + host + path,
    '//' + host + path,
    'https://' + host + '/Acme/project/issues/12',
    'https://' + host + '/Acme/project#12',
    '/Acme/project/pull/0',
    '/Acme/../pull/12',
    '/Users/reviewer/private/file.ts',
    path + '/../../issues/4',
    path + '/%2e%2e/settings',
    'Acme/project#12',
  ]) {
    assert.equal(parsePullLink(value, host), null, value)
  }
})

await test('queued links and late responses stay with their original GitHub account', async (t) => {
  Object.assign(globalThis, {
    document: { documentElement: { dataset: { chatgpt: 'deepLink' } } },
    window: new EventTarget(),
  })
  t.after(() => {
    Reflect.deleteProperty(globalThis, 'document')
    Reflect.deleteProperty(globalThis, 'window')
  })
  const app = new App({ name: 'test', version: '1' }, {}, { autoResize: false })
  const late = Promise.withResolvers<{ content: []; _meta: { value: [] } }>()
  const thread = crypto.randomUUID()
  const opened: Array<string> = []
  app.openLink = async ({ url }) => {
    opened.push(url)
    return {}
  }
  app.callServerTool = async ({ arguments: args }) => {
    if (args?.method === 'index') {
      return late.promise
    }
    if (args?.method === 'switchHost') {
      return { content: [], _meta: {} }
    }
    assert.equal(args?.method, 'init')
    const profile = { host: args.host || host, login: 'reviewer', name: 'Reviewer', gh: 'test' }
    const value = { profile, settings: defaults, version: '1', active: [] }
    return { content: [], _meta: { value, thread } }
  }
  const { navigate, bridge, activeChat } = connectPanel(app)
  const events: Array<AgentEvent> = []
  navigate(path + '/files', 'initial')
  const off = bridge.listen((e) => events.push(e))
  t.after(off)
  assert.equal(events.length, 0)
  await bridge.call('init', undefined)
  assert.equal(activeChat(), thread)
  assert.deepEqual(events.shift(), { kind: 'open', source: 'inbox', ref, target: 'files' })
  await bridge.call('external', urlFor(ref, host))
  assert.deepEqual(opened, [urlFor(ref, host)])
  const request = bridge.call('index', undefined)
  await bridge.call('switchHost', 'https://GitHub.com/')
  assert.equal(activeChat(), undefined)
  late.resolve({ content: [], _meta: { value: [] } })
  await assert.rejects(request, /account changed/)
  navigate(urlFor(ref, host))
  navigate(path, 'initial')
  assert.equal(events.length, 0)
  const info = await bridge.call('init', undefined)
  assert.equal(info.profile.host, 'github.com')
  assert.equal(events.shift()?.kind, 'toast')
  navigate(path + '/checks')
  assert.deepEqual(events, [{ kind: 'open', source: 'inbox', ref, target: 'checks' }])
})
