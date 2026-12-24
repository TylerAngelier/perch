import { createHash } from 'node:crypto'
import { z } from 'zod'
import { base, head, ref } from './fixture'

export const from = 'bd31456'.padEnd(40, 'c')
export const commit = '970c102'.padEnd(40, 'a')
export const changed = 'src/client/delivery.ts'
const old = 'src/client/send.ts'
export const definition = 'src/policies/backoff.ts'
const api = '/api/v3/repos/' + ref.repo
const pull = api + '/pulls/' + ref.number
const digest = (text: string) =>
  createHash('sha1')
    .update('blob ' + Buffer.byteLength(text) + '\0' + text)
    .digest('hex')

const lines = [
  "import { send } from './request'",
  "import { canRetry, retryDelay, standard } from '../policies/backoff'",
  "import { sleep } from '../queue/worker'",
  '',
  'export async function deliver(message: Message, policy = standard) {',
  '  for (let attempt = 0; attempt < 5; attempt++) {',
  '    const response = await send(message)',
  '    if (!canRetry(response.status)) return response',
  '    const delay = retryDelay(attempt, policy)',
  '    await sleep(delay)',
  '  }',
  "  throw new Error('Delivery limit reached')",
  '}',
]
const previous = lines.map((l) => l.replace('retryDelay', 'fixedDelay'))
const delta = [
  '@@ -1,13 +1,13 @@',
  ...lines.flatMap((l, i) => (l === previous[i] ? [' ' + l] : ['-' + previous[i], '+' + l])),
].join('\n')
const code = `export interface RetryPolicy {
  maxDelay: number
  baseDelay: number
  jitter: boolean
}

export const standard: RetryPolicy = {
  maxDelay: 30_000,
  baseDelay: 250,
  jitter: true,
}

/** Return a capped exponential delay in milliseconds, with optional jitter. */
export function retryDelay(attempt: number, policy: RetryPolicy): number {
  const { baseDelay, maxDelay, jitter } = policy
  const delay = Math.min(baseDelay * 2 ** attempt, maxDelay)
  return jitter ? Math.floor(Math.random() * delay) : delay
}

/** Do not retry client errors, except for timeouts and rate limits. */
export function canRetry(status: number): boolean {
  return status === 408 || status === 429 || status >= 500
}

export function nextAttempt(attempt: number, status: number) {
  if (canRetry(status)) {
    return retryDelay(attempt, standard)
  }
  return null
}
`
const samples = Array.from({ length: 130 }, (_, i) => 'export const sample' + i + ' = ' + i).join('\n')
const deleted = 'src/policies/legacy.ts'
const gone = 'export function obsolete() { return 1 }\nobsolete()\n'

function snapshot(sha: string) {
  const recent = sha === head || sha === commit
  const policies =
    (recent ? code : code.replaceAll('retryDelay', 'fixedDelay')) +
    '\n// Revision ' +
    sha.slice(0, 7) +
    '\n' +
    samples +
    '\n'
  return new Map<string, string>([
    [recent ? changed : old, (recent ? lines : previous).join('\n') + '\n'],
    [definition, policies],
    ['src/client/request.ts', 'export function send(body: string) { return body }'],
    [
      'src/queue/worker.ts',
      'export const sleep = (ms: number) => new Promise(resolve=>setTimeout(resolve, ms))',
    ],
    [
      'src/queue/dispatch.ts',
      "import {retryDelay} from '../policies/backoff'\nexport const delayed = retryDelay(1, policy)",
    ],
    ['src/policies/retry.ts', 'export const maxAttempts = 5'],
    [
      'src/policies/limits.ts',
      "import {retryDelay, standard} from './backoff'\nexport const retryLimit = 100\nexport const label = '再試行 🔄 ' + retryDelay(2, standard)",
    ],
    ['src/policies/timeout.ts', 'export const timeout = 15_000'],
    [
      'tests/backoff.test.ts',
      "import {retryDelay} from '../src/policies/backoff'\nexpect(retryDelay(4, capped)).toBe(3000)",
    ],
    ['package.json', '{}'],
    ['README.md', '# Delivery API\n'],
    ['empty.md', ''],
    ['binary.bin', '\0'],
    ...(!recent ? [[deleted, gone] as const] : []),
    ...Array.from(
      { length: 45 },
      (_, i) => ['tests/jobs/job-' + i + '.ts', 'export const job' + i + ' = ' + i] as const,
    ),
  ])
}
export function navigationFixture() {
  const revisions = [base, from, head, commit]
  const data = new Map(revisions.map((sha) => [sha, snapshot(sha)]))
  const trees = new Map(revisions.map((sha) => [digest('tree-' + sha), sha]))
  const blobs = new Map(
    [...data.values()].flatMap((files) => [...files.values()].map((text) => [digest(text), text])),
  )
  const changes = [
    {
      filename: changed,
      previous_filename: old,
      status: 'renamed',
      additions: 2,
      deletions: 2,
      sha: digest(lines.join('\n') + '\n'),
      patch: delta,
    },
    {
      filename: deleted,
      status: 'removed',
      additions: 0,
      deletions: 2,
      sha: digest(gone),
      patch: '@@ -1,2 +0,0 @@\n-export function obsolete() { return 1 }\n-obsolete()',
    },
    ...Array.from({ length: 7 }, (_, i) => ({
      filename: 'tests/jobs/job-' + i + '.ts',
      status: 'modified',
      additions: 1,
      deletions: 1,
      sha: digest('export const job' + i + ' = ' + i),
      patch: '@@ -1 +1 @@\n-export const job' + i + ' = -1\n+export const job' + i + ' = ' + i,
    })),
  ]
  const date = new Date(Date.now() - 2 * 3_600_000).toISOString()
  const indexed: Array<number> = []
  return {
    pr: {
      title: 'Use the retry policy for failed deliveries',
      changed_files: changes.length,
      additions: 9,
      deletions: 11,
    },
    reviews: [
      {
        id: 'PRR_42',
        databaseId: 42,
        body: 'Can we remove the fixed delay?',
        createdAt: date,
        submittedAt: date,
        author: { login: 'reviewer' },
        viewerDidAuthor: true,
        url: '',
        state: 'CHANGES_REQUESTED',
        commit: { oid: from },
      },
    ],
    indexed,
    read(url: URL, body: unknown) {
      const { pathname: p } = url
      const id = p.split('/').at(-1) ?? ''
      if (p === pull + '/files') {
        return changes
      }
      if (p === pull + '/commits') {
        return [
          {
            sha: commit,
            html_url: '',
            author: { login: 'developer' },
            parents: [{ sha: base }],
            commit: { message: 'Use a bounded delay' },
          },
        ]
      }
      if (p === api + '/commits/' + commit) {
        return { parents: [{ sha: base }], files: changes }
      }
      if (p.startsWith(api + '/compare/')) {
        const left = id.split('...')[0]
        return {
          base_commit: { sha: left },
          merge_base_commit: { sha: left },
          total_commits: 1,
          files: changes,
        }
      }
      if (p.startsWith(api + '/contents/')) {
        const path = decodeURIComponent(p.slice((api + '/contents/').length))
        const text = data.get(url.searchParams.get('ref') ?? '')?.get(path)
        if (text !== undefined) {
          return Buffer.from(text)
        }
      }
      if (p.startsWith(api + '/git/commits/') && data.has(id)) {
        return { sha: id, tree: { sha: digest('tree-' + id) } }
      }
      if (p.startsWith(api + '/git/trees/')) {
        const files = data.get(trees.get(id) ?? '')
        if (files) {
          return {
            sha: id,
            truncated: false,
            tree: [...files].map(([path, text]) => ({
              path,
              type: 'blob',
              mode: '100644',
              size: Buffer.byteLength(text),
              sha: digest(text),
            })),
          }
        }
      }
      if (p.startsWith(api + '/git/blobs/') && blobs.has(id)) {
        return Buffer.from(blobs.get(id) ?? '')
      }
      if (p === '/api/graphql') {
        const request = z
          .object({ query: z.string(), variables: z.record(z.string(), z.unknown()) })
          .parse(body)
        if (request.query.includes('query IndexBlobs')) {
          const batch = Object.entries(request.variables).filter(([key]) => /^v\d+$/.test(key))
          indexed.push(batch.length)
          const repository = Object.fromEntries(
            batch.map(([k, value]) => {
              const oid = z.string().parse(value),
                text = blobs.get(oid) ?? ''
              return ['b' + k.slice(1), { oid, byteSize: Buffer.byteLength(text), isBinary: false, text }]
            }),
          )
          return { data: { repository } }
        }
      }
      return undefined
    },
  }
}
