import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  argumentsForRelease,
  buildEnvironment,
  releasePlan,
  resolveCommit,
  verifiedAssets,
} from '../scripts/release/plan'
import { publishRelease } from '../scripts/release/github'

const sha = '9'.repeat(40)
const manifest = {
  name: 'perch',
  version: '1.2.3',
  scripts: { ready: 'verify', 'release:check': 'package' },
}
const plan = releasePlan(sha, manifest)
const assets = [plan.zip, plan.checksum].map((name, i) => ({
  name,
  path: join('/tmp/example with spaces', name),
  sha256: String(i).repeat(64),
}))

await test('release arguments require a SHA and publishing is explicit', () => {
  assert.deepEqual(argumentsForRelease(['AbCd123']), { prefix: 'abcd123', publish: false })
  assert.deepEqual(argumentsForRelease([sha, '--publish']), { prefix: sha, publish: true })
  for (const args of [
    [],
    ['HEAD'],
    ['v1.2.3'],
    ['--help'],
    ['abcdef'],
    ['abc1234', '--other'],
    [sha, '--publish', '--force'],
  ]) {
    assert.throws(() => argumentsForRelease(args), /Usage/)
  }
  assert.throws(() => releasePlan(sha, { ...manifest, version: '../release' }))
  assert.throws(() => releasePlan(sha, { ...manifest, scripts: {} }))
  assert.equal(plan.tag, 'v1.2.3')
  assert.equal(plan.zip, 'Perch-1.2.3-darwin-arm64.zip')
})

await test('resolves only commit objects, independent of local branch names', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'perch-commit-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args: Array<string>) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Release test',
        '-c',
        'user.email=test@example.test',
        '-c',
        'commit.gpgsign=false',
        ...args,
      ],
      { cwd: dir, encoding: 'utf8', input: '' },
    ).trim()
  git('init', '-q', '--bare', '--object-format=sha1')
  const tree = git('mktree')
  const commit = git('commit-tree', tree, '-m', 'Release test')
  git('update-ref', 'refs/heads/abcdef12345', commit)
  assert.equal(resolveCommit(commit.slice(0, 12), dir), commit)
  assert.throws(() => resolveCommit(tree, dir), /commit/)
  assert.throws(() => resolveCommit('abcdef12345', dir), /commit/)
})

await test('builds cannot inherit test executables, publishing credentials or checkout binaries', () => {
  const env = buildEnvironment({
    HOME: '/tmp/example',
    PATH: '/app/node_modules/.bin:.:/bin:/opt/homebrew/bin',
    GH_TOKEN: 'dummy',
    PERCH_BINARY: '/wrong',
    NODE_OPTIONS: '--inspect',
    CODEX_HOME: '/tmp/data',
  })
  assert.deepEqual(env, { HOME: '/tmp/example', PATH: '/bin:/opt/homebrew/bin', GH_PROMPT_DISABLED: '1' })
})

await test('release checksums bind the filename and bytes', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'perch-assets-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const zip = join(dir, plan.zip)
  const checksum = zip + '.sha256'
  const hash = createHash('sha256').update('zip').digest('hex')
  writeFileSync(zip, 'zip')
  writeFileSync(checksum, hash + '  wrong.zip\n')
  assert.throws(() => verifiedAssets(plan, dir), /checksum/)
  writeFileSync(checksum, hash + '  ' + plan.zip + '\n')
  assert.equal(verifiedAssets(plan, dir)[0]?.sha256, hash)
  writeFileSync(zip, 'changed')
  assert.throws(() => verifiedAssets(plan, dir), /checksum/)
})

type Fault =
  | 'private'
  | 'wrong repository'
  | 'missing commit'
  | 'tag'
  | 'draft'
  | 'offline'
  | 'wrong hash'
  | 'tag race'
  | 'post-publish drift'
function fakeGitHub(fault?: Fault) {
  const writes: Array<string> = []
  const path = 'repos/TylerAngelier/perch'
  const gh = (args: Array<string>) => {
    if (args[0] === 'release') {
      assert.equal(args[1], 'create')
      assert.equal(args[2], plan.tag)
      assert.deepEqual(
        args.slice(3, 5),
        assets.map((a) => a.path),
      )
      assert.equal(args[args.indexOf('--repo') + 1], 'github.com/TylerAngelier/perch')
      assert.equal(args[args.indexOf('--target') + 1], sha)
      assert.ok(args.includes('--draft'))
      writes.push('draft')
      return ''
    }
    assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com'])
    const route = args[3]
    assert.ok(route?.startsWith(path))
    if (route === path) {
      assert.equal(args[args.indexOf('--jq') + 1], '[.full_name,.private] | @tsv')
      if (fault === 'wrong repository') {
        return 'another/repo\tfalse'
      }
      return 'TylerAngelier/perch\t' + String(fault === 'private')
    }
    if (route === path + '/commits/' + sha) {
      return fault === 'missing commit' ? 'other' : sha
    }
    if (route === path + '/git/matching-refs/tags/' + plan.tag) {
      if (fault === 'offline') {
        throw new Error('offline')
      }
      return 'refs/tags/' + plan.tag + (fault === 'tag' ? '' : '0')
    }
    if (route === path + '/releases') {
      assert.ok(args.includes('--paginate'))
      return writes.length ? '123' : fault === 'draft' ? plan.tag : 'v1.0.0'
    }
    if (route === path + '/releases/123') {
      if (args.includes('PATCH')) {
        assert.ok(args.includes('draft=false'))
        writes.push('publish')
        return '123'
      }
      const draft = !writes.includes('publish')
      return [
        plan.tag,
        sha,
        String(draft),
        ...assets.flatMap((file) => [
          file.name,
          'sha256:' + (fault === 'wrong hash' ? 'other' : file.sha256),
        ]),
      ].join('\t')
    }
    if (route === path + '/git/refs') {
      assert.ok(
        args.includes('POST') &&
          args.includes('ref=refs/tags/' + plan.tag) &&
          args.includes('sha=' + sha),
      )
      if (fault === 'tag race') {
        throw new Error('tag conflict')
      }
      writes.push('tag')
      return sha
    }
    assert.equal(route, path + '/git/ref/tags/' + plan.tag)
    return fault === 'post-publish drift' ? 'other' : sha
  }
  return { gh, writes }
}

await test('publishing verifies both draft assets before tagging the exact SHA and publishing', () => {
  const { gh, writes } = fakeGitHub()
  assert.equal(
    publishRelease(gh, plan, assets),
    'https://github.com/TylerAngelier/perch/releases/tag/v1.2.3',
  )
  assert.deepEqual(writes, ['draft', 'tag', 'publish'])
})
await test('preflight rejects private or unexpected repositories and unavailable or occupied versions', () => {
  for (const fault of [
    'private',
    'wrong repository',
    'missing commit',
    'tag',
    'draft',
    'offline',
  ] as const) {
    const { gh, writes } = fakeGitHub(fault)
    assert.throws(() => publishRelease(gh, plan, assets), /public|confirm|already|offline/)
    assert.deepEqual(writes, [])
  }
})
await test('an asset mismatch or competing tag leaves a draft, without replacing a release', () => {
  for (const fault of ['wrong hash', 'tag race'] as const) {
    const { gh, writes } = fakeGitHub(fault)
    assert.throws(() => publishRelease(gh, plan, assets), /digest|conflict/)
    assert.deepEqual(writes, ['draft'])
  }
})
await test('publication reports an unexpected tag after release instead of retrying', () => {
  const { gh, writes } = fakeGitHub('post-publish drift')
  assert.throws(() => publishRelease(gh, plan, assets), /Published tag/)
  assert.deepEqual(writes, ['draft', 'tag', 'publish'])
})
