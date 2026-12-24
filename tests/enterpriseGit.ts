import { log } from 'node:console'
// Exercise gh's real git credential helper against an authenticated, loopback-only
// Git remote. Both the repository and the temporary TLS CA are disposable.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { loopback } from './loopback'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createWorktrees } from '../src/main/bootstrap/workspaces'
import { Store } from '../src/main/storage/store'
import { ExistingCheckout } from '../src/main/git/navigation'
import { GitHubHTTP } from '../src/main/github/http'
import { accountRoot } from '../src/main/github/hosts'
import { makeFixture, ref } from './fixture'
import { certificates } from './enterpriseFixture'
import { gitURL } from '../src/shared/host'
import { key } from '../src/shared/domain'

const root = mkdtempSync(join(tmpdir(), 'perch-enterprise-git-'))
const bare = join(root, ref.repo + '.git')
const { ca, options } = certificates(root)
const config = join(root, 'gh')
const credential = 'only-for-loopback'
const user = 'reviewer'
const login = user + ':' + credential
const original = getCACertificates('default')
setDefaultCACertificates([...original, options.cert.toString()])
Object.assign(process.env, {
  GH_CONFIG_DIR: config,
  GIT_SSL_CAINFO: ca,
  HOME: root,
  XDG_CONFIG_HOME: root,
})
writeFileSync(
  join(root, '.gitconfig'),
  '[user]\n    name = Test Reviewer\n    email = reviewer@example.test\n',
)
mkdirSync(config)
mkdirSync(bare, { recursive: true })
const git = (...args: Array<string>) =>
  execFileSync('git', args, { cwd: bare, encoding: 'utf8', input: '' }).trim()
git('init', '-q', '--bare', '-b', 'topic')
const initial = git('commit-tree', git('mktree'), '-m', 'Base')
git('update-ref', 'refs/heads/topic', initial)
git('update-ref', 'refs/pull/' + ref.number + '/head', initial)
const repo = { full_name: ref.repo }
const pr = {
  number: ref.number,
  node_id: 'pr-143',
  changed_files: 1,
  user: { login: user },
  head: { sha: initial, repo, ref: 'topic' },
  base: { repo, sha: initial, ref: 'main' },
  state: 'open',
}
let as = user,
  fetches = 0,
  pushes = 0
const { server, host } = await loopback(options, (req, res, input) => {
  const url = new URL(req.url || '/', 'https://' + host)
  if (url.pathname.startsWith('/api/v3/')) {
    if (req.headers.authorization !== 'Bearer ' + credential) {
      res.writeHead(401)
      res.end()
      return
    }
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/api/v3/user') {
      res.end(JSON.stringify({ login: as }))
    } else if (url.pathname === '/api/v3/repos/' + ref.repo + '/pulls/' + ref.number) {
      res.end(JSON.stringify(pr))
    } else {
      res.writeHead(404)
      res.end()
    }
    return
  }
  if (
    !['/info/refs', '/git-upload-pack', '/git-receive-pack'].some(
      (s) => url.pathname === '/' + ref.repo + '.git' + s,
    )
  ) {
    res.writeHead(404)
    res.end()
    return
  }
  if (req.headers.authorization !== 'Basic ' + Buffer.from(login).toString('base64')) {
    res.writeHead(401, { 'www-authenticate': 'Basic realm="Test"' })
    res.end()
    return
  }
  if (url.pathname.endsWith('/git-upload-pack')) {
    fetches++
  }
  if (url.pathname.endsWith('/git-receive-pack')) {
    pushes++
  }
  const result = execFileSync('git', ['http-backend'], {
    cwd: root,
    input,
    env: {
      ...process.env,
      GIT_PROJECT_ROOT: root,
      GIT_HTTP_EXPORT_ALL: '1',
      REQUEST_METHOD: req.method,
      PATH_INFO: url.pathname,
      QUERY_STRING: url.search.slice(1),
      REMOTE_USER: user,
      REMOTE_ADDR: '127.0.0.1',
      CONTENT_TYPE: req.headers['content-type'] || '',
      CONTENT_LENGTH: String(input.length),
      HTTP_GIT_PROTOCOL: String(req.headers['git-protocol'] || ''),
    },
  })
  const n = result.indexOf('\r\n\r\n')
  for (const line of result.subarray(0, n).toString().split('\r\n')) {
    const i = line.indexOf(':')
    if (line.startsWith('Status:')) {
      res.statusCode = Number(
        line
          .slice(i + 1)
          .trim()
          .split(' ')[0],
      )
    } else {
      res.setHeader(line.slice(0, i), line.slice(i + 1).trim())
    }
  }
  res.end(result.subarray(n + 4))
})
writeFileSync(
  join(config, 'hosts.yml'),
  [
    "'" + host + "':",
    '    user: ' + user,
    '    oauth_token: ' + credential,
    '    git_protocol: https',
    '',
  ].join('\n'),
  { mode: 0o600 },
)
const store = new Store(accountRoot(root, host, user))
try {
  const { client } = await GitHubHTTP.connect(host)
  const trees = createWorktrees(store, client)
  store.remember({ ...makeFixture(1).pr, head: initial })
  as = 'changed-account'
  await assert.rejects(trees.ensure(ref, initial), /active GitHub CLI account changed/)
  assert.equal(fetches, 0)
  as = user
  const checkout = await trees.ensure(ref, initial)
  assert.ok(fetches > 0)
  assert.equal(git('-C', checkout.path, 'remote', 'get-url', 'origin'), gitURL(host, ref.repo))
  assert.equal(git('-C', checkout.path, 'rev-parse', 'HEAD'), initial)
  assert.ok(checkout.path.startsWith(store.root + '/worktrees/'))
  trees.pin(ref, true)
  await assert.rejects(trees.remove(ref), /Pinned/)
  trees.pin(ref, false)
  const ignored = join(checkout.path, 'ignored.tmp')
  writeFileSync(
    git('-C', checkout.path, 'rev-parse', '--path-format=absolute', '--git-path', 'info/exclude'),
    'ignored.tmp\n',
  )
  writeFileSync(ignored, 'local only')
  await assert.rejects(trees.remove(ref), /Ignored files present/)
  rmSync(ignored)
  const readme = join(checkout.path, 'README.md')
  writeFileSync(join(checkout.path, 'sample.ts'), 'export const retryDelay = 42\n')
  writeFileSync(readme, 'Example\n')
  await assert.rejects(trees.remove(ref), /Uncommitted or untracked/)
  const stale = await trees.preview(ref)
  writeFileSync(readme, 'Revised example\n')
  await assert.rejects(trees.commit(ref, 'Do not commit', stale.revision), /Worktree changed/)
  assert.equal(git('-C', checkout.path, 'rev-parse', 'HEAD'), initial)
  const preview = await trees.preview(ref)
  const id = await trees.commit(ref, 'Describe the example', preview.revision)
  assert.notEqual(id, initial)
  await assert.rejects(trees.remove(ref), /Local commits or changed HEAD/)
  const clean = await trees.preview(ref)
  await assert.rejects(trees.push(ref, preview.revision), /worktree changed/)
  pr.head.sha = 'a'.repeat(40)
  await assert.rejects(trees.push(ref, clean.revision), /PR changed/)
  assert.equal(pushes, 0)
  pr.head.sha = initial
  await trees.push(ref, clean.revision)
  assert.equal(pushes, 1)
  assert.equal(git('rev-parse', 'refs/heads/topic'), id)
  const browsing = new ExistingCheckout(store.root, () => store.local(ref).workspace ?? undefined)
  const file = { ref, sha: id, path: 'README.md' }
  assert.equal(await browsing.editorPath(file), realpathSync(readme))
  const snapshot = await browsing.sources({ ...file, path: 'sample.ts' })
  assert.equal(snapshot.files.get('sample.ts'), 'export const retryDelay = 42\n')
  assert.equal(snapshot.files.has('README.md'), false)
  await assert.rejects(browsing.editorPath({ ...file, sha: initial }), /matching managed/)
  git('-C', checkout.path, 'update-index', '--skip-worktree', 'README.md')
  await assert.rejects(browsing.editorPath(file), /skip-worktree/)
  await assert.rejects(trees.remove(ref), /skip-worktree/)
  git('-C', checkout.path, 'update-index', '--no-skip-worktree', 'README.md')
  writeFileSync(readme, 'local edits\n')
  await assert.rejects(browsing.editorPath(file), /need your attention/)
  await assert.rejects(trees.remove(ref), /Uncommitted or untracked/)
  writeFileSync(readme, 'Revised example\n')
  assert.equal((await trees.status(ref)).safe, true)
  // The sweeper must revalidate both the remote identity and local HEAD.
  const idle = { ...trees.current(ref), updated: Date.now() - 30 * 86_400_000 }
  store.workspace(ref, idle)
  pr.number++
  assert.deepEqual(await trees.sweep(), [])
  pr.number = ref.number
  git('-C', checkout.path, 'checkout', '-q', '--detach', initial)
  assert.deepEqual(await trees.sweep(), [])
  assert.equal(trees.current(ref).head, id)
  git('-C', checkout.path, 'checkout', '-q', '--detach', id)
  assert.deepEqual(await trees.sweep(), [key(ref)])
  assert.equal(store.local(ref).workspace, null)
  log(
    'GitHub Enterprise Git over TLS, changed-account guard, authenticated fetch, worktree guards, stale preview and PR rejection, commit, push and cleanup passed.',
  )
} finally {
  store.close()
  server.close()
  server.closeAllConnections()
  setDefaultCACertificates(original)
  rmSync(root, { recursive: true, force: true })
}
