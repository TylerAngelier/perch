// Run with the pinned Node directly so the invoking checkout needs no install.
import { execFileSync } from 'node:child_process'
import { log, error as logError } from 'node:console'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { preflight, publishRelease } from './release/github.ts'
import {
  argumentsForRelease,
  buildEnvironment,
  releasePlan,
  resolveCommit,
  verifiedAssets,
} from './release/plan.ts'
import type { Release } from './release/plan.ts'

function gh(args: Array<string>) {
  return execFileSync('gh', args, {
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  })
}

function build(cwd: string) {
  const env = buildEnvironment(process.env)
  const run = (tool: string, ...args: Array<string>) =>
    execFileSync(tool, args, { cwd, env, stdio: 'inherit' })
  run('npm', 'run', 'check:tools')
  run('npm', 'ci', '--no-audit', '--no-fund')
  run('npm', 'run', 'ready')
  run('npm', 'run', 'release:check')
  return join(cwd, 'dist/check')
}

function save(plan: Release, source: string) {
  const output = resolve('dist/releases')
  mkdirSync(output, { recursive: true })
  const files = verifiedAssets(plan, source)
  const dir = mkdtempSync(join(output, plan.tag + '-' + plan.sha.slice(0, 12) + '-'))
  try {
    for (const file of files) {
      copyFileSync(file.path, join(dir, file.name))
    }
    const manifest = {
      commit: plan.sha,
      version: plan.version,
      tag: plan.tag,
      platform: 'darwin-arm64',
      signing: 'ad hoc',
      node: process.versions.node,
      assets: files.map(({ name, sha256 }) => ({ name, sha256 })),
    }
    writeFileSync(join(dir, 'release.json'), JSON.stringify(manifest, null, 2) + '\n')
    const saved = verifiedAssets(plan, dir)
    log('Verified release files in', dir)
    return saved
  } catch (error) {
    rmSync(dir, { recursive: true, force: true })
    throw error
  }
}

function release() {
  const options = argumentsForRelease(process.argv.slice(2))
  if (
    process.env.CI ||
    process.env.GITHUB_ACTIONS ||
    process.platform !== 'darwin' ||
    process.arch !== 'arm64'
  ) {
    throw new Error('Run releases manually on an Apple silicon Mac outside CI.')
  }
  const sha = resolveCommit(options.prefix, process.cwd())
  const root = mkdtempSync(join(tmpdir(), 'perch-release-'))
  try {
    const src = join(root, 'source')
    mkdirSync(src)
    const archive = join(root, 'commit.tar')
    execFileSync('git', ['--no-replace-objects', 'archive', '--format=tar', '--output=' + archive, sha])
    execFileSync('tar', ['-xf', archive, '-C', src])
    const manifest: unknown = JSON.parse(readFileSync(join(src, 'package.json'), 'utf8'))
    const plan = releasePlan(sha, manifest)
    log('Perch', plan.tag, sha, options.publish ? '→ GitHub' : '→ local files only')
    if (options.publish) {
      preflight(gh, plan)
    }
    const assets = save(plan, build(src))
    if (options.publish) {
      try {
        log('Published and verified', publishRelease(gh, plan, assets))
      } catch (error) {
        logError(
          'Inspect the GitHub draft, tag and release for',
          plan.tag,
          'before retrying. Local files retained.',
        )
        throw error
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

try {
  release()
} catch (error) {
  logError(error instanceof Error ? error.message : 'Release failed.')
  process.exitCode = 1
}
