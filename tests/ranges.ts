import { log } from 'node:console'
import assert from 'node:assert/strict'
import type { Locator } from 'playwright-core'
import { desktop, bounds, eventually } from './desktop'
import { fixture, head, makeFixture, metrics, nameFor } from './fixture'
import { prepareReview } from '../src/main/domain/review'

const contents = (s: string) =>
  Array.from({ length: 22 }, (_, i) => 'export const ' + s + (i + 1) + ' = ' + (i + 1))
await desktop(
  async (w, _dir, app) => {
    const path = nameFor(0)
    const data = makeFixture(3)
    const before = contents('initial'),
      after = contents('revised')
    const [firstFile, , thirdFile] = data.data.files
    assert.ok(firstFile && thirdFile)
    Object.assign(firstFile, {
      additions: 22,
      deletions: 22,
      patch: ['@@ -1,22 +1,22 @@', ...before.map((x) => '-' + x), ...after.map((x) => '+' + x)].join(
        '\n',
      ),
    })
    data.pairs[path] = { kind: 'text', before: before.join('\n') + '\n', after: after.join('\n') + '\n' }
    const removed = before.filter((_, i) => i < 9 || i > 13)
    Object.assign(thirdFile, {
      additions: 0,
      deletions: 5,
      patch: [
        '@@ -7,11 +7,6 @@',
        ...before.slice(6, 17).map((x, i) => (i >= 3 && i < 8 ? '-' : ' ') + x),
      ].join('\n'),
    })
    data.pairs[nameFor(2)] = {
      kind: 'text',
      before: before.join('\n') + '\n',
      after: removed.join('\n') + '\n',
    }
    await fixture(app, w, 3, data)
    const file = w
      .locator('diffs-container')
      .filter({ has: w.locator('.diff-heading[data-path="' + path + '"]') })
    const btn = (name: string, scope: Locator | typeof w = w) =>
      scope.getByRole('button', { name, exact: true })
    const selection = w.locator('.selection')
    const editor = w.locator('.draft-editor')
    const line = (n: number, old = false, gutter = false) =>
      file
        .locator(
          '[' +
            (gutter ? 'data-column-number' : 'data-line') +
            '="' +
            n +
            '"][data-line-type="change-' +
            (old ? 'deletion' : 'addition') +
            '"]',
        )
        .first()
    const expectRange = async (old = false) => {
      await selection
        .locator('.range-link')
        .filter({ hasText: (old ? 'Old ' : '') + 'L10–17' })
        .waitFor({ timeout: 3500 })
      assert.equal(await btn('Comment', selection).isEnabled(), true)
    }
    const centerRow = async (row: Locator) => {
      const view = w.locator('.code-view')
      await row.waitFor()
      // Hydration can move the target while CodeView positions a new file.
      // Move the actual scrollport so a drag can reach both endpoints.
      await eventually('space to drag in the diff', async () => {
        const [viewport, position] = await Promise.all([bounds(view), row.boundingBox()])
        if (!position) {
          return false
        }
        const y = position.y - viewport.y
        if (y < 145 || y > viewport.height - 190) {
          await w.mouse.move(viewport.x + viewport.width / 2, viewport.y + viewport.height / 2)
          await w.mouse.wheel(0, y - viewport.height / 2)
          return false
        }
        // CodeView switches off pointer events during scrolling. A visible
        // row can still send a pointerdown to the scroll container.
        return row.evaluate((el) => {
          const { x, y, height } = el.getBoundingClientRect()
          const hit = document.elementFromPoint(x + 25, y + height / 2)
          return !!hit?.shadowRoot && el.contains(hit.shadowRoot.elementFromPoint(x + 25, y + height / 2))
        })
      })
    }
    const center = (old = false) => centerRow(line(13, old))
    const drag = async (a: number, b: number, old = false, gutter = false) => {
      await center(old)
      const start = await bounds(line(a, old, gutter))
      const end = await bounds(line(b, old, gutter))
      await w.mouse.move(start.x + Math.min(start.width * 0.65, 25), start.y + 10)
      await w.mouse.down()
      await w.mouse.move(end.x + Math.min(end.width * 0.65, 33), end.y + 10, { steps: 12 })
      await w.mouse.up()
      await expectRange(old)
    }
    await file.locator('.diff-heading[aria-busy="false"]').waitFor()
    await center()
    const plus = file.locator('button[data-utility-button]:visible').first()
    await eventually('the gutter button for line 10', async () => {
      const r = await bounds(line(10, false, true))
      await w.mouse.move(r.x + Math.min(30, r.width / 2), r.y + 30)
      await w.mouse.move(r.x + Math.min(30, r.width / 2), r.y + 9)
      if (!(await plus.isVisible())) {
        return false
      }
      const [button, row] = await Promise.all([bounds(plus), bounds(line(10, false, true))])
      return Math.abs(button.y + button.height / 2 - row.y - row.height / 2) < 3
    })
    const p = await bounds(plus),
      dest = await bounds(line(17, false, true))
    await w.mouse.move(p.x + p.width / 2, p.y + p.height / 2)
    await w.mouse.down()
    await w.mouse.move(p.x + p.width / 2, dest.y + 10, { steps: 10 })
    await w.mouse.up()
    await editor.waitFor({ timeout: 3500 })
    assert.ok((await editor.innerText()).includes('L10–17'))
    await btn('Cancel', editor).click()
    await drag(10, 17)
    await w.screenshot({ path: '.local/shots/rangeSelection.png' })
    await btn('Clear selection').click()
    await drag(17, 10, true)
    await btn('Comment', selection).click()
    await editor.locator('textarea').fill('One comment on the deleted block.')
    await btn('Add to review', editor).click()
    await editor.waitFor({ state: 'detached' })
    await w.keyboard.press('s')
    await w.locator('.diff-toolbar .selected').filter({ hasText: 'Split' }).waitFor()
    await drag(17, 10)
    await btn('Clear selection').click()
    await drag(10, 17, true)
    await btn('Clear selection').click()
    await drag(10, 17, true, true)
    await btn('Clear selection').click()
    await center()
    await line(10, false, true).click()
    await line(17, false, true).click({ modifiers: ['Shift'] })
    await expectRange()
    await btn('Change line range').click()
    const range = w.getByLabel('Line range', { exact: true })
    assert.equal(await range.inputValue(), '10-17')
    await btn('Cancel', w.getByRole('dialog')).click()
    await btn('Clear selection').click()
    const selectRange = async (p: string) => {
      await btn('File actions for ' + p).click()
      await w.getByRole('menuitem', { name: 'Comment on lines…' }).click()
      await range.waitFor()
    }
    await selectRange(path)
    await range.fill('10–99')
    assert.ok(await btn('Write comment').isDisabled())
    await range.fill('L17-L10')
    assert.equal(await w.locator('.range-preview').textContent(), after.slice(9, 17).join('\n'))
    await w.screenshot({ path: '.local/shots/rangePicker.png' })
    await btn('Write comment').click()
    await btn('Suggest', editor).click()
    assert.ok((await editor.locator('textarea').inputValue()).includes(after.slice(9, 17).join('\n')))
    await btn('Add to review', editor).click()
    await editor.waitFor({ state: 'detached' })
    await w.locator('[data-file="' + nameFor(1) + '"]').click()
    await selectRange(nameFor(1))
    await range.fill('10-70')
    assert.ok(await btn('Write comment').isDisabled())
    await btn('Cancel', w.getByRole('dialog')).click()
    // The last row is new L12 but old L17. The deletion determines the
    // side of the entire range, including the unchanged line at its end.
    await btn('Unified', w.locator('.diff-toolbar')).click()
    await w.locator('[data-file="' + nameFor(2) + '"]').click()
    const context = w
      .locator('diffs-container')
      .filter({ has: w.locator('.diff-heading[data-path="' + nameFor(2) + '"]') })
    const first = context.locator('[data-line="10"][data-line-type="change-deletion"]')
    const last = context.locator('[data-line]').filter({ hasText: 'initial17 = 17' })
    await context.locator('.diff-heading[aria-busy="false"]').waitFor()
    await centerRow(first)
    const start = await bounds(first),
      end = await bounds(last)
    await w.mouse.move(start.x + 35, start.y + 9)
    await w.mouse.down()
    await w.mouse.move(end.x + 40, end.y + 9, { steps: 12 })
    await w.mouse.up()
    await expectRange(true)
    await btn('Change line range').click()
    assert.equal(await w.locator('.range-preview').textContent(), before.slice(9, 17).join('\n'))
    await btn('Cancel', w.getByRole('dialog')).click()
    const { drafts, published } = await metrics(app)
    assert.equal(drafts.length, 2)
    assert.equal(published.length, 0)
    const payload = prepareReview(head, 'COMMENT', '', drafts, false)
    for (const [i, side] of ['LEFT', 'RIGHT'].entries()) {
      const draft = drafts[i]
      assert.ok(draft)
      assert.deepEqual(draft.anchor, { path, side, startLine: 10, line: 17 })
      assert.equal(draft.code, (i ? after : before).slice(9, 17).join('\n'))
      assert.deepEqual(payload.comments[i], {
        path,
        side,
        start_line: 10,
        start_side: side,
        line: 17,
        body: draft.body,
      })
    }
    log(
      'Verified GitHub payload for lines 10–17 on both sides, typed ranges, suggestions, cross-hunk rejection, backward drag and Shift-click.',
    )
  },
  undefined,
  { synthetic: true },
)
