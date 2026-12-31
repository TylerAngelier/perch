import { log } from 'node:console'
import assert from 'node:assert/strict'
import type { Page, Locator } from 'playwright-core'
import { desktop, bounds, eventually } from './desktop'
import { fixture, holdRequest, metrics, nameFor, openFiles } from './fixture'
const count = 750
const btn = (w: Page | Locator, name: string) => w.getByRole('button', { name, exact: true })
await desktop(
  async (w, _dir, app) => {
    const elapsed = await fixture(app, w, count)
    log('First rendered header for', count + 5, 'files after', elapsed, 'ms')
    await eventually('visible file hydration', async () => (await metrics(app)).pairReads > 0)
    const n = await w.locator('diffs-container').count()
    log('DOM file count', n, 'file reads', (await metrics(app)).pairReads)
    assert.ok(n > 0 && n < 45)
    assert.ok((await metrics(app)).pairReads < 45)
    const path = nameFor(count - 1)
    await w.screenshot({ path: '.local/shots/large.png' })
    await btn(w, 'Search across files  ⌘F').click()
    await w.getByPlaceholder('Search', { exact: true }).waitFor()
    log(
      'Search boxes',
      await w
        .locator('input:visible')
        .evaluateAll((es) =>
          es.map((e) => [e.getAttribute('placeholder'), e.getAttribute('aria-label')]).slice(0, 10),
        ),
    )
    await w.keyboard.type('endOfCascade')
    assert.equal(await w.getByPlaceholder('Search', { exact: true }).inputValue(), 'endOfCascade')
    assert.equal(await w.getByPlaceholder('Filter files').inputValue(), '')
    const target = w.locator('.diff-heading[data-path="' + path + '"]')
    log('Target', await target.count(), (await metrics(app)).pairReads)
    await target.waitFor({ timeout: 6000 })
    await w.screenshot({ path: '.local/shots/largeSearch.png' })
    await w.keyboard.press('Enter')
    await w.keyboard.press('Escape')
    const file = w.locator('diffs-container').filter({ has: target })
    await file.locator('[data-column-number="10"]').first().waitFor()
    await w.getByPlaceholder('Search', { exact: true }).waitFor({ state: 'hidden' })
    log('Scrolled to result', await w.locator('.code-view').evaluate((e) => e.scrollTop))
    assert.ok((await metrics(app)).pairReads < 45)
    const option = async (name: string) => {
      await btn(w, 'Diff options').click()
      await w.getByRole('menuitem', { name, exact: true }).click()
      if (await w.getByRole('menu').isVisible()) {
        await btn(w, 'Diff options').click()
      }
    }
    const jump = async (path: string) => {
      const filter = w.getByPlaceholder('Filter files')
      await filter.fill(path.slice(path.lastIndexOf('/') + 1))
      await w.locator('[data-file="' + path + '"]').click()
      const target = w.locator('.diff-heading[data-path="' + path + '"]')
      await target.waitFor()
      await filter.fill('')
      await filter.blur()
      return w.locator('diffs-container').filter({ has: target })
    }
    await jump(path)
    await option('Show full file context')
    await file.locator('[data-column-number="39"]').first().waitFor()
    await option('Show full file context')
    await file.locator('[data-column-number="39"]').first().waitFor({ state: 'detached' })
    const deleted = file.locator('[data-column-number="10"][data-line-type="change-deletion"]').first()
    await deleted.click()
    await btn(w.locator('.selection'), 'Comment').click()
    await btn(w.locator('.draft-editor'), 'Cancel').click()
    await w.keyboard.press('s')
    await w.locator('.diff-toolbar .selected').filter({ hasText: 'Split' }).waitFor()
    await w.keyboard.press('s')
    await w.locator('.diff-toolbar .selected').filter({ hasText: 'Unified' }).waitFor()
    const navigation = await jump(nameFor(0))
    const selectedLine = (line: number) =>
      navigation.locator('[data-selected-line][data-line="' + line + '"]').first()
    await btn(w, 'Next hunk  N').click()
    await selectedLine(10).waitFor()
    await btn(w, 'Next hunk  N').click()
    await selectedLine(70).waitFor()
    await btn(w, 'Previous hunk  P').click()
    await selectedLine(10).waitFor()
    log('Full context, left-side line comments, split and hunk shortcuts')
    await jump('media/dot.png')
    const images = w.locator('.images')
    await images.waitFor()
    await images.getByText('Before · 1 × 1').waitFor()
    await btn(images, 'Wipe').click()
    await images.locator('input[type=range]').focus()
    await w.keyboard.press('ArrowRight')
    assert.equal(await images.locator('input[type=range]').inputValue(), '51')
    await w.screenshot({ path: '.local/shots/images.png' })
    await jump('media/samples.bin')
    await w.getByText('Binary file', { exact: false }).first().waitFor()
    await jump('src/spacing.ts')
    await option('Ignore whitespace')
    await w.getByText('Only whitespace changed', { exact: false }).first().waitFor()
    await jump('src/policy.ts')
    await w.getByText('Renamed without content changes', { exact: false }).first().waitFor()
    await w.locator('.diff-heading.folded[data-path="package-lock.json"]').waitFor()
    await option('Ignore whitespace')
    log('Image comparison, binary file, renamed path, generated fold, whitespace')
    const measure = async (center: string, label: string, expectedOffset: number, expectedY?: number) => {
      const target = w.locator('.diff-heading[aria-busy=false][data-path="' + center + '"]')
      const row = w
        .locator('diffs-container')
        .filter({ has: target })
        .locator('[data-column-number="10"]')
        .first()
      await row.waitFor()
      const selected = w.locator('.tree-line.selected [data-file]').first()
      await eventually('position of ' + center + ' after ' + label, async () => {
        // Reload starts with the old persisted value. Also wait for the
        // hydrated row itself, without Playwright scrolling it into view.
        const saved = (await metrics(app)).position
        if (
          saved?.path !== center ||
          Math.abs(saved.offset - expectedOffset) >= 3 ||
          !(await w.locator('.tree-line.selected [data-file="' + center + '"]').isVisible())
        ) {
          return false
        }
        const position = await row.boundingBox()
        const view = await bounds(w.locator('.code-view'))
        return (
          !!position &&
          (expectedY === undefined || Math.abs(position.y - view.y - expectedY) < 3) &&
          (await row.evaluate((el) => getComputedStyle(el).pointerEvents !== 'none'))
        )
      }).catch(async (error: unknown) => {
        log('Position at timeout', {
          expectedOffset,
          expectedY,
          saved: (await metrics(app)).position,
          selected: await selected.getAttribute('data-file', { timeout: 500 }).catch(() => null),
          row: await row.boundingBox({ timeout: 500 }).catch(() => null),
          viewport: await w.locator('.code-view').boundingBox(),
        })
        throw error
      })
      const viewport = await bounds(w.locator('.code-view'))
      const offset = Math.round((await bounds(row)).y - viewport.y)
      const active = await selected.getAttribute('data-file', { timeout: 1200 })
      const saved = (await metrics(app)).position
      log(label, offset, active, saved)
      assert.equal(active, center)
      assert.equal(saved?.path, center)
      return offset
    }
    // Each click collapses the current diff. The next file must reach the
    // top and become the saved selection without another explicit jump.
    const first = 374
    await jump(nameFor(first))
    const reject = await holdRequest(app, 'viewed')
    await w.keyboard.press('v')
    await w.locator('.tree-line.selected [data-file="' + nameFor(first + 1) + '"]').waitFor()
    await w.getByText('1 / 755 viewed').first().waitFor()
    await w.keyboard.press('v')
    await w.locator('.tree-line.selected [data-file="' + nameFor(first + 2) + '"]').waitFor()
    await w.getByText('2 / 755 viewed').first().waitFor()
    await reject(false)
    await w.getByText('0 / 755 viewed').first().waitFor()
    await w
      .getByText(/Could not sync viewed files/)
      .first()
      .waitFor()
    log('Two keyboard marks advanced before acknowledgement and rolled back on failure')
    await jump(nameFor(first))
    for (let i = first; i < first + 3; i++) {
      const path = nameFor(i)
      await measure(path, 'selecting a file', 0)
      await w.getByRole('checkbox', { name: 'Viewed ' + path, exact: true }).click()
      await w
        .getByText(i - first + 1 + ' / 755 viewed')
        .first()
        .waitFor()
    }
    const center = nameFor(first + 3)
    const start = await measure(center, 'Viewed sync, distance to line 10', 0)
    await w.locator('.code-view').evaluate((el) => el.scrollBy(0, 97))
    const before = await measure(center, 'Scrolled inside file', 97)
    assert.ok(Math.abs(start - before - 97) < 3)
    await w.reload()
    await openFiles(w)
    const after = await measure(center, 'Reloaded', 97, before)
    await w.locator('.code-view').evaluate(
      (el) =>
        new Promise<void>((resolve) => {
          el.addEventListener('scroll', () => resolve(), { once: true })
          el.scrollBy(0, 36)
        }),
    )
    await w.locator('.home').click()
    await w.locator('.tab-go').first().click()
    await openFiles(w)
    const reopened = await measure(center, 'Reopened', 133, before - 36)
    assert.ok(before >= 40 && before < 240)
    assert.ok(Math.abs(before - after) < 3)
    assert.ok(Math.abs(before - reopened - 36) < 3)
    for (const choice of ['Approve', 'Request changes']) {
      await w.locator('.pr-heading .primary').click()
      const finish = w.locator('.finish')
      await btn(finish, choice).click()
      if (choice === 'Request changes') {
        assert.ok(await btn(finish, 'Preview review').isDisabled())
        await finish.locator('textarea').fill('Please cover retry exhaustion with a regression test.')
      }
      const before = await metrics(app)
      await btn(finish, 'Preview review').click()
      assert.equal((await metrics(app)).published.length, before.published.length)
      await btn(finish, choice === 'Approve' ? 'Approve PR' : choice).click()
      await finish.waitFor({ state: 'detached' })
      const review = (await metrics(app)).published.at(-1)
      assert.ok(review?.type === 'submit')
      assert.equal(review.verdict, choice === 'Approve' ? 'APPROVE' : 'REQUEST_CHANGES')
    }
    log('Simulated reviewer verdicts gated behind explicit final click.')
    const finish = w.locator('.finish')
    await w.locator('.pr-heading .primary').click()
    const failSummary = await holdRequest(app, 'summary')
    const text = 'Keep this edit open so I can recover it.'
    await finish.locator('textarea').fill(text)
    await finish.getByText('Saving…').waitFor()
    await w.keyboard.press('Escape')
    assert.ok(await finish.isVisible())
    assert.ok(await btn(finish, 'Close').isDisabled())
    await failSummary(false)
    await finish.getByText('Check changes').waitFor()
    assert.equal(await finish.locator('textarea').inputValue(), text)
    assert.ok(await btn(finish, 'Preview review').isDisabled())
    await w.keyboard.press('Escape')
    await finish.waitFor({ state: 'detached' })
    await w.setViewportSize({ width: 980, height: 660 })
    await w.emulateMedia({ colorScheme: 'dark' })
    await w.waitForFunction(
      () => window.innerWidth === 980 && matchMedia('(prefers-color-scheme: dark)').matches,
    )
    await w.screenshot({ path: '.local/shots/narrow.png' })
    assert.ok(!(await metrics(app)).calls.includes('codexVersion'), 'Ordinary reviews bypass Codex')
    await w.locator('.toggle-chat').click()
    await eventually('Codex discovery in the panel', async () =>
      (await metrics(app)).calls.includes('codexVersion'),
    )
    await w.locator('.agent-onboarding').waitFor()
    await w.screenshot({ path: '.local/shots/narrowChat.png' })
    assert.equal(await w.evaluate(() => document.documentElement.scrollWidth), 980)
    assert.ok(!(await metrics(app)).calls.includes('start'))
  },
  undefined,
  { synthetic: true, alwaysShowScrollbars: true },
)
