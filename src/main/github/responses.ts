import { z } from 'zod'
import { changeStatus, shaSchema, repoName } from '../../shared/domain'

// Only decode fields Perch consumes. Public GitHub and Enterprise add fields
// independently. Never include the raw payload in an error or log message.
export function decode<T>(schema: z.ZodType<T>, raw: unknown, resource: string): T {
  const result = schema.safeParse(raw)
  if (!result.success) {
    const path = result.error.issues[0]?.path.join('.')
    throw new Error('GitHub returned an invalid ' + resource + (path ? ' (' + path + ')' : '') + '.')
  }
  return result.data
}

export const account = z.object({ login: z.string().min(1), name: z.string().nullish() })
export const actor = z.object({ login: z.string().nullish(), name: z.string().nullish() }).nullish()
export const pageInfo = z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullish() })
export const rollup = z.object({
  nodes: z.array(
    z
      .object({ commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullish() }) })
      .nullable(),
  ),
})
export const repository = z.object({
  full_name: repoName,
  permissions: z
    .object({
      push: z.boolean().optional(),
      maintain: z.boolean().optional(),
      admin: z.boolean().optional(),
    })
    .optional(),
  allow_merge_commit: z.boolean().optional(),
  allow_squash_merge: z.boolean().optional(),
  allow_rebase_merge: z.boolean().optional(),
})
const branch = z.object({ sha: shaSchema, ref: z.string().min(1) })
export const revision = z.object({
  number: z.number().int().positive(),
  node_id: z.string().min(1),
  head: branch.extend({ repo: repository.nullable() }),
  base: branch.extend({ repo: repository }),
  state: z.enum(['open', 'closed']),
  user: account,
  changed_files: z.number().int().nonnegative(),
  draft: z.boolean().default(false),
})
export const pullDetails = revision.extend({
  title: z.string(),
  body: z.string().nullable(),
  merged: z.boolean().optional(),
  created_at: z.string(),
  updated_at: z.string(),
  additions: z.number(),
  deletions: z.number(),
  commits: z.number(),
  comments: z.number(),
  review_comments: z.number(),
  requested_reviewers: z.array(actor).optional(),
  requested_teams: z.array(z.object({ slug: z.string() })).optional(),
  labels: z.array(z.object({ name: z.string() })),
  assignees: z.array(actor),
  milestone: z.object({ title: z.string() }).nullish(),
  mergeable: z.boolean().nullish(),
  mergeable_state: z.string().nullish(),
})
export const metadata = z.object({
  viewerCanUpdate: z.boolean().optional(),
  reviewDecision: z.string().nullish(),
  mergeStateStatus: z.string().nullish(),
  commits: rollup.optional(),
  suggestedReviewers: z.array(z.object({ reviewer: actor })).nullish(),
  latestReviews: z.object({ nodes: z.array(z.object({ author: actor, state: z.string() })) }).optional(),
  closingIssuesReferences: z
    .object({ nodes: z.array(z.object({ title: z.string(), url: z.string(), number: z.number() })) })
    .optional(),
})
export const commitRow = z.object({
  sha: shaSchema,
  html_url: z.string(),
  author: actor,
  parents: z.array(z.object({ sha: shaSchema })),
  commit: z.object({
    message: z.string(),
    author: z.object({ name: z.string().nullish(), date: z.string().nullish() }).nullish(),
  }),
})
export const fileRow = z.object({
  filename: z.string(),
  previous_filename: z.string().optional(),
  status: changeStatus,
  additions: z.number(),
  deletions: z.number(),
  sha: z.string(),
  patch: z.string().nullish(),
})
export const views = z.object({
  files: z
    .object({
      nodes: z.array(z.object({ path: z.string(), viewerViewedState: z.string() })),
      pageInfo,
    })
    .nullish(),
})
export const postRow = z.object({
  id: z.string(),
  databaseId: z.number(),
  author: actor,
  body: z.string().nullish(),
  createdAt: z.string(),
  url: z.string(),
  viewerCanUpdate: z.boolean().default(false),
  viewerCanDelete: z.boolean().default(false),
  state: z.string().nullish(),
  originalCommit: z.object({ oid: z.string() }).nullish(),
  submittedAt: z.string().nullish(),
  viewerDidAuthor: z.boolean().optional(),
  pullRequestReview: z.object({ id: z.string() }).nullish(),
  commit: z.object({ oid: z.string() }).nullish(),
  diffHunk: z.string().nullish(),
})
export const inlinePosts = z.object({ nodes: z.array(postRow.nullable()), pageInfo })
export const threadRow = z.object({
  id: z.string(),
  path: z.string(),
  diffSide: z.enum(['LEFT', 'RIGHT']),
  line: z.number().nullable(),
  startLine: z.number().nullish(),
  originalLine: z.number().nullable(),
  originalStartLine: z.number().nullish(),
  isResolved: z.boolean(),
  isOutdated: z.boolean(),
  viewerCanResolve: z.boolean(),
  viewerCanUnresolve: z.boolean(),
  resolvedBy: actor,
  comments: inlinePosts,
})
export const checkRun = z.object({
  id: z.number(),
  name: z.string(),
  status: z.string().optional(),
  conclusion: z.string().nullish(),
  details_url: z.string().nullish(),
  html_url: z.string().nullish(),
  started_at: z.string().nullish(),
  completed_at: z.string().nullish(),
  app: z.object({ slug: z.string().optional(), name: z.string().optional() }).nullish(),
  output: z
    .object({
      title: z.string().nullish(),
      summary: z.string().nullish(),
      text: z.string().nullish(),
      annotations_count: z.number().optional(),
    })
    .nullish(),
})
export const statusRow = z.object({
  id: z.number(),
  context: z.string(),
  state: z.string(),
  target_url: z.string().nullish(),
  created_at: z.string(),
  updated_at: z.string(),
  creator: actor,
  description: z.string().nullish(),
})
export const annotationRow = z.object({
  path: z.string(),
  start_line: z.number(),
  end_line: z.number(),
  annotation_level: z.string(),
  title: z.string().nullish(),
  message: z.string(),
})
export const workflow = z.object({
  head_sha: shaSchema,
  pull_requests: z
    .array(z.object({ number: z.number(), head: z.object({ sha: shaSchema }).nullish() }))
    .nullish(),
})
