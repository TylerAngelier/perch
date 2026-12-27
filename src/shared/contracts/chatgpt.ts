import type { Operation } from './ipc'
import { z } from 'zod'
import { shaSchema } from './common'

export const chatAction = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('link'), head: shaSchema, replace: z.boolean().optional() }),
  z.strictObject({ type: z.literal('resume'), id: z.uuid() }),
  z.strictObject({ type: z.literal('forget'), id: z.uuid() }),
])
export type ChatAction = z.infer<typeof chatAction>

// Only these review operations cross the plugin boundary. In particular there is
// no subprocess, checkout, editor, approval, or generic Electron IPC capability.
export const panelTools = {
  perch_read: [
    'hosts',
    'init',
    'index',
    'inbox',
    'pull',
    'activity',
    'commits',
    'workload',
    'syncInbox',
    'reviewSummary',
    'files',
    'directory',
    'readSource',
    'investigate',
    'pair',
    'checks',
    'annotations',
    'jobLog',
    'local',
    'getText',
  ],
  perch_save: [
    'settings',
    'seen',
    'triage',
    'draft',
    'drop',
    'summary',
    'saveText',
    'position',
    'switchHost',
  ],
  perch_viewed: ['viewed'],
  perch_publish: ['publish'],
} as const satisfies Record<string, ReadonlyArray<Operation>>
export type PanelTool = keyof typeof panelTools
export type PanelMethod = (typeof panelTools)[PanelTool][number]
export function panelTool(method: Operation) {
  for (const [name, methods] of Object.entries(panelTools)) {
    if (methods.some((m) => m === method)) {
      return name
    }
  }
  throw new Error('This action is only available in the standalone Perch app.')
}
