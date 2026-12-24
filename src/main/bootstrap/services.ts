import { InboxSync } from '../application/inboxSync'
import { WorkloadReader } from '../github/workload'
import { accountRoot } from '../github/hosts'
import { publicHost } from '../../shared/host'
import type { AgentEvent, Profile, Ref } from '../../shared/domain'
import { Store } from '../storage/store'
import { GitHubHTTP } from '../github/http'
import { Files, markViewed } from '../github/files'
import { ViewedWrites } from '../application/viewed'
import { Publisher } from '../application/publisher'
import { githubWrites } from '../github/write'
import { createWorktrees } from './workspaces'
import { createNavigation } from './navigation'
import { ReviewTools } from '../codex/tools'
import { Codex } from '../codex/agent'
import { cleanEnv, run } from '../system'

export type Platform = {
  root: string
  version: string
  emit: (e: AgentEvent) => void
  notify: (ref: Ref, title: string, source?: 'inbox') => void
  badge?: (count: number) => void
  external: (url: string) => Promise<void>
  reveal: (path: string) => void
  openEditor?: (path: string) => Promise<void>
  copy: (text: string) => void | Promise<void>
}
const version = (name: string) =>
  run(name, ['--version'], { env: cleanEnv(), timeout: 5000 })
    .then((s) => s.split('\n')[0]?.trim() || null)
    .catch(() => null)
export async function services(
  platform: Platform,
  host = publicHost,
  runtime = { connect: (host: string) => GitHubHTTP.connect(host), version },
) {
  const [{ client: api, user }, gh] = await Promise.all([runtime.connect(host), runtime.version('gh')])
  const profile: Profile = {
    host: api.host,
    login: api.viewer,
    name: user.name || api.viewer,
    gh: gh || 'gh',
  }
  const store = new Store(accountRoot(platform.root, api.host, api.auth))
  const files = new Files(api, store)
  const queue = new InboxSync(store, new WorkloadReader(api, files), {
    changed: () => platform.emit({ kind: 'workload' }),
    notify: ({ ref, event }) => platform.notify(ref, event.title, 'inbox'),
    badge: (count) => platform.badge?.(count),
  })
  const publisher = new Publisher(githubWrites(api), store, files)
  const trees = createWorktrees(store, api)
  const change = (ref: Ref) => platform.emit({ kind: 'local', ref })
  trees.onChange = change
  const github = (ref: Ref) => {
    platform.emit({ kind: 'github', ref })
    queue.afterWrite()
  }
  const review = new ReviewTools(api, files, publisher, store, (ref) => {
    change(ref)
    github(ref)
  })
  const agent = new Codex(store, trees, review, platform.emit, (ref, title) => {
    if (store.settings().notify) {
      platform.notify(ref, title)
    }
  })
  return {
    queue,
    viewed: new ViewedWrites((ref, head, changes) => markViewed(api, ref, head, changes)),
    navigation: createNavigation(store, api, trees),
    codexVersion: () => runtime.version('codex'),
    api,
    profile,
    store,
    files,
    publisher,
    trees,
    agent,
    change,
    github,
  }
}
export type Services = Awaited<ReturnType<typeof services>>
