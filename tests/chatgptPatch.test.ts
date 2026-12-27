import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { parsePatch, watchPatch } from '../src/ui/chatgpt/patchViewer'

const diff = [
  'diff --git a/utils.ts b/utils.ts',
  '--- a/utils.ts',
  '+++ b/utils.ts',
  '@@ -1,2 +1,3 @@',
  ' export const ok = true',
  '-export const wait = 2',
  '+export const wait = 3',
  '+export const retry = true',
  '',
].join('\n')
const raw = ['--- file.txt', '+++ file.txt', '@@ -4 +4 @@', '-one', '+two', ''].join('\n')
const rename = [
  'diff --git a/old.txt b/new.txt',
  'similarity index 100%',
  'rename from old.txt',
  'rename to new.txt',
  '',
].join('\n')
const file = { name: 'review.patch', resourceUri: 'opaque:approved-by-host' }

type Reader = NonNullable<Parameters<typeof watchPatch>[0]>
type Result = Parameters<Parameters<typeof watchPatch>[2]>[0]
type Update = Parameters<Reader['addUpdateHandler']>[0]
const content = (text: string, uri = file.resourceUri) => ({ contents: [{ text, uri }] })
function mount(read: Reader['read'], allowSubscribe = true) {
  const results: Array<Result> = []
  let handler: Update | undefined
  const subscriptions: Array<string> = []
  let removed = false
  const reader: Reader = {
    read,
    addUpdateHandler(fn) {
      handler = fn
      return () => {
        removed = true
      }
    },
    async subscribe({ uri }) {
      if (!allowSubscribe) {
        throw new Error('Unsupported')
      }
      subscriptions.push('+' + uri)
      return {}
    },
    async unsubscribe({ uri }) {
      subscriptions.push('-' + uri)
      return {}
    },
  }
  const handle = watchPatch(reader, file, (result) => results.push(result))
  assert.ok(handle)
  return {
    handle,
    results,
    subscriptions,
    isRemoved: () => removed,
    notify: (uri = file.resourceUri) =>
      handler?.({ method: 'notifications/resources/updated', params: { uri } }),
  }
}

await test('Perch reads multiple Git changes, pure renames and unified diffs with CRLF', () => {
  const changes = parsePatch('\uFEFF' + (diff + rename).replaceAll('\n', '\r\n'))
  assert.ok('files' in changes)
  assert.deepEqual(
    changes.files.map((item) => item.name),
    ['utils.ts', 'new.txt'],
  )
  assert.equal(changes.files[1]?.prevName, 'old.txt')
  assert.equal(changes.files[1]?.type, 'rename-pure')
  assert.equal(changes.additions, 2)
  assert.equal(changes.deletions, 1)
  const unified = parsePatch(raw)
  assert.ok('files' in unified)
  assert.equal(unified.files[0]?.name, 'file.txt')
  assert.equal(unified.files[0]?.hunks[0]?.deletionStart, 4)
})

await test('Perch rejects truncated, non-diff, binary and excessively large input', () => {
  for (const text of [
    '',
    'Here is a patch',
    raw.replace('+two\n', ''),
    diff.replace('@@ -1,2', '@@ unexpected'),
    diff.replace('@@ -1,2', '@@ -9999999999999999999999,2'),
    diff + '\u0000',
  ]) {
    assert.ok('error' in parsePatch(text))
  }
  assert.match(JSON.stringify(parsePatch('\n'.repeat(120_001))), /too large/)
  assert.match(JSON.stringify(parsePatch('x'.repeat(8_000_001))), /too large/)
})

await test('Perch reads just the chosen opaque URI and ignores stale host responses', async () => {
  const initial = Promise.withResolvers<ReturnType<typeof content>>()
  let calls = 0
  const { handle, results, subscriptions, notify, isRemoved } = mount(async (params) => {
    assert.deepEqual(params, { uri: file.resourceUri, representation: 'text' })
    return ++calls === 1 ? initial.promise : content(raw)
  })
  await notify('opaque:unrelated')
  assert.equal(calls, 1)
  await notify()
  assert.equal(calls, 2)
  initial.resolve(content(diff))
  await setImmediate()
  assert.deepEqual(results, [parsePatch(raw)])
  handle.close()
  await setImmediate()
  assert.ok(isRemoved())
  assert.deepEqual(subscriptions, ['+' + file.resourceUri, '-' + file.resourceUri])
  await notify()
  await handle.read()
  assert.equal(calls, 2)
})

await test('Perch drops pending reads after the patch tab closes', async () => {
  const pending = Promise.withResolvers<ReturnType<typeof content>>()
  const { handle, results } = mount(() => pending.promise)
  handle.close()
  pending.resolve(content(diff))
  await setImmediate()
  assert.deepEqual(results, [])
})

await test('Perch keeps manual refresh working without subscriptions and hides denied resource data', async () => {
  let requests = 0
  const { handle, results, subscriptions } = mount(async () => {
    requests++
    if (requests === 1) {
      throw new Error('private host error')
    }
    if (requests === 2) {
      return content(diff, 'opaque:different-resource')
    }
    if (requests === 3) {
      return { contents: [{ blob: 'AQI=', uri: file.resourceUri }] }
    }
    return content(raw)
  }, false)
  await setImmediate()
  assert.match(JSON.stringify(results), /allow access/)
  assert.doesNotMatch(JSON.stringify(results), /private host error/)
  await handle.read()
  await handle.read()
  assert.ok(results.every((r) => 'error' in r))
  await handle.read()
  assert.deepEqual(results.at(-1), parsePatch(raw))
  handle.close()
  await setImmediate()
  assert.deepEqual(subscriptions, [])
})

await test('Perch reports unsupported host and file types without requesting a resource', () => {
  const results: Array<Result> = []
  watchPatch(undefined, file, (r) => results.push(r))
  watchPatch(undefined, { name: 'data.dat', resourceUri: file.resourceUri }, (r) => results.push(r))
  assert.match(JSON.stringify(results[0]), /Update ChatGPT/)
  assert.match(JSON.stringify(results[1]), /\.diff or .patch/)
})
