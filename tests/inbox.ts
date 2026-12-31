import { log } from 'node:console'
import assert from 'node:assert/strict'
import { desktop, eventually } from './desktop'
import { fixture, holdRequest, makeFixture, metrics } from './fixture'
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
    assert.equal(await active.textContent(), '6 pull requests need your attention.')
    assert.equal(await w.locator('.triage-section').count(), 6)
    assert.equal(await w.locator('.triage-row').count(), 6)
    assert.match(await section('Back to me').innerText(), /3 commits · 4 files/)
    await w.evaluate(async () => {
      await document.fonts.ready
    })
    await shot('inbox-queue')
    const allowFiles = await holdRequest(app, 'files')
    await btn(direct.title + ' #' + direct.number).click()
    const overview = w.locator('[data-tab=overview].selected')
    const discussion = w.locator('.overview-main > .timeline')
    await overview.waitFor()
    await discussion.getByText('Please retry.').waitFor()
    assert.equal(await w.locator('[data-tab=discussion]').count(), 0)
    assert.equal(await w.locator('.code-view').count(), 0)
    assert.equal((await metrics(app)).pairReads, 0)
    const description = w.locator('.overview .description')
    assert.ok(
      await description.evaluate((el) => el.closest('.sheet')?.nextElementSibling?.matches('.timeline')),
    )
    await shot('overview-discussion')
    await w.keyboard.press('3')
    const scroll = () => w.locator('.overview').evaluate((el) => el.scrollTop)
    await eventually('jump to discussion', async () => (await scroll()) > 0)
    await overview.waitFor()
    await w.keyboard.press('1')
    await eventually('back to description', async () => (await scroll()) === 0)
    const comment = discussion.locator('.composer textarea')
    const draft = 'Would this also cover the last delivery?'
    await comment.fill(draft)
    await comment.blur()
    await w.keyboard.press('f')
    await w.getByText('Loading files and patches…').waitFor()
    await allowFiles(true)
    await eventually('queue the file filter until the file list arrives', () =>
      w
        .locator('.file-tree input')
        .first()
        .evaluate((el) => el === document.activeElement),
    )
    await w.locator('[data-tab=overview]').click()
    await eventually(
      'restore the unposted PR comment',
      async () => (await comment.inputValue()) === draft,
    )
    await comment.fill('')
    await w.locator('.titlebar').getByRole('button', { name: 'Codex reviews' }).click()
    await w.locator('.inbox-head h1').filter({ hasText: 'Codex reviews' }).waitFor()
    await w.locator('.home').click()
    await btn('Review changes').waitFor()
    await btn('Shortcuts').click()
    const help = w.locator('.shortcut-grid')
    await help.waitFor()
    assert.equal(await help.getByText('Inbox', { exact: true }).count(), 1)
    assert.match(await help.innerText(), /Pin or unpin/)
    assert.match(await help.innerText(), /Focus search/)
    await w.keyboard.press('Escape')
    await help.waitFor({ state: 'detached' })
    await w.locator('.triage-row .pr-main').first().focus()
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
    assert.equal(await active.textContent(), '5 pull requests need your attention.')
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
    await overview.waitFor()
    await discussion.getByText('Please retry.').waitFor()
    await eventually('open replies inline', async () => (await scroll()) > 0)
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
