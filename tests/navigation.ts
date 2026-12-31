import { log } from 'node:console'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { urlFor } from '../src/shared/domain'
import { desktop, eventually } from './desktop'
import { certificates, configure, enterprise } from './enterpriseFixture'
import { base, head, ref } from './fixture'
import { changed, commit, definition, from, navigationFixture } from './navigationFixture'
const root = mkdtempSync(join(tmpdir(), 'perch-navigation-'))
const { ca, options } = certificates(root)
const fixture = navigationFixture()
const primary = await enterprise('Navigation', options, fixture)
const config = configure(root, [primary])
try {
  await desktop(
    async (w) => {
      const button = (name: string) => w.getByRole('button', { name, exact: true })
      const shot = async (name: string) => {
        await w.screenshot({ path: '.local/shots/navigation-' + name + '.png', animations: 'disabled' })
      }
      const reader = w.locator('.nav-reader')
      const review = w.locator('.nav-stage .code-view')
      const token = (name: string) =>
        review
          .locator('[data-char]')
          .filter({ hasText: new RegExp('^' + name + '$') })
          .first()
      const direct = async (name: string) => token(name).click({ modifiers: ['Meta'] })
      const opened = async (sha: string, path = definition) => {
        await reader.locator('.nav-toolbar strong').filter({ hasText: path }).waitFor({ timeout: 5000 })
        await reader.locator('.code-view [data-line]').first().waitFor({ timeout: 5000 })
        assert.match(await reader.locator('.nav-toolbar').innerText(), new RegExp(sha.slice(0, 7)))
        assert.equal(await reader.locator('.nav-toolbar strong').textContent(), path)
      }
      const back = async () => {
        await button('Back to review').click()
        await reader.waitFor({ state: 'detached' })
      }
      await w.setViewportSize({ width: 1320, height: 865 })
      await w.locator('.pr-row').first().click()
      await w.locator('[data-tab=overview].selected').waitFor()
      await w.keyboard.press('Meta+p')
      await w.locator('dialog.nav-quick input').waitFor()
      await w.keyboard.press('Escape')
      await w.locator('[data-tab=files].selected').waitFor()
      await token('retryDelay').waitFor({ timeout: 6000 })
      const start = Date.now()
      await token('retryDelay').hover()
      const card = w.locator('.nav-card')
      await card.getByText(/Return a capped/).waitFor({ timeout: 5000 })
      log('Electron hover to definition including dwell', Date.now() - start, 'ms')
      assert.match(await card.innerText(), /Structural match/)
      await shot('hover')
      await button('Peek').click()
      await card.locator('.nav-excerpt .current').waitFor()
      await shot('peek')
      await button('Find references').click()
      await card.getByText('Partial', { exact: false }).waitFor()
      await shot('references')
      await button('Continue indexing').click()
      await eventually(
        'all references',
        async () =>
          !(await card.innerText()).includes('Partial') &&
          (await card.innerText()).includes('dispatch.ts'),
      )
      await card.locator('.nav-choices button').filter({ hasText: 'dispatch.ts' }).first().click()
      await opened(head, 'src/queue/dispatch.ts')
      await back()
      await direct('retryDelay')
      await opened(head)
      assert.equal(await reader.locator('.nav-quality').textContent(), 'Structural')
      await shot('file')
      assert.equal(await w.locator('.nav-hint:visible').count(), 2)
      assert.equal(await w.locator('.diff-hint:visible').count(), 0)
      const sidebar = reader.getByRole('combobox')
      await sidebar.fill('no-such-path')
      await reader.getByText('No matches').waitFor()
      await sidebar.press('Escape')
      assert.equal(await sidebar.inputValue(), '')
      await sidebar.press('Escape')
      assert.ok(await sidebar.evaluate((field) => field !== document.activeElement))
      await reader.locator('.code-view').evaluate((el) => el.scrollTo(0, 950))
      await eventually(
        'file scrolled',
        async () => (await reader.locator('.code-view').evaluate((el) => el.scrollTop)) > 880,
      )
      await w.keyboard.press('Meta+p')
      const search = w.locator('dialog.nav-quick input')
      await search.fill('polic')
      await shot('open')
      await search.press('ArrowDown')
      await search.press('Enter')
      await opened(head, 'src/policies/limits.ts')
      assert.equal(await reader.locator('.nav-quality').count(), 0)
      await w.keyboard.press('Meta+[')
      await opened(head)
      assert.equal(await reader.locator('.nav-quality').textContent(), 'Structural')
      await eventually(
        'back restores the scrolled file',
        async () => (await reader.locator('.code-view').evaluate((el) => el.scrollTop)) > 880,
      )
      await w.keyboard.press('Meta+]')
      await opened(head, 'src/policies/limits.ts')
      // The second occurrence follows CJK text and an astral character.
      await reader
        .locator('[data-char]')
        .filter({ hasText: /^retryDelay$/ })
        .last()
        .click({ modifiers: ['Meta'] })
      await opened(head)
      await w.keyboard.press('Meta+[')
      await opened(head, 'src/policies/limits.ts')
      await w.keyboard.press('1')
      await reader.waitFor({ state: 'hidden' })
      await w.keyboard.press('Meta+t')
      await search.fill('retryDelay')
      await w.locator('dialog [role=option]').filter({ hasText: 'retryDelay' }).waitFor()
      await shot('symbols')
      await search.press('Enter')
      await opened(head)
      await back()
      await direct('fixedDelay')
      await opened(base)
      await back()
      await direct('obsolete')
      await opened(base, 'src/policies/legacy.ts')
      await back()
      await button('File actions for ' + changed).click()
      await w.getByRole('menuitem', { name: 'Comment on lines…' }).click()
      await w.getByLabel('Line range', { exact: true }).fill('9')
      await button('Write comment').click()
      const draft = w.locator('.draft-editor textarea')
      await draft.fill('Keep this unsent draft while reading the implementation.')
      // The import can be offscreen below a sticky header. Follow the
      // invocation beside the draft once the virtual scroller is idle.
      const callSite = review.locator('[data-line="9"] [data-char]').filter({ hasText: /^retryDelay$/ })
      await eventually('clickable invocation next to draft', () =>
        callSite.evaluate((el) => getComputedStyle(el).pointerEvents !== 'none'),
      )
      const top = await review.evaluate((el) => {
        // Focusing the inline editor can queue a scroll event for a position
        // already visible when the user clicks. Deliver it during the lookup.
        el.addEventListener('click', () => el.dispatchEvent(new Event('scroll')), { once: true })
        return el.scrollTop
      })
      await callSite.click({ modifiers: ['Meta'] })
      await opened(head)
      await back()
      assert.equal(await draft.inputValue(), 'Keep this unsent draft while reading the implementation.')
      assert.ok(Math.abs((await review.evaluate((el) => el.scrollTop)) - top) < 4)
      await button('Cancel').click()
      await button('Choose comparison').click()
      await w.getByRole('menuitem', { name: /Since my last review/ }).click()
      await w.locator('.diff-toolbar .btn').filter({ hasText: 'Since my last review' }).waitFor()
      await direct('fixedDelay')
      await opened(from)
      await back()
      await button('Choose comparison').click()
      await w.getByRole('menuitem', { name: /Use a bounded delay/ }).click()
      await w.getByText(/Single commit ·/).waitFor()
      await direct('retryDelay')
      await opened(commit)
      await w.emulateMedia({ colorScheme: 'dark' })
      await w.waitForFunction(() => document.documentElement.dataset.theme === 'dark')
      await shot('dark')
      await w.setViewportSize({ width: 850, height: 750 })
      await shot('narrow')
      await back()
      await w.keyboard.press('Meta+p')
      await w.locator('dialog select').selectOption(base)
      await search.fill('legacy.ts')
      await w.locator('dialog [role=option]').filter({ hasText: 'legacy.ts' }).waitFor()
      await search.press('Enter')
      await opened(base, 'src/policies/legacy.ts')
      await reader.getByText('binary.bin', { exact: true }).click()
      await reader.getByText(/Binary file/).waitFor()
      await reader.getByText('empty.md', { exact: true }).click()
      await reader.getByText('Empty file').waitFor()
      const openLink = async (suffix: string) => {
        await w.keyboard.press('Meta+o')
        const input = w.locator('.palette input')
        await input.fill(urlFor(ref, primary.host) + suffix)
        await input.press('Enter')
      }
      await openLink('/files')
      await reader.waitFor({ state: 'detached' })
      await w.locator('.diff-toolbar .btn').filter({ hasText: 'Full PR' }).waitFor()
      await w.keyboard.press('Meta+p')
      await search.fill(definition)
      await w.locator('dialog [role=option]').filter({ hasText: 'backoff.ts' }).waitFor()
      await search.press('Enter')
      await opened(head)
      await openLink('/files')
      await reader.waitFor({ state: 'detached' })
      await token('retryDelay').waitFor()
      await openLink('')
      await w.locator('[data-tab=overview].selected').waitFor()
      assert.deepEqual(primary.errors, [])
      assert.ok(fixture.indexed.every((n) => n <= 16))
      const state = await w.evaluate((ref) => window.perch.call('local', ref), ref)
      assert.equal(state.workspace, null)
      assert.equal(state.threads.length, 0)
      log(
        'Navigation through real IPC, scoped Enterprise tree/blob reads, symbol index, history, drafts and historical diff sides passed.',
      )
    },
    undefined,
    { enterprise: { config, ca } },
  )
} finally {
  primary.close()
  rmSync(root, { recursive: true, force: true })
}
