export class Exclusive {
  private locks = new Set<string>()
  busy(id: string) {
    return this.locks.has(id)
  }
  async use<T>(id: string, job: () => Promise<T>) {
    if (this.busy(id)) {
      throw new Error('An operation is already running. Wait for it to finish.')
    }
    this.locks.add(id)
    try {
      return await job()
    } finally {
      this.locks.delete(id)
    }
  }
}

// For ordered edits, keep one tail per resource. Failure reaches its caller
// without preventing the next independent edit from running.
export class Serial {
  private readonly tails = new Map<string, Promise<void>>()

  run<T>(id: string, job: () => Promise<T>) {
    const previous = this.tails.get(id)
    const result = previous ? previous.then(job) : job()
    const finish = () => {
      if (this.tails.get(id) === done) {
        this.tails.delete(id)
      }
    }
    const done = result.then(finish, finish)
    this.tails.set(id, done)
    return result
  }

  async drain(id?: string) {
    if (id) {
      await this.tails.get(id)
    } else {
      await Promise.all(this.tails.values())
    }
  }
}
