import { test } from 'node:test'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Store } from '../src/main/storage/store'
import { key } from '../src/shared/domain'

const ref = { repo: 'Acme/app', number: 5 }
const head = 'a'.repeat(40)
const threadId = 'archived-session'
const comment = {
  id: '00000000-0000-4000-a000-000000000123',
  head,
  body: '    Keep this  \n',
  kind: 'comment',
  created: 10,
  origin: 'you',
  anchor: { path: 'path.ts', side: 'RIGHT', line: 10 },
}
function oldProfile(t: TestContext, local: object) {
  const root = mkdtempSync(join(tmpdir(), 'perch-previous-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const db = new DatabaseSync(join(root, 'perch.db'))
  try {
    // Write a pre-contract profile directly, independently of the current serializer.
    db.exec(
      'CREATE TABLE state (key TEXT PRIMARY KEY,value TEXT NOT NULL);CREATE TABLE pulls (id TEXT PRIMARY KEY,ref TEXT NOT NULL,title TEXT NOT NULL,local TEXT NOT NULL,changed INTEGER NOT NULL,seen TEXT);CREATE TABLE agent_history (id TEXT PRIMARY KEY,snapshot TEXT NOT NULL)',
    )
    db.prepare('INSERT INTO state VALUES(?,?)').run(
      'settings',
      JSON.stringify({ theme: 'dark', style: 'split', repos: [ref.repo] }),
    )
    db.prepare('INSERT INTO pulls VALUES(?,?,?,?,?,NULL)').run(
      key(ref),
      JSON.stringify(ref),
      'Earlier review',
      JSON.stringify(local),
      10,
    )
    db.prepare('INSERT INTO agent_history VALUES(?,?)').run(
      threadId,
      JSON.stringify({
        id: threadId,
        ref,
        head,
        state: 'waiting',
        turn: 'before-restart',
        items: [{ id: 'note', type: 'agentMessage', turn: 'first', text: 'Local history' }],
        queue: ['old question'],
      }),
    )
  } finally {
    db.close()
  }
  return root
}
await test('earlier SQLite profiles retain drafts, settings, scroll positions and offline history across an edit', (t) => {
  const root = oldProfile(t, {
    drafts: { comments: [comment], summary: 'Review', verdict: 'COMMENT' },
    positions: { [head]: { path: 'path.ts', offset: 72 } },
    threads: [{ id: threadId, head, title: 'Session', archived: false, created: 1, updated: 2 }],
    active: threadId,
  })
  const store = new Store(root)
  try {
    const local = store.local(ref)
    assert.equal(local.workspace, null)
    assert.equal(local.drafts.comments[0]?.code, '')
    assert.equal(store.settings().theme, 'dark')
    assert.equal(store.settings().style, 'split')
    assert.equal(store.settings().lastView, 'inbox')
    assert.equal(store.history(threadId)?.state, 'released')
    assert.deepEqual(store.history(threadId)?.queue, [])
    assert.equal(store.history(threadId)?.items[0]?.text, 'Local history')
    store.summary(ref, head, 'Edited', 'COMMENT')
  } finally {
    store.close()
  }
  const reopened = new Store(root)
  try {
    const local = reopened.local(ref)
    assert.equal(local.drafts.summary, 'Edited')
    assert.deepEqual(local.drafts.comments, [{ ...comment, code: '' }])
    assert.equal(local.positions?.[head]?.offset, 72)
    assert.equal(reopened.index()[0]?.threads, 1)
    assert.equal(reopened.history(threadId)?.turn, undefined)
  } finally {
    reopened.close()
  }
})
await test('a chat can only move to another PR explicitly, and stale panels cannot unlink it', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'perch-chat-links-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const other = { ...ref, number: ref.number + 1 }
  const [chat, second] = [randomUUID(), randomUUID()] as const
  const sidebar = new Store(root)
  const panel = new Store(root)
  try {
    assert.ok(panel.linkChat(ref, head, chat, false))
    assert.ok(sidebar.linkChat(ref, head, second, false))
    assert.equal(panel.linkChat(other, head, chat, false), false)
    assert.deepEqual(
      sidebar.reviewChats().map((link) => link.id),
      [second, chat],
    )
    assert.ok(panel.linkChat(other, head, chat, true))
    sidebar.forgetChat(ref, chat)
    assert.equal(panel.reviewChats().length, 2)
    assert.ok(panel.linkChat(other, 'b'.repeat(40), chat, false))
  } finally {
    sidebar.close()
    panel.close()
  }
  const reopened = new Store(root)
  try {
    assert.deepEqual(
      reopened.reviewChats().map((link) => [key(link), link.id, link.head]),
      [
        [key(other), chat, 'b'.repeat(40)],
        [key(ref), second, head],
      ],
    )
  } finally {
    reopened.close()
  }
})
await test('invalid drafts cannot be overwritten by a subsequent local edit', (t) => {
  const original = {
    drafts: {
      comments: [{ ...comment, anchor: { line: -1 } }],
      summary: 'Preserve me',
      verdict: 'COMMENT',
    },
  }
  const root = oldProfile(t, original)
  const store = new Store(root)
  try {
    assert.throws(() => store.summary(ref, head, 'Replacement', 'COMMENT'))
  } finally {
    store.close()
  }
  const db = new DatabaseSync(join(root, 'perch.db'))
  try {
    assert.equal(db.prepare('SELECT local FROM pulls').get()?.local, JSON.stringify(original))
  } finally {
    db.close()
  }
})
