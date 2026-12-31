import assert from 'node:assert/strict'
import { log } from 'node:console'
import { desktop, eventually } from './desktop'
import { fixture, holdRequest, head, makeFixture, metrics, nameFor } from './fixture'
import type { Activity, FileList, Post } from '../src/shared/domain'

await desktop(
  async (w, _dir, app) => {
    const data = makeFixture(4)
    const [first] = data.data.files
    const path = nameFor(0),
      pair = data.pairs[path]
    assert.ok(first && pair?.kind === 'text')
    const from = 'bd31456'.padEnd(40, 'c')
    const before = pair.after.replace('delay10 = 5000', 'delay10 = 2000')
    const patch = '@@ -10 +10 @@\n-export const delay10 = 2000\n+export const delay10 = 5000'
    const reverted = 'src/reverted.ts'
    const list: FileList = {
      base: from,
      head,
      files: [
        { ...first, patch, additions: 1, deletions: 1, previouslyChanged: true },
        {
          ...first,
          path: reverted,
          patch: '@@ -1 +1 @@\n-const delay = 1000\n+const delay = 100',
          additions: 1,
          deletions: 1,
          previouslyChanged: true,
        },
      ],
      total: 2,
      truncated: false,
      comparison: { method: 'compare', commits: 3 },
    }
    const review: Post = {
      kind: 'review',
      id: 'PRR_5',
      dbid: 5,
      author: 'reviewer',
      viewerDidAuthor: true,
      submittedAt: new Date(Date.now() - 7_200_000).toISOString(),
      date: '2026-01-01',
      state: 'CHANGES_REQUESTED',
      commit: from,
      body: 'Please address the retry delay before merging.',
      url: '',
      canEdit: false,
      canDelete: false,
    }
    const earlier = {
      ...review,
      id: 'PRR_2',
      dbid: 2,
      commit: '2'.repeat(40),
      submittedAt: new Date(Date.now() - 86_400_000).toISOString(),
    }
    const rebased = { ...earlier, id: 'PRR_3', dbid: 3, commit: '3'.repeat(40) }
    const activity: Activity = {
      posts: [
        { ...review, id: 'own', kind: 'issue', body: 'Delete this fixture comment', canDelete: true },
        review,
        rebased,
        earlier,
        { ...earlier, id: 'PRR_1', dbid: 1, commit: '1'.repeat(40) },
      ],
      warnings: [],
      threads: [
        {
          id: 'thread',
          path,
          side: 'RIGHT',
          line: null,
          originalLine: 10,
          outdated: true,
          resolved: false,
          canResolve: false,
          canReopen: false,
          comments: [
            {
              ...review,
              id: 'comment',
              kind: 'inline',
              reviewId: review.id,
              body: 'Can we increase the timeout?',
            },
          ],
        },
      ],
    }
    const lists = {
      PRR_5: list,
      PRR_3: {
        ...list,
        base: rebased.commit,
        comparison: { method: 'snapshots' as const },
        total: 1,
        files: [
          {
            ...first,
            patch: undefined,
            snapshot: {
              before: { mode: '100644', sha: rebased.commit },
              after: { mode: '100755', sha: head },
            },
          },
        ],
      },
      PRR_2: {
        ...list,
        base: earlier.commit,
        files: [],
        total: 0,
        comparison: { method: 'snapshots' as const },
      },
    }
    await fixture(app, w, 4, data, {
      activity,
      lists,
      pairs: {
        [path]: { ...pair, before },
        [reverted]: { kind: 'text', before: 'const delay = 1000\n', after: 'const delay = 100\n' },
      },
    })
    const button = (name: string) => w.getByRole('button', { name, exact: true })
    const choose = async (text: string) => {
      await button('Choose comparison').click()
      await w.getByRole('menuitem').filter({ hasText: text }).click()
    }
    await button('Review changes').waitFor()
    await w
      .getByText(/3 commits ·/)
      .first()
      .waitFor()
    assert.match(await w.locator('.review-strip').innerText(), /3 commits · 2 files/)
    await w.screenshot({ path: '.local/shots/review-offer.png' })
    await button('Dismiss review changes').click()
    await button('Review changes').waitFor({ state: 'hidden' })
    await choose('Since my last review')
    await button('Previous feedback · 1').click()
    await w.getByText('Code changed', { exact: true }).waitFor()
    assert.equal(await w.getByRole('checkbox', { name: 'Viewed ' + path }).count(), 0)
    assert.equal(await w.locator('[data-file]').count(), 2)
    const gutter = (file: string, line: number, side: string) =>
      w
        .locator('diffs-container')
        .filter({ has: w.locator('.diff-heading[data-path="' + file + '"]') })
        .locator('[data-column-number="' + line + '"][data-line-type="change-' + side + '"]')
        .first()
    const old = gutter(path, 10, 'deletion')
    await old.waitFor()
    await w.screenshot({ path: '.local/shots/since-review.png' })
    await button('Previous feedback · 1').click()
    await w.keyboard.press('v')
    await old.click()
    assert.equal(await button('Comment').isDisabled(), true)
    await button('Private note').click()
    await w.locator('.draft-editor textarea').fill('My private historical note')
    await button('Save note').click()
    await w.locator('.inlay .draft-card.note').waitFor()
    await gutter(reverted, 1, 'addition').click()
    assert.equal(await button('Comment').isDisabled(), true)
    await button('Clear selection').click()
    await gutter(path, 10, 'addition').click()
    await button('Comment').click()
    await w.locator('.draft-editor textarea').fill('Valid current line')
    await button('Add to review').click()
    await w.locator('.inlay .draft-card:not(.note)').waitFor()
    const saved = await metrics(app)
    assert.equal(saved.drafts[0]?.noteComparison?.from, from)
    assert.equal(saved.drafts[1]?.head, head)
    assert.equal(saved.drafts[1]?.anchor?.side, 'RIGHT')
    assert.equal(saved.drafts[1]?.code, 'export const delay10 = 5000')
    assert.ok(
      !saved.calls.some((c) => ['viewed', 'start', 'prompt', 'codexVersion', 'publish'].includes(c)),
    )
    await w.getByRole('button', { name: /^Finish review/ }).click()
    await w.getByText(/applies to the entire PR/).waitFor()
    await button('Preview review').click()
    assert.doesNotMatch(await w.getByRole('dialog').innerText(), /My private historical note/)
    await button('Back').click()
    await button('Save and close').click()
    await button('Full PR').click()
    await w.getByRole('checkbox', { name: 'Viewed ' + path }).waitFor()
    assert.equal(await w.locator('.inlay .draft-card.note').count(), 0)
    await choose('3333333')
    await w.getByText(/Comparing file snapshots/).waitFor()
    await w.getByText('100644 → 100755').waitFor()
    await gutter(path, 10, 'addition').waitFor()
    assert.equal(await w.locator('.inlay .draft-card.note').count(), 0)
    await choose('2222222')
    await w.getByText('No changes since this review').waitFor()
    await choose('1111111')
    await w.getByText('Missing review commit').waitFor()
    await button('Full PR').click()
    await choose('Since my last review')
    await button('Re-review with Codex').click()
    await button('Start Codex review').waitFor()
    assert.ok(!(await metrics(app)).calls.includes('start'))
    await button('Start Codex review').click()
    const prompt = w.getByLabel('Message Codex')
    assert.match(await prompt.inputValue(), /Keep the assessment private/)
    assert.deepEqual((await metrics(app)).prompts, [])
    await w.screenshot({ path: '.local/shots/review-codex.png' })
    await w.setViewportSize({ width: 940, height: 710 })
    await w.screenshot({ path: '.local/shots/review-narrow.png' })
    for (const selector of ['.diff-toolbar', '.review-strip']) {
      assert.ok(await w.locator(selector).evaluate((el) => el.scrollWidth <= el.clientWidth))
    }
    await button('Send message').click()
    await eventually('synthetic re-review prompt', async () => (await metrics(app)).prompts.length === 1)
    const sent = await metrics(app)
    assert.ok(
      sent.prompts[0]?.includes(from) &&
        sent.prompts[0].includes(head) &&
        sent.prompts[0].includes('PRR_5'),
    )
    assert.doesNotMatch(sent.prompts[0] || '', /My private historical note/)
    assert.deepEqual(sent.published, [])
    await w.locator('.toggle-chat').click()
    await w.keyboard.press('3')
    const comment = w.locator('#post-own')
    await comment.waitFor()
    const release = await holdRequest(app, 'publish')
    await comment.getByRole('button', { name: /Actions for/ }).click()
    await w.getByRole('menuitem', { name: 'Delete comment' }).click()
    await w.getByRole('dialog').getByRole('button', { name: 'Delete comment' }).click()
    await comment.waitFor({ state: 'detached' })
    await release(false)
    await comment.waitFor()
    await w.getByText('Simulated write failure').first().waitFor()
    log('Deletion hidden before acknowledgement, then restored on failure')
    log(
      'Review comparisons, previous feedback, current anchors, historical notes and explicit Codex re-review passed',
    )
  },
  undefined,
  { synthetic: true },
)
