import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { log } from 'node:console'
import { WorkerIndex } from '../src/main/intelligence/client'
import type { Catalog } from '../src/main/domain/navigation'
import type { Investigation } from '../src/shared/contracts/navigation'

const root = mkdtempSync(join(tmpdir(), 'perch-index-'))
const run = () => new WorkerIndex(root, resolve('build/navigation.cjs'))
const file = { path: 'src/backoff.ts', sha: 'b'.repeat(40), size: 110 }
const sample = {
  file,
  text: '/** Return a duration. */\nexport function delay(n:number):number{return n*2}',
}
const tree: Catalog = { files: new Map([[file.path, file]]), incomplete: false }
const request: Investigation = {
  ref: { repo: 'fixture/sample', number: 1 },
  sha: 'a'.repeat(40),
  query: { kind: 'symbols', term: 'delay' },
}
const index = run()
try {
  const start = performance.now()
  const cold = await index.search(request, tree, [sample])
  assert.equal(cold.lookup.results[0]?.name, 'delay')
  const ready = performance.now()
  const warm = await index.search(request, tree, [])
  assert.deepEqual(warm, cold)
  const hot = performance.now()
  const other = await index.search({ ...request, ref: { repo: 'fixture/other', number: 1 } }, tree, [])
  assert.deepEqual(other.lookup.results, [])
  const large: Catalog = {
    files: new Map(
      Array.from({ length: 25_000 }, (_, i) => {
        const path = 'src/jobs/policy-' + i + '.ts'
        return [path, { path, sha: i.toString(16).padStart(40, '0'), size: 50 }]
      }),
    ),
    incomplete: false,
  }
  const began = performance.now()
  const query = await index.search(request, large, [])
  assert.equal(query.lookup.total, 25_000)
  assert.equal(query.lookup.scanned, 0)
  assert.equal(query.need.length, 16)
  log(
    'Navigation worker cold/warm',
    Math.round(ready - start),
    Math.round(hot - ready),
    'ms · 25k manifest',
    Math.round(performance.now() - began),
    'ms',
  )
  const sampleStart = performance.now()
  let page = query
  for (let round = 0; round < 16; round++) {
    const sources = page.need.map((file, i) => ({
      file,
      text: 'export function job' + (round * 16 + i) + '(n:number){ return n * 2 }\n',
    }))
    page = await index.search(request, large, sources)
  }
  assert.equal(page.lookup.scanned, 256)
  assert.ok(page.lookup.more)
  const elapsed = Math.round(performance.now() - sampleStart)
  const find = { ...request, query: { kind: 'symbols' as const, term: 'job255' } }
  const [hit, old, again] = await Promise.all([
    index.search(find, large, []),
    index.search(request, tree, []),
    index.search(find, large, []),
  ])
  assert.equal(hit.lookup.results[0]?.name, 'job255')
  assert.deepEqual(old, cold)
  assert.deepEqual(hit, again)
  log('Parsed and indexed 256 TypeScript sources in', elapsed, 'ms on the 25k manifest')
  const reopened = run()
  try {
    assert.deepEqual(await reopened.search(request, tree, []), cold)
  } finally {
    reopened.close()
  }
} finally {
  index.close()
  rmSync(root, { force: true, recursive: true })
}
