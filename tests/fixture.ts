// Deterministic large synthetic PR. Replace the IPC handler only in Playwright's Electron process.
import { defaults, emptyLocal } from '../src/shared/domain'
import type {
  Activity,
  AgentSnapshot,
  ChangedFile,
  Draft,
  FileList,
  FileData,
  Pull,
  Settings,
} from '../src/shared/domain'
import type { Operation, Params } from '../src/shared/contracts/ipc'
import type { WorkItem } from '../src/shared/contracts/triage'
import type { Write } from '../src/shared/contracts/write'
import type { DiffPosition } from '../src/shared/domain'
import type { ElectronApplication, Page } from 'playwright-core'
type FixtureCall = { [K in Operation]: [method: K, payload: Params<K>] }[Operation]
type Metrics = {
  calls: Array<string>
  prompts: Array<string>
  pairReads: number
  published: Array<Write>
  drafts: Array<Draft>
  position: DiffPosition | undefined
}
type TestProcess = typeof globalThis & {
  perchMetrics?: () => Metrics
  hold?: { method: 'viewed' | 'publish' | 'summary' | 'files'; gate: PromiseWithResolvers<boolean> }
}

export async function holdRequest(
  app: ElectronApplication,
  method: 'viewed' | 'publish' | 'summary' | 'files',
) {
  await app.evaluate((_, method) => {
    const process: TestProcess = globalThis
    process.hold = { method, gate: Promise.withResolvers<boolean>() }
  }, method)
  return (success: boolean) =>
    app.evaluate((_, ok) => {
      const process: TestProcess = globalThis
      process.hold?.gate.resolve(ok)
      delete process.hold
    }, success)
}
export const ref = { repo: 'fixture/cascade', number: 143 }
export const nameFor = (i: number) => 'src/policies/policy-' + String(i).padStart(4, '0') + '.ts'
export const head = '4ac904f'.padEnd(40, 'a')
export const base = '675da8c'.padEnd(40, 'b')
const section = (i: number, n: number) => 'export const delay' + n + ' = ' + (n * 100 + i)
export function makeFixture(count: number) {
  const settings: Settings = { ...defaults, current: ref, tabs: [ref], autoRefresh: false }
  const files: Array<ChangedFile> = []
  const pairs: Record<string, FileData> = {}
  for (let i = 0; i < count; i++) {
    const path = nameFor(i)
    const before = Array.from({ length: 90 }, (_, n) => section(i, n + 1))
    const after = before.slice()
    after[9] =
      i === count - 1 ? 'export const endOfCascade = 1000' : 'export const delay10 = ' + (5000 + i)
    after[69] = 'export const retryDelay = ' + (7000 + i)
    const hunk = (n: number) =>
      [
        '@@ -' + (n - 3) + ',7 +' + (n - 3) + ',7 @@',
        ...before.slice(n - 4, n - 1).map((line) => ' ' + line),
        '-' + before[n - 1],
        '+' + after[n - 1],
        ...before.slice(n, n + 3).map((line) => ' ' + line),
      ].join('\n')
    files.push({
      path,
      additions: 2,
      deletions: 2,
      patch: hunk(10) + '\n' + hunk(70),
      blob: head,
      status: 'modified',
      viewed: false,
    })
    pairs[path] = { kind: 'text', before: before.join('\n') + '\n', after: after.join('\n') + '\n' }
  }
  const extra = (path: string, pair: FileData, changes: Partial<ChangedFile> = {}) => {
    files.push({
      path,
      additions: 0,
      deletions: 0,
      blob: base,
      status: 'modified',
      viewed: false,
      ...changes,
    })
    pairs[path] = pair
  }
  const png =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
  extra('media/dot.png', { kind: 'image', before: png, after: png })
  extra('media/samples.bin', { kind: 'unavailable', reason: 'Binary file' })
  extra(
    'src/spacing.ts',
    { kind: 'text', before: 'const x = 1\n', after: '  const x = 1 \n' },
    { patch: '@@ -1 +1 @@\n-const x = 1\n+  const x = 1 ', additions: 1, deletions: 1 },
  )
  extra(
    'src/policy.ts',
    { kind: 'text', before: 'foo\n', after: 'foo\n' },
    { oldPath: 'src/previous.ts', status: 'renamed' },
  )
  extra(
    'package-lock.json',
    { kind: 'text', before: '{}\n', after: '{"version":1}\n' },
    { patch: '@@ -1 +1 @@\n-{}\n+{"version":1}', additions: 1, deletions: 1 },
  )
  const date = new Date().toISOString()
  const pr: Pull = {
    ...ref,
    id: 'test',
    head,
    base,
    headName: 'policies',
    baseName: 'main',
    body: 'Policy changes with two hunks per file.',
    title: 'Consolidate delivery and retry policies',
    state: 'open',
    draft: false,
    author: 'developer',
    updated: date,
    created: date,
    comments: 0,
    checks: 'SUCCESS',
    decision: null,
    additions: count * 2 + 2,
    deletions: count * 2 + 2,
    labels: [],
    requested: ['reviewer'],
    changedFiles: files.length,
    commits: 2,
    headRepo: ref.repo,
    canPush: false,
    canEdit: false,
    canMerge: false,
    mergeable: true,
    mergeState: 'clean',
    canReview: true,
    mergeMethods: ['squash'],
    milestone: null,
    assignees: [],
    reviewers: [],
    suggested: [],
    links: [],
  }
  const data: FileList = { head, base, files, total: files.length, truncated: false }
  return { settings, pairs, pr, data, local: structuredClone(emptyLocal) }
}
export async function fixture(
  app: ElectronApplication,
  w: Page,
  count: number,
  data = makeFixture(count),
  history?: { activity: Activity; lists: Record<string, FileList>; pairs: Record<string, FileData> },
  work: Array<WorkItem> = [],
) {
  const state = { ...data, history, work }
  await app.evaluate(({ ipcMain }, fixture) => {
    ipcMain.removeHandler('perch:call')
    const { settings, pairs, pr, data, local, history, work } = fixture
    const items = structuredClone(work)
    let pairReads = 0
    const published: Array<Write> = []
    const calls: Array<string> = []
    const text = new Map<string, string>()
    const prompts: Array<string> = []
    const session: AgentSnapshot = {
      ref: { repo: pr.repo, number: pr.number },
      id: 'synthetic',
      items: [],
      state: 'idle',
      queue: [],
      head: pr.head,
    }
    const process: TestProcess = globalThis
    process.perchMetrics = () => ({
      calls,
      prompts,
      pairReads,
      published,
      drafts: local.drafts.comments,
      position: local.positions?.['pr:' + pr.head + ':' + pr.base],
    })
    ipcMain.handle('perch:call', async (_e, ...[method, p]: FixtureCall) => {
      calls.push(method)
      if (process.hold?.method === method && !(await process.hold.gate.promise)) {
        return { ok: false, error: 'Simulated write failure' }
      }
      if (method === 'files' && p.scope?.kind === 'since-review' && !history?.lists[p.scope.reviewId]) {
        return { ok: false, error: 'Missing review commit' }
      }
      return {
        ok: true,
        value: (() => {
          switch (method) {
            case 'init':
              return {
                settings,
                profile: {
                  host: 'fixture.example.test',
                  profileId: '00000000-0000-4000-8000-000000000143',
                  login: 'reviewer',
                  name: 'Test Reviewer',
                  gh: 'gh',
                },
                active: [],
                version: 'fixture',
              }
            case 'codexVersion':
              return null
            case 'hosts':
              return { selected: 'fixture.example.test', available: ['fixture.example.test'] }
            case 'settings':
              Object.assign(settings, p)
              return
            case 'syncInbox':
              return
            case 'workload':
              return { items, syncing: false, synced: Date.now() }
            case 'triage': {
              const row = items.find((i) => i.number === p.ref.number && i.repo === p.ref.repo)
              const original = work.find((i) => i.number === p.ref.number && i.repo === p.ref.repo)
              if (!row || !original) {
                throw new Error('PR not in fixture')
              }
              if ('pin' in p) {
                row.pinned = p.pin
              } else if (p.snooze) {
                row.snooze = p.snooze
                row.section = 'snoozed'
                row.action = 'wake'
                row.reason = 'until' in p.snooze ? 'Until custom time' : 'Until ' + p.snooze.event
              } else {
                Object.assign(row, original, { pinned: row.pinned, snooze: undefined })
              }
              _e.sender.send('perch:event', { kind: 'workload' })
              return
            }
            case 'inbox':
              return { items: [pr], more: false }
            case 'seen':
              return
            case 'index':
            case 'active':
            case 'commits':
              return []
            case 'local':
              return { ...local, external: false }
            case 'position':
              local.positions = { [p.scope]: { path: p.path, offset: p.offset, line: p.line } }
              return
            case 'pull':
              return pr
            case 'reviewSummary': {
              const list = Object.values(history?.lists || {}).find((l) => l.base === p.from)
              return list
                ? {
                    commits: list.comparison?.commits,
                    total: list.total,
                    delta: {
                      additions: list.files.reduce((sum, f) => sum + f.additions, 0),
                      deletions: list.files.reduce((sum, f) => sum + f.deletions, 0),
                    },
                  }
                : null
            }
            case 'files':
              return p.scope?.kind === 'since-review' ? history?.lists[p.scope.reviewId] : data
            case 'pair':
              pairReads++
              return p.scope?.kind === 'since-review' ? history?.pairs[p.path] : pairs[p.path]
            case 'activity':
              return history?.activity || { threads: [], posts: [], warnings: [] }
            case 'start':
              local.workspace = {
                ...session.ref,
                path: '/fixture',
                pinned: false,
                updated: 1,
                head: pr.head,
                created: 1,
                branch: null,
              }
              local.threads = [
                {
                  id: session.id,
                  head: pr.head,
                  title: 'Synthetic review',
                  archived: false,
                  updated: 1,
                  created: 1,
                },
              ]
              local.active = session.id
              return session
            case 'workspace':
              return {
                ...local.workspace,
                modified: [],
                commits: 0,
                busy: false,
                safe: true,
                reason: '',
              }
            case 'snapshot':
              return session
            case 'catalog':
              return { models: [], skills: [] }
            case 'prompt':
              prompts.push(p.input.text)
              return session
            case 'checks':
              return { checks: [], warnings: [] }
            case 'getText':
              return text.get(JSON.stringify([p.ref.repo, p.ref.number, p.id])) ?? ''
            case 'saveText':
              text.set(JSON.stringify([p.ref.repo, p.ref.number, p.id]), p.text)
              return
            case 'draft': {
              const id = crypto.randomUUID()
              local.drafts.comments.push({ ...p.draft, id, origin: 'you', created: Date.now() })
              if (history) {
                _e.sender.send('perch:event', { kind: 'local', ref: session.ref })
              }
              return id
            }
            case 'summary': {
              const summaryRevision = crypto.randomUUID()
              Object.assign(local.drafts, {
                summary: p.summary,
                summaryHead: p.head,
                verdict: p.verdict,
                summaryRevision,
              })
              _e.sender.send('perch:event', { kind: 'local', ref: p.ref })
              return summaryRevision
            }
            case 'viewed':
              for (const f of data.files) {
                if (p.paths.includes(f.path)) {
                  f.viewed = p.viewed
                }
              }
              return true
            case 'publish':
              published.push(p.action)
              return { message: 'Simulated review' }
            default:
              throw new Error('Unexpected fixture action ' + method)
          }
        })(),
      }
    })
  }, state)
  const start = Date.now()
  await w.reload()
  if (data.settings.current) {
    // These fixtures exercise diff hydration and scroll restoration after the initial Overview.
    await openFiles(w)
  } else {
    await w.locator('.inbox-head').waitFor({ timeout: 35_000 })
  }
  return Date.now() - start
}
export async function openFiles(w: Page) {
  await w.locator('[data-tab=overview].selected').waitFor({ timeout: 35_000 })
  await w.locator('[data-tab=files]').click()
  await w.locator('.diff-heading').first().waitFor({ timeout: 35_000 })
}
export const metrics = (app: ElectronApplication) =>
  app.evaluate(() => {
    const process: TestProcess = globalThis
    if (!process.perchMetrics) {
      throw new Error('Fixture is not installed.')
    }
    return process.perchMetrics()
  })
