import type { Investigation, Revision, SourceFile } from '../../shared/contracts/navigation'
import { StructuralNavigation } from '../application/navigation'
import type { Worktrees } from '../application/workspaces'
import { GitHubRepository } from '../github/repository'
import type { GitHubHTTP } from '../github/http'
import { ExistingCheckout } from '../git/navigation'
import { WorkerIndex } from '../intelligence/client'
import { SemanticNavigation } from '../intelligence/semantic'
import type { Store } from '../storage/store'

export function createNavigation(store: Store, api: GitHubHTTP, trees: Worktrees) {
  const repository = new GitHubRepository(api, store)
  const checkout = new ExistingCheckout(store.root, (ref) =>
    trees.busy(ref) ? undefined : (store.local(ref).workspace ?? undefined),
  )
  const structural = new StructuralNavigation(repository, new WorkerIndex(store.root))
  const semantic = new SemanticNavigation((file) => checkout.sources(file))
  return {
    async directory(revision: Revision, more?: boolean) {
      const tree = await repository.catalog(revision, more)
      return { paths: [...tree.files.keys()].sort(), incomplete: tree.incomplete }
    },
    read: (file: SourceFile) => repository.read(file),
    editorPath: (file: SourceFile) => checkout.editorPath(file),
    available: async (file: SourceFile) =>
      checkout.editorPath(file).then(
        () => true,
        () => false,
      ),
    async lookup(request: Investigation) {
      const query = request.query
      let fallback: string | undefined
      if (
        query.kind !== 'symbols' &&
        /\.[cm]?[jt]sx?$/i.test(query.origin.path) &&
        store.settings().semanticNavigation
      ) {
        try {
          return await semantic.lookup(request)
        } catch (error) {
          fallback =
            error instanceof Error && error.message.includes('not found')
              ? 'TypeScript server not installed'
              : 'No verified semantic result for this revision'
        }
      }
      const result = await structural.lookup(request)
      return fallback ? { ...result, fallback } : result
    },
    close() {
      semantic.close()
      structural.close()
      repository.close()
    },
  }
}
