import { contextBridge, ipcRenderer } from 'electron'
import { eventSchema } from '../shared/contracts/session'
import { parseReply } from '../shared/contracts/ipc'
import type { Bridge } from '../shared/contracts/ipc'

const bridge: Bridge = {
  async call(method, arg) {
    const result: unknown = await ipcRenderer.invoke('perch:call', method, arg)
    if (!result || typeof result !== 'object' || !('ok' in result)) {
      throw new Error('Invalid IPC response.')
    }
    if (result.ok !== true) {
      throw new Error(
        'error' in result && typeof result.error === 'string' ? result.error : 'Action failed.',
      )
    }
    return parseReply(method, 'value' in result ? result.value : undefined)
  },
  listen(callback) {
    const receive = (_: unknown, event: unknown) => callback(eventSchema.parse(event))
    ipcRenderer.on('perch:event', receive)
    return () => {
      ipcRenderer.off('perch:event', receive)
    }
  },
}
contextBridge.exposeInMainWorld('perch', bridge)
