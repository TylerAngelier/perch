import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TestContext } from 'node:test'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { GitHubHTTP, ResponseTooLarge } from '../src/main/github/http'
import { GitHubRepository } from '../src/main/github/repository'
import { accountRoot } from '../src/main/github/hosts'
import { Store } from '../src/main/storage/store'
import { StructuralNavigation } from '../src/main/application/navigation'
import { projectId } from '../src/main/domain/navigation'
import { Indexer } from '../src/main/intelligence/indexer'

const oid = (text: string) =>
  createHash('sha1')
    .update('blob ' + Buffer.byteLength(text) + '\0' + text)
    .digest('hex')
const before = { ref: { repo: 'acme/source', number: 9 }, sha: 'd'.repeat(40) }
const after = { ...before, sha: 'e'.repeat(40) }
const root = 'f'.repeat(40)
const entry = (path: string, text: string) => ({
  type: 'blob',
  mode: '100644',
  path,
  sha: oid(text),
  size: Buffer.byteLength(text),
})
function fixture(t: TestContext) {
  const temp = mkdtempSync(join(tmpdir(), 'perch-code-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const create = (name = 'reader', host = 'github.com') => {
    const store = new Store(accountRoot(temp, host, name))
    t.after(() => store.close())
    const api = new GitHubHTTP(name, undefined, host)
    const repository = new GitHubRepository(api, store)
    return { repository, store, api }
  }
  return { ...create(), create }
}
await test('repository browsing pins each side of a rename, shares immutable blobs, and isolates accounts', async (t) => {
  const { api, store, repository, create } = fixture(t)
  const calls: Array<string> = []
  const source = 'export const π = 3.14\n'
  const get = t.mock.method(api, 'get', async (path: string) => {
    calls.push(path)
    const sha = path.split('/').at(-1)?.split('?')[0]
    if (path.includes('/commits/')) {
      return { sha, tree: { sha: sha === before.sha ? root : 'c'.repeat(40) } }
    }
    return { sha, truncated: false, tree: [entry(sha === root ? 'old.ts' : 'new.ts', source)] }
  })
  const raw = t.mock.method(api, 'bytes', async () => Buffer.from(source))
  const old = { ...before, path: 'old.ts' }
  const current = { ...after, path: 'new.ts' }
  assert.deepEqual(
    await Promise.all([repository.read(old), repository.catalog(before).then((c) => c.files.size)]),
    [source, 1],
  )
  assert.equal(await repository.read(current), source)
  assert.equal(raw.mock.callCount(), 1)
  assert.equal(get.mock.callCount(), 4)
  assert.ok(calls.every((path) => path.startsWith('/repos/acme/source/git/')))
  await assert.rejects(repository.read({ ...after, path: 'old.ts' }), /unavailable/)
  const warm = new GitHubRepository(api, store)
  assert.equal(await warm.read(old), source)
  assert.equal(get.mock.callCount(), 4)
  store.trimNavigationCache()
  for (const another of [create('other'), create('reader', 'code.example.test')]) {
    t.mock.method(another.api, 'get', async () => {
      throw new Error('offline')
    })
    await assert.rejects(another.repository.read(old), /offline/)
  }
  repository.close()
  await assert.rejects(repository.read(current), /account changed/)
})
await test('a truncated tree has explicit, resumable coverage and can still open an unlisted file', async (t) => {
  const { api, repository } = fixture(t)
  const dirs = Array.from({ length: 24 }, (_, i) => ({
    path: 'p' + i,
    type: 'tree',
    mode: '040000',
    sha: String(i + 1).padStart(40, '0'),
  }))
  t.mock.method(api, 'get', async (path: string) => {
    if (path.includes('commits/')) {
      return { sha: before.sha, tree: { sha: root } }
    }
    const sha = path.split('/').at(-1)?.split('?')[0]
    const truncated = sha === root && path.includes('?')
    return {
      sha,
      truncated,
      tree: sha === root ? (truncated ? [entry('spurious', 'x')] : dirs) : [entry('a.ts', 'ok')],
    }
  })
  t.mock.method(api, 'bytes', async () => Buffer.from('ok'))
  const tree = await repository.catalog(before)
  assert.equal(tree.incomplete, true)
  assert.equal(tree.files.has('spurious'), false)
  assert.equal(tree.files.has('p23/a.ts'), false)
  const deep = 'p23/' + 'folder/'.repeat(64) + 'a.ts'
  await assert.rejects(repository.read({ ...before, path: deep }), /too deep for a direct lookup/)
  assert.equal(await repository.read({ ...before, path: 'p23/a.ts' }), 'ok')
  assert.ok((await repository.catalog(before, true)).incomplete)
  const full = await repository.catalog(before, true)
  assert.equal(full.incomplete, false)
  assert.equal(full.files.size, 24)
})
await test('indexing reaches a diff outside the first loaded page and preserves partial coverage', async (t) => {
  const { api, repository } = fixture(t)
  const dirs = Array.from({ length: 40 }, (_, i) => ({
    path: 'folder' + i,
    type: 'tree',
    mode: '040000',
    sha: String(i + 1).padStart(40, '0'),
  }))
  const source = 'export function verify(){}\nverify()'
  const calls: Array<string> = []
  t.mock.method(api, 'get', async (path: string) => {
    calls.push(path)
    if (path.includes('/commits/')) {
      return { sha: before.sha, tree: { sha: root } }
    }
    const sha = path.split('/').at(-1)?.split('?')[0]
    return {
      sha,
      truncated: sha === root && path.includes('?'),
      tree: sha === root ? dirs : [entry('index.ts', source)],
    }
  })
  t.mock.method(api, 'graphql', async () => ({
    repository: { b0: { oid: oid(source), text: source, byteSize: source.length, isBinary: false } },
  }))
  const nav = new StructuralNavigation(
    repository,
    new Indexer(':memory:', resolve('node_modules/@vscode/tree-sitter-wasm/wasm')),
  )
  t.after(() => nav.close())
  const path = 'folder39/index.ts'
  const first = await repository.catalog(before)
  assert.ok(first.incomplete && !first.files.has(path))
  const count = calls.length
  const result = await nav.lookup({
    ...before,
    query: { kind: 'definition', origin: { path, name: 'verify', line: 2, column: 0 } },
  })
  assert.equal(result.results[0]?.path, path)
  assert.equal(result.resolved, true)
  assert.match(result.warning ?? '', /Incomplete repository/)
  assert.equal(calls.length - count, 1)
  assert.equal(first.files.has(path), false)
})
await test('a damaged catalog cache is dropped before a fresh immutable tree is fetched', async (t) => {
  const { api, repository, store } = fixture(t)
  const key = 'code:tree:' + projectId(before)
  store.putCache(key, '{invalid')
  const get = t.mock.method(api, 'get', async (path: string) => {
    assert.equal(store.cache(key), undefined)
    return path.includes('commits/')
      ? { sha: before.sha, tree: { sha: root } }
      : { sha: root, truncated: false, tree: [entry('valid.ts', 'ok')] }
  })
  assert.ok((await repository.catalog(before)).files.has('valid.ts'))
  assert.ok((await new GitHubRepository(api, store).catalog(before)).files.has('valid.ts'))
  assert.equal(get.mock.callCount(), 2)
})
await test('oversized recursive trees fall back to a bounded walk without masking connection failures', async (t) => {
  const { api, repository } = fixture(t)
  const child = '3'.repeat(40)
  let offline = true
  const get = t.mock.method(api, 'get', async (path: string) => {
    if (path.includes('commits/')) {
      return { sha: before.sha, tree: { sha: root } }
    }
    if (path.includes(root + '?')) {
      if (offline) {
        throw new Error('offline')
      }
      throw new ResponseTooLarge(24 * 1024 * 1024)
    }
    return path.includes(root)
      ? { sha: root, truncated: false, tree: [{ path: 'lib', type: 'tree', mode: '040000', sha: child }] }
      : { sha: child, truncated: false, tree: [entry('math.ts', 'x')] }
  })
  await assert.rejects(repository.catalog(before), /offline/)
  assert.equal(get.mock.callCount(), 2)
  offline = false
  const result = await repository.catalog(before)
  assert.equal(result.incomplete, false)
  assert.deepEqual([...result.files.keys()], ['lib/math.ts'])
  assert.equal(get.mock.callCount(), 6)
})
await test('rejects mismatched commits, trees and blobs, oversized and binary files', async (t) => {
  const { api, repository } = fixture(t)
  let stage = 0
  t.mock.method(api, 'get', async (path: string) =>
    path.includes('commits/')
      ? { sha: stage === 0 ? after.sha : before.sha, tree: { sha: root } }
      : {
          sha: stage === 1 ? after.sha : root,
          truncated: false,
          tree: [entry('a.ts', 'valid'), entry('bin', '\0'), { ...entry('large', ''), size: 4_000_000 }],
        },
  )
  t.mock.method(api, 'bytes', async (path: string) =>
    Buffer.from(path.endsWith(oid('valid')) ? 'invalid' : '\0'),
  )
  const read = (path: string) => repository.read({ ...before, path })
  await assert.rejects(read('a.ts'), /different revision/)
  stage++
  await assert.rejects(read('a.ts'), /stale tree/)
  stage++
  await assert.rejects(read('a.ts'), /does not match/)
  await assert.rejects(read('large'), /preview limit/)
  await assert.rejects(read('bin'), /Binary/)
})
await test('source indexing batches GitHub object reads and caches only verified content', async (t) => {
  const { api, repository } = fixture(t)
  const items = Array.from({ length: 16 }, (_, i) => 'export const x = ' + i)
  const files = items.map((s, i) => entry(i + '.ts', s))
  const graph = t.mock.method(api, 'graphql', async (query: string, vars: Record<string, string>) => {
    assert.match(query, /GitObjectID!/)
    assert.equal(vars.owner, 'acme')
    assert.equal(vars.v1, files[1]?.sha)
    return {
      repository: Object.fromEntries(
        items.map((text, i) => [
          'b' + i,
          { oid: oid(text), text, byteSize: text.length, isBinary: false },
        ]),
      ),
    }
  })
  const [first, second] = await Promise.all([
    repository.batch(before, files),
    repository.batch(before, files),
  ])
  assert.deepEqual(
    first.map((row) => row.text),
    items,
  )
  assert.deepEqual(second, first)
  assert.deepEqual(
    (await repository.batch(after, files)).map((row) => row.text),
    items,
  )
  assert.equal(graph.mock.callCount(), 1)
  await assert.rejects(repository.batch(before, [...files, ...files]), /Too many/)
})
