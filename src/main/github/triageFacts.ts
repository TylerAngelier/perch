import { z } from 'zod'
import { shaSchema, uid } from '../../shared/contracts/common'
import type { Signal } from '../../shared/contracts/triageState'
import { actor, pageInfo } from './responses'
import { displayReviewer, fields, identity, reviewer, searchNode, toItem } from './inbox'

// The first query establishes membership, including team requests that cannot
// be inferred from a GitHub login. Hydration rechecks the active requests.
export const detailFields = `
 ${fields}
 headRefOid mergeable mergeStateStatus repository{viewerPermission} viewerLatestReviewRequest{id}
 baseRef{branchProtectionRule{requiresApprovingReviews requiresStatusChecks}}
 reviewRequests(first:50){nodes{id}}
 requests:timelineItems(itemTypes:[REVIEW_REQUESTED_EVENT],last:30){
  nodes{... on ReviewRequestedEvent{id createdAt actor{login} requestedReviewer{${identity}}}}
 }
 own:reviews(author:$viewer,states:[APPROVED,COMMENTED,CHANGES_REQUESTED,DISMISSED],last:100){
  nodes{id databaseId viewerDidAuthor submittedAt commit{oid}} pageInfo{hasPreviousPage}
 }
 opinions:latestOpinionatedReviews(first:50){nodes{id state submittedAt} pageInfo{hasNextPage}}
 commits(last:1){nodes{commit{oid statusCheckRollup{contexts(last:1){
   checkRunCount checkRunCountsByState{state count} statusContextCount statusContextCountsByState{state count}
   nodes{... on CheckRun{id completedAt} ... on StatusContext{id createdAt}}
 }}}}}
`

const count = z.object({ count: z.number(), state: z.string() })
const contexts = z.object({
  checkRunCount: z.number(),
  checkRunCountsByState: z.array(count),
  statusContextCount: z.number(),
  statusContextCountsByState: z.array(count),
  nodes: z.array(
    z
      .object({ id: z.string(), completedAt: z.string().nullish(), createdAt: z.string().nullish() })
      .nullable(),
  ),
})
const submitted = z.object({ id: uid, submittedAt: z.string().nullish() })
const previous = z.object({ hasPreviousPage: z.boolean() })
const request = z.object({ id: z.string(), requestedReviewer: reviewer })
export const detail = searchNode.extend({
  headRefOid: shaSchema,
  viewerLatestReviewRequest: z.object({ id: z.string() }).nullish(),
  mergeable: z.string().nullish(),
  mergeStateStatus: z.string().nullish(),
  repository: searchNode.shape.repository.extend({ viewerPermission: z.string().nullish() }),
  baseRef: z
    .object({
      branchProtectionRule: z
        .object({ requiresApprovingReviews: z.boolean(), requiresStatusChecks: z.boolean() })
        .nullable(),
    })
    .nullish(),
  reviewRequests: z.object({ nodes: z.array(request.nullable()), pageInfo }),
  requests: z.object({ nodes: z.array(request.extend({ createdAt: z.string(), actor }).nullable()) }),
  own: z.object({
    nodes: z.array(
      submitted
        .extend({
          databaseId: z.number().nullish(),
          viewerDidAuthor: z.boolean(),
          commit: z.object({ oid: shaSchema }).nullish(),
        })
        .nullable(),
    ),
    pageInfo: previous,
  }),
  opinions: z.object({ nodes: z.array(submitted.extend({ state: z.string() }).nullable()), pageInfo }),
  commits: z.object({
    nodes: z.array(
      z
        .object({
          commit: z.object({
            oid: shaSchema,
            statusCheckRollup: z.object({ state: z.string(), contexts: contexts.nullish() }).nullish(),
          }),
        })
        .nullable(),
    ),
  }),
})
type Detail = z.infer<typeof detail>

const terminal = new Set([
  'SUCCESS',
  'FAILURE',
  'ERROR',
  'ACTION_REQUIRED',
  'CANCELLED',
  'NEUTRAL',
  'SKIPPED',
  'STALE',
  'STARTUP_FAILURE',
  'TIMED_OUT',
  'COMPLETED',
])
function checkFacts(pr: Detail) {
  const commit = pr.commits.nodes[0]?.commit
  const fresh = !!commit && commit.oid === pr.headRefOid
  const rollup = fresh ? commit.statusCheckRollup : undefined
  const c = rollup?.contexts
  const total = c ? c.checkRunCount + c.statusContextCount : 0
  const done = c
    ? [...c.checkRunCountsByState, ...c.statusContextCountsByState].reduce(
        (n, r) => n + (terminal.has(r.state) ? r.count : 0),
        0,
      )
    : 0
  const latest = c?.nodes[0]
  return {
    checks: rollup?.state ?? null,
    checksVerified: fresh && (rollup === null || !!c),
    finished: !!rollup && total > 0 && done === total && terminal.has(rollup.state),
    checkId: latest ? latest.id + '@' + (latest.completedAt || latest.createdAt || '') : undefined,
  }
}

function requestFacts(p: Detail, viewer: string, requested: boolean) {
  const names = p.reviewRequests.nodes
  const direct = names.find((r) => r?.requestedReviewer?.login?.toLowerCase() === viewer)
  const teams = names.filter((r) => r?.requestedReviewer?.slug)
  const matched = teams.find((r) => r?.id === p.viewerLatestReviewRequest?.id)
  const recipient =
    direct || (requested ? matched || (teams.length === 1 ? teams[0] : undefined) : undefined)
  const name = displayReviewer(recipient?.requestedReviewer)
  const events = p.requests.nodes.filter(
    (e) =>
      e &&
      names.some((n) => displayReviewer(n?.requestedReviewer) === displayReviewer(e.requestedReviewer)),
  )
  const current = events.findLast((e) => displayReviewer(e?.requestedReviewer) === name)
  const mine = events.filter(
    (e) =>
      e?.actor?.login?.toLowerCase() === viewer &&
      e ===
        events.findLast(
          (x) => displayReviewer(x?.requestedReviewer) === displayReviewer(e.requestedReviewer),
        ),
  )
  return {
    request: recipient
      ? {
          id: recipient.id,
          at: current ? Date.parse(current.createdAt) : undefined,
          team: direct ? undefined : name,
        }
      : requested && teams.length > 1
        ? { id: 'team', team: 'team' }
        : undefined,
    requestedByMe: mine.map((e) => displayReviewer(e?.requestedReviewer)).filter(Boolean),
  }
}
export function facts(p: Detail, viewer: string, requested: boolean): Signal {
  const login = viewer.toLowerCase()
  const base = toItem(p, login)
  const mine = base.author.toLowerCase() === login
  const rollup = checkFacts(p)
  const rule = p.baseRef?.branchProtectionRule
  const requests = requestFacts(p, login, requested)
  const opinions = p.opinions.nodes
  const approval = opinions
    .filter((n) => n?.state === 'APPROVED' && n.submittedAt)
    .sort((a, b) => Date.parse(b?.submittedAt || '') - Date.parse(a?.submittedAt || ''))[0]
  const historyMissing =
    p.own.pageInfo.hasPreviousPage || p.own.nodes.some((r) => !r || !r.viewerDidAuthor || !r.submittedAt)
  const own = historyMissing
    ? undefined
    : p.own.nodes
        .filter((r) => r?.viewerDidAuthor && r.submittedAt)
        .sort(
          (a, b) =>
            Date.parse(b?.submittedAt || '') - Date.parse(a?.submittedAt || '') ||
            (b?.databaseId || 0) - (a?.databaseId || 0),
        )[0]
  const partial =
    p.reviewRequests.pageInfo.hasNextPage || p.reviewRequests.nodes.some((r) => !r?.requestedReviewer)
  return {
    ...base,
    ...requests,
    ...rollup,
    mine,
    head: p.headRefOid,
    decision: opinions.some((n) => n?.state === 'CHANGES_REQUESTED')
      ? 'CHANGES_REQUESTED'
      : base.decision,
    review: own?.submittedAt
      ? { id: own.id, at: Date.parse(own.submittedAt), commit: own.commit?.oid }
      : undefined,
    approval: approval?.submittedAt
      ? { id: approval.id, at: Date.parse(approval.submittedAt) }
      : undefined,
    mergeable: p.mergeable ?? undefined,
    mergeStatus: p.mergeStateStatus ?? undefined,
    reviewRequired: rule === null ? false : rule?.requiresApprovingReviews,
    checksRequired: rule === null ? false : rule?.requiresStatusChecks,
    canMerge: ['WRITE', 'MAINTAIN', 'ADMIN'].includes(p.repository.viewerPermission || ''),
    incomplete:
      partial ||
      historyMissing ||
      p.opinions.pageInfo.hasNextPage ||
      opinions.some((n) => !n) ||
      (mine && !p.baseRef) ||
      p.reviewDecision === undefined ||
      !rollup.checksVerified ||
      (requested && !requests.request),
  }
}
