import { z } from 'zod'
import { refSchema, draftSchema, verdictSchema, filePath, shaSchema } from './common'

export const threadLink = z.object({
  id: z.string(),
  continuedFrom: z.string().optional(),
  title: z.string(),
  head: z.string(),
  created: z.number(),
  updated: z.number(),
  archived: z.boolean(),
})
export type ThreadLink = z.infer<typeof threadLink>
export const workspace = refSchema.extend({
  path: z.string(),
  head: z.string(),
  branch: z.string().nullable(),
  updated: z.number(),
  created: z.number(),
  pinned: z.boolean(),
  closedSince: z.number().optional(),
})
export type Workspace = z.infer<typeof workspace>
export const workspaceInfo = workspace.extend({
  modified: z.array(z.string()),
  commits: z.number(),
  busy: z.boolean(),
  safe: z.boolean(),
  reason: z.string(),
  bytes: z.number().optional(),
  error: z.string().optional(),
})
export type WorkspaceInfo = z.infer<typeof workspaceInfo>
export const positionSchema = z.object({
  path: filePath,
  offset: z.number().finite(),
  line: z
    .object({
      number: z.number().int().positive(),
      side: z.enum(['additions', 'deletions']).optional(),
      viewportOffset: z.number().finite(),
    })
    .optional(),
})
export type DiffPosition = z.infer<typeof positionSchema>
const draft = draftSchema.extend({
  // Keep Markdown indentation and trailing line breaks exactly as stored.
  body: z
    .string()
    .max(65_536)
    .refine((body) => !!body.trim()),
  id: z.string(),
  origin: z.enum(['you', 'codex']),
  created: z.number(),
})
export type Draft = z.infer<typeof draft>
// The original ID is the first revision, including drafts saved by older versions.
export const draftRevision = (d: Draft) => d.revision ?? d.id
export const localState = z.object({
  drafts: z.object({
    comments: z.array(draft),
    summary: z.string(),
    verdict: verdictSchema,
    summaryHead: z.string().optional(),
    summaryRevision: z.uuid().optional(),
  }),
  threads: z.array(threadLink),
  active: z.string().nullable(),
  workspace: workspace.nullable(),
  selectedFile: z.string().optional(),
  unread: z.number().optional(),
  positions: z.record(z.string(), positionSchema).optional(),
  unsent: z.record(z.string(), z.string()).optional(),
})
export type PRLocal = z.infer<typeof localState>
export const emptyLocal: PRLocal = {
  drafts: { comments: [], summary: '', verdict: 'COMMENT' },
  threads: [],
  active: null,
  workspace: null,
}
export const linkedReview = refSchema.extend({
  id: z.uuid(),
  head: shaSchema,
  updated: z.number().int().nonnegative(),
})
export type LinkedReview = z.infer<typeof linkedReview>
export const indexItem = refSchema.extend({
  chats: z.array(linkedReview).optional(),
  title: z.string(),
  count: z.number(),
  threads: z.number(),
  threadTitles: z.array(z.string()),
  activeThread: z.string().optional(),
  lastMessage: z.number().optional(),
  hasWorkspace: z.boolean(),
  updated: z.number(),
  seenAt: z.string().optional(),
})
export type PRIndexItem = z.infer<typeof indexItem>

export const workspacePreview = z.object({
  revision: z.string(),
  head: z.string(),
  tree: z.string(),
  branch: z.string(),
  patch: z.string(),
  truncated: z.boolean(),
  status: z.string(),
  base: z.string(),
})
export type WorkspacePreview = z.infer<typeof workspacePreview>
