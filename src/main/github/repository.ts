import { createHash } from 'node:crypto'
import { z } from 'zod'
import { shaSchema, filePath } from '../../shared/contracts/common'
import type { Revision, SourceFile } from '../../shared/contracts/navigation'
import { repositoryPathLimit } from '../../shared/contracts/navigation'
import { browseLimit, indexLimit, projectId } from '../domain/navigation'
import type { Catalog, IndexSource, ObjectFile, RepositoryProvider } from '../domain/navigation'
import type { Store } from '../storage/store'
import { asText } from './files'
import type { GitHubHTTP } from './http'
import { repoPath, isOversized } from './http'
import { decode } from './responses'
import { gitCommit, gitTree } from './snapshots'

const treeState = z.object({
  files: z.array(z.object({ path: filePath, sha: shaSchema, size: z.number() })),
  pending: z.array(z.object({ prefix: z.string(), sha: shaSchema })),
})
const batchData = z.object({
  repository: z.record(
    z.string(),
    z
      .object({
        oid: shaSchema,
        byteSize: z.number(),
        isBinary: z.boolean().nullable(),
        text: z.string().nullable(),
      })
      .nullable(),
  ),
})
const hash = (sha: string, bytes: Buffer) =>
  createHash(sha.length === 40 ? 'sha1' : 'sha256')
    .update('blob ' + bytes.length + '\0')
    .update(bytes)
    .digest('hex')
const route = (key: Revision) => repoPath(key.ref) + '/git/'
const keyFor = (r: Revision, sha: string) => 'code:blob:' + r.ref.repo.toLowerCase() + ':' + sha
type Cache = Pick<Store, 'cache' | 'putCache' | 'removeCache' | 'trimNavigationCache'>
type Manifest = z.infer<typeof treeState>

// The account owns this cache. Paths are resolved through the commit's tree,
// never through an editable ref or a URL assembled from repository filenames.
export class GitHubRepository implements RepositoryProvider {
  private api: GitHubHTTP
  private cache: Cache
  private trees = new Map<string, { tree: Catalog; pending: Manifest['pending'] }>()
  private reading = new Map<string, Promise<Catalog>>()
  private batches = new Map<string, Promise<Array<IndexSource>>>()
  private added = 0
  private stopped = false
  constructor(api: GitHubHTTP, cache: Cache) {
    this.api = api
    this.cache = cache
  }
  close() {
    this.stopped = true
    this.trees.clear()
  }
  private save(key: string, value: string) {
    if (this.stopped || value.length > 12_000_000) {
      return
    }
    this.cache.putCache(key, value, 7 * 86_400)
    this.added += value.length
    if (this.added >= 4_000_000) {
      this.cache.trimNavigationCache()
      this.added = 0
    }
  }
  private check(transport: 'graphql' | 'rest') {
    if (this.stopped) {
      throw new Error('The active GitHub account changed.')
    }
    if (this.api.pauseUntil(transport) > Date.now()) {
      throw new Error('GitHub rate limit is low. Try again after the quota resets.')
    }
  }
  private async root(r: Revision) {
    this.check('rest')
    const commit = decode(
      gitCommit,
      await this.api.get(route(r) + 'commits/' + r.sha),
      'repository commit',
    )
    if (commit.sha !== r.sha) {
      throw new Error('GitHub returned a different revision.')
    }
    return commit.tree.sha
  }
  private async tree(r: Revision, sha: string, recursive: boolean) {
    this.check('rest')
    const value = decode(
      gitTree,
      await this.api.get(route(r) + 'trees/' + sha + (recursive ? '?recursive=1' : '')),
      'repository tree',
    )
    if (value.sha !== sha || (!recursive && value.truncated)) {
      throw new Error('GitHub returned an incomplete or stale tree.')
    }
    return value
  }
  async catalog(r: Revision, more = false, origin?: string): Promise<Catalog> {
    const id = projectId(r)
    let task = this.reading.get(id)
    if (!task) {
      task = this.load(r, id, more, origin).finally(() => this.reading.delete(id))
      this.reading.set(id, task)
    }
    const tree = await task
    if (origin && tree.incomplete && !tree.files.has(origin)) {
      // A concurrent directory request may have covered a different page,
      // or the path may sit beyond the catalog limit. Resolve just this
      // object without mutating a manifest already held by the worker.
      const file = await this.file({ ...r, path: origin }, tree)
      return { files: new Map(tree.files).set(origin, file), incomplete: true }
    }
    return tree
  }
  private cachedTree(key: string) {
    try {
      const data = this.cache.cache(key)
      if (data === undefined) {
        return
      }
      return treeState.parse(JSON.parse(data))
    } catch {
      // A damaged or incompatible manifest is replaceable by commit ID.
      this.cache.removeCache(key)
    }
  }
  private async load(r: Revision, id: string, more: boolean, origin?: string) {
    if (this.stopped) {
      throw new Error('The active GitHub account changed.')
    }
    const key = 'code:tree:' + id
    const saved = this.trees.get(id)
    let manifest: Manifest | undefined
    if (saved) {
      const loaded = !origin || saved.tree.files.has(origin)
      if ((!more && loaded) || !saved.tree.incomplete || saved.tree.files.size >= repositoryPathLimit) {
        return saved.tree
      }
      manifest = { files: [...saved.tree.files.values()], pending: [...saved.pending] }
    } else {
      manifest = this.cachedTree(key)
    }
    const files = new Map<string, ObjectFile>(manifest?.files.map((f) => [f.path, f]))
    const pending = manifest?.pending ?? [{ sha: await this.root(r), prefix: '' }]
    if (!manifest || more || (origin && !files.has(origin))) {
      // Retry truncated recursive results one directory at a time. A page
      // has a fixed network budget and can be continued by the reviewer.
      for (let i = 0; i < 12 && pending.length && files.size < repositoryPathLimit; i++) {
        const focus =
          origin && !files.has(origin) ? pending.findIndex((p) => origin.startsWith(p.prefix)) : -1
        if (focus < 0 && manifest && !more) {
          break
        }
        const dir = focus > 0 ? pending.splice(focus, 1)[0] : pending.shift()
        if (!dir) {
          break
        }
        const recursive = await this.tree(r, dir.sha, true).catch((error: unknown) => {
          if (isOversized(error)) {
            return undefined
          }
          throw error
        })
        const walk = !recursive || recursive.truncated
        const data = walk ? await this.tree(r, dir.sha, false) : recursive
        for (const entry of data.tree) {
          if (files.size >= repositoryPathLimit) {
            pending.unshift(dir)
            break
          }
          const path = dir.prefix + entry.path
          if (path.length > 4096) {
            throw new Error('Repository path is too long.')
          }
          if (entry.type === 'tree' && walk) {
            pending.push({ prefix: path + '/', sha: entry.sha })
          } else if (entry.type === 'blob') {
            files.set(path, { path, sha: entry.sha, size: entry.size ?? -1 })
          }
        }
      }
      this.save(key, JSON.stringify({ files: [...files.values()], pending }))
    }
    const tree = { files, incomplete: pending.length > 0 }
    if (!this.stopped) {
      this.trees.set(id, { tree, pending })
      if (this.trees.size > 3) {
        this.trees.delete(this.trees.keys().next().value ?? '')
      }
    }
    return tree
  }
  private async file(r: SourceFile, catalog: Catalog) {
    const file = catalog.files.get(r.path)
    if (file) {
      return file
    }
    if (catalog.incomplete) {
      // A diff token can point outside the directories loaded so far.
      const parts = r.path.split('/')
      if (parts.length > 64) {
        throw new Error('This path is too deep for a direct lookup. Load more folders first.')
      }
      let sha = await this.root(r)
      for (const [i, part] of parts.entries()) {
        const data = await this.tree(r, sha, false)
        const row = data.tree.find((v) => v.path === part)
        if (!row) {
          break
        }
        if (row.type === 'blob' && i === parts.length - 1) {
          return { path: r.path, sha: row.sha, size: row.size ?? -1 }
        }
        if (row.type !== 'tree') {
          break
        }
        sha = row.sha
      }
    }
    throw new Error('File unavailable at this revision.')
  }
  private async blob(r: Revision, file: ObjectFile, max: number) {
    if (file.size > max) {
      throw new Error('File exceeds the 2 MB text preview limit.')
    }
    const key = keyFor(r, file.sha)
    const cached = this.cache.cache(key)
    if (cached !== undefined) {
      return cached
    }
    this.check('rest')
    const bytes = await this.api.bytes(route(r) + 'blobs/' + file.sha, {
      accept: 'application/vnd.github.raw+json',
      max,
    })
    if (hash(file.sha, bytes) !== file.sha) {
      throw new Error('The blob does not match this revision.')
    }
    const text = asText(bytes)
    this.save(key, text)
    return text
  }
  async read(r: SourceFile) {
    return this.blob(r, await this.file(r, await this.catalog(r)), browseLimit)
  }
  async batch(r: Revision, files: Array<ObjectFile>): Promise<Array<IndexSource>> {
    if (this.stopped) {
      throw new Error('The active GitHub account changed.')
    }
    if (files.length > 16) {
      throw new Error('Too many sources requested.')
    }
    // Quick Open filters and a concurrent hover can ask for the same page
    // before the worker has committed the first reply.
    const key = JSON.stringify([projectId(r), files])
    const running = this.batches.get(key)
    if (running) {
      return running
    }
    const task = this.sources(r, files).finally(() => this.batches.delete(key))
    this.batches.set(key, task)
    return task
  }
  private async sources(r: Revision, files: Array<ObjectFile>): Promise<Array<IndexSource>> {
    const result: Array<IndexSource> = []
    const missing: Array<ObjectFile> = []
    for (const file of files) {
      const text = this.cache.cache(keyFor(r, file.sha))
      if (text !== undefined) {
        result.push({ file, text })
      } else {
        missing.push(file)
      }
    }
    if (!missing.length) {
      return result
    }
    this.check('graphql')
    const [owner, name] = r.ref.repo.split('/')
    const vars = missing.map((_, i) => '$v' + i + ':GitObjectID!').join(',')
    const fields = missing
      .map((_, i) => 'b' + i + ':object(oid:$v' + i + '){... on Blob {oid byteSize isBinary text}}')
      .join('\n')
    const data = decode(
      batchData,
      await this.api.graphql(
        'query IndexBlobs($owner:String!,$name:String!,' +
          vars +
          '){repository(owner:$owner,name:$name){' +
          fields +
          '}}',
        { owner, name, ...Object.fromEntries(missing.map((file, i) => ['v' + i, file.sha])) },
      ),
      'source blobs',
    )
    for (const [i, file] of missing.entries()) {
      const row = data.repository['b' + i]
      if (!row || row.oid !== file.sha) {
        throw new Error('Missing source at this revision. Retry indexing.')
      }
      const bytes = Buffer.from(row.text ?? '')
      let text: string | null = null
      if (!row.isBinary && row.byteSize <= indexLimit && row.text !== null && !bytes.includes(0)) {
        // Some GitHub installations normalize or truncate GraphQL text.
        text = hash(file.sha, bytes) === file.sha ? asText(bytes) : await this.blob(r, file, indexLimit)
        this.save(keyFor(r, file.sha), text)
      }
      result.push({ file, text })
    }
    return result
  }
}
