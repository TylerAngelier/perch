import { z } from 'zod'
import { fileRow, decode, views } from './responses'
import type { ChangedFile, DiffScope, FileData, FileList, Ref } from '../../shared/domain'
import { formatFile, ReviewChanges } from './comparison'
import { fullPR, key } from '../../shared/domain'
import type { Store } from '../storage/store'
import type { GitHubHTTP } from './http'
import { isGitHubError, repoPath, pullPath } from './http'
import { message } from '../system'
export const asText = (b: Buffer | null) => {
  if (!b) {
    return ''
  }
  if (b.includes(0)) {
    throw new Error('Binary file. Preview unavailable.')
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b)
  } catch {
    throw new Error('Non-UTF-8 file. Preview unavailable.')
  }
}
const imageTypes: Record<string, string> = {
  jpg: 'jpeg',
  jpeg: 'jpeg',
  png: 'png',
  gif: 'gif',
  webp: 'webp',
  bmp: 'bmp',
  avif: 'avif',
  ico: 'x-icon',
}
function imageType(path: string) {
  const extension = path.split('.').at(-1)?.toLowerCase() || ''
  return Object.hasOwn(imageTypes, extension) ? imageTypes[extension] : undefined
}
async function viewedFiles(api: GitHubHTTP, ref: Ref) {
  const files = new Map<string, boolean>()
  let cursor: string | null = null
  for (let page = 0; page < 30; page++) {
    const batch: z.infer<typeof views> = decode(
      views,
      await api.pr(
        ref,
        'files(first:100,after:$cursor){nodes{path viewerViewedState} pageInfo{hasNextPage endCursor}}',
        ',$cursor:String',
        { cursor },
      ),
      'viewed files',
    )
    if (!batch.files) {
      break
    }
    for (const f of batch.files.nodes) {
      files.set(f.path, f.viewerViewedState === 'VIEWED')
    }
    if (!batch.files.pageInfo.hasNextPage) {
      break
    }
    cursor = batch.files.pageInfo.endCursor ?? null
  }
  return files
}
export async function markViewed(
  api: GitHubHTTP,
  ref: Ref,
  head: string,
  changes: ReadonlyMap<string, boolean>,
) {
  const pr = await api.requireHead(ref, head, true)
  const paths = [...changes.keys()]
  for (let i = 0; i < paths.length; i += 20) {
    const batch = paths.slice(i, i + 20)
    const defs = batch.map((_, j) => '$p' + j + ':String!').join(',')
    const ops = batch
      .map((path, j) => {
        const action = changes.get(path) ? 'markFileAsViewed' : 'unmarkFileAsViewed'
        return `m${j}:${action}(input:{pullRequestId:$id,path:$p${j}}){clientMutationId}`
      })
      .join('\n')
    await api.graphql(`mutation($id:ID!,${defs}){${ops}}`, {
      id: pr.node_id,
      ...Object.fromEntries(batch.map((p, j) => ['p' + j, p])),
    })
  }
}
export class Files {
  private readonly comparisons = new ReviewChanges()
  private memo = new Map<string, Promise<FileList>>()
  private fileRequests = new Map<string, Promise<FileData>>()
  private readonly api: GitHubHTTP
  private readonly store: Store
  constructor(api: GitHubHTTP, store: Store) {
    this.api = api
    this.store = store
  }
  reviewSummary(ref: Ref, head: string, from: string) {
    return this.comparisons.summary(this.api, ref, head, from)
  }
  async list(ref: Ref, head: string, base: string, scope: DiffScope = fullPR): Promise<FileList> {
    const id = [
      key(ref),
      head,
      base,
      scope.kind,
      scope.kind === 'commit' ? scope.sha : scope.kind === 'since-review' ? scope.from : '-',
    ].join('/')
    let task = this.memo.get(id)
    if (!task) {
      task = this.read(ref, head, base, scope).catch((error: unknown) => {
        this.memo.delete(id)
        throw error
      })
      this.memo.set(id, task)
      if (this.memo.size > 8) {
        const oldest = this.memo.keys().next()
        if (!oldest.done) {
          this.memo.delete(oldest.value)
        }
      }
    }
    return task
  }
  async withViews(ref: Ref, head: string, base: string, scope: DiffScope = fullPR): Promise<FileList> {
    if (scope.kind !== 'full') {
      return this.list(ref, head, base, scope)
    }
    const [list, views] = await Promise.all([
      this.list(ref, head, base),
      viewedFiles(this.api, ref).catch((error: unknown) => message(error)),
    ])
    if (typeof views === 'string') {
      return { ...list, viewedWarning: views }
    }
    return { ...list, files: list.files.map((f) => ({ ...f, viewed: views.get(f.path) })) }
  }
  private async read(ref: Ref, head: string, base: string, scope: DiffScope = fullPR): Promise<FileList> {
    if (scope.kind === 'since-review') {
      const list = await this.comparisons.list(this.api, ref, head, base, scope.from)
      await this.checkRevision(ref, head, base)
      return list
    }
    if (scope.kind === 'commit') {
      const commit = scope.sha
      const files: Array<ChangedFile> = []
      let parent = ''
      for (let n = 1; n <= 30; n++) {
        const data = decode(
          z.object({
            parents: z.array(z.object({ sha: z.string() })),
            files: z.array(fileRow).optional(),
          }),
          await this.api.get(repoPath(ref) + '/commits/' + commit + '?per_page=100&page=' + n),
          'commit files',
        )
        parent = data.parents[0]?.sha || ''
        const batch = data.files || []
        files.push(...batch.map(formatFile))
        if (batch.length < 100) {
          break
        }
      }
      return { files, truncated: files.length >= 3000, head: commit, base: parent, total: files.length }
    }
    const [raw, compare] = await Promise.all([
      this.api
        .pages(pullPath(ref) + '/files')
        .then((data) => decode(fileRow.array(), data, 'changed files')),
      this.api
        .get(repoPath(ref) + '/compare/' + base + '...' + head + '?per_page=1')
        .then((data) =>
          decode(z.object({ merge_base_commit: z.object({ sha: z.string() }) }), data, 'comparison'),
        )
        .catch(() => null),
    ])
    const snapshot = await this.checkRevision(ref, head, base)
    return {
      files: raw.map(formatFile),
      truncated: raw.length < snapshot.changed_files,
      total: snapshot.changed_files,
      head,
      base: compare?.merge_base_commit?.sha || '',
    }
  }
  private async checkRevision(ref: Ref, head: string, base: string) {
    const snapshot = await this.api.requireHead(ref, head, true)
    if (snapshot.base.sha !== base) {
      throw new Error('The base branch moved. Refresh to review the new diff.')
    }
    return snapshot
  }
  async pair(
    ref: Ref,
    head: string,
    base: string,
    path: string,
    scope: DiffScope = fullPR,
  ): Promise<FileData> {
    const list = await this.list(ref, head, base, scope)
    const f = list.files.find((f) => f.path === path)
    if (!f) {
      throw new Error('File is not in this change.')
    }
    const id = JSON.stringify([ref.repo, list.base, list.head, f.path, f.oldPath, f.snapshot])
    let job = this.fileRequests.get(id)
    if (!job) {
      job = this.pairInner(ref, list, f).finally(() => this.fileRequests.delete(id))
      this.fileRequests.set(id, job)
    }
    return job
  }
  private async pairInner(ref: Ref, list: FileList, f: ChangedFile): Promise<FileData> {
    const mime = imageType(f.path)
    try {
      if (!list.base && f.status !== 'added') {
        throw new Error('The merge base is unavailable. Showing GitHub’s patch where possible.')
      }
      const [before, after] = await Promise.all([
        f.status === 'added'
          ? null
          : this.content(ref, list.base, f.oldPath || f.path, !!mime, f.snapshot?.before),
        f.status === 'removed' ? null : this.content(ref, list.head, f.path, !!mime, f.snapshot?.after),
      ])
      if (mime) {
        const url = (b: Buffer | null, name: string) =>
          b ? 'data:image/' + (imageType(name) || mime) + ';base64,' + b.toString('base64') : ''
        return { kind: 'image', before: url(before, f.oldPath || f.path), after: url(after, f.path) }
      }
      return { kind: 'text', before: asText(before), after: asText(after) }
    } catch (error) {
      return {
        kind: 'unavailable',
        reason:
          isGitHubError(error) && error.status === 404
            ? 'One side of the file could not be loaded. The branch may no longer exist.'
            : message(error),
      }
    }
  }
  private async content(
    ref: Ref,
    sha: string,
    path: string,
    image: boolean,
    entry?: { mode: string; sha: string } | null,
  ): Promise<Buffer> {
    if (entry?.mode === '160000') {
      return Buffer.from('Subproject commit ' + entry.sha + '\n')
    }
    const id = JSON.stringify(entry ? ['blob', ref.repo, entry.sha] : ['content', ref.repo, sha, path])
    const saved = this.store.cache(id)
    if (saved !== undefined) {
      return Buffer.from(saved, 'base64')
    }
    const body = await this.api.bytes(
      entry
        ? repoPath(ref) + '/git/blobs/' + entry.sha
        : repoPath(ref) +
            '/contents/' +
            path.split('/').map(encodeURIComponent).join('/') +
            '?ref=' +
            sha,
      { accept: 'application/vnd.github.raw+json', max: (image ? 7 : 3) * 1024 * 1024 },
    )
    if (body.length < 180_000) {
      this.store.putCache(id, body.toString('base64'), 60 * 60 * 4)
    }
    return body
  }
}
