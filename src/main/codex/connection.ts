import { message, redact } from '../system'
import type { Method } from './protocol'
import { connect } from './transport'
import type { Client, Handlers } from './transport'

export function understand(error: unknown) {
  const msg = redact(message(error))
  if (msg.includes('not logged in') || msg.includes('authentication') || msg.includes('Unauthorized')) {
    return 'Sign into Codex with codex login, then resume this thread.'
  }
  return msg
}

// Each client owns its event handlers. An old process can exit or deliver a
// response after a replacement has already reused its thread and request IDs.
export class Connection {
  private client: Promise<Client> | undefined
  private closed = false
  private readonly host: string
  private readonly handlers: Handlers
  private readonly connector: typeof connect
  constructor(host: string, handlers: Handlers, connector: typeof connect = connect) {
    this.host = host
    this.handlers = handlers
    this.connector = connector
  }

  private open(): Promise<Client> {
    if (this.closed) {
      throw new Error('Perch is closing.')
    }
    if (this.client) {
      return this.client
    }
    const current = (): boolean => !this.closed && this.client === client
    const client: Promise<Client> = Promise.resolve()
      .then(() => {
        if (!current()) {
          throw new Error('Perch is closing.')
        }
        return this.connector(
          {
            notification: (method, params) => {
              if (current()) {
                this.handlers.notification(method, params)
              }
            },
            request: (request) =>
              current()
                ? this.handlers.request(request)
                : Promise.reject(new Error('Codex disconnected.')),
            terminated: (reason) => {
              if (current()) {
                this.client = undefined
                this.handlers.terminated(reason)
                void client.then((c) => c.close()).catch(() => {})
              }
            },
          },
          this.host,
        )
      })
      .catch((error: unknown) => {
        if (current()) {
          this.client = undefined
        }
        throw error
      })
    this.client = client
    return client
  }

  async call<M extends Method>(method: M, params: unknown) {
    const connection = this.open()
    const client = await connection
    try {
      if (this.client !== connection) {
        throw new Error('Codex disconnected. Resume this thread to reconnect.')
      }
      const result = await client.call(method, params)
      if (this.client !== connection) {
        throw new Error('Codex disconnected. Resume this thread to reconnect.')
      }
      return result
    } catch (error) {
      throw new Error(understand(error), { cause: error })
    }
  }

  async close() {
    this.closed = true
    const client = this.client
    this.client = undefined
    await client?.then((c) => c.close()).catch(() => {})
  }
}
