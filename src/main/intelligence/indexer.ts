import type { Investigation, Match } from '../../shared/contracts/navigation'
import { repositoryPathLimit } from '../../shared/contracts/navigation'
import { excludedSource, languageOf } from '../domain/navigation'
import type { Catalog, IndexSource, SearchPlan } from '../domain/navigation'
import { IndexStore } from './indexStore'
import { Parsers } from './parser'
import { references, resolveSymbol } from './resolve'

export class Indexer {
  private db: IndexStore
  private parsers: Parsers
  private tree: Catalog | undefined
  private repo = ''
  constructor(database: string, grammars: string) {
    this.db = new IndexStore(database)
    this.parsers = new Parsers(grammars)
  }
  async search(request: Investigation, tree: Catalog, sources: Array<IndexSource>): Promise<SearchPlan> {
    const repo = request.ref.repo.toLowerCase()
    if (this.tree !== tree || this.repo !== repo) {
      this.db.activate(repo, tree)
      this.tree = tree
      this.repo = repo
    }
    for (const { file, text } of sources) {
      const lang = languageOf(file.path)
      if (!lang || file.sha !== tree.files.get(file.path)?.sha) {
        throw new Error('File does not belong to this revision.')
      }
      if (this.db.full()) {
        break
      }
      if (!this.db.missing([file.path], false).length) {
        continue
      }
      this.db.insert(repo, file, lang, await this.parsers.parse(lang, text))
    }
    const { query } = request
    const { total, scanned, partial, missing } = this.db.status()
    const warning: Array<string> = []
    if (partial) {
      warning.push(partial + ' unparsed or partially parsed')
    }
    if (this.db.excluded) {
      warning.push(this.db.excluded + ' dependency or generated files excluded')
    }
    if (tree.incomplete) {
      warning.push(
        tree.files.size >= repositoryPathLimit
          ? 'Repository path limit reached'
          : 'Incomplete repository tree',
      )
    }
    const full = this.db.full()
    if (full) {
      warning.push('Local index size limit reached')
    }
    this.db.limited = false
    let results: Array<Match>
    let canSearch = true
    const priority: Array<string> = []
    let resolved = false
    let fill = true
    if (query.kind === 'symbols') {
      results = this.db.symbols(query.term)
    } else {
      const { origin } = query
      if (!languageOf(origin.path)) {
        throw new Error('Code intelligence is unavailable for this language.')
      }
      if (excludedSource(origin.path)) {
        throw new Error(
          'Dependency and generated files are available to read but excluded from indexing.',
        )
      }
      const hit = resolveSymbol(this.db, tree, origin)
      priority.push(...hit.priority)
      const inScope = tree.files.has(origin.path)
      const missingSource = inScope && this.db.missing([origin.path], false).length > 0
      canSearch = hit.valid || missingSource
      if (!inScope) {
        warning.push('Source not in loaded tree')
      }
      if (!hit.valid && !missingSource && inScope) {
        warning.push('No identifier at this position')
      }
      if (query.kind === 'references') {
        if (hit.valid && hit.choices.length !== 1) {
          warning.push(
            hit.choices.length
              ? 'Ambiguous symbol · possible references across definitions'
              : 'Unresolved symbol · name matches only',
          )
        }
        results = references(this.db, tree, origin, hit)
      } else {
        results = hit.choices
        resolved = results.length === 1 && (hit.bound || (!missing && !partial && !tree.incomplete))
      }
      fill = hit.valid && !resolved && (query.kind === 'references' || !!request.expand)
      if (!resolved && hit.valid && hit.priority.length === 1) {
        const lower = origin.name.toLowerCase()
        for (const path of tree.files.keys()) {
          if (
            path
              .slice(path.lastIndexOf('/') + 1)
              .split('.')[0]
              ?.toLowerCase() === lower
          ) {
            priority.push(path)
          }
          if (priority.length > 16) {
            break
          }
        }
      }
    }
    const need = full ? [] : this.db.missing(priority, fill)
    if (results.length > 200) {
      warning.push('Showing the first 200 matches')
    } else if (this.db.limited) {
      warning.push('Candidate limit reached')
    }
    return {
      lookup: {
        provider: 'structural',
        results: results.slice(0, 200),
        scanned,
        total: total + this.db.excluded,
        resolved: resolved && !need.length && !this.db.limited,
        more: canSearch && !full && (!!need.length || (!resolved && missing > 0)),
        ...(warning.length ? { warning: warning.join(' · ') } : null),
      },
      need,
    }
  }
  close() {
    this.parsers.close()
    this.db.close()
  }
}
