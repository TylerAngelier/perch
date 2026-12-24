import { createHash } from 'node:crypto'
import { join, dirname, resolve, relative, isAbsolute } from 'node:path'
import { lstat, realpath, readFile, access } from 'node:fs/promises'
import type { Ref, Workspace } from '../../shared/domain'
import { git } from './command'
export const digest = (text: string) => createHash('sha256').update(text).digest('hex').slice(0, 14)
export const exists = async (p: string) => {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

// A checkout is managed only when the recorded path, Git admin file and
// the shared repository under this profile all point back to one another.
export class Ownership {
  readonly root: string
  constructor(root: string) {
    this.root = root
  }
  paths(ref: Ref) {
    const repo = ref.repo.toLowerCase()
    const folder = repo.replace('/', '-').slice(0, 64) + '-' + digest(repo)
    return {
      cache: join(this.root, 'repositories', folder + '.git'),
      path: join(this.root, 'worktrees', folder, 'pr-' + ref.number),
    }
  }
  async verifyRoot(path: string) {
    const root = await realpath(this.root)
    const candidate = await realpath(path)
    const within = relative(root, candidate)
    if (
      !within ||
      isAbsolute(within) ||
      within.split('/').includes('..') ||
      join(root, relative(this.root, path)) !== candidate
    ) {
      throw new Error('Workspace path is outside Perch storage.')
    }
  }
  async verify(w: Workspace) {
    const { cache, path } = this.paths(w)
    if (w.path !== path || !(await lstat(path)).isDirectory()) {
      throw new Error('Cannot verify worktree ownership.')
    }
    await this.verifyRoot(path)
    await this.verifyRoot(cache)
    const dot = await lstat(join(path, '.git'))
    if (!dot.isFile()) {
      throw new Error('Not a managed Git worktree.')
    }
    const file = await readFile(join(path, '.git'), 'utf8')
    const admin = resolve(path, file.replace(/^gitdir: /, '').trim())
    if (dirname(await realpath(admin)) !== join(await realpath(cache), 'worktrees')) {
      throw new Error('Worktree Git directory changed.')
    }
    const actual = (await git(path, ['rev-parse', '--show-toplevel'])).trim()
    const common = (await git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir'])).trim()
    if (
      (await realpath(actual)) !== (await realpath(path)) ||
      (await realpath(common)) !== (await realpath(cache))
    ) {
      throw new Error('The worktree no longer belongs to Perch.')
    }
    const adminFile = (await readFile(join(admin, 'gitdir'), 'utf8')).trim()
    if ((await realpath(resolve(admin, adminFile))) !== (await realpath(join(path, '.git')))) {
      throw new Error('Linked worktree does not point back to its owner.')
    }
    for (const marker of [
      'locked',
      'rebase-merge',
      'rebase-apply',
      'sequencer',
      'MERGE_HEAD',
      'CHERRY_PICK_HEAD',
      'REVERT_HEAD',
      'BISECT_START',
      'index.lock',
    ]) {
      if (await exists(join(admin, marker))) {
        throw new Error('Worktree is locked or has an active Git operation.')
      }
    }
  }
  async checkIndex(w: Workspace) {
    // Both flags can conceal local edits from status. Never switch or retire such a checkout.
    const flags = await git(w.path, ['ls-files', '-v', '-z'])
    if (/(?:^|\0)[Sa-z] /.test(flags)) {
      throw new Error(
        'Git is hiding changes with skip-worktree or assume-unchanged. Inspect this checkout first.',
      )
    }
  }
  async requireUnchanged(w: Workspace) {
    await this.verify(w)
    await this.checkIndex(w)
    const head = (await git(w.path, ['rev-parse', 'HEAD'])).trim()
    if (
      head !== w.head ||
      (await git(w.path, ['branch', '--show-current'])).trim() ||
      (
        await git(w.path, [
          'status',
          '--porcelain=v1',
          '--untracked-files=all',
          '--ignored',
          '--ignore-submodules=none',
        ])
      ).trim()
    ) {
      throw new Error('Local files or commits need your attention.')
    }
  }
}
