import { z } from 'zod'
import { queueState } from '../../shared/contracts/triageState'
import type { QueueState } from '../../shared/contracts/triageState'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, chmodSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  draftRevision,
  linkedReview,
  localState,
  agentSnapshot,
  threadLink,
  workspace,
  refSchema,
  defaults,
  emptyLocal,
  key,
  uiSchema,
} from '../../shared/domain'
import type {
  Anchor,
  AgentSnapshot,
  LinkedReview,
  Draft,
  DraftInput,
  PRIndexItem,
  PRLocal,
  Pull,
  Ref,
  Settings,
  ThreadLink,
  Verdict,
  Workspace,
} from '../../shared/domain'

export class Store {
  private db: DatabaseSync
  private readonly viewedClaims = new Map<string, { release: () => void; active: number }>()
  readonly root: string
  constructor(path: string) {
    this.root = path
    mkdirSync(path, { recursive: true, mode: 0o700 })
    const file = join(path, 'perch.db')
    this.db = new DatabaseSync(file)
    chmodSync(file, 0o600)
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=4000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS pulls (id TEXT PRIMARY KEY, ref TEXT NOT NULL, title TEXT NOT NULL, local TEXT NOT NULL, changed INTEGER NOT NULL, seen TEXT);
      CREATE TABLE IF NOT EXISTS agent_history (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS cache (key TEXT PRIMARY KEY, data TEXT NOT NULL, expires INTEGER NOT NULL);
      DELETE FROM cache WHERE expires < unixepoch();`)
  }
  close() {
    this.db.close()
  }
  private read<T>(id: string, schema: z.ZodType<T>): T {
    const row = this.db.prepare('SELECT value FROM state WHERE key=?').get(id)
    return schema.parse(row ? JSON.parse(String(row.value)) : undefined)
  }
  text(id: string) {
    return this.read(id, z.string().optional()) ?? ''
  }
  // The model can distinguish two accounts that opened the same revision
  // without learning the viewer's login or anything about their credentials.
  chatProfileId() {
    return this.transaction(() => {
      const existing = this.read('chatgpt:profile', z.uuid().optional())
      if (existing) {
        return existing
      }
      const profile = randomUUID()
      this.set('chatgpt:profile', profile)
      return profile
    })
  }
  external(ref: Ref) {
    return Boolean(this.read('external:' + key(ref), z.union([z.string(), z.boolean()]).optional()))
  }
  set(id: string, value: unknown) {
    this.db.prepare('INSERT OR REPLACE INTO state VALUES(?,?)').run(id, JSON.stringify(value))
  }
  queue() {
    return this.read('inbox-v1', queueState.optional())
  }
  updateQueue(update: (saved: QueueState | undefined) => QueueState | undefined) {
    return this.transaction(() => {
      const saved = this.queue()
      const next = update(saved)
      if (next) {
        this.set('inbox-v1', next)
      }
      return next ?? saved
    })
  }
  // A sidebar and multiple chats may have independent SQLite connections.
  // Hold the write lock only during a synchronous read-modify-write.
  private transaction<T>(run: () => T): T {
    if (this.db.isTransaction) {
      return run()
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const result = run()
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  patchSettings(input: unknown) {
    const changes = z.partialRecord(uiSchema.keyof(), z.unknown()).parse(input)
    return this.transaction(() => {
      const next = uiSchema.parse({ ...this.settings(), ...changes })
      this.set('settings', next)
      return next
    })
  }
  settings(): Settings {
    const saved = this.read('settings', z.record(z.string(), z.unknown()).catch({}))
    const result = uiSchema.safeParse({ ...defaults, ...saved })
    return result.success ? result.data : structuredClone(defaults)
  }
  cache(id: string): string | undefined {
    const row = this.db.prepare('SELECT data FROM cache WHERE key=? AND expires>unixepoch()').get(id)
    return row ? z.string().parse(JSON.parse(String(row.data))) : undefined
  }
  putCache(id: string, data: string, seconds = 60) {
    this.db
      .prepare('INSERT OR REPLACE INTO cache VALUES(?,?,unixepoch()+?)')
      .run(id, JSON.stringify(data), seconds)
  }
  removeCache(id: string) {
    this.db.prepare('DELETE FROM cache WHERE key=?').run(id)
  }
  // Two ChatGPT panels may run in separate processes. Claim the PR before
  // checking draft revisions. No database transaction stays open during I/O.
  private claim(slot: string) {
    const owner = randomUUID()
    this.transaction(() => {
      if (this.cache(slot)) {
        throw new Error('A GitHub action is in progress for this PR. Refresh before trying again.')
      }
      this.putCache(slot, owner, 180)
    })
    const renew = this.db.prepare('UPDATE cache SET expires=unixepoch()+180 WHERE key=? AND data=?')
    const token = JSON.stringify(owner)
    // Keep the claim through slow paginated reads. An interrupted plugin
    // relinquishes it automatically after three minutes.
    const timer = setInterval(() => {
      try {
        renew.run(slot, token)
      } catch {
        // A temporarily busy database will be retried on the next interval.
      }
    }, 30_000)
    timer.unref()
    return () => {
      clearInterval(timer)
      this.db.prepare('DELETE FROM cache WHERE key=? AND data=?').run(slot, token)
    }
  }
  async withReviewWrite<T>(ref: Ref, send: () => Promise<T>) {
    const release = this.claim('chatgpt:write:' + key(ref))
    try {
      return await send()
    } finally {
      release()
    }
  }
  // One ViewedWrites instance can coalesce and order adjacent edits. A
  // different process must not flush a newer mark ahead of that batch.
  async withViewedWrite<T>(ref: Ref, head: string, send: () => Promise<T>) {
    const slot = 'chatgpt:viewed:' + key(ref) + ':' + head
    const claim = this.viewedClaims.get(slot) ?? { release: this.claim(slot), active: 0 }
    this.viewedClaims.set(slot, claim)
    claim.active++
    try {
      return await send()
    } finally {
      if (--claim.active === 0) {
        this.viewedClaims.delete(slot)
        claim.release()
      }
    }
  }
  trimNavigationCache() {
    this.db.exec(`DELETE FROM cache WHERE rowid IN (
      SELECT id FROM (
        SELECT rowid AS id, sum(length(CAST(data AS blob))) OVER (ORDER BY rowid DESC) AS bytes
        FROM cache WHERE key GLOB 'code:*'
      ) WHERE bytes > 67108864
    )`)
  }
  remember(pr: Pull) {
    const ref = { repo: pr.repo, number: pr.number }
    this.db
      .prepare(
        'INSERT INTO pulls VALUES(?,?,?,?,?,NULL) ON CONFLICT(id) DO UPDATE SET title=excluded.title,ref=excluded.ref',
      )
      .run(key(ref), JSON.stringify(ref), pr.title, JSON.stringify(emptyLocal), Date.now())
    const w = this.local(ref).workspace
    if (w && Boolean(w.closedSince) !== (pr.state !== 'open')) {
      w.closedSince = pr.state !== 'open' ? Date.now() : undefined
      this.workspace(ref, w)
    }
  }
  markSeen(ref: Ref, updated: string) {
    this.db.prepare('UPDATE pulls SET seen=? WHERE id=?').run(updated, key(ref))
  }
  local(ref: Ref): PRLocal {
    const row = this.db.prepare('SELECT local FROM pulls WHERE id=?').get(key(ref))
    if (!row) {
      return structuredClone(emptyLocal)
    }
    // Older profiles may omit later fields. Never replace unreadable drafts
    // with empty state on the next save.
    const data = z.record(z.string(), z.unknown()).parse(JSON.parse(String(row.local)))
    return localState.parse({ ...emptyLocal, ...data })
  }
  change(ref: Ref, update: (l: PRLocal) => void) {
    return this.transaction(() => {
      const value = this.local(ref)
      update(value)
      this.db
        .prepare(
          'INSERT INTO pulls VALUES(?,?,?,?,?,NULL) ON CONFLICT(id) DO UPDATE SET local=excluded.local,changed=excluded.changed',
        )
        .run(
          key(ref),
          JSON.stringify({ repo: ref.repo, number: ref.number }),
          key(ref),
          JSON.stringify(value),
          Date.now(),
        )
      return value
    })
  }
  index(): Array<PRIndexItem> {
    return this.db
      .prepare(
        `SELECT ref,title,changed,seen,json_array_length(local,'$.drafts.comments') as n,
      json_extract(local,'$.drafts.summary') as summary,json_extract(local,'$.threads') as links,
      json_extract(local,'$.active') as active,json_type(local,'$.workspace') as workspace FROM pulls ORDER BY changed DESC`,
      )
      .all()
      .map((row) => {
        const links = threadLink
          .array()
          .parse(JSON.parse(String(row.links || '[]')))
          .filter((t) => !t.archived)
          .sort((a, b) => b.updated - a.updated)
        return {
          ...refSchema.parse(JSON.parse(String(row.ref))),
          title: String(row.title),
          count: Number(row.n) + (row.summary ? 1 : 0),
          threads: links.length,
          threadTitles: links.map((t) => t.title),
          activeThread: links.find((t) => t.id === row.active)?.title,
          lastMessage: links[0]?.updated,
          hasWorkspace: row.workspace === 'object',
          updated: Number(row.changed),
          seenAt: typeof row.seen === 'string' ? row.seen : undefined,
        }
      })
  }
  // Link only host-provided conversation IDs. Perch never imports the chat
  // transcript, and all lookups use the account's own database.
  reviewChats() {
    return this.read('chatgpt:links', z.array(linkedReview).optional()) ?? []
  }
  linkChat(ref: Ref, head: string, id: string, replace: boolean) {
    const link: LinkedReview = linkedReview.parse({ ...ref, head, id, updated: Date.now() })
    return this.transaction(() => {
      const chats = this.reviewChats()
      const old = chats.find((row) => row.id === id)
      if (!replace && old && key(old) !== key(ref)) {
        return false
      }
      this.set('chatgpt:links', [link, ...chats.filter((row) => row.id !== id)])
      return true
    })
  }
  forgetChat(ref: Ref, id: string) {
    this.transaction(() =>
      this.set(
        'chatgpt:links',
        this.reviewChats().filter((row) => row.id !== id || key(row) !== key(ref)),
      ),
    )
  }
  agentDraft(ref: Ref, input: DraftInput & { anchor: Anchor }) {
    return this.transaction(() => {
      const { anchor, head, body } = input
      const prior = this.local(ref).drafts.comments.find(
        (d) =>
          d.kind === 'comment' &&
          d.head === head &&
          d.anchor?.path === anchor.path &&
          d.anchor.line === anchor.line &&
          d.anchor.side === anchor.side &&
          d.anchor.startLine === anchor.startLine &&
          d.body === body,
      )
      if (prior) {
        return { id: prior.id, exists: true }
      }
      return { id: this.draft(ref, input, 'codex'), exists: false }
    })
  }
  draft(ref: Ref, input: DraftInput, origin: Draft['origin'] = 'you') {
    const id = input.id || randomUUID()
    this.change(ref, (l) => {
      const index = l.drafts.comments.findIndex((item) => item.id === id)
      const prev = l.drafts.comments[index]
      if (input.id && !prev) {
        throw new Error('Draft was already removed. Refresh this review.')
      }
      if ((!prev && input.revision) || (prev && draftRevision(prev) !== (input.revision ?? id))) {
        throw new Error('This draft changed in another panel. Copy your edit and reopen the draft.')
      }
      if (origin === 'codex' && prev) {
        throw new Error('A draft already exists at that ID.')
      }
      const next = { ...input, id, created: prev?.created || Date.now(), origin: prev?.origin || origin }
      if (prev) {
        // JSON transport omits cleared optional fields such as noteComparison.
        l.drafts.comments[index] = { ...next, revision: randomUUID() }
      } else {
        l.drafts.comments.push(next)
      }
    })
    return id
  }
  removeDraft(ref: Ref, id: string, revision: string) {
    let removed = false
    this.change(ref, (l) => {
      const index = l.drafts.comments.findIndex((d) => d.id === id && draftRevision(d) === revision)
      if (index !== -1) {
        l.drafts.comments.splice(index, 1)
        removed = true
      }
    })
    return removed
  }
  summary(ref: Ref, head: string, summary: string, verdict: Verdict, expected?: string) {
    const summaryRevision = randomUUID()
    this.change(ref, (l) => {
      if (l.drafts.summaryRevision !== expected) {
        throw new Error(
          'The review summary changed in another panel. Copy your edits and reopen the review.',
        )
      }
      Object.assign(l.drafts, { summaryHead: head, summary, verdict, summaryRevision })
    })
    return summaryRevision
  }
  submitted(
    ref: Ref,
    sent: Array<Draft>,
    summary: string,
    verdict: Verdict,
    summaryHead: string | undefined,
    summaryRevision: string | undefined,
  ) {
    return this.change(ref, (l) => {
      l.drafts.comments = l.drafts.comments.filter(
        (d) => !sent.some((p) => p.id === d.id && JSON.stringify(p) === JSON.stringify(d)),
      )
      if (
        l.drafts.summary === summary &&
        l.drafts.verdict === verdict &&
        l.drafts.summaryHead === summaryHead &&
        l.drafts.summaryRevision === summaryRevision
      ) {
        // Retain a new revision even after clearing an approval with no body.
        Object.assign(l.drafts, {
          summary: '',
          verdict: 'COMMENT',
          summaryHead: undefined,
          summaryRevision: randomUUID(),
        })
      }
    })
  }
  workspaces(): Array<Workspace> {
    return this.db
      .prepare(
        "SELECT json_extract(local,'$.workspace') as workspace FROM pulls WHERE json_type(local,'$.workspace')='object'",
      )
      .all()
      .map((row) => workspace.parse(JSON.parse(String(row.workspace))))
  }
  workspace(ref: Ref, w: Workspace | null) {
    return this.change(ref, (l) => {
      l.workspace = w
    })
  }
  thread(ref: Ref, id: string) {
    const found = this.local(ref).threads.find((t) => t.id === id)
    if (!found) {
      throw new Error('This thread does not belong to this PR.')
    }
    return found
  }
  link(ref: Ref, t: ThreadLink) {
    return this.change(ref, (l) => {
      const i = l.threads.findIndex((x) => x.id === t.id)
      if (i < 0) {
        l.threads.unshift(t)
      } else {
        l.threads[i] = t
      }
      if (!t.archived) {
        l.active = t.id
      } else if (l.active === t.id) {
        l.active = l.threads.find((t) => !t.archived)?.id || null
      }
    })
  }
  history(id: string): AgentSnapshot | undefined {
    const row = this.db.prepare('SELECT snapshot FROM agent_history WHERE id=?').get(id)
    if (!row) {
      return
    }
    const saved = agentSnapshot.parse(JSON.parse(String(row.snapshot)))
    return {
      ...saved,
      state: 'released',
      queue: [],
      question: undefined,
      turn: undefined,
      handoff: undefined,
    }
  }
  saveHistory(data: AgentSnapshot) {
    const snapshot = {
      ...data,
      items: data.items.slice(-600),
      question: undefined,
      queue: [],
      handoff: undefined,
    }
    this.db
      .prepare('INSERT OR REPLACE INTO agent_history VALUES(?,?)')
      .run(data.id, JSON.stringify(snapshot))
  }
}
