import assert from 'node:assert/strict'
import { log } from 'node:console'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { CallToolResultSchema, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { host, shell, mount, notify, request } from './chatgpt/host'
import { bounds, desktop, eventually } from './desktop'
import { fixture, makeFixture, metrics, nameFor } from './fixture'
import { queueFixture } from './workloadFixture'

await desktop(
  async (w, _dir, app) => {
    const queue = queueFixture()
    const count = 750
    const data = makeFixture(count)
    const item = queue.find((i) => i.number === data.pr.number)
    assert.ok(item)
    data.pr.repo = data.pr.headRepo = item.repo
    data.pr.author = item.author
    data.pr.body +=
      '\n\n## Verification\n\n- Review timeout limits\n- Exercise retries\n- Check delivery order'
    data.settings.current = null
    data.settings.tabs = []
    data.settings.theme = 'system'
    await fixture(app, w, count, data, undefined, queue)
    // A synthetic HTTPS parent gives the sandbox a secure context with no
    // server, network requests, credentials or host clipboard permissions.
    let allowWorkers = true
    await w.route(/^https?:/, (r) =>
      r.request().url() === host
        ? r.fulfill({
            contentType: 'text/html',
            body: allowWorkers ? shell : shell.replace('worker-src blob:', "worker-src 'none'"),
          })
        : r.abort(),
    )
    const workerErrors: Array<string> = []
    w.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /worker/i.test(message.text()) &&
        (allowWorkers || !/worker-src 'none'/.test(message.text()))
      ) {
        workerErrors.push(message.text())
      }
    })
    const ui = w.frameLocator('iframe')
    const button = (name: string) => ui.getByRole('button', { name, exact: true })
    const shot = (name: string) =>
      w.screenshot({ animations: 'disabled', path: '.local/shots/chatgpt-' + name + '.png' })
    const path = nameFor(0)
    const file = (path: string) =>
      ui.locator('diffs-container').filter({
        has: ui.locator('.diff-heading[data-path="' + path + '"]'),
      })
    const first = file(path)
    const line = (n: number) =>
      first.locator('[data-column-number="' + n + '"][data-line-type="change-addition"]').first()
    const selection = ui.locator('.selection')
    const row = button(item.title + ' #' + item.number)
    const reviewURL = 'https://fixture.example.test/' + item.repo + '/pull/' + item.number
    const overview = ui.locator('[data-tab=overview].selected')
    const openReview = async () => {
      // Ignore workers from earlier panels and the capability probe at startup.
      const existing = new Set(w.workers())
      await row.click()
      await overview.waitFor()
      await ui.locator('.overview .timeline').waitFor()
      assert.equal(await ui.locator('[data-tab=discussion]').count(), 0)
      assert.equal(await ui.locator('.code-view').count(), 0)
      const overflow = await ui
        .locator('.pr-heading, .pr-topline, .review-nav, .overview')
        .evaluateAll((rows: Array<Element>) =>
          rows.flatMap((el) => (el.scrollWidth > el.clientWidth + 1 ? [el.className] : [])),
        )
      assert.deepEqual(overflow, [])
      await ui.locator('[data-tab=files]').click()
      await first.locator('.diff-heading[aria-busy="false"]').waitFor()
      await first.locator('[data-line="10"] [style*="--diffs-token-"]').first().waitFor()
      // Chromium can paint a main-thread fallback even when all module
      // workers fail to load a blob URL from the sandbox's opaque origin.
      assert.deepEqual(workerErrors, [])
      const workers = w
        .workers()
        .filter((worker) => !existing.has(worker) && worker.url().startsWith('blob:'))
      assert.equal(workers.length, allowWorkers ? 2 : 0)
    }
    const prompt = ui.getByRole('textbox', { name: 'Review prompt' })
    const ask = async () => {
      await line(10).click()
      await selection.getByRole('button', { name: 'Ask ChatGPT' }).click()
    }
    const thread = randomUUID()
    const traffic = await mount(w, { surface: 'thread', thread })
    await row.waitFor()
    assert.equal(await ui.locator('body').evaluate(() => typeof window.perch), 'undefined')
    await shot('inbox')
    await openReview()
    await shot('review')
    await ui.locator('.repo-btn').click()
    await eventually('open selected host in browser', () =>
      traffic.evaluate((t) => t.opened.length === 1),
    )
    assert.deepEqual(await traffic.evaluate((t) => t.opened), [reviewURL])
    const files = await ui.locator('diffs-container').count()
    const reads = (await metrics(app)).pairReads
    assert.ok(files > 0 && files < 45 && reads > 0 && reads < 45)
    log('Embedded review of', data.data.total, 'files, rendered', files, 'loaded', reads)
    const token = first.locator('[data-line="10"] [style*="--diffs-token-"]').first()
    const tokenColor = () => token.evaluate((el) => getComputedStyle(el).color)
    const light = await tokenColor()
    const theme = async (theme: 'light' | 'dark') => {
      await notify(w, 'ui/notifications/host-context-changed', { theme })
      await ui.locator('html[data-theme="' + theme + '"]').waitFor()
    }
    await theme('dark')
    await eventually('dark syntax theme', async () => (await tokenColor()) !== light)
    await shot('dark')
    await theme('light')
    await eventually('restored light syntax theme', async () => (await tokenColor()) === light)
    await ask()
    await button('Current chat').waitFor()
    await shot('prompt')
    const edited = 'How does the new delay affect retries?\n\n' + (await prompt.inputValue())
    await prompt.fill(edited)
    assert.deepEqual(await traffic.evaluate((t) => t.messages), [])
    await button('Current chat').click()
    await eventually('current chat draft', () => traffic.evaluate((t) => t.messages.length === 1))
    await eventually('linked the active chat', () => traffic.evaluate((t) => t.links.length === 1))
    await ui.locator('.toggle-chat').click()
    await button('New chat').click()
    await eventually('new chat draft', () => traffic.evaluate((t) => t.messages.length === 2))
    const [active, fresh] = await traffic.evaluate((t) => t.messages)
    assert.equal(active?.role, 'user')
    assert.equal(fresh?.role, 'user')
    assert.deepEqual(active._meta?.['openai/message'], { target: 'active', send: false })
    assert.deepEqual(fresh._meta?.['openai/message'], { target: 'new', send: false })
    const [question, selected] = active.content
    assert.equal(question?.type, 'text')
    assert.equal(question.text, edited)
    assert.equal(selected?.type, 'text')
    assert.ok(selected._meta?.['openai/title'])
    assert.ok(selected.text.includes(data.pr.head) && selected.text.includes(data.pr.base))
    assert.ok(selected.text.includes(path) && selected.text.includes('delay10 = 5000'))
    const [, review] = fresh.content
    assert.equal(review?.type, 'text')
    assert.ok(review.text.includes(item.repo))

    await line(70).click()
    await selection.getByRole('button', { name: 'Comment', exact: true }).click()
    const body = 'Can we cover retry budgets in the slow-upstream case?'
    const editor = ui.locator('.draft-editor')
    await editor.locator('textarea').fill(body)
    await button('Add to review').click()
    await editor.waitFor({ state: 'detached' })
    const [draft] = (await metrics(app)).drafts
    assert.equal(draft?.body, body)
    assert.equal(draft.anchor?.path, path)
    assert.equal(draft.anchor.line, 70)
    assert.equal(draft.anchor.side, 'RIGHT')
    const { tools } = ListToolsResultSchema.parse(await request(w, 'tools/list'))
    assert.deepEqual(tools.map((tool) => tool.name).sort(), [
      'perch_add_draft',
      'perch_review_state',
      'perch_show_file',
      'perch_show_view',
    ])
    const invoke = async (name: string, args: object = {}) => {
      const result = CallToolResultSchema.parse(await request(w, 'tools/call', { name, arguments: args }))
      const [block] = result.content
      assert.equal(block?.type, 'text')
      assert.ok(!result.isError, block.text)
      return z.json().parse(JSON.parse(block.text))
    }
    const state = z
      .object({
        review: z.string(),
        total: z.number(),
        head: z.string(),
        profileId: z.uuid(),
        url: z.url(),
      })
      .parse(await invoke('perch_review_state'))
    assert.equal(state.head, data.pr.head)
    assert.ok(selected.text.includes(state.profileId))
    assert.ok(selected.text.includes(reviewURL))
    assert.equal(state.url, reviewURL)
    assert.equal(state.total, data.data.total)
    await invoke('perch_show_view', { review: state.review, view: 'discussion' })
    await overview.waitFor()
    await ui.locator('.overview-main > .timeline').waitFor()
    await eventually('agent jumped to the inline discussion', () =>
      ui.locator('.overview').evaluate((el) => el.scrollTop > 0),
    )
    const target = { review: state.review, path: nameFor(count - 1), side: 'RIGHT', line: 10 }
    await invoke('perch_show_file', target)
    await file(target.path).locator('[data-selected-line][data-line="10"]').first().waitFor()
    const suggestion = 'Should this policy use the shared deadline?'
    const saved = await invoke('perch_add_draft', { ...target, body: suggestion })
    z.object({ saved: z.literal(true), published: z.literal(false) }).parse(saved)
    const second = (await metrics(app)).drafts[1]
    assert.equal(second?.body, suggestion)
    assert.equal(second.anchor?.path, target.path)
    await ui.getByText(suggestion, { exact: true }).first().waitFor()
    await shot('agent-draft')
    await invoke('perch_show_file', { review: state.review, path })
    await first.locator('.diff-heading[aria-busy="false"]').waitFor()
    const { calls, messages, errors, links, actions } = await traffic.jsonValue()
    assert.deepEqual(errors, [])
    assert.ok(calls.includes('perch_read.pair') && calls.includes('perch_save.draft'))
    assert.ok(calls.includes('perch_agent_draft'))
    assert.equal(messages.length, 2)
    assert.deepEqual(actions, [{ type: 'link', head: data.pr.head }])
    const link = links[0]
    assert.ok(link)
    assert.equal(link.id, thread)
    assert.equal(link.repo, item.repo)
    assert.equal(link.number, item.number)
    await ui.locator('.home').click()
    await row.waitFor()

    // A fresh panel in the same conversation restores this review. A different
    // conversation and the global inbox must never inherit it as their selection.
    const restored = await mount(w, { surface: 'thread', thread, links })
    await overview.waitFor()
    assert.equal(await button('Resume chat').count(), 0)
    await ui.locator('.toggle-chat').click()
    await ui.locator('.linked-chats').getByText('Current chat').waitFor()
    assert.deepEqual(await restored.evaluate((t) => t.messages), [])
    const other = await mount(w, { surface: 'thread', thread: randomUUID(), links })
    await row.waitFor()
    assert.equal(await first.count(), 0)
    await openReview()
    const resume = button('Resume chat')
    await resume.click()
    await eventually('resume linked review from PR', () => other.evaluate((t) => t.actions.length === 1))
    assert.deepEqual(await other.evaluate((t) => t.actions), [{ type: 'resume', id: thread }])
    const older = { ...link, id: randomUUID(), updated: link.updated - 86_400_000 }
    const global = await mount(w, { surface: 'global', thread, links: [link, older] })
    await row.waitFor()
    await ui.locator('.titlebar').getByRole('button', { name: 'Review chats' }).click()
    // Exact links filter chat history, including when the PR itself is no
    // longer accessible. A shorter PR number must not match by prefix.
    const searchChats = ui.getByRole('textbox', { name: 'Search pull requests' })
    await searchChats.fill(item.repo + '#' + String(item.number).slice(0, -1))
    await ui.getByText('No matching threads', { exact: true }).waitFor()
    await searchChats.press('Enter')
    await searchChats.fill(item.repo + '#' + item.number)
    await resume.waitFor()
    await resume.click()
    await eventually('resume from inbox', () => global.evaluate((t) => t.actions.length === 1))
    await searchChats.fill(reviewURL)
    const expand = ui.locator('.chat-row button[aria-expanded]')
    await expand.click()
    await ui.locator('.chat-row .linked-chats').waitFor()
    assert.equal(await button('Resume').count(), 2)
    await shot('chats')
    await button('Resume').last().click()
    await eventually('resume earlier chat from inbox', () =>
      global.evaluate((t) => t.actions.length === 2),
    )
    assert.ok(!(await global.evaluate((t) => t.calls.includes('perch_read.pull'))))
    await expand.click()
    await ui.locator('.chat-row').getByText('Linked test review').click()
    await prompt.waitFor()
    await shot('history')
    assert.equal(await button('Resume').count(), 2)
    await button('Resume').last().click()
    await eventually('resume older review', () => global.evaluate((t) => t.actions.length === 3))
    await button('Unlink this chat without deleting it').last().click()
    await eventually('removed only the older link', () => global.evaluate((t) => t.links.length === 1))
    assert.deepEqual(await global.evaluate((t) => t.actions), [
      { type: 'resume', id: thread },
      { type: 'resume', id: older.id },
      { type: 'resume', id: older.id },
      { type: 'forget', id: older.id },
    ])
    assert.deepEqual(await global.evaluate((t) => t.links), links)
    assert.deepEqual(await global.evaluate((t) => t.errors), [])
    log(
      'Restored a matching review, isolated another chat, resumed both links and removed only the older one',
    )

    // A host may support standard ui/message, which sends immediately, but
    // lack the OpenAI draft extension. Never fall back to sending the text.
    const width = 410
    await w.setViewportSize({ width, height: 800 })
    log('Testing the main-thread fallback. A browser denial for the worker probe is expected.')
    allowWorkers = false
    const legacy = await mount(w, { surface: 'global', legacy: true, links })
    await ui
      .locator('.inbox-nav')
      .getByRole('button', { name: /Review chats/ })
      .click()
    await expand.click()
    await button('Resume').waitFor()
    const history = await bounds(ui.locator('.chat-row .linked-chats'))
    assert.ok(history.x >= 0 && history.x + history.width <= width)
    await shot('narrow-chats')
    const inbox = ui.locator('.inbox-nav .nav-item').first()
    await inbox.click()
    await row.waitFor()
    const chats = await bounds(ui.locator('.inbox-nav').getByRole('button', { name: /Review chats/ }))
    assert.ok(chats.x >= 0 && chats.x + chats.width <= width)
    await shot('narrow-inbox')
    await openReview()
    const position = await bounds(resume)
    assert.ok(position.x >= 0 && position.x + position.width <= width)
    await shot('narrow-review')
    await ask()
    const copy = button('Copy prompt')
    await copy.waitFor()
    const box = await bounds(copy)
    assert.ok(box.x >= 0 && box.x + box.width <= width)
    await shot('narrow-prompt')
    assert.equal(await button('Current chat').count(), 0)
    assert.equal(await button('New chat').count(), 0)
    const copies = await ui.locator('body').evaluateHandle(() => {
      const writes: Array<string> = []
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText(text: string) {
            writes.push(text)
            return Promise.resolve()
          },
        },
      })
      return writes
    })
    await ui.locator('details.share-context summary').click()
    const text =
      (await prompt.inputValue()) +
      '\n\n' +
      (await ui.getByRole('textbox', { name: 'Shared review context' }).inputValue())
    assert.ok(text.includes(path))
    await copy.click()
    await copy.waitFor({ state: 'hidden' })
    assert.deepEqual(await copies.jsonValue(), [text])
    assert.deepEqual(await legacy.evaluate((t) => t.messages), [])
    assert.deepEqual(await legacy.evaluate((t) => t.errors), [])

    // A second panel can save a different position while this narrow panel
    // has no tree in the DOM. Refresh the shared data via an agent draft.
    assert.equal(await ui.locator('.file-tree').count(), 0)
    const activeFile = z.object({ review: z.string(), selected: z.string() })
    const compact = activeFile.parse(await invoke('perch_review_state'))
    const visiblePath = nameFor(20)
    await invoke('perch_show_file', { review: compact.review, path: visiblePath })
    await file(visiblePath).locator('.diff-heading[aria-busy="false"]').waitFor()
    await eventually(
      'narrow panel scrolled to the requested file',
      async () => (await metrics(app)).position?.path === visiblePath,
    )
    await w.evaluate((saved) => window.perch.call('position', saved), {
      ref: { repo: item.repo, number: item.number },
      scope: 'pr:' + data.pr.head + ':' + data.pr.base,
      path,
      offset: 0,
    })
    const compactComment = 'Check this policy in the narrow panel.'
    await invoke('perch_add_draft', {
      review: compact.review,
      path: visiblePath,
      side: 'RIGHT',
      line: 10,
      body: compactComment,
    })
    await ui.getByText(compactComment, { exact: true }).first().waitFor()
    assert.equal(activeFile.parse(await invoke('perch_review_state')).selected, visiblePath)

    allowWorkers = true
    const initialPath = '/' + item.repo + '/pull/' + item.number
    const wrongURL = 'https://github.com' + initialPath
    const publicLink = await mount(w, {
      surface: 'deepLink',
      thread,
      links,
      initialPath,
      rejectedURL: wrongURL,
    })
    const wrongHost = ui.getByText('Open a pull request from your connected GitHub host.')
    await wrongHost.waitFor()
    await row.waitFor()
    await button('Dismiss').click()
    await wrongHost.waitFor({ state: 'hidden' })
    await notify(w, 'openai/notifications/deepLink', { url: wrongURL })
    await wrongHost.waitFor()
    assert.ok(!(await publicLink.evaluate((t) => t.calls.includes('perch_read.pull'))))
    await mount(w, { surface: 'global', initialPath })
    await overview.waitFor()
    const relative = await mount(w, { surface: 'deepLink', initialPath })
    await overview.waitFor()
    await ui.locator('.repo-btn').click()
    await eventually('host-relative PR link', () => relative.evaluate((t) => t.opened.length === 1))
    assert.deepEqual(await relative.evaluate((t) => t.opened), [reviewURL])
    await notify(w, 'openai/notifications/navigate', { url: initialPath + '/checks' })
    await ui.locator('[data-tab=checks].selected').waitFor()
    await notify(w, 'openai/notifications/deepLink', { url: reviewURL })
    await overview.waitFor()
    assert.deepEqual(await relative.evaluate((t) => t.actions), [])
    // A complete URL from the opener takes priority over its initial path.
    const deep = await mount(w, {
      surface: 'deepLink',
      thread: randomUUID(),
      initialPath,
      url: reviewURL + '/files',
    })
    await ui.locator('.diff-heading[aria-busy="false"]').first().waitFor()
    assert.ok(await deep.evaluate((t) => t.calls.includes('perch_read.pull')))
    assert.deepEqual(await deep.evaluate((t) => t.actions), [])
    assert.deepEqual(await deep.evaluate((t) => t.errors), [])
    const patch =
      'diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-const num = 1\n+const num = 2\n'
    const viewer = await mount(w, { surface: 'patch', patch })
    await ui.locator('diffs-container').first().waitFor()
    await shot('patch')
    const fileRequests = await viewer.evaluate((t) => t.calls)
    assert.ok(fileRequests.includes('resources/read'))
    assert.ok(fileRequests.every((call) => call.startsWith('resources/')))
    assert.deepEqual(await viewer.evaluate((t) => t.messages), [])
    assert.deepEqual(await viewer.evaluate((t) => t.errors), [])
    assert.deepEqual(workerErrors, [])
    const stats = await metrics(app)
    assert.deepEqual(stats.published, [])
    assert.deepEqual(stats.prompts, [])
    assert.ok(!stats.calls.includes('start') && !stats.calls.includes('viewed'))
    log('Current and new chat drafts, manual and agent comments, file jump, narrow copy fallback')
  },
  undefined,
  { synthetic: true },
)
