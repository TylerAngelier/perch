import { key } from '../../shared/domain'
import type { DiffScope, Ref } from '../../shared/domain'
import { completePatch } from '../../shared/patch'
import { myReviews, previousFeedback, reviewScope } from '../../shared/reviews'
import type { Files } from '../github/files'
import type { GitHubHTTP } from '../github/http'
import { activity } from '../github/pull'

// Follow-up paths reuse the validated review-to-commit association. Keep
// continuations stable even if the discussion changes between tool calls.
export class ReReview {
  private scopes = new Map<string, Extract<DiffScope, { kind: 'since-review' }>>()
  private pages = new Map<string, string>()
  async read(
    api: GitHubHTTP,
    files: Files,
    ref: Ref,
    head: string,
    offset: number,
    reviewId?: string,
    path?: string,
  ) {
    if (!reviewId) {
      throw new Error('Provide the selected reviewId from the re-review request.')
    }
    const pr = await api.requireHead(ref, head, true)
    const id = [key(ref), head, reviewId].join('/')
    const page = JSON.stringify([id, pr.base.sha, path])
    if (offset) {
      const text = this.pages.get(page)
      if (!text) {
        throw new Error('This comparison page expired. Start again at offset 0.')
      }
      return text
    }
    const text = JSON.stringify(
      await this.context(api, files, ref, head, pr.base.sha, id, reviewId, path),
    )
    this.pages.delete(page)
    if (text.length > 28_000) {
      const limit = 12 * 1024 * 1024
      if (text.length > limit) {
        throw new Error('Comparison too large to page safely. Request a smaller file or review manually.')
      }
      let size = text.length,
        count = 1
      for (const [k, value] of [...this.pages].reverse()) {
        size += value.length
        if (size > limit || ++count > 4) {
          this.pages.delete(k)
        }
      }
      this.pages.set(page, text)
    }
    return text
  }
  private async context(
    api: GitHubHTTP,
    files: Files,
    ref: Ref,
    head: string,
    base: string,
    id: string,
    reviewId: string,
    path?: string,
  ) {
    const known = path && this.scopes.get(id)
    const data = known ? undefined : await activity(api, ref, 'submitted')
    const review = myReviews(data).find((r) => r.id === reviewId)
    const scope = known || reviewScope(review)
    if (!scope) {
      throw new Error(
        'The selected review is unavailable for this PR and account. Ask the user to refresh Perch.',
      )
    }
    if (this.scopes.size >= 32) {
      this.scopes.clear()
    }
    this.scopes.set(id, scope)
    const list = await files.list(ref, head, base, scope)
    const bounds = { from: scope.from, head, reviewId, comparison: list.comparison }
    if (path) {
      const file = list.files.find((f) => f.path === path)
      if (!file) {
        throw new Error('Choose a path changed since the selected review.')
      }
      if (completePatch(file)) {
        return { ...bounds, path, oldPath: file.oldPath, patch: file.patch }
      }
      const pair = await files.pair(ref, head, base, path, scope)
      return {
        ...bounds,
        path,
        oldPath: file.oldPath,
        snapshot: file.snapshot,
        contents: pair.kind === 'image' ? 'Image change. Request a visual review.' : pair,
      }
    }
    if (!review || !data) {
      throw new Error('Unable to load the review history.')
    }
    return {
      ...bounds,
      review,
      feedback: previousFeedback(review, data.threads, list).map(({ thread, status }) => ({
        thread,
        status,
      })),
      files: list.files.map(({ path, oldPath, status, previouslyChanged, snapshot }) => ({
        path,
        oldPath,
        status,
        previouslyChanged,
        snapshot,
      })),
      warnings: data.warnings,
      truncated: list.truncated,
    }
  }
}
