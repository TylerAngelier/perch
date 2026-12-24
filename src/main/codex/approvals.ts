import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { AgentQuestion, AgentSnapshot } from '../../shared/domain'
import type { Params } from '../../shared/contracts/ipc'
import { redact } from '../system'
import { stringify } from './events'
import type { ReviewTools } from './tools'

type Question = Omit<AgentQuestion, 'id'>
type Answer = Omit<Params<'respond'>, 'threadId'>
type Pending = {
  session: AgentSnapshot
  requestId: string | number
  question: AgentQuestion
  handle: (reply: Answer) => void
}

// Server IDs are scoped to a connection. Never let an old renderer response
// approve a new request with the same wire ID after reconnecting.
export class Approvals {
  private readonly pending = new Map<string, Pending>()
  private readonly publish: (s: AgentSnapshot) => void
  constructor(publish: (s: AgentSnapshot) => void) {
    this.publish = publish
  }

  ask(session: AgentSnapshot, requestId: string | number, input: Question) {
    const id = randomUUID()
    const question = { ...input, id }
    const { promise, resolve } = Promise.withResolvers<Answer>()
    this.pending.set(id, { session, requestId, question, handle: resolve })
    session.question ??= question
    session.state = 'waiting'
    this.publish(session)
    return promise
  }
  reply(threadId: string, answer: Answer) {
    const entry = this.pending.get(answer.id)
    if (!entry || entry.session.id !== threadId) {
      throw new Error('This request is no longer active.')
    }
    this.pending.delete(answer.id)
    const { session } = entry
    entry.handle(answer)
    session.question = [...this.pending.values()].find((item) => item.session === session)?.question
    if (!session.question && session.state === 'waiting') {
      session.state = 'working'
    }
    this.publish(session)
  }
  cancel(threadId?: string, requestId?: string | number) {
    for (const [id, item] of this.pending) {
      if (
        (threadId === undefined || item.session.id === threadId) &&
        (requestId === undefined || item.requestId === requestId)
      ) {
        this.reply(item.session.id, { id, decision: 'decline' })
      }
    }
  }
}

const yesNo = [
  { value: 'accept', label: 'Allow once' },
  { value: 'decline', label: 'Decline' },
]
const toolCall = z.object({ tool: z.string(), arguments: z.json() })
const input = z.object({
  questions: z.array(
    z.object({
      id: z.string(),
      question: z.string(),
      isSecret: z.boolean().optional(),
      options: z.array(z.object({ label: z.string(), description: z.string() })).nullish(),
    }),
  ),
})
const approval = z.object({
  itemId: z.string(),
  reason: z.string().nullish(),
  command: z.string().nullish(),
  cwd: z.string().nullish(),
  grantRoot: z.string().nullish(),
  additionalPermissions: z.json().optional(),
})
const permission = z.object({ reason: z.string().nullish(), permissions: z.record(z.string(), z.json()) })
const form = z.object({
  mode: z.literal('form'),
  serverName: z.string(),
  message: z.string(),
  requestedSchema: z.object({ required: z.array(z.string()).nullish() }),
})

export async function handleRequest(
  method: string,
  raw: unknown,
  s: AgentSnapshot,
  review: Pick<ReviewTools, 'invoke'>,
  ask: (q: Question) => Promise<Answer>,
) {
  if (method === 'item/tool/call') {
    const p = toolCall.parse(raw)
    return review.invoke(s.ref, s.head, p.tool, p.arguments, async (q) => (await ask(q)).decision)
  }
  if (method === 'item/tool/requestUserInput') {
    const questions = input.parse(raw).questions.map((q) => ({
      id: q.id,
      question: redact(q.question),
      secret: q.isSecret,
      options: q.options || [],
    }))
    const reply = await ask({ method, title: 'Codex has a question', detail: '', questions })
    return {
      answers: Object.fromEntries(
        questions.map((q) => [
          q.id,
          { answers: [(reply.decision === 'accept' && reply.answers?.[q.id]) || 'Declined'] },
        ]),
      ),
    }
  }
  if (
    method === 'item/commandExecution/requestApproval' ||
    method === 'item/fileChange/requestApproval'
  ) {
    const p = approval.parse(raw)
    const item = s.items.find((i) => i.id === p.itemId && i.turn === s.turn)
    const title = method.includes('commandExecution') ? 'Allow this command?' : 'Allow file changes?'
    const detail = redact(
      [
        p.reason,
        p.command || item?.command || item?.output,
        p.cwd,
        p.grantRoot,
        p.additionalPermissions ? stringify(p.additionalPermissions) : null,
      ]
        .filter(Boolean)
        .join('\n\n'),
    )
    const reply = await ask({ method, title, detail, choices: yesNo })
    return { decision: reply.decision }
  }
  if (method === 'item/permissions/requestApproval') {
    const p = permission.parse(raw)
    const reply = await ask({
      method,
      title: 'Grant additional permissions for this turn?',
      detail: redact([p.reason, stringify(p.permissions)].filter(Boolean).join('\n')),
      choices: yesNo,
    })
    return { permissions: reply.decision === 'accept' ? p.permissions : {}, scope: 'turn' }
  }
  if (method === 'mcpServer/elicitation/request') {
    const p = form.safeParse(raw).data
    if (!p || p.requestedSchema.required?.length) {
      return { action: 'decline', content: null }
    }
    const reply = await ask({
      method,
      title: 'Allow ' + p.serverName + '?',
      detail: redact(p.message),
      choices: yesNo,
    })
    return reply.decision === 'accept'
      ? { action: 'accept', content: {} }
      : { action: 'decline', content: null }
  }
  throw new Error('Unsupported Codex request ' + method)
}
