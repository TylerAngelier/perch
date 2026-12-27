import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { services } from '../bootstrap/services'
import type { Platform } from '../bootstrap/services'
import { browsingHandlers } from '../ipc/browsing'
import { reviewsHandlers } from '../ipc/reviews'
import { cliHosts, initialHost, saveHost } from '../github/hosts'
import { ReviewTools } from '../codex/tools'
import { Serial } from '../application/exclusive'
import { requireHost } from '../../shared/host'
import { operations } from '../../shared/contracts/ipc'
import { panelTool } from '../../shared/contracts/chatgpt'
import type { PanelMethod } from '../../shared/contracts/chatgpt'
import { key } from '../../shared/domain'
import type { AgentEvent, Ref } from '../../shared/domain'

const unsupported = (): never => {
  throw new Error('This action requires the standalone app.')
}

type Identity = { host?: string | undefined; login?: string | undefined }
const profileError = 'The connected GitHub account changed. Reopen this Perch panel before continuing.'

// Multiple conversation panels can share one stdio process. Never select the
// destination of a call from mutable, process-wide "current PR" state.
export class Session {
  readonly root: string
  private readonly version: string
  private readonly profiles = new Map<string, Promise<ReturnTypeOfOpen>>()
  private readonly retiring = new Set<Promise<void>>()
  private readonly pending = new Set<Promise<unknown>>()
  constructor(
    version: string,
    root = join(homedir(), 'Library', 'Application Support', 'Perch ChatGPT'),
  ) {
    this.version = version
    this.root = root
  }
  async profile(host?: string, allowRecent = false): Promise<ReturnTypeOfOpen> {
    const name = host ? requireHost(host) : await initialHost(this.root)
    const cached = this.profiles.get(name)
    if (cached) {
      const profile = await cached
      if (this.profiles.get(name) !== cached) {
        return this.profile(name, allowRecent)
      }
      // Virtualized file reads can arrive by the dozen. Only share a recent
      // check on passive UI reads. Revalidate every agent call and GitHub write.
      if (allowRecent && Date.now() - profile.verified < 3000) {
        return profile
      }
      profile.check ??= profile.s.api.hasCurrentCredential().finally(() => {
        profile.check = undefined
      })
      const valid = await profile.check
      if (this.profiles.get(name) !== cached) {
        return this.profile(name, allowRecent)
      }
      if (valid) {
        profile.verified = Date.now()
        return profile
      }
      clearTimeout(profile.idle)
      profile.s.queue.stop()
      this.profiles.delete(name)
      // Only calls already started could still hold this profile. New calls
      // must not keep the old database and credential alive indefinitely.
      const retired = Promise.allSettled(this.pending).then(() => dispose(profile))
      this.retiring.add(retired)
      void retired.then(
        () => this.retiring.delete(retired),
        () => this.retiring.delete(retired),
      )
    }
    const pending = open(this.root, name, this.version).catch((error: unknown) => {
      if (this.profiles.get(name) === pending) {
        this.profiles.delete(name)
      }
      throw error
    })
    this.profiles.set(name, pending)
    return pending
  }
  async selected(host: string, ref: Ref, head: string, owner: { login: string } | { profileId: string }) {
    if (!this.profiles.has(host) && host !== (await initialHost(this.root))) {
      throw new Error(profileError)
    }
    const p = await this.profile(host)
    if ('login' in owner ? p.s.profile.login !== owner.login : p.profileId !== owner.profileId) {
      throw new Error(profileError)
    }
    if (p.s.store.cache('chatgpt:opened:' + key(ref)) !== head) {
      throw new Error('Open this revision in Perch first, then use its current head SHA.')
    }
    return p
  }
  async connected({ host, login }: Identity, allowRecent = false) {
    if (!host || !login || (!this.profiles.has(host) && host !== (await initialHost(this.root)))) {
      throw new Error(profileError)
    }
    const p = await this.profile(host, allowRecent)
    if (p.s.profile.login !== login) {
      throw new Error(profileError)
    }
    return p
  }
  async run(method: PanelMethod, arg: unknown, identity: Identity, thread?: string) {
    if (method === 'hosts') {
      return {
        value: { selected: identity.host || (await initialHost(this.root)), available: await cliHosts() },
      }
    }
    if (method === 'switchHost') {
      const name = requireHost(operations.switchHost.input.parse(arg))
      if (!(await cliHosts()).includes(name)) {
        throw new Error('Sign in with gh auth login --hostname ' + name + ' before switching hosts.')
      }
      await this.profile(name)
      saveHost(this.root, name)
      return { value: undefined }
    }
    if (
      method === 'init' &&
      identity.host &&
      !this.profiles.has(identity.host) &&
      identity.host !== (await initialHost(this.root))
    ) {
      throw new Error(profileError)
    }
    const p =
      method === 'init'
        ? await this.profile(identity.host)
        : await this.connected(identity, panelTool(method) === 'perch_read' && method !== 'pull')
    if (method === 'init') {
      const init = await p.actions.init(arg)
      const value = { ...init, profile: { ...init.profile, profileId: p.profileId } }
      const resume = thread ? p.s.store.reviewChats().find((chat) => chat.id === thread) : undefined
      return { value, thread, resume }
    }
    if (method === 'index') {
      const links = p.s.store.reviewChats()
      const value = (await p.actions.index(arg)).map((row) => {
        const chats = links.filter((link) => key(link) === key(row))
        const latest = chats[0]
        if (!latest) {
          return row
        }
        return {
          ...row,
          chats,
          threads: chats.length,
          lastMessage: latest.updated,
          activeThread: 'ChatGPT · ' + latest.head.slice(0, 7),
          threadTitles: chats.map((chat) => chat.head),
        }
      })
      return { value }
    }
    if (method === 'settings') {
      const next = p.s.store.patchSettings(arg)
      p.s.queue.configure(next)
      return { value: undefined }
    }
    if (method === 'workload' || method === 'syncInbox') {
      p.s.queue.refreshLocal()
      p.s.queue.start()
      clearTimeout(p.idle)
      p.idle = setTimeout(() => p.s.queue.stop(), 90_000)
      p.idle.unref()
    }
    if (method === 'viewed') {
      const input = operations.viewed.input.parse(arg)
      const value = await p.s.store.withViewedWrite(input.ref, input.head, () =>
        Promise.resolve(p.actions.viewed(input)),
      )
      return { value }
    }
    const value = method === 'publish' ? await p.publish(arg) : await p.actions[method](arg)
    if (method === 'pull') {
      const pull = operations.pull.output.parse(value)
      p.s.store.putCache('chatgpt:opened:' + key(pull), pull.head, 7 * 86_400)
    }
    const events: Array<AgentEvent> = []
    if (method === 'draft' || method === 'drop' || method === 'summary' || method === 'publish') {
      const { ref } = operations[method].input.parse(arg)
      events.push({ kind: 'local', ref })
      if (method === 'publish') {
        events.push({ kind: 'github', ref })
      }
    }
    if (method === 'triage' || method === 'syncInbox' || method === 'publish') {
      events.push({ kind: 'workload' })
    }
    return { value, events }
  }
  async track<T>(operation: Promise<T>) {
    this.pending.add(operation)
    try {
      return await operation
    } finally {
      this.pending.delete(operation)
    }
  }
  async close() {
    await Promise.allSettled(this.pending)
    await Promise.allSettled(this.retiring)
    for (const profile of this.profiles.values()) {
      const p = await profile.catch(() => null)
      if (p) {
        await dispose(p)
      }
    }
    this.profiles.clear()
  }
}
async function dispose(profile: ReturnTypeOfOpen) {
  clearTimeout(profile.idle)
  profile.s.queue.stop()
  profile.s.navigation.close()
  try {
    await profile.s.viewed.flush()
    await profile.s.publisher.drainEdits()
  } finally {
    profile.s.store.close()
  }
}
async function open(root: string, host: string, version: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 })
  const platform: Platform = {
    root,
    version,
    emit: () => {},
    notify: () => {},
    copy: unsupported,
    reveal: unsupported,
    external: unsupported,
  }
  const s = await services(platform, host)
  const review = new ReviewTools(s.api, s.files, s.publisher, s.store, s.change)
  const actions = { ...browsingHandlers(s, platform), ...reviewsHandlers(s) }
  const edits = new Serial()
  const publish = (input: unknown) => {
    const request = operations.publish.input.parse(input)
    const { ref, action } = request
    const write = () => s.store.withReviewWrite(ref, () => Promise.resolve(actions.publish(request)))
    // Preserve the renderer's ordered discussion edits. Never queue a second submission.
    return action.type === 'changePost' || action.type === 'resolve'
      ? edits.run(key(ref), write)
      : write()
  }
  return {
    s,
    profileId: s.store.chatProfileId(),
    review,
    verified: Date.now(),
    check: undefined as Promise<boolean> | undefined,
    idle: undefined as NodeJS.Timeout | undefined,
    actions,
    publish,
  }
}
type ReturnTypeOfOpen = Awaited<ReturnType<typeof open>>
