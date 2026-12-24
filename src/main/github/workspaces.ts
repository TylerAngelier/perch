import { z } from 'zod'
import type { Ref } from '../../shared/domain'
import { repoName } from '../../shared/domain'
import { GitHubHTTP, pullPath } from './http'
import { decode } from './responses'

const lifecycle = z.object({
  number: z.number().int().positive(),
  base: z.object({ repo: z.object({ full_name: repoName }) }),
  state: z.enum(['open', 'closed']),
  closed_at: z.iso.datetime({ offset: true }).nullish(),
})

export function workspaceRemote(api: GitHubHTTP) {
  return {
    host: api.host,
    async verifyIdentity() {
      // The Git credential helper may now be logged in to a different account.
      const { client } = await GitHubHTTP.connect(api.host)
      if (client.auth !== api.auth) {
        throw new Error(
          'The active GitHub CLI account changed. Reopen Perch with the same account before using this checkout.',
        )
      }
    },
    requireHead: (ref: Ref, head: string, allowClosed = false) => api.requireHead(ref, head, allowClosed),
    async status(ref: Ref) {
      const pr = decode(lifecycle, await api.get(pullPath(ref)), 'pull request state')
      if (pr.number !== ref.number || pr.base.repo.full_name.toLowerCase() !== ref.repo.toLowerCase()) {
        throw new Error('Unexpected GitHub pull request.')
      }
      return {
        closed: pr.state === 'closed',
        closedAt: pr.closed_at ? Date.parse(pr.closed_at) : undefined,
      }
    },
  }
}
