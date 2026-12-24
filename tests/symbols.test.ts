import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { Investigation, Revision } from '../src/shared/contracts/navigation'
import { Indexer } from '../src/main/intelligence/indexer'
import type { Catalog, RepositoryProvider } from '../src/main/domain/navigation'
import { StructuralNavigation } from '../src/main/application/navigation'

const grammars = resolve('node_modules/@vscode/tree-sitter-wasm/wasm')
const current = { ref: { repo: 'acme/source', number: 3 }, sha: 'a'.repeat(40) }
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
function fixture(
  t: TestContext,
  sources: Record<string, string>,
  index = new Indexer(':memory:', grammars),
) {
  let tree: Catalog
  let revision: Revision
  function change(sha: string, files: Record<string, string>) {
    revision = { ...current, sha }
    sources = files
    tree = {
      files: new Map(
        Object.entries(sources).map(([path, text]) => [
          path,
          { path, sha: hash(text), size: Buffer.byteLength(text) },
        ]),
      ),
      incomplete: false,
    }
  }
  change(current.sha, sources)
  const requests: Array<Array<string>> = []
  const provider: RepositoryProvider = {
    async catalog() {
      return tree
    },
    async read({ path }) {
      return sources[path] ?? ''
    },
    async batch(_, files) {
      requests.push(files.map((f) => f.path))
      return files.map((file) => ({ file, text: sources[file.path] ?? null }))
    },
  }
  const nav = new StructuralNavigation(provider, index)
  t.after(() => nav.close())
  function query(input: Investigation['query'], expand = false) {
    return nav.lookup({ ...revision, query: input, expand })
  }
  function at(
    path: string,
    name: string,
    kind: 'definition' | 'references' = 'definition',
    expand = false,
  ) {
    const source = sources[path] ?? ''
    const i = source.lastIndexOf(name)
    assert.ok(i >= 0, name + ' missing in fixture')
    const lines = source.slice(0, i).split('\n')
    return query(
      { kind, origin: { path, name, line: lines.length, column: lines.at(-1)?.length ?? 0 } },
      expand,
    )
  }
  const search = (term: string, expand = false) => query({ kind: 'symbols', term }, expand)
  return { at, search, change, requests, query }
}

await test('TypeScript follows renamed imports through a re-export, includes documentation and reuses immutable blobs', async (t) => {
  const text =
    '/** Computes the next delay. */\nexport function delay(n: number): number { return n * 2 }'
  const files = {
    'a.ts': "import {wait as later} from './lib'\nconst x = later(4)",
    'lib/index.ts': "export {delay as wait} from './policy.js'",
    'lib/policy.ts': text,
    'other.ts': text + '\n',
  }
  const { at, change, requests } = fixture(t, files)
  const hit = await at('a.ts', 'later')
  assert.equal(hit.resolved, true)
  assert.equal(hit.provider, 'structural')
  assert.equal(hit.results[0]?.path, 'lib/policy.ts')
  assert.equal(hit.results[0]?.line, 2)
  assert.match(hit.results[0]?.signature ?? '', /delay\(n: number\): number/)
  assert.equal(hit.results[0]?.documentation, 'Computes the next delay.')
  assert.deepEqual(requests, [['a.ts'], ['lib/index.ts'], ['lib/policy.ts']])
  change('b'.repeat(40), {
    'a.ts': "import {delay} from './moved'\nconst v = delay(2)",
    'moved.ts': text,
  })
  assert.equal((await at('a.ts', 'delay')).results[0]?.path, 'moved.ts')
  assert.deepEqual(requests.slice(3), [['a.ts']])
  change('c'.repeat(40), {
    'a.ts': "import {delay} from './moved'\nconst v = delay(2)",
    'moved.ts': 'export function replacement() {}',
  })
  assert.deepEqual((await at('a.ts', 'delay')).results, [])
})
await test('references track renamed and wildcard re-exports, guard cycles and exclude a shadowed alias', async (t) => {
  const { at, search } = fixture(t, {
    'client.ts':
      "import {wait as later} from './index'\nfunction scoped(later:number){return later}\nlater(4)",
    'index.ts': "export * from './barrel'",
    'barrel.ts': "export * from './index'\nexport {delay as wait} from './policy'",
    'policy.ts': 'export function delay(ms:number){ return ms }',
    'other.ts': 'export function delay(ms:number){ return 2*ms }',
    'unrelated.ts': "import {delay as later} from './other'\nlater(5)",
  })
  await search('delay')
  const hit = await at('policy.ts', 'delay', 'references')
  assert.ok(hit.results.some((m) => m.path === 'client.ts' && m.name === 'later' && m.line === 3))
  assert.ok(
    !hit.results.some((m) => (m.path === 'client.ts' && m.line === 2) || m.path === 'unrelated.ts'),
  )
  assert.equal(hit.warning, undefined)
})
await test('JavaScript import aliases and local shadowing are distinct from strings and comments', async (t) => {
  const { at, search } = fixture(t, {
    'a.js': "import {run as go} from './b'\nconsole.log('go') // go\ngo()",
    'b.js': 'export function run() {}',
    'c.js': "const {run} = require('./b')\nrun()",
    'local.js': 'function other() { const run = 1; return run }',
    'notes.js': '// run()\nconst s = "run"\n',
  })
  await search('')
  const hits = await at('a.js', 'go', 'references')
  assert.ok(hits.results.some((x) => x.path === 'a.js' && x.line === 3))
  assert.ok(hits.results.some((x) => x.path === 'c.js' && x.line === 2))
  assert.ok(
    !hits.results.some(
      (x) => ['local.js', 'notes.js'].includes(x.path) || (x.line === 2 && x.path === 'a.js'),
    ),
  )
  assert.equal((await at('local.js', 'run')).results[0]?.path, 'local.js')
})
await test('Java uses the imported receiver type and keeps overloads ambiguous', async (t) => {
  const { at } = fixture(t, {
    'src/io/app/App.java':
      'package io.app; import io.core.Policy; class App { Policy p; int act(){return p.delay(2);} }',
    'src/io/core/Policy.java':
      'package io.core; public class Policy { public int delay(int n) {return n;} public long delay(long n){return n;} }',
    'src/io/other/Policy.java': 'package io.other; class Policy { int delay(int n) {return -1;} }',
  })
  const lookup = await at('src/io/app/App.java', 'delay')
  assert.equal(lookup.results.length, 2)
  assert.ok(lookup.results.every((x) => x.path === 'src/io/core/Policy.java'))
  assert.equal(lookup.resolved, false)
})
await test('Python, Go, Rust and TSX resolve imports without executing repository code', async (t) => {
  const { at } = fixture(t, {
    'pkg/main.py': 'from .policy import run as invoke\ninvoke()',
    'pkg/policy.py': 'def run():\n    """A description"""\n    return 4',
    'cmd/main.go': 'package main\nimport util "site.dev/proj/util"\nfunc main(){ util.Run() }\n',
    'util/lib.go': 'package util\nfunc Run() {}\n',
    'src/main.rs': 'use crate::policy::run; fn main(){ run(); }',
    'src/policy.rs': 'pub fn run() {}',
    'ui.tsx': "import Button from './Button'\nconst element=<Button/>",
    'Button.tsx': 'export default function Button() {return <div/>}',
  })
  const python = await at('pkg/main.py', 'invoke')
  assert.equal(python.results[0]?.path, 'pkg/policy.py')
  assert.equal(python.results[0]?.documentation, 'A description')
  assert.equal((await at('cmd/main.go', 'Run')).results[0]?.path, 'util/lib.go')
  assert.equal((await at('src/main.rs', 'run')).results[0]?.path, 'src/policy.rs')
  assert.equal((await at('ui.tsx', 'Button')).results[0]?.path, 'Button.tsx')
})
await test('incremental indexing reports honest coverage, incomplete syntax, large files, and bounded batches', async (t) => {
  const files = Object.fromEntries(
    Array.from({ length: 102 }, (_, i) => ['f' + i + '.ts', 'export const v' + i + ' = ' + i]),
  )
  const { search, requests } = fixture(t, {
    ...files,
    'broken.ts': 'function f( {',
    'big.ts': 'x'.repeat(200_000),
    'readme.md': '# ignore',
  })
  const first = await search('v')
  assert.equal(first.total, 104)
  assert.equal(first.scanned, 32)
  assert.equal(first.more, true)
  assert.equal((await search('v', true)).scanned, 96)
  const last = await search('v', true)
  assert.equal(last.more, false)
  assert.equal(last.results.length, 102)
  assert.match(last.warning ?? '', /2 unparsed/)
  assert.equal(requests.length, 7)
  await search('v101')
  assert.equal(requests.length, 7)
})

await test('Tree-sitter and the viewer agree on UTF-16 columns after multibyte strings and identifiers', async (t) => {
  const declaration = "const café = '日本 🌐'; export function vérifier(n:number) { return n }"
  const usage = "const κόσμος = '👩‍💻'; vérifier(1)"
  const { at } = fixture(t, {
    'unicode.ts': declaration + '\r\n' + usage,
  })
  const hit = await at('unicode.ts', 'vérifier')
  assert.equal(hit.resolved, true)
  assert.equal(hit.results[0]?.column, declaration.indexOf('vérifier'))
  const refs = await at('unicode.ts', 'vérifier', 'references')
  assert.deepEqual(
    refs.results.map((r) => [r.line, r.column]),
    [[2, usage.indexOf('vérifier')]],
  )
})
await test('the same blob is reindexed after a grammar or extraction version change', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'perch-parser-version-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'index.db')
  const text = 'export const total = 42'
  const file = { path: 'sum.ts', sha: hash(text), size: text.length }
  const tree: Catalog = { files: new Map([[file.path, file]]), incomplete: false }
  const request: Investigation = { ...current, query: { kind: 'symbols', term: 'total' } }
  const write = new Indexer(path, grammars)
  try {
    assert.equal((await write.search(request, tree, [{ file, text }])).lookup.results.length, 1)
  } finally {
    write.close()
  }
  const old = new DatabaseSync(path)
  old.exec("UPDATE documents SET language='1/0.0.1/typescript'")
  old.close()
  const reopen = new Indexer(path, grammars)
  try {
    const plan = await reopen.search(request, tree, [])
    assert.deepEqual(plan.lookup.results, [])
    assert.deepEqual(plan.need, [file])
    assert.equal((await reopen.search(request, tree, [{ file, text }])).lookup.results.length, 1)
  } finally {
    reopen.close()
  }
})
await test('ambiguous references stay marked as possible after the entire tree has been indexed', async (t) => {
  const { at, search } = fixture(t, {
    'a.ts': 'export function reset(){}',
    'b.ts': 'export function reset(){ return 1 }',
    'main.ts': 'reset()',
    'second.ts': "import {reset} from './a'\nreset()",
  })
  await search('reset')
  const matches = await at('main.ts', 'reset', 'references')
  assert.equal(matches.scanned, matches.total)
  assert.equal(matches.more, false)
  assert.match(matches.warning ?? '', /Ambiguous symbol/)
  assert.equal((await at('main.ts', 'reset')).resolved, false)
})
await test('dependency and generated sources stay out of results and are counted as exclusions', async (t) => {
  const { at, search, requests } = fixture(t, {
    'src/core.ts': 'export const price=2',
    'lib/node_modules/wheel/index.ts': 'export const price=4',
    'app/build/generated/com/Price.java': 'class Price{}',
    'vendor/old.js': 'function price(){}',
    'third_party/main.py': 'price = 100',
  })
  const result = await search('price')
  assert.equal(result.scanned, 1)
  assert.equal(result.total, 5)
  assert.equal(result.more, false)
  assert.match(result.warning ?? '', /4 dependency or generated files excluded/)
  assert.deepEqual(requests, [['src/core.ts']])
  assert.deepEqual(
    result.results.map((r) => r.path),
    ['src/core.ts'],
  )
  await assert.rejects(at('vendor/old.js', 'price'), /excluded from indexing/)
})
await test('same-line scopes and local parameters shadow imports without leaking into the next declaration', async (t) => {
  const { at, search, query } = fixture(t, {
    'client.ts':
      "import {delay} from './server'\nfunction a(delay:number){return delay} function b(){return delay(1)}",
    'server.ts': 'export function delay(i:number){return i}',
    'foreign.ts': "import {delay} from 'elsewhere'\nconst x = delay(2)",
  })
  await search('delay')
  const inner = await query({
    kind: 'definition',
    origin: { name: 'delay', path: 'client.ts', line: 2, column: 32 },
  })
  assert.equal(inner.results[0]?.kind, 'Parameter')
  assert.equal((await at('client.ts', 'delay')).results[0]?.path, 'server.ts')
  assert.deepEqual((await at('foreign.ts', 'delay')).results, [])
})

await test('a capped search signals incomplete coverage even when filtering removes most candidates', async (t) => {
  const { at, search } = fixture(t, {
    'a.ts':
      'export function task(){}\n' +
      Array.from({ length: 203 }, () => '{ const task = 1; console.log(task) }').join('\n'),
    'b.ts': "import {task} from './a'\ntask()",
  })
  await search('task')
  const hit = await at('b.ts', 'task', 'references')
  assert.match(hit.warning ?? '', /Candidate limit|first 200/)
  assert.ok(hit.results.length <= 200)
})
