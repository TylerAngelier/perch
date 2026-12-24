import { log } from 'node:console'
import assert from 'node:assert/strict'
import { desktop, eventually } from './desktop'
import { fixture, makeFixture, metrics } from './fixture'
import { queueFixture } from './workloadFixture'
import type { Post } from '../src/shared/domain'

await desktop(
  async (w, _dir, app) => {
    const data = makeFixture(4)
    const queue = queueFixture()
    const direct = queue.find((i) => i.action === 'changes')
    assert.ok(direct?.baseline)
    const { reviewId, from } = direct.baseline
    data.pr.repo = direct.repo
    data.pr.title = direct.title
    data.settings.current = null
    data.settings.tabs = []
    data.settings.theme = 'light'
    data.settings.saved = [
      { name: 'Platform reviews', query: 'team-review-requested:cascade/platform' },
      { name: 'Release blockers', query: 'label:blocker' },
    ]
    const date = new Date(Date.now() - 86_400_000).toISOString()
    const review: Post = {
      id: reviewId,
      commit: from,
      author: 'reviewer',
      submittedAt: date,
      viewerDidAuthor: true,
      kind: 'review',
      body: 'Please retry.',
      date,
      dbid: 1,
      state: 'COMMENTED',
      url: '',
      canEdit: false,
      canDelete: false,
    }
    const t = Date.now()
    await fixture(
      app,
      w,
      4,
      data,
      {
        activity: { threads: [], posts: [review], warnings: [] },
        lists: {
          [reviewId]: {
            ...data.data,
            files: data.data.files.slice(0, 4),
            total: 4,
            base: from,
            comparison: { method: 'compare', commits: 3 },
          },
        },
        pairs: data.pairs,
      },
      queue,
    )
    const btn = (name: string) => w.getByRole('button', { name, exact: true })
    const section = (name: string) => w.getByRole('region', { name, exact: true })
    const shot = async (name: string) =>
      w.screenshot({ animations: 'disabled', path: '.local/shots/' + name + '.png' })
    await btn('Review changes').waitFor()
    log('Inbox ready in', Date.now() - t, 'ms including renderer reload')
    const active = w.locator('.triage-count')
    assert.equal(await active.textContent(), '6 actionable')
    assert.equal(await w.locator('.triage-section').count(), 6)
    assert.equal(await w.locator('.triage-row').count(), 6)
    assert.match(await section('Back to me').innerText(), /3 commits · 4 files/)
    await w.evaluate(async () => {
      await document.fonts.ready
    })
    await shot('inbox-queue')
    await btn('Shortcuts').click()
    const help = w.locator('.shortcut-grid')
    await help.waitFor()
    assert.equal(await help.getByText('Inbox', { exact: true }).count(), 1)
    assert.match(await help.innerText(), /Pin or unpin/)
    assert.match(await help.innerText(), /Focus search/)
    await w.keyboard.press('Escape')
    await help.waitFor({ state: 'detached' })
    await w.keyboard.press('j')
    await w.keyboard.press('p')
    await btn('Unpin #182').waitFor()
    await w.keyboard.press('p')
    await btn('Pin #182').waitFor()
    await w.keyboard.press('s')
    await btn('Checks pass').waitFor()
    await shot('inbox-snooze')
    await btn('Checks pass').click()
    await btn('Snooze #182').waitFor({ state: 'hidden' })
    assert.equal(await active.textContent(), '5 actionable')
    await section('Snoozed').locator('h2 button').click()
    await btn('End snooze for #182').click()
    await btn('Snooze #182').click()
    await w.locator('input[type="datetime-local"]').fill('2099-03-04T11:18')
    await btn('Snooze').click()
    await section('Snoozed').getByText('Until custom time').waitFor()
    await btn('End snooze for #182').click()
    await btn('Snooze #182').waitFor()
    await btn('Pinned').click()
    assert.equal(await w.locator('.triage-row').count(), 1)
    await btn('Pinned').click()
    await btn('Inbox settings').click()
    await btn('Move Back to me up').click()
    await w.getByRole('checkbox', { name: 'Waiting on others' }).uncheck()
    await btn('Notifications').click()
    await w.getByRole('checkbox', { name: 'Ready to merge' }).check()
    await shot('inbox-alerts')
    await btn('Save settings').click()
    assert.equal(await w.locator('.triage-section').count(), 5)
    assert.equal(await w.locator('.triage-section').first().getAttribute('aria-label'), 'Back to me')
    const prefs = await w.evaluate(async () => (await window.perch.call('init', undefined)).settings)
    assert.ok(prefs.triage.alerts.includes('ready'))
    assert.deepEqual(prefs.triage.hidden, ['waiting'])
    await w.evaluate(() => (document.documentElement.dataset.theme = 'dark'))
    await shot('inbox-dark')
    await w.setViewportSize({ width: 940, height: 710 })
    assert.ok(await w.locator('.triage-list').evaluate((el) => el.scrollWidth <= el.clientWidth))
    await shot('inbox-narrow')
    await w.keyboard.press('/')
    const search = w.getByLabel('Search pull requests', { exact: true })
    await search.fill('retry policies')
    assert.equal(await w.locator('.triage-row').count(), 1)
    await search.blur()
    await w.keyboard.press('r')
    await w.getByText('Previous feedback', { exact: true }).waitFor()
    await w
      .locator('.review-strip.active .comparison-stats')
      .getByText(/3 commits/)
      .waitFor()
    assert.equal(await w.locator('[data-file]').count(), 4)
    await w.locator('.home').click()
    await search.fill('')
    await btn('View checks').click()
    await w.locator('[data-tab=checks].selected').waitFor()
    await w.locator('.home').click()
    await btn('Read replies').click()
    await w.locator('[data-tab=discussion].selected').waitFor()
    await w.locator('.home').click()
    await btn('Platform reviews').click()
    await eventually(
      'saved filter',
      async () => (await search.inputValue()) === 'team-review-requested:cascade/platform',
    )
    await btn('My pull requests').click()
    await w.locator('.pr-row').first().waitFor()
    await btn('Local drafts').click()
    await w.getByText('No local drafts yet').waitFor()
    const stats = await metrics(app)
    assert.ok(
      !stats.calls.some((c) => ['start', 'prompt', 'codexVersion', 'publish', 'viewed'].includes(c)),
    )
    log(
      'Keyboard triage, pin, event and custom snooze, section settings, notifications, direct comparison, checks, replies and legacy views passed',
    )
    const first = queue[0]
    assert.ok(first)
    const many = Array.from({ length: 1250 }, (_, n) => ({
      ...first,
      id: 'pr-' + n,
      number: n + 1,
      title: 'Request ' + n,
      pinned: false,
    }))
    const start = Date.now()
    await fixture(app, w, 4, data, undefined, many)
    await w.locator('.triage-row').first().waitFor()
    const elapsed = Date.now() - start
    const step = Date.now()
    for (let i = 0; i < 32; i++) {
      await w.keyboard.press('j')
    }
    const selected = w.locator('.triage-row.selected .pr-title')
    await selected.filter({ hasText: 'Request 32' }).waitFor()
    const count = await w.locator('.triage-row').count()
    assert.ok(count < 50)
    log(
      '1,250 inbox items rendered in',
      elapsed,
      'ms with',
      count,
      'mounted rows. 32 keyboard moves in',
      Date.now() - step,
      'ms.',
    )
    await w.locator('.triage-list').evaluate((el) => (el.scrollTop = el.scrollHeight))
    await w.getByText('Request 1249', { exact: true }).waitFor()
    await w.keyboard.press('k')
    await selected.filter({ hasText: 'Request 31' }).waitFor()
  },
  undefined,
  { synthetic: true },
)
