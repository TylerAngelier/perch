import { cleanEnv, message, redact, run } from '../system'
import { endpoints, publicHost } from '../../shared/host'
import { types } from 'node:util'
import { z } from 'zod'
import type { actor } from './responses'
import { account, decode, revision } from './responses'
import type { Ref } from '../../shared/domain'
export class GitHubError extends Error {
  readonly status: number
  readonly uncertain: boolean
  constructor(status: number, text: string, uncertain = false) {
    super(
      uncertain
        ? text + ' GitHub may have applied this action. Refresh and verify before trying again.'
        : text,
    )
    this.status = status
    this.uncertain = uncertain
  }
}
export const isGitHubError = (value: unknown): value is GitHubError =>
  types.isNativeError(value) &&
  'status' in value &&
  typeof value.status === 'number' &&
  'uncertain' in value &&
  typeof value.uncertain === 'boolean'
export const repoPath = ({ repo }: Ref) => '/repos/' + repo
export const pullPath = (ref: Ref) => repoPath(ref) + '/pulls/' + ref.number
export const issuePath = (ref: Ref) => repoPath(ref) + '/issues/' + ref.number
const vars = ({ repo, number }: Ref) => ({
  owner: repo.split('/')[0],
  name: repo.split('/')[1],
  number,
})
const prQuery = (fields: string, params = '') =>
  `query($owner:String!,$name:String!,$number:Int!${params}) { repository(owner:$owner,name:$name){pullRequest(number:$number){${fields}}}}`
export const login = (a: z.infer<typeof actor>) => a?.login || a?.name || 'ghost'
const json = z.json()
type Payload = z.infer<typeof json>
type Variables = Record<string, string | Array<string> | number | boolean | null | undefined>
const limit = 24 * 1024 * 1024
export class ResponseTooLarge extends Error {
  readonly code = 'RESPONSE_TOO_LARGE'
  constructor(max: number) {
    super('Response exceeds ' + Math.ceil(max / 1024 / 1024) + ' MB. Open on GitHub to inspect.')
  }
}
export const isOversized = (error: unknown) =>
  types.isNativeError(error) && 'code' in error && error.code === 'RESPONSE_TOO_LARGE'
type RequestOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  accept?: string
  binary?: boolean
  max?: number
  read?: boolean
}
export async function boundedBody(res: Response, max: number) {
  if (Number(res.headers.get('content-length')) > max) {
    await res.body?.cancel()
    throw new ResponseTooLarge(max)
  }
  const reader = res.body?.getReader()
  if (!reader) {
    return Buffer.alloc(0)
  }
  const parts: Array<Buffer> = []
  let len = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) {
      break
    }
    if ((len += value.byteLength) > max) {
      await reader.cancel()
      throw new ResponseTooLarge(max)
    }
    parts.push(Buffer.from(value))
  }
  return Buffer.concat(parts)
}
export class GitHubHTTP {
  // Optional background reads yield the remaining quota to foreground reviews.
  private graphPause = 0
  private restPause = 0
  pauseUntil(kind: 'graphql' | 'rest') {
    return kind === 'graphql' ? this.graphPause : this.restPause
  }
  private quota(path: string, res: Response) {
    const remaining = res.headers.get('x-ratelimit-remaining')
    const retry = res.headers.get('retry-after')
    const now = Date.now()
    let until = 0
    if (remaining !== null && Number(remaining) <= 50) {
      until = Number(res.headers.get('x-ratelimit-reset')) * 1000 || now + 60_000
    }
    if (retry || res.status === 429) {
      const after =
        retry && Number.isFinite(Number(retry)) ? now + Number(retry) * 1000 : Date.parse(retry || '')
      until = Math.max(until, after || now + 60_000)
    }
    if (until > now) {
      const bounded = Math.min(until, now + 3_600_000)
      if (path === '/graphql') {
        this.graphPause = Math.max(this.graphPause, bounded)
      } else {
        this.restPause = Math.max(this.restPause, bounded)
      }
    }
  }
  private authorized: Promise<string> | undefined
  private inflight = new Map<string, Promise<Payload | Buffer>>()
  readonly viewer: string
  readonly auth: string
  readonly urls: ReturnType<typeof endpoints>
  readonly host: string
  private getToken: () => Promise<string>
  constructor(viewer: string, getToken?: () => Promise<string>, host = publicHost) {
    this.viewer = viewer
    this.auth = viewer.toLowerCase()
    this.urls = endpoints(host)
    this.host = this.urls.host
    // A generic enterprise token from the environment is not scoped to a
    // particular host. Resolve only the login gh has stored for this instance.
    this.getToken =
      getToken ||
      (async () =>
        (
          await run('gh', ['auth', 'token', '--hostname', this.host], {
            env: { ...cleanEnv(), GH_PROMPT_DISABLED: '1' },
          })
        ).trim())
  }
  static async connect(host = publicHost) {
    const client = new GitHubHTTP('', undefined, host)
    const user = decode(account, await client.get('/user'), 'account')
    const token = await client.token()
    const gh = new GitHubHTTP(user.login, undefined, host)
    gh.authorized = Promise.resolve(token)
    return { client: gh, user }
  }
  // A long-lived plugin can outlast a gh auth switch or logout. Compare the
  // current CLI credential in memory without revealing it or consuming API quota.
  async hasCurrentCredential() {
    const cached = this.authorized
    if (!cached) {
      return false
    }
    const current = await this.getToken().catch(() => undefined)
    return !!current && current === (await cached)
  }
  private async token() {
    if (!this.authorized) {
      this.authorized = this.getToken()
        .then((token) => {
          if (!token) {
            throw new Error('Empty GitHub token.')
          }
          return token
        })
        .catch((error: unknown) => {
          this.authorized = undefined
          throw new GitHubError(
            401,
            message(error).includes('Could not find gh')
              ? 'Install GitHub CLI (gh) and reconnect.'
              : 'No active GitHub CLI login for ' + this.host + '.',
          )
        })
    }
    return this.authorized
  }
  private async execute(path: string, options: RequestOptions): Promise<Payload | Buffer> {
    if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) {
      throw new Error('Invalid GitHub path')
    }
    const url = new URL(path === '/graphql' ? this.urls.graphql : this.urls.rest + path)
    if (url.href !== this.urls.graphql && !url.href.startsWith(this.urls.rest + '/')) {
      throw new Error('Invalid GitHub path')
    }
    const token = await this.token()
    const method = options.method || 'GET'
    const writing = method !== 'GET' && !options.read
    const headers = {
      'User-Agent': 'Perch-desktop',
      Accept: options.accept || 'application/vnd.github+json',
      Authorization: 'Bearer ' + token,
      'Content-Type': 'application/json',
    }
    const signal = AbortSignal.timeout(45_000)
    let res: Response
    try {
      res = await fetch(url.href, {
        method,
        headers,
        body: options.body === undefined ? null : JSON.stringify(options.body),
        signal,
        redirect: 'manual',
      })
      if ([301, 302, 307, 308].includes(res.status) && method === 'GET') {
        const location = res.headers.get('location')
        if (!location) {
          throw new Error('Missing redirect location.')
        }
        const next = new URL(location, url)
        if (next.protocol !== 'https:' || next.username || next.password) {
          throw new Error('Unsafe redirect')
        }
        // GitHub redirects job logs to short-lived signed URLs. Never forward
        // credentials outside the API, including to the web app on GHES.
        res = await fetch(next.href, {
          headers: next.href.startsWith(this.urls.rest + '/') ? headers : {},
          signal,
          redirect: 'error',
        })
      }
    } catch (error) {
      throw new GitHubError(
        0,
        writing
          ? 'The connection to ' + this.host + ' was interrupted.'
          : 'Could not reach ' +
              this.host +
              '. ' +
              (types.isNativeError(error) && types.isNativeError(error.cause)
                ? redact(error.cause.message)
                : message(error)),
        writing,
      )
    }
    this.quota(path, res)
    let body: Buffer
    try {
      body = await boundedBody(res, options.max || limit)
    } catch (error) {
      if (!writing && res.ok && isOversized(error)) {
        throw error
      }
      throw new GitHubError(res.status, message(error), writing)
    }
    if (!res.ok) {
      let text = res.statusText
      try {
        const json = z
          .object({
            message: z.string().optional(),
            errors: z
              .array(
                z.union([
                  z.string(),
                  z.object({ message: z.string().optional(), code: z.string().optional() }),
                ]),
              )
              .optional(),
          })
          .parse(JSON.parse(body.toString()))
        text =
          [
            json.message,
            ...(json.errors || []).map((entry) =>
              typeof entry === 'string' ? entry : entry.message || entry.code,
            ),
          ]
            .filter(Boolean)
            .join(' · ') || text
      } catch {
        /* Non-JSON errors use the HTTP status text. */
      }
      if (res.status === 401) {
        text = 'Check your GitHub CLI login with “gh auth status --hostname ' + this.host + '”.'
      }
      if (res.status === 404) {
        text = 'Not found or inaccessible to @' + this.viewer + '.'
      }
      if (res.headers.get('x-ratelimit-remaining') === '0') {
        text =
          'GitHub rate limit reached. Retry after ' +
          new Date(Number(res.headers.get('x-ratelimit-reset')) * 1000).toLocaleTimeString()
      }
      throw new GitHubError(
        res.status,
        'GitHub ' + res.status + ' · ' + redact(text).slice(0, 1200),
        writing && res.status >= 500,
      )
    }
    if (options.binary) {
      return body
    }
    if (!body.length) {
      return null
    }
    try {
      return json.parse(JSON.parse(body.toString()))
    } catch {
      throw new GitHubError(res.status, 'GitHub returned an unexpected response.', writing)
    }
  }
  request(path: string, opts: RequestOptions = {}): Promise<Payload | Buffer> {
    if (opts.method && opts.method !== 'GET' && !opts.read) {
      return this.execute(path, opts)
    }
    const id = path + JSON.stringify(opts)
    const running = this.inflight.get(id)
    if (running) {
      return running
    }
    const task = this.execute(path, opts).finally(() => {
      this.inflight.delete(id)
    })
    this.inflight.set(id, task)
    return task
  }
  async bytes(path: string, options: Pick<RequestOptions, 'accept' | 'max'>) {
    const raw = await this.request(path, { ...options, binary: true })
    if (!Buffer.isBuffer(raw)) {
      throw new Error('GitHub returned invalid binary data.')
    }
    return raw
  }
  get(path: string) {
    return this.request(path)
  }
  write(path: string, method: Required<RequestOptions>['method'], body?: unknown) {
    return this.request(path, { method, body })
  }
  async graphql(query: string, variables: Variables = {}): Promise<Payload> {
    const reply = decode(
      z.object({ data: json.optional(), errors: z.array(z.object({ message: z.string() })).optional() }),
      await this.request('/graphql', {
        method: 'POST',
        body: { query, variables },
        read: !query.trimStart().startsWith('mutation'),
      }),
      'GraphQL response',
    )
    if (reply.errors?.length) {
      throw new GitHubError(
        422,
        reply.errors
          .map((e) => e.message)
          .join(' · ')
          .slice(0, 1200),
      )
    }
    if (reply.data === undefined || reply.data === null) {
      throw new GitHubError(
        0,
        'GitHub did not confirm the GraphQL operation.',
        query.trimStart().startsWith('mutation'),
      )
    }
    return reply.data
  }
  async pr(ref: Ref, fields: string, defs = '', extra: Variables = {}) {
    const d = decode(
      z.object({ repository: z.object({ pullRequest: json }).nullable() }),
      await this.graphql(prQuery(fields, defs), { ...vars(ref), ...extra }),
      'pull request query',
    )
    if (!d.repository?.pullRequest) {
      throw new Error('Unable to read pull request.')
    }
    return d.repository.pullRequest
  }
  async pages(path: string, field?: string, max = 3000): Promise<Array<unknown>> {
    const items: Array<unknown> = []
    for (let page = 1; items.length < max; page++) {
      const result = await this.get(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page)
      const envelope = field ? decode(z.record(z.string(), z.unknown()), result, 'collection') : undefined
      const rows = decode(z.array(z.unknown()), field ? envelope?.[field] : result, 'collection')
      items.push(...rows)
      if (rows.length < 100 || envelope?.total_count === items.length) {
        break
      }
    }
    return items.slice(0, max)
  }
  async requireHead(ref: Ref, expected: string, allowClosed = false) {
    const pr = decode(revision, await this.get(pullPath(ref)), 'pull request revision')
    if (pr.base.repo.full_name.toLowerCase() !== ref.repo.toLowerCase()) {
      throw new Error('Unexpected GitHub repository.')
    }
    if (pr.number !== ref.number) {
      throw new Error('Unexpected GitHub pull request.')
    }
    if (pr.head.sha !== expected) {
      throw new Error('The PR changed. Refresh and verify the new head before continuing.')
    }
    if (!allowClosed && pr.state !== 'open') {
      throw new Error('This pull request is no longer open.')
    }
    return pr
  }
}
