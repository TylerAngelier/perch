// Exercise the self-contained plugin exactly as installed. Only the two loopback
// GitHub servers below receive requests. No Codex login or conversation is used.
import { log } from 'node:console'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { z } from 'zod'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import {
  OpenAIUiEntrypointSchema,
  OpenAISettingsReadResultSchema,
  OpenAIMentionSearchResultSchema,
} from '@openai/mcp-extensions'
import { certificates, configure, enterprise, path } from './enterpriseFixture'
import { ref, head, base } from './fixture'
import { parseReply } from '../src/shared/contracts/ipc'
import { urlFor } from '../src/shared/domain'
import { Store } from '../src/main/storage/store'
import { accountRoot } from '../src/main/github/hosts'

const cwd = resolve('dist/chatgpt/plugins/perch')
const config = z
  .object({
    mcpServers: z.object({
      perch: z.object({ command: z.string(), args: z.array(z.string()), cwd: z.literal('.') }),
    }),
  })
  .parse(JSON.parse(readFileSync(join(cwd, '.mcp.json'), 'utf8'))).mcpServers.perch
assert.equal(config.command, process.execPath, 'The plugin must use the verified Node executable')
const root = mkdtempSync(join(tmpdir(), 'perch-plugin-test-'))
const { ca, options } = certificates(root)
const first = await enterprise('Office', options)
const second = await enterprise('Lab', options)
const hosts = configure(root, [first, second])
const thread = randomUUID(),
  other = randomUUID()
const { host } = first
const login = 'reviewer'
const account = { host, login }
const anchor = { path, line: 10, side: 'RIGHT' }
const body = 'Should a policy cover this timeout?'
const active = new Set<Client>()
async function connect(configuredHost = host) {
  const client = new Client({ name: 'perch-test', version: '1.0.0' })
  active.add(client)
  await client.connect(
    new StdioClientTransport({
      ...config,
      cwd,
      env: {
        HOME: root,
        GH_CONFIG_DIR: hosts,
        GH_HOST: configuredHost,
        NODE_EXTRA_CA_CERTS: ca,
        PATH: process.env.PATH || '',
      },
    }),
  )
  const request = async (name: string, args: object = {}, id = thread, ok = true) => {
    const response = await client.callTool({ name, arguments: { ...args }, _meta: { threadId: id } })
    const result = z
      .object({
        isError: z.boolean().optional(),
        content: z.array(z.object({ text: z.string() })),
        _meta: z.record(z.string(), z.unknown()).optional(),
        structuredContent: z.unknown().optional(),
      })
      .parse(response)
    assert.equal(!result.isError, ok, name + ' ' + (result.content[0]?.text.slice(0, 300) || ''))
    return result
  }
  const checkLinks = async (expectedHost: string) => {
    const { tools } = await client.listTools()
    const entry = tools.find((t) => t.name === 'perch_link')?._meta?.['openai/ui']
    assert.deepEqual(entry, {
      entrypoints: [{ type: 'deepLink', patterns: ['https://' + expectedHost + '/*/*/pull/*'] }],
    })
  }
  return { client, request, checkLinks }
}
try {
  const dns = await connect('https://Code.Example.test:8443/')
  await dns.checkLinks('code.example.test:8443')
  await dns.request('perch_link', { url: 'https://code.example.test:8443/org/repo/pull/10' })
  await dns.request('perch_link', { url: 'https://code.example.test/org/repo/pull/10' }, thread, false)
  const { client, request, checkLinks } = await connect()
  await checkLinks(host)
  const url = urlFor(ref, host)
  const secondURL = urlFor(ref, second.host)
  const { tools } = await client.listTools()
  assert.deepEqual(
    tools
      .flatMap((t) =>
        z.object({ visibility: z.tuple([z.literal('app')]) }).safeParse(t._meta?.ui).success
          ? []
          : [t.name],
      )
      .sort(),
    ['perch_context', 'perch_draft', 'perch_open_review'],
  )
  const pages = new Map<string, string>()
  for (const [name, surface] of Object.entries({
    perch_inbox: 'global',
    perch_panel: 'thread',
    perch_link: 'deepLink',
    perch_patch: 'file',
  })) {
    const tool = tools.find((item) => item.name === name)
    const meta = z
      .object({
        ui: z.object({ visibility: z.tuple([z.literal('app')]), resourceUri: z.string() }),
        'openai/ui': z.object({ entrypoints: z.array(OpenAIUiEntrypointSchema) }),
      })
      .parse(tool?._meta)
    const entry = meta['openai/ui'].entrypoints[0]
    assert.equal(entry?.type, surface)
    const resource = await client.readResource({ uri: meta.ui.resourceUri })
    const content = z
      .object({ text: z.string(), mimeType: z.literal('text/html;profile=mcp-app') })
      .parse(resource.contents[0])
    assert.ok(content.text.includes('data-chatgpt="' + (surface === 'file' ? 'patch' : surface) + '"'))
    pages.set(name, meta.ui.resourceUri)
    const args =
      surface === 'deepLink'
        ? { url }
        : surface === 'file'
          ? { file: { name: 'change.diff', resourceUri: 'file-handle://patch/1' } }
          : {}
    const called = await request(name, args)
    assert.deepEqual(called.structuredContent, { surface, ...args })
  }
  assert.equal(new Set(pages.values()).size, 4)
  assert.deepEqual((await request('perch_open_review')).structuredContent, { surface: 'thread' })
  const files = url + '/files?diff=split#diff-fixture'
  assert.deepEqual((await request('perch_open_review', { url: files })).structuredContent, {
    surface: 'thread',
    url: files,
  })
  for (const name of ['perch_link', 'perch_open_review']) {
    for (const invalid of [
      secondURL,
      urlFor(ref, 'github.com'),
      url.replace('/pull/', '/issues/'),
      url.replace('https:', 'http:'),
    ]) {
      await request(name, { url: invalid }, thread, false)
    }
  }
  await request('perch_open_review', { host }, thread, false)
  assert.deepEqual(first.requests, [])
  assert.deepEqual(second.requests, [])
  log('All four entrypoints opened without contacting GitHub')
  const init = await request('perch_read', { method: 'init' })
  const profileId = z.uuid().parse(parseReply('init', init._meta?.value).profile.profileId)
  const selected = { ...ref, host, head, profileId }
  await request('perch_context', { url, section: 'overview' }, thread, false)
  await request('perch_draft', { url, body, anchor }, thread, false)
  assert.equal(init._meta?.thread, thread)
  assert.equal(init._meta?.resume, undefined)
  assert.equal(parseReply('init', init._meta?.value).profile.host, host)
  assert.deepEqual(init.content, [])
  const read = async (method: string, arg?: unknown) =>
    (await request('perch_read', { method, ...account, arg }))._meta?.value
  const save = async (method: string, arg: unknown) => request('perch_save', { method, ...account, arg })
  const settings = OpenAISettingsReadResultSchema.parse(
    (await request('perch_read_settings')).structuredContent,
  )
  assert.equal(settings.values.theme, 'system')
  await request('perch_update_settings', { set: { theme: 'dark' } })
  await save('settings', { wrap: false })
  const updated = parseReply(
    'init',
    (await request('perch_read', { method: 'init' }))._meta?.value,
  ).settings
  assert.equal(updated.theme, 'dark')
  assert.equal(updated.wrap, false)
  await request('perch_update_settings', { set: { model: 'bad' } }, thread, false)
  for (const method of [
    'start',
    'remove',
    'publish',
    'external',
    'copy',
    'settings',
    'workspaces',
    '__proto__',
  ]) {
    await request('perch_read', { ...account, method }, thread, false)
  }
  await request('perch_read', { method: 'index', host, login: 'another' }, thread, false)
  await request('perch_context', { ...selected, section: 'overview' }, thread, false)
  await request('perch_open_review', selected, thread, false)
  await request('perch_chat', { ...account, ref, action: { type: 'resume', id: other } }, thread, false)
  assert.equal(parseReply('pull', await read('pull', ref)).head, head)
  assert.equal(parseReply('files', await read('files', { ref, head, base })).files[0]?.path, path)
  const stale = { ...selected, profileId: randomUUID() }
  await request('perch_open_review', { url, ...selected }, thread, false)
  await request('perch_open_review', { url }, other)
  assert.equal((await request('perch_read', { method: 'init' }, other))._meta?.resume, undefined)
  await request('perch_open_review', stale, thread, false)
  await request('perch_context', { ...stale, section: 'overview' }, thread, false)
  await request('perch_draft', { ...stale, base, anchor, body }, thread, false)
  const opened = await request('perch_open_review', selected)
  assert.deepEqual(opened.structuredContent, { surface: 'thread', url, head })
  assert.ok(opened.content[0]?.text.includes(url))
  const overview = async (target: object) => {
    const result = await request('perch_context', { ...target, section: 'overview' })
    return z.object({ host: z.string(), url: z.url() }).parse(JSON.parse(result.content[0]?.text || ''))
  }
  assert.deepEqual(await overview(selected), { host, url })
  assert.equal((await request('perch_read', { method: 'init' }, other))._meta?.resume, undefined)
  const peer = await connect()
  const restored = await peer.request('perch_read', { method: 'init' })
  assert.equal(parseReply('init', restored._meta?.value).profile.profileId, profileId)
  assert.equal(z.object({ id: z.string() }).parse(restored._meta?.resume).id, thread)
  await request('perch_chat', { ...account, ref, action: { type: 'link', head } }, other)
  const linked = parseReply('index', await read('index'))[0]
  assert.deepEqual(
    linked?.chats?.map((link) => link.id),
    [other, thread],
  )
  assert.equal(linked?.threads, 2)
  await request('perch_chat', { ...account, ref, action: { type: 'forget', id: other } })
  assert.equal((await request('perch_read', { method: 'init' }, other))._meta?.resume, undefined)
  const mentions = OpenAIMentionSearchResultSchema.parse(
    (await request('search_mentions', { query: 'policy' })).structuredContent,
  )
  assert.equal(mentions.items.length, 1)
  const uri = mentions.items[0]?.uri
  assert.ok(uri)
  const contents = (await client.readResource({ uri })).contents[0]
  assert.ok(
    contents &&
      'text' in contents &&
      typeof contents.text === 'string' &&
      contents.text.includes(url) &&
      contents.text.includes(head) &&
      contents.text.includes(profileId),
  )
  log('Settings, chat restore, explicit unlink and mentions verified across two connections')
  const note = 'Keep this private.'
  await save('draft', { ref, draft: { head, body: note, kind: 'note', code: '' } })
  await request('perch_context', { ...selected, section: 'drafts' }, thread, false)
  await request('perch_context', { ...selected, head: base, section: 'overview' }, thread, false)
  const diff = await request('perch_context', { ...selected, section: 'diff', path })
  assert.ok(diff.content[0]?.text.includes('policy10') && !JSON.stringify(diff).includes(note))
  await request('perch_draft', { ...selected, base: head, anchor, body }, thread, false)
  await request(
    'perch_draft',
    { ...selected, base, anchor: { ...anchor, line: 99 }, body },
    thread,
    false,
  )
  const [agent] = await Promise.all([
    request('perch_agent_draft', { ...account, ref, head, base, anchor, body }),
    peer.request('perch_draft', { ...selected, base, anchor, body }),
  ])
  const local = parseReply('local', await read('local', ref))
  assert.equal(local.workspace, null)
  assert.equal(local.drafts.comments.length, 2)
  const draft = local.drafts.comments.find((d) => d.kind === 'comment')
  assert.ok(draft)
  assert.equal(draft.origin, 'codex')
  assert.equal(draft.id, agent._meta?.value)
  assert.match(draft.code, /policy10/)
  assert.deepEqual(first.reviews, [])
  const publish = (id: string, ok = true) =>
    request(
      'perch_publish',
      {
        ...account,
        method: 'publish',
        arg: {
          ref,
          action: { type: 'submit', head, summary: '', verdict: 'COMMENT', draftRevisions: [id] },
        },
      },
      thread,
      ok,
    )
  await publish(randomUUID(), false)
  const writer = new Store(
    accountRoot(join(root, 'Library', 'Application Support', 'Perch ChatGPT'), host, login),
  )
  try {
    await writer.withReviewWrite(ref, async () => {
      const collision = await publish(draft.revision || draft.id, false)
      assert.match(collision.content[0]?.text || '', /in progress/)
    })
  } finally {
    writer.close()
  }
  assert.equal(first.reviews.length, 0)
  await publish(draft.revision || draft.id)
  assert.equal(first.reviews.length, 1)
  assert.ok(JSON.stringify(first.reviews).includes(body) && !JSON.stringify(first.reviews).includes(note))
  assert.equal(parseReply('local', await read('local', ref)).drafts.comments[0]?.body, note)
  await publish(draft.revision || draft.id, false)
  assert.equal(first.reviews.length, 1)
  log('Validated agent anchors, deduplication, private notes and a single loopback review submission')
  configure(root, [second])
  const remaining = first.requests.length
  await request('perch_save', { ...account, method: 'settings', arg: { wrap: true } }, thread, false)
  await request('perch_context', { ...selected, section: 'overview' }, thread, false)
  await peer.request('perch_open_review', selected, thread, false)
  assert.equal(first.requests.length, remaining)
  configure(root, [first, second])
  assert.equal(
    parseReply('init', (await request('perch_read', { method: 'init' }))._meta?.value).settings.wrap,
    false,
  )
  assert.equal(parseReply('local', await read('local', ref)).drafts.comments.length, 1)
  log('Revalidated the CLI login without reading from an account after logout')
  let updates = 0
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    updates++
  })
  await request(
    'perch_save',
    { method: 'switchHost', arg: 'not-signed-in.example', ...account },
    thread,
    false,
  )
  await checkLinks(host)
  assert.equal(updates, 0)
  await save('switchHost', 'https://' + second.host + '/')
  await checkLinks(second.host)
  assert.equal(updates, 1)
  const peerInit = await peer.request('perch_read', { method: 'init' })
  assert.equal(parseReply('init', peerInit._meta?.value).profile.host, second.host)
  await peer.checkLinks(second.host)
  const restarted = await connect()
  await restarted.checkLinks(second.host)
  for (const name of ['perch_link', 'perch_open_review']) {
    await request(name, { url }, thread, false)
    await peer.request(name, { url }, thread, false)
    await request(name, { url: secondURL })
  }
  const switched = await request('perch_read', { method: 'init' })
  assert.equal(parseReply('init', switched._meta?.value).profile.host, second.host)
  assert.equal(switched._meta?.resume, undefined)
  await request('perch_context', { ...selected, host: second.host, section: 'overview' }, thread, false)
  assert.deepEqual(
    (await request('perch_read', { method: 'index', host: second.host, login }))._meta?.value,
    [],
  )
  assert.equal(parseReply('local', await read('local', ref)).drafts.comments.length, 1)
  const nextId = z.uuid().parse(parseReply('init', switched._meta?.value).profile.profileId)
  assert.notEqual(nextId, profileId)
  await request('perch_read', { method: 'pull', host: second.host, login, arg: ref })
  const next = { ...selected, host: second.host, section: 'overview' }
  await request('perch_context', next, thread, false)
  assert.deepEqual(await overview({ ...next, profileId: nextId }), { host: second.host, url: secondURL })
  assert.deepEqual(await overview(selected), { host, url })
  assert.deepEqual(second.reviews, [])
  for (const instance of [first, second]) {
    assert.deepEqual(instance.errors, [])
  }
  assert.equal(existsSync(join(root, 'Library', 'Application Support', 'Perch')), false)
  log('Host switching preserved the original panel and scoped all private data')
} finally {
  await Promise.allSettled(Array.from(active, (c) => c.close()))
  first.close()
  second.close()
  rmSync(root, { recursive: true, force: true })
}
