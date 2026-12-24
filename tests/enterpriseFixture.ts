// Loopback-only GitHub Enterprise Server fixtures. No developer credentials or system trust changes.
import { execFileSync } from 'node:child_process'
import { z } from 'zod'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loopback } from './loopback'
import { head, base, ref } from './fixture'
import type { navigationFixture } from './navigationFixture'

export const path = 'src/policy.ts'
const source = Array.from({ length: 21 }, (_, i) => 'export const policy' + (i + 1) + ' = ' + (i + 1))
export function certificates(root: string) {
  const ca = join(root, 'cert.pem'),
    key = join(root, 'key.pem'),
    config = join(root, 'openssl.cnf')
  writeFileSync(
    config,
    [
      '[req]',
      'prompt = no',
      'distinguished_name = subject',
      'x509_extensions = ext',
      '[subject]',
      'CN = localhost',
      '[ext]',
      'subjectAltName = IP:127.0.0.1,DNS:localhost',
      'basicConstraints = critical,CA:TRUE',
      'keyUsage = critical,digitalSignature,keyEncipherment,keyCertSign',
      'extendedKeyUsage = serverAuth',
    ].join('\n'),
  )
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      key,
      '-out',
      ca,
      '-days',
      '1',
      '-config',
      config,
    ],
    { stdio: 'pipe' },
  )
  return { ca, options: { cert: readFileSync(ca), key: readFileSync(key) } }
}

export async function enterprise(
  label: string,
  options: ReturnType<typeof certificates>['options'],
  extra?: ReturnType<typeof navigationFixture>,
) {
  const credential = 'test-only-' + label
  const requests: Array<string> = [],
    searches: Array<string> = [],
    errors: Array<string> = []
  const reviews: Array<unknown> = []
  const logReply = Promise.withResolvers<void>()
  const now = new Date().toISOString(),
    title = label + ' policy update'
  const repo = { full_name: ref.repo, permissions: { push: true }, allow_squash_merge: true }
  const author = { login: 'developer' }
  const pr = {
    node_id: 'pr-143',
    state: 'open',
    title,
    number: ref.number,
    user: author,
    head: { sha: head, repo, ref: 'author' },
    base: { sha: base, repo, ref: 'main' },
    body: '[Source](src/policy.ts)',
    created_at: now,
    updated_at: now,
    additions: 21,
    deletions: 0,
    changed_files: 1,
    commits: 1,
    comments: 1,
    review_comments: 0,
    labels: [],
    assignees: [],
    ...extra?.pr,
  }
  const pageInfo = { hasNextPage: false }
  const none = { nodes: [], pageInfo, totalCount: 0 }
  const node = {
    id: pr.node_id,
    title,
    repository: { nameWithOwner: ref.repo },
    state: 'OPEN',
    number: ref.number,
    author,
    commits: none,
    reviewRequests: none,
    reviewThreads: none,
    comments: { ...none, totalCount: 1 },
    updatedAt: now,
    createdAt: now,
    labels: none,
    additions: 21,
    deletions: 0,
    isDraft: false,
  }
  const api = '/api/v3/repos/' + ref.repo
  const pull = api + '/pulls/' + ref.number
  const { server, host } = await loopback(options, (req, res, bytes) => {
    const pathname = new URL(req.url || '/', 'https://' + host).pathname
    const send = (value: unknown, code = 200) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(value))
    }
    if (req.headers.host !== host || req.headers.authorization !== 'Bearer ' + credential) {
      errors.push('Unexpected authority or credentials for ' + pathname)
      return send({ message: 'Expected this instance’s test credentials' }, 401)
    }
    const body: unknown = bytes.length ? JSON.parse(bytes.toString()) : undefined
    requests.push((req.method || 'GET') + ' ' + pathname)
    const override = extra?.read(new URL(req.url || '/', 'https://' + host), body)
    if (Buffer.isBuffer(override)) {
      res.end(override)
      return
    }
    if (override !== undefined) {
      return send(override)
    }
    if (pathname === api + '/actions/jobs/12/logs') {
      return logReply.promise.then(() => {
        res.end(label + ' build output')
      })
    }
    if (pathname === '/api/v3/user') {
      return send({ login: 'reviewer', name: 'Reviewer ' + label })
    }
    if (pathname === '/api/graphql' && req.method === 'POST') {
      const operation = z
        .object({ query: z.string(), variables: z.object({ query: z.string().optional() }) })
        .parse(body)
      if (operation.query.includes('query InboxDiscovery')) {
        const empty = { issueCount: 0, nodes: [], pageInfo }
        const requested = {
          issueCount: 1,
          pageInfo,
          nodes: [{ id: node.id, headRefOid: head, updatedAt: now }],
        }
        return send({
          data: {
            viewer: { login: 'reviewer' },
            requested,
            mine: empty,
            reviewed: empty,
            involved: empty,
          },
        })
      }
      if (operation.query.includes('query InboxDetails')) {
        return send({
          data: {
            nodes: [
              {
                ...node,
                headRefOid: head,
                mergeable: 'MERGEABLE',
                mergeStateStatus: 'CLEAN',
                reviewDecision: null,
                baseRef: { branchProtectionRule: null },
                reviewRequests: {
                  nodes: [{ id: 'req', requestedReviewer: { login: 'reviewer' } }],
                  pageInfo,
                },
                requests: { nodes: [] },
                own: { nodes: [], pageInfo: { hasPreviousPage: false } },
                opinions: none,
                commits: { nodes: [{ commit: { oid: head, statusCheckRollup: null } }] },
              },
            ],
          },
        })
      }
      if (operation.query.includes('query Inbox')) {
        searches.push(z.string().parse(operation.variables.query))
        return send({ data: { search: { issueCount: 1, pageInfo, nodes: [node] } } })
      }
      const meta = {
        ...node,
        closingIssuesReferences: none,
        latestReviews: none,
        reviews: extra ? { nodes: extra.reviews, pageInfo } : none,
        comments: {
          pageInfo,
          nodes: [
            {
              id: 'issue',
              databaseId: 22,
              body: 'Discuss ' + label,
              createdAt: now,
              author,
              url: 'https://' + host + '/comment',
            },
          ],
        },
        files: { nodes: [{ path, viewerViewedState: 'UNVIEWED' }], pageInfo },
      }
      return send({ data: { repository: { pullRequest: meta } } })
    }
    if (pathname === pull) {
      return send(pr)
    }
    if (pathname === pull + '/files') {
      return send([
        {
          filename: path,
          sha: head,
          status: 'added',
          additions: 21,
          deletions: 0,
          patch: ['@@ -0,0 +1,21 @@', ...source.map((line) => '+' + line)].join('\n'),
        },
      ])
    }
    if (pathname === pull + '/commits') {
      return send([])
    }
    if (pathname === pull + '/reviews' && req.method === 'POST') {
      reviews.push(body)
      return send(
        {
          id: 1,
          html_url: 'https://' + host + '/' + ref.repo + '/pull/' + ref.number + '#pullrequestreview-1',
          state: 'COMMENTED',
          commit_id: head,
        },
        201,
      )
    }
    if (pathname === api + '/compare/' + base + '...' + head) {
      return send({ merge_base_commit: { sha: base } })
    }
    if (pathname === api + '/commits/' + head + '/check-runs') {
      return send({ check_runs: [{ id: 12, name: label + ' build', conclusion: 'success' }] })
    }
    if (pathname === api + '/commits/' + head + '/status') {
      return send({ statuses: [] })
    }
    if (pathname === api + '/contents/' + path) {
      res.end(source.join('\n') + '\n')
      return
    }
    errors.push('Unexpected endpoint ' + pathname)
    send({ message: 'Unexpected endpoint' }, 404)
  })
  return {
    host,
    requests,
    sendLog: () => logReply.resolve(),
    reviews,
    searches,
    errors,
    title,
    config: [
      "'" + host + "':",
      '    user: reviewer',
      '    oauth_token: ' + credential,
      '    git_protocol: https',
    ].join('\n'),
    close: () => {
      server.close()
      server.closeAllConnections()
    },
  }
}
export function configure(root: string, servers: Array<Awaited<ReturnType<typeof enterprise>>>) {
  const config = join(root, 'gh')
  mkdirSync(config, { recursive: true })
  writeFileSync(join(config, 'hosts.yml'), servers.map((s) => s.config).join('\n') + '\n', {
    mode: 0o600,
  })
  return config
}
