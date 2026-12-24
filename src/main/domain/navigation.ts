import type { Investigation, Lookup, Revision, SourceFile } from '../../shared/contracts/navigation'

export type ObjectFile = { path: string; sha: string; size: number }
export type Catalog = { files: Map<string, ObjectFile>; incomplete: boolean }
export type LocalSources = { files: Map<string, string>; total: number }
export const indexLimit = 192 * 1024
export const browseLimit = 2 * 1024 * 1024

export interface RepositoryProvider {
  catalog(revision: Revision, more?: boolean, origin?: string): Promise<Catalog>
  read(file: SourceFile): Promise<string>
  batch(revision: Revision, files: Array<ObjectFile>): Promise<Array<IndexSource>>
}
export interface IntelligenceProvider {
  lookup(request: Investigation): Promise<Lookup>
}
export type IndexSource = { file: ObjectFile; text: string | null }
export type SearchPlan = { lookup: Lookup; need: Array<ObjectFile> }
export interface SymbolIndex {
  search(request: Investigation, tree: Catalog, sources: Array<IndexSource>): Promise<SearchPlan>
  close(): void
}

export const languages = ['typescript', 'tsx', 'javascript', 'java', 'python', 'go', 'rust'] as const
export type Language = (typeof languages)[number]
// Keep dependency trees browseable without allowing their copies of
// symbols to crowd project declarations out of the structural index.
export const excludedSource = (path: string) =>
  /(?:^|\/)(?:node_modules|vendor|third_party|\.venv|\.next|dist|target\/generated-sources|build\/generated|__generated__)\//i.test(
    path,
  )
export function languageOf(path: string): Language | undefined {
  const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase()
  switch (ext) {
    case 'ts':
    case 'mts':
    case 'cts':
      return 'typescript'
    case 'tsx':
      return 'tsx'
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return 'javascript'
    case 'java':
      return 'java'
    case 'py':
    case 'pyi':
      return 'python'
    case 'go':
      return 'go'
    case 'rs':
      return 'rust'
    default:
      return undefined
  }
}
export const projectId = ({ ref, sha }: Revision) => ref.repo.toLowerCase() + '@' + sha
