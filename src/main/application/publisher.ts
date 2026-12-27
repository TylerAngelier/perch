import { draftRevision, key } from '../../shared/domain'
import type { Ref, Anchor, PRLocal, Draft, FileList, Verdict } from '../../shared/domain'
import type { Write } from '../../shared/contracts/write'
import { insidePatch } from '../../shared/patch'
import { prepareReview } from '../domain/review'
import { Exclusive, Serial } from './exclusive'

type Revision = { head: { sha: string }; base: { sha: string }; user: { login: string } }
type Receipt = { message: string; url?: string }
type Review = Extract<Write, { type: 'submit' }>
export interface ReviewRemote {
  readonly auth: string
  requireHead(ref: Ref, head: string, allowClosed: boolean): Promise<Revision>
  pending(ref: Ref): Promise<boolean>
  submit(ref: Ref, review: ReturnType<typeof prepareReview>): Promise<string>
  perform(ref: Ref, action: Exclude<Write, Review>): Promise<Receipt>
}
type DraftStore = {
  local(ref: Ref): Pick<PRLocal, 'drafts'>
  removeDraft(ref: Ref, id: string, revision: string): boolean
  submitted(
    ref: Ref,
    selected: Array<Draft>,
    summary: string,
    verdict: Verdict,
    summaryHead: string | undefined,
    summaryRevision: string | undefined,
  ): void
}
type Patches = { list(ref: Ref, head: string, base: string): Promise<FileList> }

// The same per-PR lock protects desktop and approved agent writes. A remote
// write is attempted once. Only a confirmed review can change local drafts.
export class Publisher {
  private readonly operations = new Exclusive()
  private readonly discussions = new Serial()
  private readonly remote: ReviewRemote
  private readonly store: DraftStore
  private readonly files: Patches
  constructor(remote: ReviewRemote, store: DraftStore, files: Patches) {
    this.remote = remote
    this.store = store
    this.files = files
  }
  async validate(ref: Ref, head: string, anchors: Array<Anchor>, allowClosed = false) {
    const p = await this.remote.requireHead(ref, head, allowClosed)
    if (anchors.length) {
      const list = await this.files.list(ref, head, p.base.sha)
      for (const a of anchors) {
        const f = list.files.find((f) => f.path === a.path)
        if (!f || !insidePatch(f.patch, a)) {
          throw new Error(
            a.path +
              ' L' +
              a.line +
              ' could not be verified in the current GitHub diff. Attach it to a visible line in the patch.',
          )
        }
      }
    }
    return p
  }

  write(ref: Ref, action: Write): Promise<Receipt> {
    const id = key(ref)
    const send = () =>
      this.operations.use(id, async () => {
        if (action.type === 'submit') {
          return this.submit(ref, action)
        }
        if (action.type === 'post') {
          await this.validate(ref, action.head, action.anchor ? [action.anchor] : [], !action.anchor)
          const draft = action.draft
          if (draft) {
            const current = this.store.local(ref).drafts.comments.find((d) => d.id === draft.id)
            if (!current || draftRevision(current) !== draft.revision) {
              throw new Error('This draft changed. Check the current draft before posting.')
            }
            const result = await this.remote.perform(ref, action)
            if (!this.store.removeDraft(ref, draft.id, draft.revision)) {
              return { ...result, message: result.message + '. A newer edit was preserved.' }
            }
            return result
          }
        }
        return this.remote.perform(ref, action)
      })
    // Only discussion edits may queue. Submissions and merges keep their
    // existing duplicate protection, and every operation still takes the PR lock.
    return action.type === 'changePost' || action.type === 'resolve'
      ? this.discussions.run(id, send)
      : send()
  }
  drainEdits() {
    return this.discussions.drain()
  }
  private async submit(ref: Ref, a: Review) {
    const drafts = this.store.local(ref).drafts
    if (
      a.summaryRevision !== drafts.summaryRevision ||
      a.summary !== drafts.summary ||
      a.verdict !== drafts.verdict ||
      (drafts.summaryHead &&
        drafts.summaryHead !== a.head &&
        (a.summary.trim() || a.verdict !== 'COMMENT'))
    ) {
      throw new Error('The summary or verdict changed. Reopen the review before submitting.')
    }
    const revisions = new Set(a.draftRevisions)
    const selected = drafts.comments.filter((d) => revisions.has(draftRevision(d)))
    if (selected.length !== a.draftRevisions.length || revisions.size !== a.draftRevisions.length) {
      throw new Error('Drafts changed. Check the review before submitting.')
    }
    if (await this.remote.pending(ref)) {
      throw new Error(
        'You have a pending review on GitHub. Submit or discard it there before sending these local drafts.',
      )
    }
    const pull = await this.validate(
      ref,
      a.head,
      selected.map((d) => d.anchor).filter((a): a is Anchor => !!a),
    )
    const data = prepareReview(
      a.head,
      a.verdict,
      a.summary,
      selected,
      pull.user.login.toLowerCase() === this.remote.auth,
    )
    if (JSON.stringify(this.store.local(ref).drafts) !== JSON.stringify(drafts)) {
      throw new Error('Drafts changed during submission. Check them and try again.')
    }
    const url = await this.remote.submit(ref, data)
    this.store.submitted(ref, selected, a.summary, a.verdict, drafts.summaryHead, drafts.summaryRevision)
    return { message: 'Review submitted', url }
  }
}
