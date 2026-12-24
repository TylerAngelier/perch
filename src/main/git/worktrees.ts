import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { join, dirname, basename } from 'node:path'
import { gitURL } from '../../shared/host'
import { shaSchema } from '../../shared/domain'
import type { Ref, Workspace, WorkspacePreview } from '../../shared/domain'
import type { CheckoutStatus } from '../domain/workspace'
import type { CheckoutDriver } from '../application/workspaces'
import { git } from './command'
import { digest, exists, Ownership } from './ownership'
import { run } from '../system'

type Credentials = { host: string; verifyIdentity(): Promise<void> }
export class GitCheckouts implements CheckoutDriver {
  private readonly fetches = new Map<string, Promise<void>>()
  private readonly owner: Ownership
  private readonly credentials: Credentials
  constructor(root: string, credentials: Credentials) {
    this.owner = new Ownership(root)
    this.credentials = credentials
  }
  location(ref: Ref) {
    return this.owner.paths(ref).path
  }
  verify(w: Workspace) {
    return this.owner.verify(w)
  }
  private async fetch(ref: Ref, sha: string) {
    shaSchema.parse(sha)
    const { cache } = this.owner.paths(ref)
    while (this.fetches.has(cache)) {
      await this.fetches.get(cache)?.catch(() => {})
    }
    const task = (async () => {
      await mkdir(dirname(cache), { recursive: true, mode: 0o700 })
      await this.owner.verifyRoot(dirname(cache))
      const url = gitURL(this.credentials.host, ref.repo)
      if (!(await exists(cache))) {
        await git(dirname(cache), ['init', '--bare', '--initial-branch=perch', basename(cache)])
        await git(cache, ['remote', 'add', 'origin', url])
        await git(cache, ['config', 'core.hooksPath', '/dev/null'])
      }
      await this.owner.verifyRoot(cache)
      const origin = (await git(cache, ['remote', 'get-url', 'origin'])).trim()
      if (origin.toLowerCase() !== url.toLowerCase()) {
        throw new Error('Unexpected remote for this worktree. Check repository configuration.')
      }
      await this.credentials.verifyIdentity()
      const local = 'refs/perch/pr-' + ref.number
      await git(
        cache,
        [
          'fetch',
          '--no-tags',
          '--depth=100',
          '--no-recurse-submodules',
          'origin',
          '+refs/pull/' + ref.number + '/head:' + local,
        ],
        undefined,
        240_000,
      )
      const tip = (await git(cache, ['rev-parse', local])).trim()
      if (tip !== sha) {
        throw new Error('The PR changed during checkout. Refresh and try again.')
      }
    })()
    this.fetches.set(cache, task)
    try {
      await task
    } finally {
      if (this.fetches.get(cache) === task) {
        this.fetches.delete(cache)
      }
    }
  }
  async create(ref: Ref, head: string) {
    const { cache, path } = this.owner.paths(ref)
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await this.owner.verifyRoot(dirname(path))
    if (await exists(path)) {
      throw new Error('An unrecognized folder already exists here. Perch will not overwrite it.')
    }
    await this.fetch(ref, head)
    await git(cache, ['worktree', 'add', '--detach', path, head], undefined, 180_000)
    return path
  }
  async files(w: Workspace) {
    await this.verify(w)
    const names = await git(w.path, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    return names.split('\0').filter(Boolean).slice(0, 60_000)
  }
  async inspect(w: Workspace, size: boolean): Promise<CheckoutStatus> {
    await this.verify(w)
    const [tip, branch, status, ignore, du] = await Promise.all([
      git(w.path, ['rev-parse', 'HEAD']),
      git(w.path, ['branch', '--show-current']),
      git(w.path, ['status', '--porcelain=v1', '--untracked-files=all', '--ignore-submodules=none']),
      git(w.path, [
        'ls-files',
        '--others',
        '--ignored',
        '--exclude-standard',
        '--directory',
        '--no-empty-directory',
      ]),
      size ? run('du', ['-sk', w.path], { timeout: 20_000 }).catch(() => null) : null,
      this.owner.checkIndex(w),
    ])
    const modified = status.trimEnd() ? status.trimEnd().split('\n') : []
    const commits =
      tip.trim() === w.head
        ? 0
        : Math.max(1, Number((await git(w.path, ['rev-list', '--count', w.head + '..HEAD'])).trim()))
    return {
      branch: branch.trim(),
      commits,
      modified,
      ignored: !!ignore.trim(),
      bytes: du ? Number(du.split(/\s/)[0]) * 1024 : undefined,
    }
  }
  async update(w: Workspace, head: string, recheck: () => void) {
    await this.verify(w)
    await this.fetch(w, head)
    await this.owner.requireUnchanged(w)
    recheck()
    await git(w.path, ['checkout', '--detach', '--no-overwrite-ignore', head], undefined, 120_000)
  }
  async remove(w: Workspace, recheck: () => void) {
    await this.owner.requireUnchanged(w)
    recheck()
    const { cache } = this.owner.paths(w)
    await git(cache, ['worktree', 'remove', w.path], undefined, 120_000)
    // Retire only our fetch ref. Leave the shared cache and other checkouts to Git.
    await git(cache, ['update-ref', '-d', 'refs/perch/pr-' + w.number]).catch(() => {})
  }
  async preview(w: Workspace): Promise<WorkspacePreview> {
    await this.verify(w)
    await this.owner.checkIndex(w)
    // Snapshot the exact tree, including new files, without touching the user's index.
    const dir = await mkdtemp(join(this.owner.root, 'preview-'))
    try {
      const index = join(dir, 'index')
      const staged = (args: Array<string>) => git(w.path, args, undefined, 60_000, index)
      await staged(['read-tree', 'HEAD'])
      await staged(['add', '--all', '--', '.'])
      const [patch, stats, tip, branch, tree] = await Promise.all([
        staged([
          'diff',
          '--cached',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '--src-prefix=a/',
          '--dst-prefix=b/',
          w.head,
          '--',
        ]),
        git(w.path, ['status', '--porcelain=v1', '--untracked-files=all']),
        git(w.path, ['rev-parse', 'HEAD']),
        git(w.path, ['branch', '--show-current']),
        staged(['write-tree']),
      ])
      const revision = digest([w.head, tip, stats, tree].join('\0'))
      return {
        revision,
        head: tip.trim(),
        tree: tree.trim(),
        branch: branch.trim(),
        patch: patch.slice(0, 400_000),
        truncated: patch.length > 400_000,
        status: stats,
        base: w.head,
      }
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
  async commit(w: Workspace, title: string, tree: string) {
    await git(w.path, ['add', '--all', '--', '.'])
    if ((await git(w.path, ['write-tree'])).trim() !== tree) {
      throw new Error('Files changed during staging. Check the new diff first.')
    }
    await git(w.path, ['commit', '-m', title])
    return (await git(w.path, ['rev-parse', 'HEAD'])).trim()
  }
  async push(w: Workspace, branch: string, head: string) {
    await this.credentials.verifyIdentity()
    await git(w.path, ['check-ref-format', 'refs/heads/' + branch])
    await git(w.path, ['merge-base', '--is-ancestor', w.head, head])
    await git(
      w.path,
      ['push', '--porcelain', gitURL(this.credentials.host, w.repo), head + ':refs/heads/' + branch],
      undefined,
      120_000,
    )
  }
}
