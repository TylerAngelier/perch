import manifest from '../../../package.json' with { type: 'json' }
import {
  gen,
  sync,
  tryPromise,
  never,
  scoped,
  provide,
  catchCause,
  runFork,
  runPromise,
  timeout,
} from 'effect/Effect'
import { interrupt } from 'effect/Fiber'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { layer } from '@effect/platform-node/NodeServices'
import type { Rpc, Method } from './protocol'
import { decodeRpc } from './protocol'
import type { handleRequest } from './approvals'
import { homedir } from 'node:os'
import { makeCodexAppServerPatchedProtocol } from '../../../vendor/t3/client/protocol.ts'
import type {
  CodexAppServerPatchedProtocol,
  CodexAppServerIncomingRequest,
} from '../../../vendor/t3/client/protocol.ts'
import {
  makeChildStdio,
  makeStderrTail,
  makeTerminationError,
} from '../../../vendor/t3/client/_internal/stdio.ts'
import { CodexAppServerRequestError } from '../../../vendor/t3/client/errors.ts'
import { cleanEnv, executable, message, redact } from '../system'

export type Handlers = {
  notification: (method: string, params: unknown) => void
  request: (request: CodexAppServerIncomingRequest) => ReturnType<typeof handleRequest>
  terminated: (reason: string) => void
}
export type Client = {
  call: Rpc
  close: () => Promise<void>
}
export async function connect(handlers: Handlers, githubHost?: string): Promise<Client> {
  let closing = false,
    ended = false
  const { promise: ready, resolve, reject } = Promise.withResolvers<CodexAppServerPatchedProtocol>()
  function died(e: unknown) {
    if (ended || closing) {
      return
    }
    ended = true
    const reason = redact(message(e)).slice(0, 600)
    reject(new Error(reason))
    handlers.terminated(reason)
  }
  const start = gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const proc = yield* spawner.spawn(
      ChildProcess.make(
        executable('codex'),
        ['app-server', '--stdio', '-c', 'thread_unload_delay_secs=0'],
        {
          cwd: homedir(),
          env: { ...cleanEnv(), ...(githubHost ? { GH_HOST: githubHost } : null) },
          shell: false,
          forceKillAfter: '3 seconds',
        },
      ),
    )
    const stderr = yield* makeStderrTail(proc.stderr)
    const transport = yield* makeCodexAppServerPatchedProtocol({
      stdio: makeChildStdio(proc, stderr.awaitDrained),
      terminationError: makeTerminationError(proc, stderr.read),
      onNotification: (n) => sync(() => handlers.notification(n.method, n.params)),
      onRequest: (req) =>
        tryPromise({
          try: () => handlers.request(req),
          catch: (e) => CodexAppServerRequestError.internalError(redact(message(e)).slice(0, 300)),
        }),
      onTermination: (e) => sync(() => died(e)),
    })
    resolve(transport)
    return yield* never
  })
  const fiber = runFork(
    start.pipe(
      scoped,
      provide(layer),
      catchCause((cause) =>
        sync(() =>
          died(
            new Error(
              'Could not start the Codex CLI. Check codex login and your installation. ' + String(cause),
            ),
          ),
        ),
      ),
    ),
  )
  const close = async () => {
    if (closing) {
      return
    }
    closing = true
    await runPromise(interrupt(fiber))
  }
  try {
    const transport = await ready
    async function request(method: string, params?: unknown) {
      if (closing || ended) {
        throw new Error('Codex disconnected. Resume this thread to reconnect.')
      }
      try {
        return await runPromise(transport.request(method, params).pipe(timeout('60 seconds')))
      } catch (error) {
        throw new Error(redact(message(error)).slice(0, 1000), { cause: error })
      }
    }
    await request('initialize', {
      clientInfo: { name: 'perch', version: manifest.version, title: 'Perch' },
      capabilities: { experimentalApi: true },
    })
    await runPromise(transport.notify('initialized'))
    async function call<M extends Method>(method: M, params: unknown) {
      return decodeRpc(method, await request(method, params))
    }
    return { call, close }
  } catch (error) {
    await close()
    throw error
  }
}
