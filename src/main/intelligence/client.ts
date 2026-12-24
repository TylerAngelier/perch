import { Worker } from 'node:worker_threads'
import { join } from 'node:path'
import type { Catalog, IndexSource, SearchPlan, SymbolIndex } from '../domain/navigation'
import type { Investigation } from '../../shared/contracts/navigation'
import type { Work } from './worker'

type Response = { value: SearchPlan } | { error: string }
export class WorkerIndex implements SymbolIndex {
  private root: string
  private bundle: string | undefined
  private worker: Worker | undefined
  private idle: NodeJS.Timeout | undefined
  private closed = false
  private last: Catalog | undefined
  private tail: Promise<void> = Promise.resolve()
  constructor(directory: string, bundle?: string) {
    this.root = directory
    this.bundle = bundle
  }
  private start() {
    const worker = new Worker(this.bundle ?? join(__dirname, 'navigation.cjs'), {
      workerData: join(this.root, 'navigation-v2.db'),
      resourceLimits: { maxOldGenerationSizeMb: 384 },
      execArgv: [],
    })
    const forget = () => {
      if (this.worker === worker) {
        this.last = undefined
        this.worker = undefined
      }
    }
    worker.on('error', forget)
    worker.on('exit', forget)
    this.worker = worker
    return worker
  }
  search(request: Investigation, tree: Catalog, sources: Array<IndexSource>) {
    const task = this.tail.then(() => this.run(request, tree, sources))
    this.tail = task.then(
      () => {},
      () => {},
    )
    return task
  }
  private run(request: Investigation, tree: Catalog, sources: Array<IndexSource>) {
    if (this.closed) {
      throw new Error('Navigation closed.')
    }
    clearTimeout(this.idle)
    const worker = this.worker ?? this.start()
    const work: Work = { request, sources, ...(this.last === tree ? null : { tree }) }
    return new Promise<SearchPlan>((resolve, reject) => {
      const clear = () => {
        clearTimeout(timer)
        worker.off('message', onMessage)
        worker.off('error', fail)
        worker.off('exit', exit)
      }
      const fail = (error: Error) => {
        clear()
        this.stop(true)
        reject(error)
      }
      const exit = () => fail(new Error('The code index stopped. Try again.'))
      const onMessage = (reply: Response) => {
        clear()
        this.last = tree
        this.idle = setTimeout(() => this.stop(false), 90_000).unref()
        if ('error' in reply) {
          reject(new Error(reply.error))
        } else {
          resolve(reply.value)
        }
      }
      const timer = setTimeout(() => fail(new Error('Indexing timed out. Try a smaller search.')), 15_000)
      worker.once('error', fail)
      worker.once('exit', exit)
      worker.once('message', onMessage)
      worker.postMessage(work)
    })
  }
  private stop(immediate: boolean) {
    clearTimeout(this.idle)
    const worker = this.worker
    this.worker = undefined
    this.last = undefined
    if (!worker) {
      return
    }
    if (immediate) {
      void worker.terminate()
    } else {
      worker.postMessage(null)
    }
  }
  close() {
    this.closed = true
    this.stop(false)
  }
}
