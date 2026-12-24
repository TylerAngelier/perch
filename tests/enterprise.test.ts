import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { accountRoot, initialHost, saveHost } from '../src/main/github/hosts'
import { endpoints, gitURL, otherHost, parseHost, publicHost } from '../src/shared/host'
import { parseRef, urlFor } from '../src/shared/domain'
import { GitHubHTTP } from '../src/main/github/http'
import { Store } from '../src/main/storage/store'
import { makeFixture } from './fixture'

const host = 'code.corp.example'
const ref = { repo: 'acme_staff/cascade', number: 37 }

await test('GitHub hosts are HTTPS authorities, never paths, credentials or shell arguments', () => {
  for (const name of [host, ' HTTPS://Code.Corp.Example/ ', host + ':443']) {
    assert.equal(parseHost(name), host)
  }
  for (const name of ['git', 'code-test.example:9443', '127.0.0.1:8443']) {
    assert.equal(parseHost(name), name)
  }
  for (const name of [
    '',
    '.',
    '..',
    'api/../github.com',
    'https://user:pass@host',
    'http://example.com',
    'host?key',
    'host#token',
    'bad;cmd',
    String.raw`a\b`,
    'host:65536',
    'a..b',
    'a.-b',
    '0001.1',
    'a.b.',
    '--hostname',
    'github.com:0',
    'test.x/api/v3',
    'https://127.1:1234',
    'file:///tmp/host',
  ]) {
    assert.equal(parseHost(name), undefined, name)
  }
})
await test('paths and pasted references are scoped to the active host', () => {
  const url = 'https://' + host + '/acme_staff/cascade/pull/37'
  assert.equal(urlFor(ref, host), url)
  assert.equal(gitURL(host, ref.repo), 'https://' + host + '/acme_staff/cascade.git')
  for (const raw of [url, url + '/files#diff-123', url.replace('https://', '')]) {
    assert.deepEqual(parseRef(raw, host), ref)
    assert.equal(parseRef(raw), null)
    assert.equal(otherHost(raw, publicHost), host)
    assert.equal(otherHost(raw, host), undefined)
  }
  for (const raw of ['acme_staff/cascade#37', 'acme_staff/cascade/pull/37']) {
    assert.deepEqual(parseRef(raw, host), ref)
    assert.equal(otherHost(raw, host), undefined)
  }
  assert.equal(otherHost(host + '/acme_staff/cascade#37', publicHost), host)
  assert.equal(otherHost('repo:team/tools ' + url, publicHost), host)
  assert.equal(
    otherHost('https://secret@' + host + '/acme_staff/cascade/pull/37', publicHost),
    'another host',
  )
  assert.equal(parseRef('https://github.com/acme_staff/cascade/pull/37', host), null)
})
await test('GitHub.com, Enterprise Server and Enterprise Cloud data residency route REST, writes, GraphQL and Git', async (t) => {
  const requests: Array<{ url: string; method?: string; auth: string | null }> = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    requests.push({
      url,
      method: options.method ?? 'GET',
      auth: new Headers(options.headers).get('authorization'),
    })
    return Response.json({ data: { ok: true } })
  })
  for (const [name, rest, gql] of [
    [publicHost, 'https://api.github.com', 'https://api.github.com/graphql'],
    [host, 'https://code.corp.example/api/v3', 'https://code.corp.example/api/graphql'],
    ['acme.ghe.com', 'https://api.acme.ghe.com', 'https://api.acme.ghe.com/graphql'],
    [
      'ghe.example.org:8443',
      'https://ghe.example.org:8443/api/v3',
      'https://ghe.example.org:8443/api/graphql',
    ],
  ] as const) {
    const api = new GitHubHTTP('Reviewer', async () => name, name)
    assert.equal(api.host, name)
    await api.get('/user')
    await api.write('/repos/acme/a/issues/3/comments', 'POST', { body: 'fixture' })
    await api.graphql('query {viewer{login}}')
    await api.graphql('mutation {test}')
    assert.deepEqual(requests.splice(0), [
      { url: rest + '/user', method: 'GET', auth: 'Bearer ' + name },
      { url: rest + '/repos/acme/a/issues/3/comments', method: 'POST', auth: 'Bearer ' + name },
      { url: gql, method: 'POST', auth: 'Bearer ' + name },
      { url: gql, method: 'POST', auth: 'Bearer ' + name },
    ])
    assert.equal(gitURL(name, ref.repo), 'https://' + name + '/' + ref.repo + '.git')
    await assert.rejects(api.get('//another.example/url'), /Invalid GitHub path/)
  }
})
await test('signed log redirects keep credentials inside the API', async (t) => {
  const api = new GitHubHTTP('viewer', async () => 'fixture', host)
  const urls = ['https://downloads.example/log', '/downloads/log', '/api/v3/moved']
  let location = ''
  const sent: Array<string | null> = []
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    if (url.endsWith('/logs')) {
      return new Response(null, { status: 302, headers: { location } })
    }
    sent.push(new Headers(options.headers).get('authorization'))
    return Response.json({ ok: true })
  })
  for (const url of urls) {
    location = url
    await api.get('/logs')
  }
  for (const url of ['http://' + host + '/api/v3/other', 'https://user@host/other']) {
    location = url
    await assert.rejects(api.get('/logs'), /Unsafe redirect/)
  }
  await assert.rejects(api.get('/../not-api'), /Invalid GitHub path/)
  assert.deepEqual(sent, [null, null, 'Bearer fixture'])
  assert.equal(endpoints(host).web, 'https://' + host)
})
await test('same identity and PR stay isolated by host, preserving the original public profile', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'perch-profiles-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  assert.equal(accountRoot(root, publicHost, 'Viewer'), join(root, 'accounts', 'viewer'))
  assert.throws(() => accountRoot(root, host, '..'))
  assert.throws(() => accountRoot(root, '../elsewhere', 'viewer'))
  saveHost(root, host)
  assert.equal(await initialHost(root), host)
  assert.equal(readFileSync(join(root, 'github-host'), 'utf8').trim(), host)
  const personal = new Store(accountRoot(root, publicHost, 'Viewer'))
  const corporate = new Store(accountRoot(root, host, 'VIEWER'))
  const pr = makeFixture(1).pr
  try {
    personal.remember(pr)
    corporate.remember(pr)
    corporate.putCache('test', 'enterprise', 1000 * 60)
    assert.equal(personal.cache('test'), undefined)
    assert.equal(corporate.cache('test'), 'enterprise')
    assert.notEqual(personal.root, corporate.root)
  } finally {
    personal.close()
    corporate.close()
  }
})
