import { extension } from './surface'
import type { Bridge, Result } from '../shared/contracts/ipc'
declare global {
  interface Window {
    perch: Bridge
  }
}
export type { Result }
export const call: Bridge['call'] = (method, arg) => (extension?.bridge ?? window.perch).call(method, arg)
export const listen: Bridge['listen'] = (callback) => (extension?.bridge ?? window.perch).listen(callback)
export const err = (e: unknown) => (e instanceof Error ? e.message : String(e))
