import { once } from 'node:events'
import { createServer } from 'node:https'
import type { ServerOptions } from 'node:https'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { buffer } from 'node:stream/consumers'
import assert from 'node:assert/strict'

export async function loopback(
  options: ServerOptions,
  handle: (req: IncomingMessage, res: ServerResponse, body: Buffer) => Promise<void> | void,
) {
  const server = createServer(options, (req, res) => {
    void buffer(req)
      .then((body) => handle(req, res, body))
      .catch((error: unknown) => {
        res.destroy()
        // Fail the scenario even if the client treats this endpoint as optional.
        process.nextTick(() => {
          throw error
        })
      })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  return { server, host: '127.0.0.1:' + address.port }
}
