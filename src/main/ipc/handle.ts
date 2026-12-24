import { operations } from '../../shared/contracts/ipc'
import type { Operation, Params, Result } from '../../shared/contracts/ipc'

type ServiceMethod = Exclude<Operation, 'hosts' | 'switchHost'>
export type Handlers = { [K in ServiceMethod]: (payload: unknown) => Result<K> | Promise<Result<K>> }
export function handle<K extends ServiceMethod>(
  method: K,
  run: (args: Params<K>) => Result<K> | Promise<Result<K>>,
) {
  return (payload: unknown) => run(operations[method].input.parse(payload))
}

export function dispatcher(routes: Handlers) {
  const known = (name: string): name is ServiceMethod => Object.hasOwn(routes, name)
  return async (name: string, payload: unknown) => {
    if (!known(name)) {
      throw new Error('Unknown action.')
    }
    return routes[name](payload)
  }
}
