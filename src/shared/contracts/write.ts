import { z } from 'zod'
import { shaSchema, refSchema, lineSchema, verdictSchema, textBody, uid } from './common'
const loginSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}(?:\/[a-zA-Z0-9_.-]{1,100})?$/)
const id = z.number().int().positive()
const writeSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('submit'),
    head: shaSchema,
    summary: z.string().max(65_000),
    summaryRevision: z.uuid().optional(),
    verdict: verdictSchema,
    draftRevisions: z.array(z.uuid()).max(500),
  }),
  z.object({
    type: z.literal('post'),
    head: shaSchema,
    body: textBody,
    anchor: lineSchema.optional(),
    draft: z.object({ id: z.uuid(), revision: z.uuid() }).optional(),
  }),
  z.object({ type: z.literal('reply'), threadId: uid, body: textBody }),
  z.object({ type: z.literal('resolve'), threadId: uid, resolved: z.boolean() }),
  z.object({
    type: z.literal('changePost'),
    kind: z.enum(['issue', 'inline', 'review']),
    id,
    body: textBody.nullable(),
  }),
  z.object({
    type: z.literal('edit'),
    expected: z.object({ title: z.string(), body: z.string() }),
    title: z.string().trim().min(1).max(255),
    body: z.string().max(65_000),
  }),
  z.object({
    type: z.literal('request'),
    reviewers: z.array(loginSchema).min(1).max(30),
    remove: z.boolean().optional(),
  }),
  z.object({ type: z.literal('ready'), draft: z.boolean() }),
  z.object({ type: z.literal('state'), state: z.enum(['open', 'closed']) }),
  z.object({
    type: z.literal('merge'),
    method: z.enum(['merge', 'squash', 'rebase']),
    baseName: z.string().min(1),
    base: shaSchema,
    head: shaSchema,
    title: z.string().max(255).optional(),
    body: z.string().max(65_000).optional(),
  }),
  z.object({
    type: z.literal('rerun'),
    runId: id,
    jobId: id.optional(),
    head: shaSchema,
    failedOnly: z.boolean().optional(),
  }),
])
export type Write = z.infer<typeof writeSchema>
export const safeWrite = z.object({ ref: refSchema, action: writeSchema })
