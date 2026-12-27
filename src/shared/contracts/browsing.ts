import { z } from 'zod'
import { refSchema, shaSchema, reviewComparison } from './common'

export const diffScope = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('full') }),
  z.object({ kind: z.literal('commit'), sha: shaSchema }),
  reviewComparison,
])
export type DiffScope = z.infer<typeof diffScope>
export const fullPR = { kind: 'full' } as const

export const profileSchema = z.object({
  profileId: z.uuid().optional(),
  host: z.string(),
  login: z.string(),
  name: z.string(),
  gh: z.string(),
})
export type Profile = z.infer<typeof profileSchema>
const strings = z.array(z.string())
export const item = refSchema.extend({
  id: z.string(),
  title: z.string(),
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean(),
  author: z.string(),
  updated: z.string(),
  created: z.string(),
  comments: z.number(),
  checks: z.string().nullable(),
  decision: z.string().nullable(),
  additions: z.number(),
  deletions: z.number(),
  labels: strings,
  requested: strings,
  requestedByMe: strings.optional(),
})
export type ListItem = z.infer<typeof item>
export const inboxPage = z.object({
  items: z.array(item),
  more: z.boolean(),
  coverage: z.string().optional(),
  approxCount: z.number().optional(),
  cursor: z.string().optional(),
})
export type InboxPage = z.infer<typeof inboxPage>

const mergeMethod = z.enum(['merge', 'squash', 'rebase'])
export type MergeMethod = z.infer<typeof mergeMethod>
export const pullSchema = item.extend({
  body: z.string(),
  head: z.string(),
  base: z.string(),
  baseName: z.string(),
  headName: z.string(),
  headRepo: z.string().nullable(),
  changedFiles: z.number(),
  commits: z.number(),
  canPush: z.boolean(),
  canEdit: z.boolean(),
  canMerge: z.boolean(),
  mergeable: z.boolean().nullable(),
  mergeState: z.string(),
  canReview: z.boolean(),
  mergeMethods: z.array(mergeMethod),
  milestone: z.string().nullable(),
  assignees: strings,
  reviewers: strings,
  suggested: strings,
  links: z.array(z.object({ title: z.string(), url: z.string(), number: z.number() })),
})
export type Pull = z.infer<typeof pullSchema>
export const changeStatus = z.enum([
  'modified',
  'added',
  'removed',
  'renamed',
  'copied',
  'changed',
  'unchanged',
])
const entry = z.object({ sha: shaSchema, mode: z.string() })
const changedFile = z.object({
  path: z.string(),
  oldPath: z.string().optional(),
  status: changeStatus,
  additions: z.number(),
  deletions: z.number(),
  blob: z.string(),
  patch: z.string().optional(),
  viewed: z.boolean().optional(),
  previouslyChanged: z.boolean().optional(),
  snapshot: z.object({ before: entry.nullable(), after: entry.nullable() }).optional(),
})
export type ChangedFile = z.infer<typeof changedFile>
export const fileListSchema = z.object({
  files: z.array(changedFile),
  truncated: z.boolean(),
  head: z.string(),
  base: z.string(),
  total: z.number(),
  viewedWarning: z.string().optional(),
  comparison: z
    .object({
      method: z.enum(['compare', 'snapshots']),
      commits: z.number().int().nonnegative().optional(),
    })
    .optional(),
})
export type FileList = z.infer<typeof fileListSchema>
const pair = { before: z.string(), after: z.string() }
export const fileData = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('text'), ...pair }),
  z.object({ kind: z.literal('image'), ...pair }),
  z.object({ kind: z.literal('unavailable'), reason: z.string() }),
])
export type FileData = z.infer<typeof fileData>
export const commitSchema = z.object({
  sha: z.string(),
  message: z.string(),
  author: z.string(),
  date: z.string(),
  url: z.string(),
  parents: strings,
})
export type Commit = z.infer<typeof commitSchema>

const post = z.object({
  id: z.string(),
  dbid: z.number(),
  author: z.string(),
  body: z.string(),
  date: z.string(),
  url: z.string(),
  canEdit: z.boolean(),
  canDelete: z.boolean(),
  kind: z.enum(['issue', 'inline', 'review']),
  state: z.string().optional(),
  commit: z.string().optional(),
  submittedAt: z.string().optional(),
  viewerDidAuthor: z.boolean().optional(),
  reviewId: z.string().optional(),
  diffHunk: z.string().optional(),
})
export type Post = z.infer<typeof post>
const thread = z.object({
  id: z.string(),
  path: z.string(),
  side: z.enum(['LEFT', 'RIGHT']),
  line: z.number().nullable(),
  startLine: z.number().optional(),
  originalLine: z.number().nullable(),
  originalStartLine: z.number().optional(),
  comments: z.array(post),
  resolved: z.boolean(),
  outdated: z.boolean(),
  canResolve: z.boolean(),
  canReopen: z.boolean(),
  resolver: z.string().optional(),
})
export type Conversation = z.infer<typeof thread>
export const activitySchema = z.object({
  posts: z.array(post),
  threads: z.array(thread),
  warnings: strings,
  incompleteReviews: z.boolean().optional(),
})
export type Activity = z.infer<typeof activitySchema>
const check = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  url: z.string().nullable(),
  started: z.string().optional(),
  ended: z.string().optional(),
  summary: z.string().optional(),
  annotationCount: z.number(),
  runId: z.number().optional(),
  jobId: z.number().optional(),
  app: z.string(),
})
export type Check = z.infer<typeof check>
export const annotationSchema = z.object({
  line: z.number(),
  end: z.number(),
  path: z.string(),
  level: z.string(),
  message: z.string(),
  title: z.string(),
})
export type Annotation = z.infer<typeof annotationSchema>
export const checkResult = z.object({ checks: z.array(check), warnings: strings })
export type CheckResult = z.infer<typeof checkResult>
