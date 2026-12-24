import { Worktrees } from '../application/workspaces'
import { GitCheckouts } from '../git/worktrees'
import { workspaceRemote } from '../github/workspaces'
import type { GitHubHTTP } from '../github/http'
import type { Store } from '../storage/store'

export function createWorktrees(store: Store, api: GitHubHTTP) {
  const remote = workspaceRemote(api)
  return new Worktrees(store, remote, new GitCheckouts(store.root, remote))
}
