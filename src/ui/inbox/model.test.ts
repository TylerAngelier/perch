import { test } from 'node:test'
import assert from 'node:assert/strict'
import { directTarget, selectedIndex, localRows, remoteRows } from './model'
import type { ListItem } from '../../shared/domain'
const one = { repo: 'Acme/one', number: 3 }
const two = { repo: 'Acme/two', number: 3 }
await test('direct links are scoped to the active GitHub host and numbers require a single repository', () => {
  const host = 'code.example'
  assert.deepEqual(directTarget('https://code.example/Acme/one/pull/3', host, []), one)
  assert.equal(directTarget('https://github.com/Acme/one/pull/3', host, []), null)
  assert.deepEqual(directTarget(' #3 ', host, [one.repo]), one)
  assert.equal(directTarget('3', host, [one.repo, two.repo]), null)
})
await test('keyboard selection follows PR identity on refresh and resets for a different filter', () => {
  const selection = { scope: 'requested', id: 'acme/two#3' }
  assert.equal(selectedIndex([one, two], 'requested', selection), 1)
  assert.equal(selectedIndex([two, one], 'requested', selection), 0)
  assert.equal(selectedIndex([one, two], 'mine', selection), 0)
  assert.equal(selectedIndex([one], 'requested', selection), 0)
  assert.equal(selectedIndex([], 'requested', selection), 0)
})
await test('overlapping pages replace stale rows and local conversation search includes thread names', () => {
  const row: ListItem = {
    ...one,
    id: 'pr',
    title: 'title',
    state: 'open',
    draft: false,
    author: 'person',
    updated: 'today',
    created: 'today',
    comments: 0,
    checks: null,
    decision: null,
    additions: 0,
    deletions: 0,
    labels: [],
    requested: [],
  }
  const updated = { ...row, title: 'updated' }
  assert.deepEqual(
    remoteRows([
      { items: [row], more: true },
      { items: [updated], more: false },
    ]),
    [updated],
  )
  const recent = {
    ...one,
    title: 'title',
    threads: 1,
    count: 1,
    threadTitles: ['Port migration'],
    updated: 1,
    hasWorkspace: false,
  }
  assert.deepEqual(localRows([recent], true, 'MIGRATION').filtered, [recent])
  assert.deepEqual(localRows([recent], false, 'MIGRATION').filtered, [])
})
