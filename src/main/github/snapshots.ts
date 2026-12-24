import { z } from 'zod'
import { filePath, shaSchema } from '../../shared/domain'
import type { ChangedFile, Ref } from '../../shared/domain'
import type { GitHubHTTP } from './http'
import { repoPath } from './http'
import { decode } from './responses'

export const gitCommit = z.object({ sha: shaSchema, tree: z.object({ sha: shaSchema }) })
export const gitTree = z.object({
  sha: shaSchema,
  truncated: z.boolean(),
  tree: z.array(
    z.object({
      path: filePath,
      sha: shaSchema,
      type: z.enum(['blob', 'tree', 'commit']),
      mode: z.string(),
      size: z.number().int().nonnegative().optional(),
    }),
  ),
})
type Entry = { sha: string; mode: string }
type Snapshot = Map<string, Entry>

// Prefer two recursive reads. If GitHub truncates a tree, discard its partial
// data and walk only changed subdirectories. Never present a partial result.
export async function snapshotChanges(api: GitHubHTTP, ref: Ref, from: string, head: string) {
  const git = repoPath(ref) + '/git/'
  async function root(sha: string) {
    const object = decode(gitCommit, await api.get(git + 'commits/' + sha), 'review commit')
    if (object.sha !== sha) {
      throw new Error('GitHub returned a different review commit.')
    }
    return object.tree.sha
  }
  const [left, right] = await Promise.all([root(from), root(head)])
  if (left === right) {
    return []
  }
  let requests = 0
  async function read(sha: string, recursive: boolean) {
    if (++requests > 120) {
      throw new Error('Too many changed directories to compare safely. Review the full PR.')
    }
    const body = decode(
      gitTree,
      await api.get(git + 'trees/' + sha + (recursive ? '?recursive=1' : '')),
      'Git tree',
    )
    if (body.sha !== sha || (!recursive && body.truncated)) {
      throw new Error('GitHub could not return the complete file tree. Review the full PR.')
    }
    return body
  }
  const before: Snapshot = new Map(),
    after: Snapshot = new Map()
  function collect(body: z.infer<typeof gitTree>, files: Snapshot, prefix = '') {
    const dirs = new Map<string, string>()
    for (const entry of body.tree) {
      const path = prefix + entry.path
      if (entry.type === 'tree') {
        dirs.set(path, entry.sha)
      } else {
        files.set(path, { sha: entry.sha, mode: entry.mode })
      }
    }
    return dirs
  }
  async function walk(prefix: string, a?: string, b?: string): Promise<void> {
    if (a === b) {
      return
    }
    const [oldTree, newTree] = await Promise.all([a && read(a, false), b && read(b, false)])
    const oldDirs = oldTree ? collect(oldTree, before, prefix) : new Map<string, string>()
    const newDirs = newTree ? collect(newTree, after, prefix) : new Map<string, string>()
    for (const path of new Set([...oldDirs.keys(), ...newDirs.keys()])) {
      await walk(path + '/', oldDirs.get(path), newDirs.get(path))
    }
  }
  const [a, b] = await Promise.all([read(left, true), read(right, true)])
  if (a.truncated || b.truncated) {
    await walk('', left, right)
  } else {
    collect(a, before)
    collect(b, after)
  }
  const result: Array<ChangedFile> = []
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(path),
      next = after.get(path)
    if (old?.sha === next?.sha && old?.mode === next?.mode) {
      continue
    }
    result.push({
      path,
      status: !old ? 'added' : !next ? 'removed' : 'modified',
      blob: next?.sha || old?.sha || '',
      snapshot: { before: old || null, after: next || null },
      additions: 0,
      deletions: 0,
    })
  }
  return result.sort((a, b) => a.path.localeCompare(b.path))
}
