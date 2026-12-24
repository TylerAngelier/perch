import { Exclusive } from '../application/exclusive'
import type { AgentEvent, AgentPrompt, AgentSnapshot, Ref, ThreadLink } from '../../shared/domain'
import { key } from '../../shared/domain'
import { redact } from '../system'
import type { Store } from '../storage/store'
import type { Worktrees } from '../application/workspaces'
import type { connect } from './transport'
import { Connection, understand } from './connection'
import { ThreadHistory } from './history'
import { PromptQueue, inTurn } from '../application/sessions'
import { progress } from './events'
import { Approvals, handleRequest } from './approvals'
import { eventTarget, requestTarget, resolved, finishedTurn } from './protocol'
import { z } from 'zod'
import { setTimeout as wait } from 'node:timers/promises'
import type { ReviewTools } from './tools'
import { ThreadClient } from './threads'
import type { Rpc } from './protocol'

const completion = z.object({ turn: finishedTurn })
type Sessions = Pick<Store, 'external' | 'set' | 'saveHistory' | 'thread' | 'history' | 'link' | 'local'>
type Checkouts = Pick<Worktrees, 'busyAgent' | 'changing' | 'touch'> & {
  current(ref: Ref): { path: string }
  ensure(ref: Ref, head: string): Promise<{ path: string }>
}
type Review = Pick<ReviewTools, 'host' | 'invoke'>
type Input =
  | { type: 'text'; text: string; text_elements: Array<never> }
  | { type: 'skill'; path: string; name: string }
export class Codex {
  private readonly connection: Connection
  private readonly threads: ThreadClient
  private readonly history: ThreadHistory
  private sessions = new Map<string, AgentSnapshot>()
  private loaded = new Set<string>()
  private readonly transitions = new Exclusive()
  private readonly queue = new PromptQueue()
  private readonly approvals = new Approvals((s) => this.publish(s))
  private updates = new Map<string, NodeJS.Timeout>()
  private closing = false
  private readonly store: Sessions
  private readonly trees: Checkouts
  private readonly review: Review
  private readonly send: (event: AgentEvent) => void
  private readonly notify: (ref: Ref, title: string) => void
  constructor(
    store: Sessions,
    trees: Checkouts,
    review: Review,
    send: (event: AgentEvent) => void,
    notify: (ref: Ref, title: string) => void = () => {},
    connector?: typeof connect,
  ) {
    this.store = store
    this.trees = trees
    this.review = review
    this.send = send
    this.notify = notify
    this.connection = new Connection(
      review.host,
      {
        notification: (method, params) => this.receive(method, params),
        request: ({ method, params, id }) => this.request(method, params, id),
        terminated: (reason) => this.disconnect(reason),
      },
      connector,
    )
    const rpc: Rpc = (method, params) => this.connection.call(method, params)
    this.threads = new ThreadClient(rpc, review.host)
    this.history = new ThreadHistory(rpc)

    trees.busyAgent = (ref) => this.busy(ref) || this.held(ref)
  }
  external(ref: Ref) {
    return this.store.external(ref)
  }
  reclaim(ref: Ref) {
    for (const s of this.sessions.values()) {
      if (key(s.ref) === key(ref) && s.handoff) {
        s.handoff = undefined
        this.publish(s)
      }
    }
    this.store.set('external:' + key(ref), false)
    this.local(ref)
  }
  private held(ref: Ref) {
    return (
      this.external(ref) ||
      this.transitions.busy(key(ref)) ||
      [...this.loaded].some((id) => {
        const s = this.sessions.get(id)
        return s && key(s.ref) === key(ref)
      })
    )
  }
  busy(ref: Ref) {
    return [...this.sessions.values()].some((s) => key(s.ref) === key(ref) && inTurn(s))
  }
  hasActivity() {
    return [...this.sessions.values()].some(inTurn)
  }
  private disconnect(reason: string) {
    this.loaded.clear()
    this.approvals.cancel()
    for (const s of this.sessions.values()) {
      if (s.state === 'released') {
        continue
      }
      s.state = 'released'
      s.error = 'Codex disconnected. ' + redact(reason)
      s.turn = undefined
      this.queue.clear(s)
      this.publish(s)
    }
  }
  private publish(s: AgentSnapshot, stream = false) {
    if (stream) {
      if (this.updates.has(s.id)) {
        return
      }
      this.updates.set(
        s.id,
        setTimeout(() => {
          this.updates.delete(s.id)
          this.send({ kind: 'agent', data: s })
        }, 60),
      )
      return
    }
    clearTimeout(this.updates.get(s.id))
    this.updates.delete(s.id)
    this.send({ kind: 'agent', data: s })
    if (!inTurn(s)) {
      this.store.saveHistory(s)
    }
  }
  private local(ref: Ref) {
    this.send({ kind: 'local', ref })
  }
  snapshot(ref: Ref, id: string) {
    this.store.thread(ref, id)
    return this.sessions.get(id) || this.store.history(id) || null
  }
  active() {
    return [...this.sessions.values()].flatMap((s) =>
      inTurn(s) ? [{ ref: s.ref, id: s.id, state: s.state }] : [],
    )
  }
  catalog(ref?: Ref) {
    return this.threads.catalog(ref ? this.store.local(ref).workspace?.path : undefined)
  }
  async more(ref: Ref, id: string) {
    const s = this.session(ref, id)
    await this.history.more(s)
    if (this.session(ref, id) !== s) {
      throw new Error('The thread changed while loading its history.')
    }
    this.publish(s)
    return s
  }
  private session(ref: Ref, id: string) {
    const data = this.sessions.get(id)
    if (!data || key(data.ref) !== key(ref) || !this.loaded.has(id)) {
      throw new Error('Resume this thread to continue.')
    }
    return data
  }
  private async showHandoff(ref: Ref, head: string, source: ThreadLink) {
    const s: AgentSnapshot = { ref, id: source.id, head, state: 'released', items: [], queue: [] }
    // Another app server can report an in-flight turn as interrupted. Do not
    // assume a writer is idle or copy an unfinished turn into a continuation.
    try {
      const turns = await this.history.load(s)
      const throughTurn = turns.find((t) => t.status === 'completed')?.id
      s.handoff = {
        throughTurn: turns[0]?.status === 'inProgress' ? undefined : throughTurn,
        skipped: !!turns.length && throughTurn !== turns[0]?.id,
      }
    } catch {
      s.items = this.store.history(source.id)?.items || []
      s.handoff = { skipped: false, unavailable: true }
    }
    this.store.link(ref, source)
    this.store.set('external:' + key(ref), source.id)
    this.sessions.set(source.id, s)
    this.local(ref)
    this.publish(s)
    return s
  }
  async open(ref: Ref, head: string, id?: string, model?: string, throughTurn?: string) {
    return this.transitions.use(key(ref), async () => {
      const previous = id ? this.store.thread(ref, id) : null
      if (previous?.archived) {
        throw new Error('Unarchive this thread before opening it.')
      }
      if (
        throughTurn &&
        (!previous ||
          !this.external(ref) ||
          this.sessions.get(previous.id)?.handoff?.throughTurn !== throughTurn ||
          this.store.local(ref).active !== previous.id)
      ) {
        throw new Error('The handoff changed. Try resuming the original thread first.')
      }
      if (id && this.loaded.has(id) && this.session(ref, id).head === head) {
        return this.session(ref, id)
      }
      if (this.busy(ref)) {
        throw new Error('Finish or stop the active turn before switching threads on this PR.')
      }
      await this.unload(ref)
      if (this.external(ref) && (!previous || this.store.local(ref).active !== previous.id)) {
        throw new Error(
          'Resume the original thread here or release the external handoff in Worktrees first.',
        )
      }
      const w = await this.trees.ensure(ref, head)
      const thread = await this.threads.open({ ref, head, model, previous, throughTurn, cwd: w.path })
      if (thread.kind !== 'opened') {
        const snapshot = await this.showHandoff(ref, head, thread.source)
        if (thread.kind === 'changed') {
          throw new Error('The conversation changed. Check its latest messages before continuing.')
        }
        return snapshot
      }
      const link: ThreadLink =
        previous && !throughTurn
          ? { ...previous, head, updated: Date.now() }
          : {
              id: thread.id,
              title: previous
                ? previous.title.slice(0, 100) + ' · continued'
                : 'Review ' + (this.store.local(ref).threads.length + 1),
              continuedFrom: previous?.id,
              created: Date.now(),
              updated: Date.now(),
              head,
              archived: false,
            }
      if (previous) {
        const original = this.sessions.get(previous.id)
        if (original) {
          original.handoff = undefined
        }
      }
      this.store.link(ref, link)
      this.store.set('external:' + key(ref), false)
      this.loaded.add(link.id)
      const snap: AgentSnapshot = { ref, id: link.id, items: [], head, state: 'idle', queue: [] }
      this.sessions.set(snap.id, snap)
      if (previous) {
        try {
          await this.history.load(snap)
        } catch (error) {
          snap.items = this.store.history(snap.id)?.items || []
          snap.error = 'Using local history. ' + understand(error)
        }
      }
      if (!previous || throughTurn) {
        await this.threads.name(ref, link.id, link.title).catch(() => {})
      }
      if (!thread.grouped) {
        snap.error ??=
          'Review opened, but Codex could not place it in perch-reviews. Check your Codex CLI version and resume to retry.'
      }
      this.local(ref)
      this.publish(snap)
      return snap
    })
  }
  async rename(ref: Ref, id: string, title: string) {
    if (this.external(ref)) {
      throw new Error('Finish the external handoff before renaming this thread.')
    }
    const t = this.store.thread(ref, id)
    await this.threads.name(ref, id, title)
    this.store.link(ref, { ...t, title })
    this.local(ref)
  }
  archive(ref: Ref, id: string, archived: boolean) {
    return this.transitions.use(key(ref), async () => {
      if (this.external(ref)) {
        throw new Error('Finish the external handoff before archiving this thread.')
      }
      const t = this.store.thread(ref, id)
      if (this.loaded.has(id)) {
        await this.unsubscribe(ref, id)
      }
      await this.connection.call(archived ? 'thread/archive' : 'thread/unarchive', { threadId: id })
      this.store.link(ref, { ...t, archived })
      this.local(ref)
    })
  }
  release(ref: Ref, id: string, external = false) {
    return this.transitions.use(key(ref), async () => this.unsubscribe(ref, id, external))
  }
  // Hold the same PR lock from the idle check until the server confirms
  // the thread is detached. A concurrent prompt would otherwise start a
  // turn in a checkout we are about to give to another client.
  private async unsubscribe(ref: Ref, id: string, external = false) {
    const target = this.store.thread(ref, id)
    if (
      external &&
      (this.external(ref) ||
        this.busy(ref) ||
        target.archived ||
        this.store.local(ref).active !== id ||
        this.trees.changing(ref))
    ) {
      throw new Error('Hand off the active thread when its worktree is idle.')
    }
    if (this.loaded.has(id)) {
      const s = this.session(ref, id)
      if (inTurn(s)) {
        throw new Error('Wait for the active turn or stop it before handing off.')
      }
      const r = await this.connection.call('thread/unsubscribe', { threadId: id })
      if (r.status !== 'unsubscribed') {
        this.loaded.delete(id)
      }
      for (let n = 0; n < 100 && this.loaded.has(id); n++) {
        await wait(50)
      }
      if (this.loaded.has(id)) {
        throw new Error('Codex is still releasing this thread. Try again shortly.')
      }
      s.state = 'released'
      this.publish(s)
    }
    if (external) {
      this.store.set('external:' + key(ref), id)
    }
    this.local(ref)
  }
  releasePR(ref: Ref) {
    return this.transitions.use(key(ref), async () => this.unload(ref))
  }
  private async unload(ref: Ref) {
    if (this.busy(ref)) {
      throw new Error('Stop the running turn first.')
    }
    for (const id of this.loaded) {
      const s = this.sessions.get(id)
      if (s && key(s.ref) === key(ref)) {
        await this.unsubscribe(ref, id)
      }
    }
  }
  dequeue(ref: Ref, id: string, index: number) {
    const s = this.session(ref, id)
    this.queue.remove(s, index)
    this.publish(s)
  }
  async prompt(ref: Ref, input: AgentPrompt) {
    const s = this.session(ref, input.threadId)
    if (this.trees.changing(ref) || this.transitions.busy(key(ref))) {
      throw new Error('Wait for the active Git or thread operation to finish.')
    }
    const typed: Array<Input> = [{ type: 'text', text: input.text, text_elements: [] }]
    if (input.skill) {
      const skill = (await this.catalog(ref)).skills.find((skill) => skill.path === input.skill)
      if (!skill) {
        throw new Error('This skill is no longer available.')
      }
      if (
        this.session(ref, input.threadId) !== s ||
        this.trees.changing(ref) ||
        this.transitions.busy(key(ref))
      ) {
        throw new Error('The session changed. Try sending this message again.')
      }
      typed.push({ type: 'skill', path: skill.path, name: skill.name })
    }
    if (inTurn(s)) {
      if (input.how === 'steer' && s.turn) {
        await this.connection.call('turn/steer', { threadId: s.id, expectedTurnId: s.turn, input: typed })
        return s
      }
      if (input.how !== 'queue') {
        throw new Error('Codex is already working. Queue this message or steer the active turn.')
      }
      this.queue.enqueue(s, input)
      this.publish(s)
      return s
    }
    s.state = 'starting'
    s.error = undefined
    s.since = Date.now()
    this.publish(s)
    try {
      const w = this.trees.current(ref)
      this.trees.touch(ref)
      const result = await this.connection.call('turn/start', {
        threadId: s.id,
        cwd: w.path,
        input: typed,
        effort: input.effort || undefined,
        model: input.model || undefined,
      })
      if (s.state === 'starting') {
        s.turn = result.turn.id
        s.state = 'working'
        this.publish(s)
      }
      return s
    } catch (error) {
      if (!this.loaded.has(s.id) || this.sessions.get(s.id) !== s) {
        throw error
      }
      this.queue.clear(s)
      this.approvals.cancel(s.id)
      s.error = understand(error)
      s.state = 'failed'
      this.publish(s)
      throw error
    }
  }
  async stop(ref: Ref, id: string) {
    const s = this.session(ref, id)
    if (!s.turn) {
      return
    }
    this.queue.clear(s)
    s.state = 'stopping'
    this.publish(s)
    try {
      await this.connection.call('turn/interrupt', { threadId: id, turnId: s.turn })
    } catch (error) {
      if (s.turn) {
        s.state = 'working'
        this.publish(s)
        throw error
      }
    }
  }
  private receive(method: string, raw: unknown) {
    if (method === 'serverRequest/resolved') {
      const p = resolved.safeParse(raw).data
      if (p) {
        this.approvals.cancel(p.threadId, p.requestId)
      }
      return
    }
    const p = eventTarget.safeParse(raw).data
    const id = p?.threadId || p?.thread?.id
    if (!id || !this.loaded.has(id)) {
      return
    }
    const s = this.sessions.get(id)
    if (!s) {
      return
    }
    if (method === 'thread/closed') {
      this.loaded.delete(id)
      this.approvals.cancel(id)
      this.queue.clear(s)
      s.turn = undefined
      s.state = 'released'
      this.publish(s)
      return
    }
    if (!progress(s, method, raw)) {
      return
    }
    if (method === 'turn/completed') {
      this.finish(s, completion.parse(raw).turn.status)
    }
    this.publish(s, method.startsWith('item/') || method.includes('tokenUsage'))
  }
  private finish(s: AgentSnapshot, status: 'completed' | 'failed' | 'interrupted') {
    const { id, ref } = s
    this.approvals.cancel(id)
    this.trees.touch(ref)
    const t = this.store.thread(ref, id)
    this.store.link(ref, { ...t, updated: Date.now() })
    this.local(ref)
    const next = status === 'completed' ? this.queue.remove(s, 0) : undefined
    if (next) {
      setImmediate(() => {
        if (this.closing || this.sessions.get(id) !== s || !this.loaded.has(id)) {
          return
        }
        void this.prompt(ref, next).catch((error: unknown) => {
          if (this.closing || this.sessions.get(id) !== s || !this.loaded.has(id)) {
            return
          }
          this.queue.clear(s)
          s.error = understand(error)
          this.publish(s)
        })
      })
    } else {
      this.queue.clear(s)
      this.notify(
        ref,
        status === 'completed'
          ? 'Codex finished'
          : status === 'failed'
            ? 'Codex needs attention'
            : 'Codex stopped',
      )
    }
  }
  reply(threadId: string, answer: Parameters<Approvals['reply']>[1]) {
    this.approvals.reply(threadId, answer)
  }
  private async request(method: string, raw: unknown, requestId: string | number) {
    const target = requestTarget.parse(raw)
    const s = this.sessions.get(target.threadId)
    if (
      !s ||
      !this.loaded.has(s.id) ||
      !inTurn(s) ||
      s.state === 'stopping' ||
      (target.turnId && s.turn && target.turnId !== s.turn)
    ) {
      throw new Error('No matching active review turn.')
    }
    const turn = target.turnId ?? s.turn
    return handleRequest(method, raw, s, this.review, (question) => {
      if (
        this.closing ||
        this.sessions.get(s.id) !== s ||
        !this.loaded.has(s.id) ||
        !inTurn(s) ||
        s.state === 'stopping' ||
        (turn && s.turn && turn !== s.turn)
      ) {
        return Promise.resolve({ id: '', decision: 'decline' })
      }
      const result = this.approvals.ask(s, requestId, question)
      this.notify(s.ref, 'Codex needs a response')
      return result
    })
  }
  async shutdown() {
    this.closing = true
    this.approvals.cancel()
    for (const t of this.updates.values()) {
      clearTimeout(t)
    }
    for (const s of this.sessions.values()) {
      this.queue.clear(s)
      this.store.saveHistory(s)
    }
    this.loaded.clear()
    await this.connection.close()
    this.sessions.clear()
  }
}
