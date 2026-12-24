import assert from 'node:assert/strict'
import { test } from 'node:test'
import { atReview, travel } from '../src/ui/navigation/history'
import { revisionAt } from '../src/ui/navigation/tokens'

await test('code history preserves positions by visit and drops forward entries on a new jump', () => {
  const a = { path: 'file.ts', line: 10, column: 7, sha: '1'.repeat(40) }
  const b = { ...a, sha: '2'.repeat(40) }
  const first = travel(atReview, { open: a })
  const second = travel(first, { open: b }, 811)
  const previous = travel(second, 'back', 16)
  assert.equal(previous.entries[previous.index]?.target.sha, a.sha)
  assert.equal(previous.entries[previous.index]?.top, 811)
  const forward = travel(previous, 'forward')
  assert.equal(forward.entries[forward.index]?.top, 16)
  const other = travel(previous, { open: { ...a, line: 90 } }, 81)
  assert.equal(other.entries.length, 2)
  assert.ok(other.entries.every((e) => e.target.sha === a.sha))
  assert.equal(travel(other, 'review').index, -1)
  let many = atReview
  for (let i = 0; i < 100; i++) {
    many = travel(many, { open: a })
  }
  assert.equal(many.entries.length, 48)
})
await test('renames, deletions and absent parent commits never silently resolve on the new side', () => {
  const path = 'new.ts'
  const change = {
    path,
    oldPath: 'old.ts',
    status: 'renamed' as const,
    blob: '',
    additions: 1,
    deletions: 1,
  }
  assert.deepEqual(revisionAt(path, 'head', 'before', true, change), { path: 'old.ts', sha: 'before' })
  assert.deepEqual(revisionAt(path, 'head', 'before', false, change), { path, sha: 'head' })
  assert.deepEqual(revisionAt(path, 'head', 'before', false, { ...change, status: 'removed' }), {
    path: 'old.ts',
    sha: 'before',
  })
  assert.equal(revisionAt(path, 'head', '', true, change).sha, '')
})
