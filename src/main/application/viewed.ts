import { Serial } from './exclusive'
import { key } from '../../shared/domain'
import type { Ref } from '../../shared/domain'

type Save = (ref: Ref, head: string, changes: ReadonlyMap<string, boolean>) => Promise<void>
type Batch = {
  changes: Map<string, boolean>
  result: PromiseWithResolvers<boolean>
  timer: ReturnType<typeof setTimeout>
  deadline: number
  send: () => void
}

// Owned by the GitHub profile, so navigating away or reloading the window
// doesn't discard edits. Every caller waits for the batch containing its edit.
export class ViewedWrites {
  private readonly batches = new Map<string, Batch>()
  private readonly running = new Serial()
  private readonly save: Save
  constructor(save: Save) {
    this.save = save
  }

  mark(ref: Ref, head: string, paths: Array<string>, viewed: boolean) {
    const id = key(ref) + ':' + head
    let batch = this.batches.get(id)
    if (!batch) {
      const changes = new Map<string, boolean>()
      const result = Promise.withResolvers<boolean>()
      const send = () => {
        this.batches.delete(id)
        // A slow request must never land after a later undo.
        void this.running
          .run(id, () => this.save(ref, head, changes))
          .then(() => result.resolve(true), result.reject)
      }
      batch = { changes, result, send, deadline: Date.now() + 8000, timer: setTimeout(send, 2000) }
      this.batches.set(id, batch)
    } else {
      clearTimeout(batch.timer)
      batch.timer = setTimeout(batch.send, Math.min(2000, batch.deadline - Date.now()))
    }
    for (const path of paths) {
      batch.changes.set(path, viewed)
    }
    return batch.result.promise
  }

  // A fresh window has lost the renderer's pending state. Read GitHub after
  // outstanding writes for this revision, without waiting on unrelated PRs.
  flush(only?: { ref: Ref; head: string }) {
    const target = only && key(only.ref) + ':' + only.head
    for (const [id, batch] of this.batches) {
      if (!target || target === id) {
        clearTimeout(batch.timer)
        batch.send()
      }
    }
    return this.running.drain(target)
  }
}
