import { test } from 'node:test'
import assert from 'node:assert/strict'
import { positionWriter, restorePosition, revisionKey } from './position'
import { key } from '../../shared/domain'

const head = 'a'.repeat(40)
const base = 'b'.repeat(40)
const scope = revisionKey(head, base)
const position = {
  path: 'src/app.ts',
  offset: 100,
  line: { number: 20, side: 'deletions' as const, viewportOffset: 41 },
}

await test('positions belong to the exact comparison, with a fallback for older profiles', () => {
  const legacy = { [head]: position }
  assert.deepEqual(restorePosition(legacy, scope), position)
  const updated = { ...legacy, [scope]: { ...position, offset: 54 } }
  assert.equal(restorePosition(updated, scope)?.offset, 54)
  assert.equal(restorePosition(updated, revisionKey(head, 'c'.repeat(40))), undefined)
  assert.equal(restorePosition(updated, revisionKey('c'.repeat(40), base)), undefined)
  const single = revisionKey(head, base, { kind: 'commit', sha: head })
  const since = revisionKey(head, base, { kind: 'since-review', from: base, reviewId: 'R' })
  assert.equal(
    restorePosition({ [scope]: position, [base]: position, [head]: position }, since),
    undefined,
  )
  assert.notEqual(
    since,
    revisionKey(head, base, { kind: 'since-review', from: 'c'.repeat(40), reviewId: 'R2' }),
  )
  assert.notEqual(scope, single)
  assert.equal(restorePosition({ [scope]: position }, single), undefined)
  assert.equal(restorePosition({ [single]: position }, scope), undefined)
})
await test('a fast tab switch flushes the last scroll event once to its original PR and revision', () => {
  const writes: Array<[string, string, number]> = []
  function writer(number: number, scope: string) {
    return positionWriter({ repo: 'Acme/review', number }, scope, (ref, k, p) => {
      writes.push([key(ref), k, p.offset])
    })
  }
  const before = writer(1, scope)
  const after = writer(2, scope)
  const single = writer(1, revisionKey(head, base, { kind: 'commit', sha: base }))
  before.record(position)
  before.record({ ...position, offset: 136 })
  after.record({ ...position, offset: 9 })
  before.flush()
  single.record({ ...position, offset: 67 })
  before.flush()
  after.flush()
  single.flush()
  assert.deepEqual(writes, [
    ['acme/review#1', scope, 136],
    ['acme/review#2', scope, 9],
    ['acme/review#1', 'commit:' + base, 67],
  ])
})
