import type { AgentPrompt, AgentSnapshot, Ref } from '../../shared/domain'

export const inTurn = (s: AgentSnapshot) =>
  ['starting', 'working', 'waiting', 'stopping'].includes(s.state)

// Only display text crosses IPC. Keep model, effort and skill with the
// original session object so reconnecting to the same ID cannot replay them.
export class PromptQueue {
  private readonly prompts = new WeakMap<AgentSnapshot, Array<AgentPrompt>>()
  enqueue(session: AgentSnapshot, input: AgentPrompt) {
    const pending = this.prompts.get(session) ?? []
    pending.push(input)
    this.prompts.set(session, pending)
    session.queue.push(input.text)
  }
  remove(session: AgentSnapshot, index: number) {
    const [removed] = this.prompts.get(session)?.splice(index, 1) ?? []
    if (removed) {
      session.queue.splice(index, 1)
    }
    return removed
  }
  clear(session: AgentSnapshot) {
    this.prompts.delete(session)
    session.queue = []
  }
}

type Owner = {
  release(ref: Ref, id: string, external: boolean): Promise<void>
  reclaim(ref: Ref): void
}

// Keep the worktree protected after a successful transfer. Failed clipboard
// and desktop operations must return ownership to the reviewer.
export async function handoff(owner: Owner, ref: Ref, id: string, transfer: () => Promise<void> | void) {
  await owner.release(ref, id, true)
  try {
    await transfer()
  } catch (error) {
    owner.reclaim(ref)
    throw error
  }
}
