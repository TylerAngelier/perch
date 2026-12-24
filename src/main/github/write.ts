import { z } from 'zod'
import { shaSchema, urlFor } from '../../shared/domain'
import type { Ref } from '../../shared/domain'
import type { Write } from '../../shared/contracts/write'
import type { ReviewRemote } from '../application/publisher'
import { anchorBody } from '../domain/review'
import { GitHubError, pullPath, repoPath } from './http'
import type { GitHubHTTP } from './http'
import { activity, editPath, generalComment, decodeComment } from './pull'
import { decode, workflow } from './responses'

// A 2xx alone cannot identify the review. Preserve drafts on an ambiguous write.
const reviewReceipt = z.object({
  id: z.number().int().positive(),
  html_url: z.url({ protocol: /^https$/ }),
  commit_id: shaSchema.optional(),
  state: z.string().optional(),
  user: z.object({ login: z.string() }).optional(),
})

const submittedState = {
  APPROVE: 'APPROVED',
  COMMENT: 'COMMENTED',
  REQUEST_CHANGES: 'CHANGES_REQUESTED',
}
const pendingReviews = z.object({
  reviews: z.object({ nodes: z.array(z.object({ author: z.object({ login: z.string() }).nullable() })) }),
})
export function githubWrites(api: GitHubHTTP): ReviewRemote {
  return {
    auth: api.auth,
    requireHead: (ref, head, allowClosed) => api.requireHead(ref, head, allowClosed),
    async pending(ref) {
      const data = await api.pr(ref, 'reviews(first:10,states:[PENDING]){nodes{author{login}}}')
      return decode(pendingReviews, data, 'pending reviews').reviews.nodes.some(
        (r) => r.author?.login.toLowerCase() === api.auth,
      )
    },
    async submit(ref, data) {
      const receipt = reviewReceipt.safeParse(await api.write(pullPath(ref) + '/reviews', 'POST', data))
      const url = receipt.success ? new URL(receipt.data.html_url) : null
      if (
        !receipt.success ||
        !url ||
        url.username ||
        url.password ||
        (url.origin + url.pathname).toLowerCase() !== urlFor(ref, api.host).toLowerCase() ||
        (url.hash && url.hash !== '#pullrequestreview-' + receipt.data.id) ||
        (receipt.data.user && receipt.data.user.login.toLowerCase() !== api.auth) ||
        (receipt.data.state !== undefined && receipt.data.state !== submittedState[data.event]) ||
        (receipt.data.commit_id && receipt.data.commit_id !== data.commit_id)
      ) {
        throw new GitHubError(0, 'Could not confirm the submitted review.', true)
      }
      return receipt.data.html_url
    },
    perform: (ref, action) => perform(api, ref, action),
  }
}
async function perform(api: GitHubHTTP, ref: Ref, a: Exclude<Write, { type: 'submit' }>) {
  const p = pullPath(ref)
  switch (a.type) {
    case 'post': {
      if (!a.anchor) {
        const post = await generalComment(api, ref, a.body)
        return { message: 'Comment posted', url: post.url }
      }
      const result = await api.write(p + '/comments', 'POST', {
        body: a.body,
        commit_id: a.head,
        ...anchorBody(a.anchor),
      })
      return { message: 'Inline comment posted', url: decodeComment(result).url }
    }
    case 'reply':
    case 'resolve': {
      const thread = (await activity(api, ref)).threads.find((t) => t.id === a.threadId)
      if (!thread) {
        throw new Error('Could not find this discussion on this PR.')
      }
      if (a.type === 'reply') {
        await api.graphql(
          'mutation($id:ID!,$text:String!){addPullRequestReviewThreadReply(input:{pullRequestReviewThreadId:$id,body:$text}){comment{id}}}',
          { id: a.threadId, text: a.body },
        )
        return { message: 'Reply posted' }
      }
      const mutation = a.resolved ? 'resolveReviewThread' : 'unresolveReviewThread'
      await api.graphql(`mutation($id:ID!){${mutation}(input:{threadId:$id}){thread{isResolved}}}`, {
        id: thread.id,
      })
      return { message: a.resolved ? 'Discussion resolved' : 'Discussion reopened' }
    }
    case 'changePost': {
      const act = await activity(api, ref)
      const post = [...act.posts, ...act.threads.flatMap((t) => t.comments)].find(
        (c) => c.kind === a.kind && c.dbid === a.id,
      )
      if (!post || post.author.toLowerCase() !== api.auth) {
        throw new Error('You can only change your own comments on this PR.')
      }
      if (a.kind === 'review') {
        if (a.body === null) {
          throw new Error('Published reviews cannot be deleted.')
        }
        await api.write(p + '/reviews/' + a.id, 'PUT', { body: a.body })
      } else {
        await api.write(
          editPath(ref, a.kind, a.id),
          a.body === null ? 'DELETE' : 'PATCH',
          a.body === null ? undefined : { body: a.body },
        )
      }
      return { message: a.body === null ? 'Comment removed' : 'Comment updated' }
    }
    case 'request': {
      const owner = ref.repo.slice(0, ref.repo.indexOf('/'))
      const reviewers = a.reviewers.filter((r) => !r.includes('/'))
      const team_reviewers = a.reviewers
        .filter((r) => r.includes('/'))
        .map((r) => {
          if (r.slice(0, r.indexOf('/')).toLowerCase() !== owner.toLowerCase()) {
            throw new Error('Team must belong to ' + owner)
          }
          return r.slice(r.indexOf('/') + 1)
        })
      await api.write(p + '/requested_reviewers', a.remove ? 'DELETE' : 'POST', {
        reviewers,
        team_reviewers,
      })
      return { message: a.remove ? 'Review request removed' : 'Review requested' }
    }
    case 'edit': {
      const current = decode(
        z.object({ title: z.string(), body: z.string().nullable() }),
        await api.get(p),
        'PR text',
      )
      if (current.title !== a.expected.title || (current.body || '') !== a.expected.body) {
        throw new Error('The PR was edited on GitHub. Copy your edits and refresh before saving.')
      }
      await api.write(p, 'PATCH', { title: a.title, body: a.body })
      return { message: 'Pull request updated' }
    }
    case 'ready': {
      const pull = decode(z.object({ node_id: z.string().min(1) }), await api.get(p), 'PR identity')
      const mutation = a.draft ? 'convertPullRequestToDraft' : 'markPullRequestReadyForReview'
      await api.graphql(
        `mutation($id:ID!){${mutation}(input:{pullRequestId:$id}){pullRequest{isDraft}}}`,
        { id: pull.node_id },
      )
      return { message: a.draft ? 'Converted to draft' : 'Ready for review' }
    }
    case 'state':
      await api.write(p, 'PATCH', { state: a.state })
      return { message: a.state === 'closed' ? 'Pull request closed' : 'Pull request reopened' }
    case 'merge': {
      const pull = await api.requireHead(ref, a.head)
      if (pull.base.ref !== a.baseName || pull.base.sha !== a.base) {
        throw new Error('The target branch changed. Refresh and verify the new base before merging.')
      }
      if (pull.draft) {
        throw new Error('Mark the pull request ready for review first.')
      }
      const result = await api.write(p + '/merge', 'PUT', {
        sha: a.head,
        merge_method: a.method,
        commit_title: a.title || undefined,
        commit_message: a.body || undefined,
      })
      const merge = z.object({ merged: z.boolean(), message: z.string().optional() }).safeParse(result)
      if (!merge.success) {
        throw new GitHubError(0, 'Could not confirm the merge.', true)
      }
      if (!merge.data.merged) {
        throw new Error(merge.data.message || 'GitHub did not merge this pull request.')
      }
      return { message: 'Merged into ' + pull.base.ref }
    }
    case 'rerun': {
      await api.requireHead(ref, a.head)
      const run = decode(
        workflow,
        await api.get(repoPath(ref) + '/actions/runs/' + a.runId),
        'workflow run',
      )
      if (
        run.head_sha !== a.head &&
        !(run.pull_requests || []).some((pr) => pr.number === ref.number && pr.head?.sha === a.head)
      ) {
        throw new Error('This workflow is from a different revision.')
      }
      if (a.jobId) {
        const job = decode(
          z.object({ run_id: z.number() }),
          await api.get(repoPath(ref) + '/actions/jobs/' + a.jobId),
          'workflow job',
        )
        if (job.run_id !== a.runId) {
          throw new Error('Check does not match the current run.')
        }
      }
      const path = a.jobId
        ? 'jobs/' + a.jobId + '/rerun'
        : 'runs/' + a.runId + (a.failedOnly ? '/rerun-failed-jobs' : '/rerun')
      await api.write(repoPath(ref) + '/actions/' + path, 'POST', {})
      return { message: 'Rerun requested' }
    }
  }
}
