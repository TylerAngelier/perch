import type { Catalog, IntelligenceProvider, RepositoryProvider, SymbolIndex } from '../domain/navigation'
import type { Investigation, Lookup } from '../../shared/contracts/navigation'
import { repositoryPathLimit } from '../../shared/contracts/navigation'

export class StructuralNavigation implements IntelligenceProvider {
  private repository: RepositoryProvider
  private index: SymbolIndex
  private closed = false
  constructor(repository: RepositoryProvider, index: SymbolIndex) {
    this.repository = repository
    this.index = index
  }
  async lookup(request: Investigation): Promise<Lookup> {
    const origin = request.query.kind === 'symbols' ? undefined : request.query.origin.path
    const tree: Catalog = await this.repository.catalog(request, request.expand, origin)
    if (this.closed) {
      throw new Error('The active account changed.')
    }
    let plan = await this.index.search(request, tree, [])
    // Hover first requests the source, then just its imports. Broader
    // searches and explicit continuations have a bounded request budget.
    const rounds = request.expand ? 4 : request.query.kind === 'definition' ? 3 : 2
    for (let i = 0; i < rounds && plan.need.length; i++) {
      if (this.closed) {
        throw new Error('The active account changed.')
      }
      const sources = await this.repository.batch(request, plan.need)
      if (this.closed) {
        throw new Error('The active account changed.')
      }
      plan = await this.index.search(request, tree, sources)
    }
    const moreFolders = tree.incomplete && tree.files.size < repositoryPathLimit
    return { ...plan.lookup, more: plan.lookup.more || moreFolders }
  }
  close() {
    this.closed = true
    this.index.close()
  }
}
