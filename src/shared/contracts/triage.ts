import { z } from 'zod'
import { refSchema, reviewComparison, shaSchema } from './common'
import { item } from './browsing'

const sections = ['requested', 'back', 'attention', 'ready', 'waiting', 'snoozed'] as const
export type Section = (typeof sections)[number]
export const sectionTitle: Record<Section, string> = {
  requested: 'Needs my review',
  back: 'Back to me',
  attention: 'Needs attention',
  ready: 'Ready to merge',
  waiting: 'Waiting on others',
  snoozed: 'Snoozed',
}
export const events = ['commit', 'reply', 'complete', 'success', 'approval'] as const
export const eventLabels: Record<(typeof events)[number], string> = {
  commit: 'New commits',
  reply: 'A reply',
  complete: 'Checks finish',
  success: 'Checks pass',
  approval: 'Approval',
}
export const notifyLabels = {
  request: 'Review requests',
  commit: 'New commits after review',
  reply: 'Replies to my feedback',
  failure: 'Failed checks',
  conflict: 'Merge conflicts',
  changes: 'Changes requested',
  approval: 'Approvals',
  ready: 'Ready to merge',
  wake: 'Snoozes ending',
}
export type AlertKind = keyof typeof notifyLabels
export const alertKinds = Object.keys(notifyLabels).filter((k): k is AlertKind =>
  Object.hasOwn(notifyLabels, k),
)
const sectionKeys = z
  .array(z.enum(sections))
  .max(sections.length)
  .refine((a) => new Set(a).size === a.length)
export const triagePreferences = z.object({
  order: sectionKeys.refine((a) => a.length === sections.length),
  hidden: sectionKeys.refine((a) => a.length < sections.length),
  collapsed: sectionKeys,
  badge: z.boolean(),
  alerts: z.array(z.enum(alertKinds)).max(alertKinds.length),
})
export type TriagePreferences = z.infer<typeof triagePreferences>
export const initialTriage: TriagePreferences = {
  order: [...sections],
  hidden: [],
  collapsed: ['waiting', 'snoozed'],
  badge: true,
  alerts: ['request', 'reply', 'failure', 'changes', 'conflict', 'wake'],
}

export const snooze = z.union([
  z.object({ event: z.enum(events) }),
  z.object({ until: z.number().int().positive().max(8_640_000_000_000_000) }),
])
export type Snooze = z.infer<typeof snooze>
export const triageChange = z.union([
  z.object({ ref: refSchema, pin: z.boolean() }),
  z.object({ ref: refSchema, snooze: snooze.nullable() }),
])
export type TriageChange = z.infer<typeof triageChange>
export const reviewStats = z.object({
  commits: z.number().optional(),
  total: z.number(),
  delta: z.object({ additions: z.number(), deletions: z.number() }).optional(),
})
const workItem = item.extend({
  section: z.enum(sections),
  reason: z.string(),
  action: z.enum(['review', 'changes', 'discussion', 'checks', 'overview', 'open', 'wake']),
  head: shaSchema,
  baseline: reviewComparison.optional(),
  stats: reviewStats.optional(),
  pinned: z.boolean(),
  snooze: snooze.optional(),
})
export type WorkItem = z.infer<typeof workItem>
export const workload = z.object({
  items: z.array(workItem),
  synced: z.number().optional(),
  syncing: z.boolean(),
  warning: z.string().optional(),
  error: z.string().optional(),
})
export type Workload = z.infer<typeof workload>

export function actionable(items: Array<WorkItem>, hidden: Array<Section>) {
  return items.filter(
    (i) => i.section !== 'waiting' && i.section !== 'snoozed' && !hidden.includes(i.section),
  ).length
}
