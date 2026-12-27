import type { Services } from '../bootstrap/services'
import { handle } from './handle'
import { key } from '../../shared/domain'
import type { Ref } from '../../shared/domain'
const memo = (ref: Ref, id: string) => 'composer:' + key(ref) + ':' + id
export function reviewsHandlers(s: Services) {
  const { store, publisher, change, github, agent } = s
  return {
    publish: handle('publish', async ({ ref, action }) => {
      const result = await publisher.write(ref, action)
      if (action.type === 'changePost' || action.type === 'resolve') {
        // The renderer reconciles these edits against activity and PR details.
        s.queue.afterWrite()
      } else {
        change(ref)
        github(ref)
      }
      return result
    }),
    local: handle('local', (ref) => ({ ...store.local(ref), external: agent.external(ref) })),
    draft: handle('draft', ({ ref, draft }) => {
      const id = store.draft(ref, draft)
      change(ref)
      return id
    }),
    drop: handle('drop', ({ ref, id, revision }) => {
      if (!store.removeDraft(ref, id, revision)) {
        throw new Error('This draft changed or was removed in another panel. Refresh the review.')
      }
      change(ref)
    }),
    summary: handle('summary', ({ ref, head, summary, verdict, summaryRevision }) => {
      const next = store.summary(ref, head, summary, verdict, summaryRevision)
      change(ref)
      return next
    }),
    getText: handle('getText', ({ ref, id }) => store.text(memo(ref, id))),
    saveText: handle('saveText', ({ ref, id, text }) => store.set(memo(ref, id), text)),
    position: handle('position', ({ ref, scope, path, offset, line }) => {
      store.change(ref, (l) => {
        l.selectedFile = path
        const old = Object.entries(l.positions || {})
          .filter(([k]) => k !== scope)
          .slice(-9)
        l.positions = Object.fromEntries([...old, [scope, { path, offset, line }]])
      })
    }),
  }
}
