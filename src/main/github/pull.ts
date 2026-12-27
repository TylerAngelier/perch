import { z } from 'zod'
import {
  decode,
  pullDetails,
  metadata,
  repository,
  commitRow,
  postRow,
  pageInfo,
  inlinePosts,
  threadRow,
} from './responses'
import type { GitHubHTTP } from './http'
import { GitHubError, pullPath, repoPath, login, issuePath } from './http'
import type { Ref, Pull, Commit, MergeMethod, Post, Conversation, Activity } from '../../shared/domain'
import { isSubmittedReviewState } from '../../shared/reviews'
import { message } from '../system'

type ReviewVisibility = 'all' | 'submitted'
const extra = `viewerCanUpdate reviewDecision mergeStateStatus
  suggestedReviewers{reviewer{login}}
  commits(last:1){nodes{commit{statusCheckRollup{state}}}}
  closingIssuesReferences(first:50){nodes{title number url}}
  latestReviews(first:60){nodes{author{login} state}}`
export async function pull(
  api: GitHubHTTP,
  ref: Ref,
  visibility: ReviewVisibility = 'all',
): Promise<Pull> {
  const [pr, meta] = await Promise.all([
    api.get(pullPath(ref)).then((raw) => decode(pullDetails, raw, 'pull request')),
    api
      .pr(ref, extra)
      .then((raw) => decode(metadata, raw, 'pull request metadata'))
      .catch(() => null),
  ])
  if (pr.number !== ref.number || pr.base.repo.full_name.toLowerCase() !== ref.repo.toLowerCase()) {
    throw new Error('Unexpected GitHub pull request.')
  }
  const repo = pr.base.repo
  const author = login(pr.user)
  const owner = author.toLowerCase() === api.auth
  let permissions = repo.permissions,
    settings = repo
  if (!permissions || repo.allow_squash_merge === undefined) {
    settings = await api
      .get(repoPath(ref))
      .then((raw) => decode(repository, raw, 'repository'))
      .catch(() => repo)
    permissions = settings.permissions || permissions
  }
  const canPush = Boolean(permissions?.push || permissions?.maintain || permissions?.admin)
  const methods: Array<MergeMethod> = []
  if (settings.allow_merge_commit !== false) {
    methods.push('merge')
  }
  if (settings.allow_squash_merge !== false) {
    methods.push('squash')
  }
  if (settings.allow_rebase_merge !== false) {
    methods.push('rebase')
  }
  const requested: Array<string> = [
    ...(pr.requested_reviewers || []).map(login),
    ...(pr.requested_teams || []).map((t) => ref.repo.split('/')[0] + '/' + t.slug),
  ]
  return {
    ...ref,
    repo: repo.full_name,
    id: pr.node_id,
    title: pr.title,
    body: pr.body || '',
    author,
    state: pr.merged ? 'merged' : pr.state,
    draft: !!pr.draft,
    created: pr.created_at,
    updated: pr.updated_at,
    head: pr.head.sha,
    base: pr.base.sha,
    baseName: pr.base.ref,
    headName: pr.head.ref,
    headRepo: pr.head.repo?.full_name || null,
    additions: pr.additions,
    deletions: pr.deletions,
    changedFiles: pr.changed_files,
    commits: pr.commits,
    comments: pr.comments + pr.review_comments,
    checks: meta?.commits?.nodes[0]?.commit?.statusCheckRollup?.state || null,
    decision: meta?.reviewDecision || null,
    canEdit: meta?.viewerCanUpdate ?? (owner || canPush),
    canMerge: canPush,
    canPush: canPush && pr.head.repo?.full_name === repo.full_name,
    canReview: !owner,
    mergeable: pr.mergeable ?? null,
    mergeState: meta?.mergeStateStatus || String(pr.mergeable_state || 'unknown').toUpperCase(),
    mergeMethods: methods,
    labels: pr.labels.map((l) => l.name),
    assignees: pr.assignees.map(login),
    milestone: pr.milestone?.title || null,
    requested,
    suggested: (meta?.suggestedReviewers || [])
      .map((v) => v.reviewer?.login)
      .filter((name): name is string => Boolean(name)),
    reviewers: (meta?.latestReviews?.nodes || [])
      .filter((v) => visibility === 'all' || isSubmittedReviewState(v.state))
      .map((v) => login(v.author) + ' · ' + v.state.toLowerCase().replaceAll('_', ' ')),
    links: meta?.closingIssuesReferences?.nodes || [],
  }
}
export async function commits(api: GitHubHTTP, ref: Ref): Promise<Array<Commit>> {
  const rows = decode(
    z.array(commitRow),
    await api.pages(pullPath(ref) + '/commits', undefined, 250),
    'commits',
  )
  return rows.map((r) => ({
    sha: r.sha,
    message: r.commit.message,
    author: login(r.author || r.commit.author),
    date: r.commit.author?.date || '',
    url: r.html_url,
    parents: r.parents.map((p) => p.sha),
  }))
}
const postFields = 'id databaseId author{login} body createdAt url viewerCanUpdate viewerCanDelete'
const inlineFields = postFields + ' state diffHunk originalCommit{oid} pullRequestReview{id}'
const threadFields = `id path diffSide line startLine originalLine originalStartLine isOutdated isResolved viewerCanResolve viewerCanUnresolve resolvedBy{login}
 comments(first:20){nodes{${inlineFields}} pageInfo{hasNextPage endCursor}}`
function post(p: z.infer<typeof postRow>, kind: Post['kind']): Post {
  return {
    kind,
    id: p.id,
    dbid: p.databaseId,
    author: login(p.author),
    body: p.body || '',
    date: p.createdAt,
    url: p.url,
    canEdit: !!p.viewerCanUpdate,
    canDelete: !!p.viewerCanDelete,
    state: p.state ?? undefined,
    commit: p.originalCommit?.oid || p.commit?.oid,
    submittedAt: p.submittedAt ?? undefined,
    viewerDidAuthor: p.viewerDidAuthor,
    reviewId: p.pullRequestReview?.id,
    diffHunk: p.diffHunk ?? undefined,
  }
}
const activityPage = z.object({ nodes: z.array(z.unknown()), pageInfo })
export async function activity(
  api: GitHubHTTP,
  ref: Ref,
  visibility: ReviewVisibility = 'all',
): Promise<Activity> {
  let incompleteReviews = false
  const warnings: Array<string> = []
  const threads: Array<Conversation> = [],
    posts: Array<Post> = []
  const read = async (name: 'reviews' | 'comments' | 'reviewThreads', fields: string, n: number) => {
    let cursor: string | null | undefined = null
    for (let i = 0; i < 50; i++) {
      const result = decode(
        z.record(z.string(), z.unknown()),
        await api.pr(
          ref,
          `${name}(first:${n},after:$cursor){nodes{${fields}} pageInfo{hasNextPage endCursor}}`,
          ',$cursor:String',
          { cursor },
        ),
        name,
      )
      const batch: z.infer<typeof activityPage> = decode(activityPage, result[name], name)
      for (const raw of batch.nodes) {
        if (raw === null) {
          continue
        }
        if (name !== 'reviewThreads') {
          const item = post(decode(postRow, raw, 'comment'), name === 'comments' ? 'issue' : 'review')
          if (visibility === 'all' || item.kind === 'issue' || isSubmittedReviewState(item.state)) {
            posts.push(item)
          }
          continue
        }
        const node = decode(threadRow, raw, 'review thread')
        const th: Conversation = {
          id: node.id,
          path: node.path,
          side: node.diffSide,
          line: node.line,
          startLine: node.startLine || undefined,
          originalLine: node.originalLine,
          originalStartLine: node.originalStartLine || undefined,
          resolved: node.isResolved,
          outdated: node.isOutdated,
          canResolve: node.viewerCanResolve,
          canReopen: node.viewerCanUnresolve,
          resolver: node.resolvedBy?.login ?? undefined,
          comments: node.comments.nodes.filter((c) => c !== null).map((c) => post(c, 'inline')),
        }
        threads.push(th)
        let info = node.comments.pageInfo
        const visited = new Set<string>()
        while (info.hasNextPage) {
          if (!info.endCursor || visited.has(info.endCursor)) {
            throw new Error('Invalid discussion cursor.')
          }
          visited.add(info.endCursor)
          const { node: next } = decode(
            z.object({ node: z.object({ comments: inlinePosts }) }),
            await api.graphql(
              `query($id:ID!,$cursor:String!){node(id:$id){... on PullRequestReviewThread{comments(first:100,after:$cursor){nodes{${inlineFields}} pageInfo{hasNextPage endCursor}}}}}`,
              { id: node.id, cursor: info.endCursor },
            ),
            'discussion replies',
          )
          th.comments.push(...next.comments.nodes.filter((c) => c !== null).map((c) => post(c, 'inline')))
          info = next.comments.pageInfo
        }
      }
      if (!batch.pageInfo.hasNextPage) {
        return
      }
      cursor = batch.pageInfo.endCursor
    }
    if (name === 'reviews') {
      incompleteReviews = true
    }
    warnings.push(
      'Some ' + name + ' could not be displayed. Open the PR on GitHub for the full conversation.',
    )
  }
  const jobs = [
    read('reviewThreads', threadFields, 35),
    read('comments', postFields, 100),
    read('reviews', postFields + ' state commit{oid} submittedAt viewerDidAuthor', 80),
  ]
  const results = await Promise.allSettled(jobs)
  for (const [i, r] of results.entries()) {
    if (r.status === 'rejected') {
      warnings.push(['Inline threads', 'Comments', 'Reviews'][i] + ' · ' + message(r.reason))
    }
  }
  if (results.every((r) => r.status === 'rejected')) {
    throw new Error(warnings.join('\n'))
  }
  // A submitted thread can contain the viewer's pending replies on any page.
  // Require each comment's own state, even when the reviews query was incomplete.
  const visibleThreads =
    visibility === 'all'
      ? threads
      : threads.flatMap((thread) => {
          const comments = thread.comments.filter((c) => c.state === 'SUBMITTED')
          return comments.length ? [{ ...thread, comments }] : []
        })
  return {
    threads: visibleThreads,
    posts: posts.sort((a, b) => a.date.localeCompare(b.date)),
    warnings,
    ...(incompleteReviews || results[2]?.status === 'rejected' ? { incompleteReviews: true } : null),
  }
}

export const editPath = (ref: Ref, kind: 'issue' | 'inline', id: number) =>
  repoPath(ref) + (kind === 'issue' ? '/issues' : '/pulls') + '/comments/' + id
export function decodeComment(raw: unknown) {
  const r = z
    .object({ id: z.number().positive(), html_url: z.url({ protocol: /^https$/ }) })
    .safeParse(raw)
  if (!r.success) {
    throw new GitHubError(0, 'Could not confirm the posted comment.', true)
  }
  return { id: r.data.id, url: r.data.html_url }
}
export function generalComment(api: GitHubHTTP, ref: Ref, body: string) {
  return api.write(issuePath(ref) + '/comments', 'POST', { body }).then((raw) => decodeComment(raw))
}
