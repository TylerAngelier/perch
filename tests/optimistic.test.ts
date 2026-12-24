import assert from 'node:assert/strict'
import { test } from 'node:test'
import { QueryClient } from '@tanstack/react-query'
import { discussionEdit, optimistic } from '../src/ui/optimistic'
import type { Activity, Post } from '../src/shared/domain'

const post: Post = {
  id: 'post',
  dbid: 4,
  kind: 'issue',
  body: 'text',
  author: 'Ada',
  date: '',
  url: '',
  canEdit: true,
  canDelete: true,
}
const activity: Activity = {
  warnings: [],
  posts: [post],
  threads: [
    {
      id: 'thread',
      path: 'file',
      line: 1,
      originalLine: 1,
      side: 'RIGHT',
      resolved: false,
      outdated: false,
      canResolve: true,
      canReopen: false,
      comments: [{ ...post, id: 'inline', kind: 'inline' }],
    },
  ],
}
await test('discussion updates match kind and ID, remove empty threads, and preserve other comments', () => {
  const edit = discussionEdit({ type: 'changePost', kind: 'issue', id: 4, body: 'updated' })
  const resolve = discussionEdit({ type: 'resolve', threadId: 'thread', resolved: true })
  const remove = discussionEdit({ type: 'changePost', kind: 'inline', id: 4, body: null })
  assert.ok(edit && resolve && remove)
  const updated = resolve(edit(activity))
  assert.equal(updated.posts[0]?.body, 'updated')
  assert.equal(updated.threads[0]?.comments[0]?.body, 'text')
  assert.equal(updated.threads[0]?.resolved, true)
  assert.deepEqual(remove(updated), { ...updated, threads: [] })
  assert.deepEqual(activity.posts, [post])
  assert.equal(activity.threads[0]?.resolved, false)
  assert.equal(discussionEdit({ type: 'reply', threadId: 'thread', body: 'new' }), undefined)
})
await test('a failed optimistic edit preserves a concurrent success and refreshed server data', async () => {
  const cache = new QueryClient()
  const key = ['example', 'activity']
  cache.setQueryData(key, activity)
  const first = Promise.withResolvers<void>()
  const remove = discussionEdit({ type: 'changePost', kind: 'issue', id: 4, body: null })
  const resolve = discussionEdit({ type: 'resolve', threadId: 'thread', resolved: true })
  assert.ok(remove && resolve)
  const failed = assert.rejects(
    optimistic(cache, key, remove, () => first.promise),
    /denied/,
  )
  cache.setQueryData(key, { ...activity, warnings: ['fresh'] })
  await optimistic(cache, key, resolve, async () => true)
  first.reject(new Error('denied'))
  await failed
  assert.deepEqual(cache.getQueryData(key), { ...resolve(activity), warnings: ['fresh'] })
  assert.deepEqual(cache.getQueryData(['pending', ...key]), [])
  cache.clear()
})
