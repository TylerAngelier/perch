import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildSource, rawText, toAnchor, rangeFor, parseLineRange } from '../src/ui/diff/model'
import { insidePatch } from '../src/shared/patch'
import type { ChangedFile, FileData } from '../src/shared/domain'
const file: ChangedFile = {
  path: 'src/a b.ts',
  blob: 'b',
  status: 'modified',
  additions: 2,
  deletions: 1,
  patch: '@@ -3,3 +3,4 @@\n three\n-four\n+FOUR\n+and some\n five',
}
const data: FileData = {
  kind: 'text',
  before: 'one\ntwo\nthree\nfour\nfive\nsix\n',
  after: 'one\ntwo\nthree\nFOUR\nand some\nfive\nsix\n',
}
await test('Github line anchors survive full file hydration', () => {
  const patch = buildSource(file, undefined, false, 'pr')
  assert.equal(patch.diff?.hunks[0]?.additionStart, 3)
  const full = buildSource(file, data, false, 'pr')
  assert.equal(full.warning, undefined)
  assert.equal(full.diff?.isPartial, false)
  assert.equal(full.diff?.hunks[0]?.additionStart, 3)
  assert.equal(full.diff?.additionLines.length, 7)
  const a = toAnchor(file.path, { start: 5, end: 4, side: 'additions' })
  assert.ok(a)
  assert.ok(insidePatch(file.patch, a))
  assert.equal(rawText(patch, a), 'FOUR\nand some')
  assert.equal(rawText(full, a), rawText(patch, a))
  assert.deepEqual(toAnchor(a.path, rangeFor(a)), a)
  assert.equal(rawText(patch, { path: a.path, line: 4, side: 'LEFT' }), 'four')
  assert.ok(!insidePatch(file.patch, { ...a, line: 7 }))
  assert.equal(toAnchor(file.path, { start: 3, end: 4, side: 'additions', endSide: 'deletions' }), null)
})
await test('special cases do not appear clean', () => {
  assert.equal(buildSource({ ...file, patch: undefined }, data, false, 'p').diff?.hunks.length, 1)
  assert.ok(
    buildSource({ ...file, patch: undefined }, { kind: 'unavailable', reason: 'Binary file' }, false, 'p')
      .why,
  )
  assert.equal(
    buildSource({ ...file, path: 'a.png' }, { kind: 'image', before: 'x', after: 'y' }, false, 'p').data
      ?.kind,
    'image',
  )
  const ws = buildSource(
    { ...file, patch: undefined, additions: 1 },
    { kind: 'text', before: 'ok\n', after: '  ok \n' },
    true,
    'p',
  )
  assert.equal(ws.why, 'Only whitespace changed')
})
await test('new and deleted files keep the correct side', () => {
  const next = buildSource(
    { ...file, patch: '@@ -0,0 +1,2 @@\n+one\n+two', status: 'added', deletions: 0 },
    undefined,
    false,
    'p',
  )
  assert.equal(next.diff?.type, 'new')
  assert.equal(next.diff?.additionLines.length, 2)
  const prev = buildSource(
    { ...file, patch: '@@ -1,1 +0,0 @@\n-bye', status: 'removed', additions: 0 },
    undefined,
    false,
    'p',
  )
  assert.equal(prev.diff?.type, 'deleted')
  assert.equal(prev.diff?.deletionLines[0]?.trim(), 'bye')
})

await test('line ranges accept GitHub notation and reversed endpoints', () => {
  const two = { path: file.path, side: 'RIGHT', startLine: 4, line: 5 }
  for (const value of ['4-5', '  5 – 4 ', 'L4-L5', 'L5–L4', '4:5']) {
    assert.deepEqual(parseLineRange(file.path, 'RIGHT', value), two)
  }
  for (const value of ['4', 'L4', '4-4']) {
    assert.deepEqual(parseLineRange(file.path, 'LEFT', value), {
      path: file.path,
      side: 'LEFT',
      startLine: undefined,
      line: 4,
    })
  }
  for (const value of ['', '4-', '-4', '0', '0-4', '1.3', '4-7-8', '4-0', '99999999999999999999']) {
    assert.equal(parseLineRange(file.path, 'RIGHT', value), undefined)
  }
})
