import type { AgentSnapshot } from '../../shared/domain'
import { redact } from '../system'
import type { Rpc } from './protocol'
import { fromItem, mergeItem } from './events'

export class ThreadHistory {
  private readonly cursors = new WeakMap<AgentSnapshot, string>()
  private readonly rpc: Rpc
  constructor(rpc: Rpc) {
    this.rpc = rpc
  }
  async more(s: AgentSnapshot) {
    const cursor = this.cursors.get(s)
    if (cursor) {
      await this.load(s, cursor)
    }
  }
  async load(s: AgentSnapshot, cursor?: string) {
    const result = await this.rpc('thread/turns/list', {
      threadId: s.id,
      itemsView: 'full',
      sortDirection: 'desc',
      limit: 30,
      cursor,
    })
    const existing = cursor ? s.items : []
    s.items = []
    for (const t of [...result.data].reverse()) {
      for (const i of t.items || []) {
        const item = fromItem(i, t.id)
        if (item) {
          mergeItem(s, item, true)
        }
      }
      if (t.status === 'interrupted' || t.error?.message) {
        mergeItem(s, {
          id: 'stopped-' + t.id,
          turn: t.id,
          type: 'notice',
          text: redact(t.error?.message || 'Turn stopped'),
        })
      }
    }
    for (const item of existing) {
      mergeItem(s, item)
    }
    if (result.nextCursor) {
      this.cursors.set(s, result.nextCursor)
    } else {
      this.cursors.delete(s)
    }
    s.hasMore = !!result.nextCursor
    return result.data
  }
}
