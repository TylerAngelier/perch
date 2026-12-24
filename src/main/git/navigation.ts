import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { filePath, key } from '../../shared/contracts/common'
import type { Workspace } from '../../shared/domain'
import type { Revision, SourceFile } from '../../shared/contracts/navigation'
import { git } from './command'
import { Ownership } from './ownership'
import { browseLimit, indexLimit } from '../domain/navigation'
import type { LocalSources } from '../domain/navigation'

type Local = (ref: Revision['ref']) => Workspace | undefined
type Entry = { path: string; sha: string }
const scripts = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const regular = /^100(?:644|755) blob ([0-9a-f]{40}|[0-9a-f]{64})\t([\s\S]+)$/

// This adapter deliberately has no checkout creation, update or fetch port.
export class ExistingCheckout {
  private recorded: Local
  private owner: Ownership
  constructor(root: string, recorded: Local) {
    this.recorded = recorded
    this.owner = new Ownership(root)
  }
  private async matching({ ref, sha }: Revision) {
    const w = this.recorded(ref)
    if (!w || w.head !== sha || key(w) !== key(ref)) {
      throw new Error('No matching managed checkout.')
    }
    await this.owner.requireUnchanged(w)
    return w
  }
  private async verified(w: Workspace, entry: Entry, max: number) {
    const root = await realpath(w.path)
    const path = join(root, filePath.parse(entry.path))
    if ((await realpath(path)) !== path) {
      throw new Error('File is outside the checkout.')
    }
    const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const info = await fd.stat()
      if (!info.isFile() || info.size > max) {
        throw new Error('Unsupported file.')
      }
      const bytes = await fd.readFile()
      const hash = createHash(entry.sha.length === 40 ? 'sha1' : 'sha256')
        .update('blob ' + bytes.length + '\0')
        .update(bytes)
        .digest('hex')
      if (hash !== entry.sha || bytes.includes(0)) {
        throw new Error('The checkout file changed or is binary.')
      }
      return { path, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
    } finally {
      await fd.close()
    }
  }
  async editorPath(file: SourceFile) {
    const w = await this.matching(file)
    const rows = await git(w.path, ['--literal-pathspecs', 'ls-tree', '-z', w.head, '--', file.path])
    const match = regular.exec(rows.split('\0')[0] ?? '')
    if (!match?.[1] || match[2] !== file.path) {
      throw new Error('Open a regular tracked file in this checkout.')
    }
    return (await this.verified(w, { path: file.path, sha: match[1] }, browseLimit)).path
  }
  async sources(file: SourceFile): Promise<LocalSources> {
    const w = await this.matching(file)
    const rows = await git(w.path, ['ls-tree', '-rz', w.head])
    const allowed: Array<Entry> = []
    for (const line of rows.split('\0')) {
      const match = regular.exec(line)
      if (
        match?.[1] &&
        match[2] &&
        scripts.test(match[2]) &&
        !/(?:^|\/)(?:node_modules|\.git)(?:\/|$)/i.test(match[2])
      ) {
        allowed.push({ path: match[2], sha: match[1] })
      }
    }
    const selected = allowed.find((v) => v.path === file.path)
    if (!selected) {
      throw new Error('No matching TypeScript or JavaScript source.')
    }
    const files = new Map<string, string>()
    let size = 0
    for (const entry of [selected, ...allowed.slice(0, 383)]) {
      if (files.has(entry.path)) {
        continue
      }
      const result = await this.verified(w, entry, indexLimit).catch(() => undefined)
      if (!result) {
        continue
      }
      size += Buffer.byteLength(result.text)
      if (size > 8 * 1024 * 1024) {
        break
      }
      files.set(entry.path, result.text)
    }
    if (!files.has(file.path)) {
      throw new Error('Source is unavailable in the checkout.')
    }
    return { files, total: allowed.length }
  }
}
