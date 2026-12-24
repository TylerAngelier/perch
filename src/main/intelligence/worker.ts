import { parentPort, workerData } from 'node:worker_threads'
import { join } from 'node:path'
import { z } from 'zod'
import type { Investigation } from '../../shared/contracts/navigation'
import type { Catalog, IndexSource } from '../domain/navigation'
import { Indexer } from './indexer'
import { message } from '../system'

export type Work = { request: Investigation; tree?: Catalog; sources: Array<IndexSource> }
const port = parentPort
if (!port) {
  throw new Error('Navigation needs a worker port.')
}
const index = new Indexer(z.string().parse(workerData), join(__dirname, 'grammars'))
let current: Catalog | undefined
// The client sends one job at a time. Immutable trees only cross the worker
// boundary when the active revision (or its loaded directory set) changes.
port.on('message', (job: Work | null) => {
  if (!job) {
    index.close()
    port.close()
    return
  }
  current = job.tree ?? current
  if (!current) {
    throw new Error('Missing revision manifest.')
  }
  void index.search(job.request, current, job.sources).then(
    (value) => port.postMessage({ value }),
    (error: unknown) => port.postMessage({ error: message(error) }),
  )
})
