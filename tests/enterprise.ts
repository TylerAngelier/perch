import { log } from 'node:console'
// Run the packaged or development app with an isolated gh config and two HTTPS instances.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { ElectronApplication, Page, Locator } from 'playwright-core'
import { certificates, configure, enterprise, path } from './enterpriseFixture'
import { ref, head, openFiles } from './fixture'
import { desktop, eventually } from './desktop'
import { urlFor } from '../src/shared/domain'
const root = mkdtempSync(join(tmpdir(), 'perch-ghes-'))
const { ca, options } = certificates(root)
const primary = await enterprise('Office', options)
const secondary = await enterprise('Lab', options)
const profile = join(root, 'profile')
const config = configure(root, [primary])
const settings = { enterprise: { config, ca } }
const btn = (w: Page | Locator, name: string) => w.getByRole('button', { name, exact: true })
const local = (w: Page) => w.evaluate((ref) => window.perch.call('local', ref), ref)
async function switchInstance(
  app: ElectronApplication,
  w: Page,
  host: string,
  whileSwitching?: () => Promise<void>,
) {
  const input = w.getByLabel('GitHub host', { exact: true })
  if (!(await input.isVisible())) {
    await w.locator('.instance').click()
  }
  await input.fill(host)
  const wait = app.waitForEvent('window', { timeout: 10_000 })
  await btn(w, 'Switch host').click()
  const [next] = await Promise.all([wait, whileSwitching?.()])
  await next.waitForLoadState()
  await next.setViewportSize({ width: 1360, height: 860 })
  await next.locator('.instance').filter({ hasText: host }).waitFor()
  return next
}
try {
  await desktop(
    async (w, _dir, app) => {
      await w.locator('.pr-row').filter({ hasText: primary.title }).waitFor({ timeout: 8500 })
      assert.equal(await w.locator('.instance').textContent(), primary.host)
      assert.equal(await w.locator('img[src*="avatars.githubusercontent.com"]').count(), 0)
      configure(root, [primary, secondary])
      await w.evaluate(() => window.dispatchEvent(new Event('offline')))
      await btn(w, 'Pin #' + ref.number).click()
      await btn(w, 'Unpin #' + ref.number).waitFor()
      await w.evaluate(
        (ref) => window.perch.call('triage', { ref, snooze: { until: Date.now() + 1500 } }),
        ref,
      )
      await btn(w, 'Unpin #' + ref.number).waitFor({ state: 'hidden' })
      await btn(w, 'Unpin #' + ref.number).waitFor()
      await w.evaluate(() => window.dispatchEvent(new Event('online')))
      await btn(w, 'My pull requests').click()
      const search = w.getByRole('textbox', { name: 'Search pull requests' })
      await search.fill('label:policy')
      await btn(w, 'Save search').click()
      await w.locator('dialog input').fill('Office queue')
      await btn(w.locator('dialog'), 'Save search').click()
      await btn(w, 'Office queue').waitFor()
      await eventually('the saved author and label scope', async () =>
        primary.searches.some((q) => q.includes('author:@me label:policy')),
      )
      await btn(w, 'All pull requests').click()
      await search.fill(urlFor(ref, secondary.host))
      await w.locator('.direct-open').filter({ hasText: 'Switch GitHub host' }).waitFor()
      await w.locator('.inbox-list[aria-busy="false"]').waitFor()
      await search.fill('')
      await w.locator('.inbox-head .primary').click()
      await w.locator('.palette input').fill(urlFor(ref, secondary.host))
      await w
        .locator('.palette')
        .getByText(/Switch GitHub host/)
        .waitFor()
      await w.locator('.palette input').fill(urlFor(ref, primary.host) + '/files')
      await w.locator('.palette input').press('Enter')
      await w.locator('.diff-heading').waitFor()
      await w.locator('[data-tab=files].selected').waitFor()
      await w.locator('[data-tab=overview]').click()
      await w.locator('.overview .timeline').getByText('Discuss Office').first().waitFor()
      assert.equal(await w.locator('[data-tab=discussion]').count(), 0)
      await w.locator('[data-tab=checks]').click()
      await w.getByText('Office build').first().waitFor()
      await w.locator('[data-tab=files]').click()
      await btn(w, 'File actions for ' + path).click()
      await w.getByRole('menuitem', { name: 'Comment on lines…' }).click()
      await w.getByLabel('Line range', { exact: true }).fill('10-17')
      await btn(w, 'Write comment').click()
      await w.locator('.draft-editor textarea').fill('Office only.')
      await btn(w.locator('.draft-editor'), 'Add to review').click()
      await w.locator('.draft-card.inline').first().waitFor()
      const saved = await local(w)
      assert.equal(saved.drafts.comments.length, 1)
      assert.equal(saved.workspace, null)
      assert.equal(saved.threads.length, 0)
      log(
        'Enterprise-only login, scoped URL, REST diff & checks, GraphQL discussion and range draft passed',
      )
      await w.locator('.instance').click()
      const where = w.getByLabel('GitHub host', { exact: true })
      await where.fill('https://wrong.example.invalid/login')
      assert.ok(await btn(w, 'Switch host').isDisabled())
      await where.fill('unconfigured.example.invalid')
      await btn(w, 'Switch host').click()
      await w.locator('.host-picker [role=alert]').waitFor()
      assert.equal((await local(w)).drafts.comments.length, 1)
      await where.fill(secondary.host)
      await w.emulateMedia({ colorScheme: 'dark' })
      await w.waitForFunction(() => matchMedia('(prefers-color-scheme: dark)').matches)
      await w.screenshot({ path: '.local/shots/enterprise.png' })
      // Hold a real HTTP request open. Switching must drain the first
      // account's IPC and reject new calls before replacing its window.
      const pending = w
        .evaluate((ref) => window.perch.call('jobLog', { ref, id: 12 }), ref)
        .catch((error: unknown) => {
          if (!w.isClosed()) {
            throw error
          }
          return undefined
        })
      await eventually('the original log request', async () =>
        primary.requests.some((request) => request.endsWith('/actions/jobs/12/logs')),
      )
      const other = await switchInstance(app, w, secondary.host, async () => {
        try {
          await eventually('the old window to reject new requests', async () =>
            w.evaluate(async () => {
              try {
                await window.perch.call('init', undefined)
                return false
              } catch (error) {
                return String(error).includes('Switching GitHub hosts')
              }
            }),
          )
          assert.equal(w.isClosed(), false)
          assert.equal(secondary.searches.length, 0)
          assert.deepEqual(secondary.requests, ['GET /api/v3/user'])
        } finally {
          primary.sendLog()
        }
      })
      const output = await pending
      if (output !== undefined) {
        assert.equal(output, 'Office build output')
      }
      assert.ok(w.isClosed())
      await other.locator('.pr-row').filter({ hasText: secondary.title }).waitFor()
      assert.equal(await other.locator('.saved-row').count(), 0)
      await btn(other, 'Pin #' + ref.number).waitFor()
      assert.equal(await other.getByText('Requested your review', { exact: true }).count(), 1)
      assert.ok(!secondary.searches.some((q) => q.includes('label:policy')))
      await other.locator('.pr-row').filter({ hasText: secondary.title }).click()
      await openFiles(other)
      assert.equal((await local(other)).drafts.comments.length, 0)
      assert.equal((await local(other)).workspace, null)
      assert.ok(!primary.searches.some((q) => q.includes(secondary.host)))
      assert.equal(await other.locator('.draft-card.inline').count(), 0)
      log(
        'Failed switch retained original account. Second host with identical login, repo and PR has no drafts or checkouts.',
      )
    },
    profile,
    settings,
  )
  assert.equal(readFileSync(join(profile, 'github-host'), 'utf8').trim(), secondary.host)
  await desktop(
    async (w, _dir, app) => {
      await openFiles(w)
      assert.equal(await w.locator('.instance').textContent(), secondary.host)
      const back = await switchInstance(app, w, primary.host)
      await openFiles(back)
      const card = back.locator('.draft-card.inline')
      await card.filter({ hasText: 'Office only.' }).first().waitFor()
      await back.locator('.pr-heading .primary').click()
      const finish = back.locator('.finish')
      await btn(finish, 'Preview review').click()
      assert.equal(primary.reviews.length, 0)
      // A second editor can save the same comment ID after the preview opened.
      const draft = (await local(back)).drafts.comments[0]
      assert.ok(draft)
      await back.evaluate(
        ({ ref, draft }) =>
          window.perch.call('draft', { ref, draft: { ...draft, body: 'Office revised.' } }),
        { ref, draft },
      )
      await finish.getByText(/review changed after preview/).waitFor()
      assert.ok(await btn(finish, 'Submit review').isDisabled())
      assert.equal(primary.reviews.length, 0)
      await btn(finish, 'Back').click()
      await btn(finish, 'Preview review').click()
      await finish.getByText('Office revised.', { exact: true }).waitFor()
      await btn(finish, 'Submit review').click()
      await finish.waitFor({ state: 'detached' })
      assert.deepEqual(primary.reviews, [
        {
          event: 'COMMENT',
          body: '',
          commit_id: head,
          comments: [
            {
              path,
              side: 'RIGHT',
              line: 17,
              start_side: 'RIGHT',
              start_line: 10,
              body: 'Office revised.',
            },
          ],
        },
      ])
      assert.equal(secondary.reviews.length, 0)
      await back.locator('.home').click()
      await back
        .locator('.inbox-nav .nav-item')
        .filter({ hasText: /^Inbox/ })
        .click()
      await btn(back, 'Unpin #' + ref.number).waitFor()
      await btn(back, 'Office queue').click()
      assert.equal(
        await back.getByRole('textbox', { name: 'Search pull requests' }).inputValue(),
        'author:@me label:policy',
      )
      await btn(back, 'Remove Office queue').click()
      await btn(back.locator('dialog'), 'Remove').click()
      await back.locator('.saved-row').waitFor({ state: 'detached' })
      log('Saved searches stayed with their host. An edit after preview required a fresh review.')
    },
    profile,
    settings,
  )
  // An expired login must still let a reviewer pick a new host.
  const disconnected = mkdtempSync(join(root, 'disconnected-'))
  writeFileSync(join(disconnected, 'github-host'), 'unconfigured.example.invalid\n')
  await desktop(
    async (w, _dir, app) => {
      const field = w.getByLabel('GitHub host', { exact: true })
      await w.locator('.host-sample').filter({ hasText: 'unconfigured.example.invalid' }).waitFor()
      assert.equal(await field.inputValue(), 'unconfigured.example.invalid')
      await w.screenshot({ path: '.local/shots/onboarding.png' })
      await field.fill('https://' + primary.host + '/')
      const next = app.waitForEvent('window', { timeout: 10_000 })
      await btn(w, 'Connect').click()
      const opened = await next
      await opened.locator('.pr-row').filter({ hasText: primary.title }).waitFor()
      assert.equal(await opened.locator('.instance').textContent(), primary.host)
    },
    disconnected,
    settings,
  )
  log('Recovered from unavailable login using a custom domain on the connect screen.')
  for (const s of [primary, secondary]) {
    assert.deepEqual(s.errors, [])
    assert.ok(s.requests.includes('GET /api/v3/user'))
    assert.ok(s.requests.includes('POST /api/graphql'))
  }
  log(
    'Verified host persistence, draft restoration and exact review payload received only by its original test host.',
  )
} finally {
  for (const s of [primary, secondary]) {
    s.close()
    log(s.title, s.requests.length, 'API calls', s.errors.slice(0, 3))
  }
  rmSync(root, { recursive: true, force: true })
}
