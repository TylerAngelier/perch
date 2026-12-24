import { pollDelay } from '../src/main/application/inboxSync'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defer, project, sortItems, wakes } from '../src/main/domain/triage'
import {
  freshQueue,
  reconcile,
  releaseTimers,
  updateMark,
  workloadView,
} from '../src/main/domain/workload'
import {
  alertKinds,
  initialTriage,
  triageChange,
  triagePreferences,
  workload,
} from '../src/shared/contracts/triage'
import { signal, queueState } from '../src/shared/contracts/triageState'
import type { Signal } from '../src/shared/contracts/triageState'
import { queueFixture } from './workloadFixture'

const head = 'a'.repeat(40),
  other = 'b'.repeat(40)
const t = Date.parse('2026-05-04T12:01:00Z')
const item = signal.parse({
  ...queueFixture()[0],
  head,
  updated: new Date(t - 2000).toISOString(),
  created: new Date(t - 6000).toISOString(),
  mine: false,
  canMerge: false,
  checksVerified: true,
  finished: true,
  incomplete: false,
})
const mine: Signal = {
  ...item,
  mine: true,
  canMerge: true,
  mergeStatus: 'CLEAN',
  mergeable: 'MERGEABLE',
  decision: 'APPROVED',
}
const review = { id: 'r', at: t - 50, commit: head }
const request = { id: 'req', at: t - 10 }
const reply = { id: 'reply', at: t + 20, pending: true }
const prefs = { ...initialTriage, alerts: alertKinds }

await test('inbox prioritizes follow-up, requests and waiting, with one placement per PR', () => {
  const team = { ...request, team: 'acme/review' }
  assert.match(project({ ...item, request: team }).reason, /@acme\/review/)
  assert.equal(project({ ...item, request }).section, 'requested')
  assert.equal(project({ ...item, review }).section, 'waiting')
  assert.equal(project({ ...item, review, request }).section, 'back')
  assert.equal(project({ ...item, review, request: { ...team, at: review.at - 1 } }).section, 'requested')
  assert.equal(project({ ...item, review, reply }).action, 'discussion')
  assert.equal(project({ ...item, review, reply: { ...reply, pending: false } }).section, 'waiting')
  assert.equal(project({ ...item, review, reply: { ...reply, at: review.at - 2 } }).section, 'waiting')
  const next = project({ ...item, review, request, reply, head: other })
  assert.equal(next.section, 'back')
  assert.equal(next.action, 'changes')
  assert.deepEqual(next.baseline, { kind: 'since-review', reviewId: 'r', from: head })
  assert.match(next.reason, /requested again/)
  assert.match(next.reason, /Replied/)
  assert.equal(project({ ...item, review: { ...review, commit: undefined } }).baseline, undefined)
  const queue = freshQueue('host')
  reconcile(
    queue,
    [item, item, { ...item, review, head: other }, { ...item, number: 57, state: 'merged' }],
    prefs,
    t,
    t,
  )
  assert.deepEqual(
    workload.parse(workloadView(queue, t, false)).items.map((i) => i.action),
    ['changes'],
  )
})

await test('authored PRs never show readiness on incomplete, stale, draft or conflicting evidence', () => {
  assert.equal(project(mine).section, 'ready')
  for (const change of [
    { canMerge: false },
    { draft: true },
    { incomplete: true },
    { mergeStatus: undefined },
    { mergeStatus: 'BLOCKED' },
    { mergeable: 'UNKNOWN' },
    { checksVerified: false },
    { checks: null },
    { checks: 'PENDING' },
    { finished: false },
    { decision: null },
    { decision: 'REVIEW_REQUIRED' },
  ]) {
    assert.equal(project({ ...mine, ...change }).section, 'waiting', JSON.stringify(change))
  }
  assert.equal(
    project({
      ...mine,
      decision: null,
      reviewRequired: false,
      checksRequired: false,
      checks: null,
      finished: false,
      requested: [],
    }).section,
    'ready',
  )
  const fail = project({
    ...mine,
    checks: 'FAILURE',
    decision: 'CHANGES_REQUESTED',
    mergeable: 'CONFLICTING',
  })
  assert.equal(fail.section, 'attention')
  assert.equal(fail.action, 'checks')
  assert.match(fail.reason, /Checks failed · Merge conflicts · Changes requested/)
  assert.equal(project({ ...mine, mergeStatus: 'DIRTY' }).section, 'attention')
  assert.equal(project({ ...mine, decision: 'CHANGES_REQUESTED' }).section, 'attention')
  const queue = freshQueue('scope')
  reconcile(queue, [mine], prefs, t, t)
  assert.equal(workloadView(queue, t, false, 'Offline').items[0]?.section, 'waiting')
  assert.equal(workloadView(queue, t + 960_000, false).items[0]?.section, 'waiting')
})

await test('snoozes require an actual new event, current checks, or an elapsed custom time', () => {
  const pending = { ...item, finished: false, checks: 'PENDING' }
  for (const event of ['commit', 'approval', 'reply', 'success', 'complete'] as const) {
    assert.equal(wakes(item, defer(item, { event }, t), t + 5000), false)
  }
  const failed = { ...item, checks: 'FAILURE' }
  assert.equal(wakes({ ...item, head: other }, defer(item, { event: 'commit' }, t), t + 1), true)
  assert.equal(wakes({ ...item, reply }, defer(item, { event: 'reply' }, t), t + 100), true)
  assert.equal(wakes({ ...item, approval: reply }, defer(item, { event: 'approval' }, t), t + 100), true)
  assert.equal(
    wakes({ ...item, approval: request }, defer(item, { event: 'approval' }, t), t + 100),
    false,
  )
  const complete = defer(pending, { event: 'complete' }, t)
  const success = defer(pending, { event: 'success' }, t)
  assert.equal(wakes({ ...failed, finished: false }, complete, t + 1), false)
  assert.equal(wakes(failed, complete, t + 1), true)
  assert.equal(wakes(failed, success, t + 1), false)
  assert.equal(wakes({ ...item, checksVerified: false }, success, t + 1), false)
  assert.equal(wakes(item, success, t + 1), true)
  assert.equal(
    wakes(
      { ...item, checkId: 'new' },
      defer({ ...item, checkId: 'old' }, { event: 'complete' }, t),
      t + 1,
    ),
    true,
  )
  assert.throws(() => defer(item, { until: t - 1 }, t), /future/)
  const after = defer(item, { until: t + 100 }, t)
  assert.equal(wakes(item, after, t + 99), false)
  assert.equal(wakes(item, after, t + 100), true)
})

await test('pins survive snoozing, a restart and timer expiry while offline', () => {
  const state = freshQueue('all')
  reconcile(state, [mine], prefs, t, t)
  updateMark(state, triageChange.parse({ ref: mine, pin: true }), t)
  updateMark(state, { ref: mine, snooze: { until: t + 200 } }, t)
  const restored = queueState.parse(structuredClone(state))
  assert.equal(workloadView(restored, t, false).items[0]?.section, 'snoozed')
  assert.equal(releaseTimers(restored, t + 100, prefs).changed, false)
  assert.equal(releaseTimers(restored, t + 200, prefs).notices[0]?.event.kind, 'wake')
  assert.equal(releaseTimers(restored, t + 300, prefs).changed, false)
  const row = workloadView(restored, t + 300, false, 'Offline').items[0]
  assert.ok(row?.pinned)
  assert.equal(row?.section, 'waiting')
  assert.ok(sortItems(row, project(item)) < 0)
  updateMark(restored, { ref: mine, pin: false }, t + 400)
  assert.deepEqual(restored.marks, {})
  assert.throws(() => updateMark(state, { ref: { ...mine, number: 200 }, pin: true }, t), /no longer/)
})

await test('pins and snoozes follow the PR node across a rename without leaking to a reused name', () => {
  const state = freshQueue('renames')
  reconcile(state, [item], prefs, t, t)
  updateMark(state, { ref: item, pin: true }, t)
  updateMark(state, { ref: item, snooze: { until: t + 200 } }, t)
  const next = { ...item, repo: 'example/renamed' }
  const replacement = { ...item, id: 'new-node' }
  reconcile(state, [replacement, next], prefs, t + 1, t + 2)
  const rows = workloadView(state, t + 2, false).items
  const moved = rows.find((row) => row.id === item.id)
  const fresh = rows.find((row) => row.id === replacement.id)
  assert.ok(moved?.pinned && moved.section === 'snoozed')
  assert.ok(fresh && !fresh.pinned && fresh.section !== 'snoozed')
  reconcile(state, [{ ...next, state: 'merged' }, replacement], prefs, t + 3, t + 4)
  assert.deepEqual(state.marks, {})
})
await test('notifications suppress historical results, overlapping polls, restarts and muted events', () => {
  const state = freshQueue('all')
  const old = { ...item, request }
  assert.deepEqual(reconcile(state, [old], prefs, t, t + 10), [])
  const late = { ...old, id: 'late', number: 15 }
  assert.deepEqual(reconcile(state, [old, late], prefs, t + 20, t + 25), [])
  const response = { ...item, reply }
  assert.equal(reconcile(state, [response, response], prefs, t + 30, t + 35)[0]?.event.kind, 'reply')
  const restored = queueState.parse(structuredClone(state))
  assert.deepEqual(reconcile(restored, [response], prefs, t + 40, t + 42), [])
  assert.deepEqual(reconcile(restored, [old], prefs, t + 50, t + 51), [])
  assert.deepEqual(reconcile(restored, [response], prefs, t + 60, t + 61), [])
  const newer = { ...response, review, head: other }
  assert.deepEqual(reconcile(restored, [newer], { ...prefs, alerts: [] }, t + 70, t + 71), [])
  assert.deepEqual(reconcile(restored, [newer], prefs, t + 80, t + 81), [])
  updateMark(restored, { ref: item, snooze: { event: 'commit' } }, t + 100)
  assert.deepEqual(reconcile(restored, [item], prefs, t + 90, t + 110), [])
  assert.equal(reconcile(restored, [item], prefs, t + 120, t + 130)[0]?.event.kind, 'wake')
  assert.deepEqual(reconcile(restored, [item], prefs, t + 140, t + 150), [])
})

await test('section ordering requires a permutation and at least one visible section', () => {
  assert.ok(triagePreferences.safeParse({ ...prefs, order: [...prefs.order].reverse() }).success)
  assert.ok(!triagePreferences.safeParse({ ...prefs, order: prefs.order.map(() => 'ready') }).success)
  assert.ok(!triagePreferences.safeParse({ ...prefs, hidden: prefs.order }).success)
})
await test('adaptive polling favors in-flight CI and backs off offline or idle', () => {
  assert.equal(pollDelay([{ ...mine, checks: 'PENDING', finished: false }], 0, 7), 60_000)
  assert.equal(pollDelay([mine], 0, 0), 120_000)
  assert.equal(pollDelay([mine], 0, 7), 300_000)
  assert.equal(pollDelay([], 0, 0), 300_000)
  assert.equal(pollDelay([mine], 1, 0), 30_000)
  assert.equal(pollDelay([mine], 10, 0), 900_000)
})

await test('same-head reruns release snoozes, but restored check visibility only establishes the baseline', () => {
  for (const event of ['complete', 'success'] as const) {
    const state = freshQueue('all')
    const done = { ...item, checkId: 'stable' }
    reconcile(state, [{ ...item, finished: false, checks: null, checksVerified: false }], prefs, t, t)
    updateMark(state, { ref: item, snooze: { event } }, t + 1)
    assert.deepEqual(reconcile(state, [done], prefs, t + 2, t + 2), [])
    assert.equal(workloadView(state, t + 2, false).items[0]?.section, 'snoozed')
    reconcile(state, [{ ...done, checks: 'PENDING', finished: false }], prefs, t + 4, t + 4)
    assert.equal(reconcile(state, [done], prefs, t + 6, t + 6)[0]?.event.kind, 'wake')
  }
})

await test('resolving unknown initial checks and merge states establishes a quiet baseline', () => {
  const state = freshQueue('all')
  reconcile(state, [{ ...mine, checksVerified: false, incomplete: true }], prefs, t, t)
  assert.deepEqual(reconcile(state, [{ ...mine, checks: 'FAILURE' }], prefs, t + 1, t + 1), [])
  const otherState = freshQueue('all')
  reconcile(otherState, [{ ...mine, mergeStatus: 'UNKNOWN' }], prefs, t, t)
  assert.deepEqual(reconcile(otherState, [mine], prefs, t + 2, t + 2), [])
  assert.equal(
    reconcile(otherState, [{ ...mine, checks: 'FAILURE' }], prefs, t + 3, t + 3)[0]?.event.kind,
    'failure',
  )
})
