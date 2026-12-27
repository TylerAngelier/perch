import { z } from 'zod'
import { item } from './browsing'
import { shaSchema, uid } from './common'
import { reviewStats, snooze } from './triage'

const event = z.object({ id: z.string(), at: z.number() })
// Store only facts used by the queue. Bodies, patches and comment text stay out of this snapshot.
export const signal = item.extend({
  head: shaSchema,
  mine: z.boolean(),
  request: z
    .object({ id: z.string(), team: z.string().optional(), at: z.number().optional() })
    .optional(),
  review: z.object({ id: uid, at: z.number(), commit: shaSchema.optional() }).optional(),
  latestReply: event.optional(),
  reply: event.extend({ pending: z.boolean() }).optional(),
  approval: event.optional(),
  mergeable: z.string().optional(),
  mergeStatus: z.string().optional(),
  canMerge: z.boolean(),
  reviewRequired: z.boolean().optional(),
  checksRequired: z.boolean().optional(),
  checksVerified: z.boolean(),
  finished: z.boolean(),
  checkId: z.string().optional(),
  incomplete: z.boolean(),
  stats: reviewStats.optional(),
})
export type Signal = z.infer<typeof signal>
const marker = z.object({
  nodeId: z.string(),
  pinned: z.boolean(),
  snoozed: z
    .object({
      condition: snooze,
      at: z.number(),
      head: shaSchema,
      reply: z.string().optional(),
      approval: z.string().optional(),
      checks: z.string().nullable(),
      finished: z.boolean(),
      checksVerified: z.boolean(),
      checkId: z.string().optional(),
    })
    .optional(),
})
export type Marker = z.infer<typeof marker>

export const queueState = z.object({
  scope: z.string(),
  poll: z.int().nonnegative().optional(),
  appliedPoll: z.int().nonnegative().optional(),
  synced: z.number().optional(),
  since: z.number().optional(),
  items: z.array(signal),
  marks: z.record(z.string(), marker),
  seen: z.record(z.string(), z.number()),
  warning: z.string().optional(),
})
export type QueueState = z.infer<typeof queueState>
