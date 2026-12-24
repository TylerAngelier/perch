import { z } from 'zod'
import { key, shaSchema } from '../../shared/domain'
import type { ChangedFile, FileList, Ref } from '../../shared/domain'
import { decode, fileRow } from './responses'
import type { GitHubHTTP } from './http'
import { isGitHubError, repoPath } from './http'
import { comparisonStats } from '../../shared/reviews'
import { snapshotChanges } from './snapshots'

export function formatFile(f: z.infer<typeof fileRow>): ChangedFile {
  return {
    path: f.filename,
    oldPath: f.previous_filename || undefined,
    status: f.status,
    additions: f.additions,
    deletions: f.deletions,
    blob: f.sha,
    patch: typeof f.patch === 'string' ? f.patch : undefined,
  }
}

const comparison = z.object({
  base_commit: z.object({ sha: shaSchema }),
  merge_base_commit: z.object({ sha: shaSchema }),
  total_commits: z.number().int().nonnegative(),
  files: z.array(fileRow),
})

async function compare(api: GitHubHTTP, ref: Ref, left: string, right: string) {
  return decode(
    comparison,
    await api.get(repoPath(ref) + '/compare/' + left + '...' + right + '?per_page=1'),
    'review comparison',
  )
}

async function directComparison(api: GitHubHTTP, ref: Ref, head: string, from: string) {
  if (head === from) {
    return { commits: 0, files: [] }
  }
  const result = await compare(api, ref, from, head).catch((error: unknown) => {
    // Missing or incomparable revisions can still be read as snapshots.
    // A network failure must be retried, never cached as a missing compare.
    if (isGitHubError(error) && [404, 409, 422].includes(error.status)) {
      return null
    }
    throw error
  })
  // Compare is three-dot and only returns up to 300 files on page one.
  // A rebase, an unavailable compare or even exactly 300 needs both trees.
  if (!result || result.base_commit.sha !== from || result.merge_base_commit.sha !== from) {
    return null
  }
  return {
    commits: result.total_commits,
    files: result.files.length < 300 ? result.files.map(formatFile) : undefined,
  }
}

export class ReviewChanges {
  // The banner needs one comparison only. Reuse that response if the user
  // opens it, and defer tree walks and prior-file classification until then.
  private last?: { id: string; result: ReturnType<typeof directComparison> }
  private read(api: GitHubHTTP, ref: Ref, head: string, from: string) {
    const id = [key(ref), head, from].join('/')
    if (this.last?.id !== id) {
      const result = directComparison(api, ref, head, from)
      this.last = { id, result }
      void result.catch(() => {
        if (this.last?.result === result) {
          delete this.last
        }
      })
    }
    return this.last.result
  }
  async summary(api: GitHubHTTP, ref: Ref, head: string, from: string) {
    const result = await this.read(api, ref, head, from)
    return result?.files
      ? comparisonStats(result.files, { method: 'compare', commits: result.commits })
      : null
  }
  async list(api: GitHubHTTP, ref: Ref, head: string, base: string, from: string): Promise<FileList> {
    const result = await this.read(api, ref, head, from)
    const files = result?.files?.map((f) => ({ ...f })) || (await snapshotChanges(api, ref, from, head))
    if (files.length) {
      // A separate comparison against the target distinguishes files already in
      // the reviewed patch from new changes. Missing history leaves this unknown.
      const prior = await compare(api, ref, base, from).catch(() => null)
      if (prior && prior.base_commit.sha === base) {
        const paths = new Set(prior.files.map((f) => f.filename))
        for (const file of files) {
          if (paths.has(file.oldPath || file.path)) {
            file.previouslyChanged = true
          } else if (prior.files.length < 300) {
            file.previouslyChanged = false
          }
        }
      }
    }
    return {
      files,
      base: from,
      head,
      total: files.length,
      truncated: false,
      comparison: {
        method: result?.files ? 'compare' : 'snapshots',
        commits: result?.commits,
      },
    }
  }
}
