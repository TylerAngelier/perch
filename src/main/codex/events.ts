import { z } from 'zod'
import { finishedTurn } from './protocol'
import { uid } from '../../shared/contracts/common'
import type { AgentItem, AgentSnapshot } from '../../shared/domain'
import { lineSchema } from '../../shared/domain'
import { redact } from '../system'
export const stringify = (s: unknown) => (typeof s === 'string' ? s : JSON.stringify(s, null, 2) || '')
const safe = (s: unknown, size = 48_000) => redact(stringify(s)).slice(0, size)
const content = z.object({
  text: z.string().nullish(),
  type: z.string().optional(),
  name: z.string().nullish(),
})
const itemSchema = z.object({
  id: z.string().min(1),
  type: z.string().min(1),
  status: z.string().nullish(),
  startedAtMs: z.number().nullish(),
  durationMs: z.number().nullish(),
  content: z.array(content).optional(),
  text: z.string().optional(),
  phase: z.string().nullish(),
  command: z.string().optional(),
  aggregatedOutput: z.string().nullish(),
  exitCode: z.number().nullish(),
  commandActions: z.array(z.object({ path: z.string().nullish() })).optional(),
  changes: z.array(z.object({ path: z.string(), diff: z.string().optional() })).optional(),
  server: z.string().optional(),
  tool: z.string().optional(),
  arguments: z.unknown().optional(),
  result: z.object({ content: z.unknown() }).loose().nullish(),
  error: z.unknown().optional(),
  contentItems: z.unknown().optional(),
  success: z.boolean().nullish(),
  query: z.string().optional(),
  action: z.unknown().optional(),
  path: z.string().optional(),
  prompt: z.string().nullish(),
  receiverThreadIds: z.unknown().optional(),
  agentsStates: z.unknown().optional(),
  review: z.string().optional(),
})
const toolContent = z.array(content)
function toolOutput(v: unknown) {
  const items = toolContent.safeParse(v)
  return items.success ? safe(items.data.map((item) => item.text || item.type || '').join('\n')) : safe(v)
}
export function fromItem(raw: unknown, turn: string): AgentItem | null {
  const item = itemSchema.safeParse(raw)
  if (!item.success || item.data.type === 'reasoning') {
    return null
  }
  const i = item.data
  const base: AgentItem = {
    id: i.id,
    turn,
    type: i.type,
    status: i.status ?? undefined,
    created: i.startedAtMs ?? undefined,
    durationMs: i.durationMs ?? undefined,
  }
  switch (i.type) {
    case 'userMessage':
      return {
        ...base,
        text: safe(i.content?.map((c) => c.text || c.name || c.type).join('\n'), 120_000),
      }
    case 'agentMessage':
      return { ...base, text: safe(i.text, 180_000), phase: i.phase || undefined }
    case 'plan':
      return { ...base, text: safe(i.text) }
    case 'commandExecution':
      return {
        ...base,
        command: safe(i.command),
        output: safe(i.aggregatedOutput || ''),
        exitCode: i.exitCode ?? undefined,
        paths: (i.commandActions || []).flatMap((a) => (a.path ? [a.path] : [])),
      }
    case 'fileChange':
      return {
        ...base,
        paths: (i.changes || []).map((c) => c.path),
        output: safe((i.changes || []).map((c) => c.path + '\n' + (c.diff || '')).join('\n')),
      }
    case 'mcpToolCall':
      return {
        ...base,
        tool: [i.server, i.tool].join(' · '),
        args: safe(i.arguments),
        output: toolOutput(i.error || i.result?.content || i.result),
      }
    case 'dynamicToolCall': {
      const anchor = lineSchema.safeParse(i.arguments)
      return {
        ...base,
        tool: i.tool,
        args: safe(i.arguments),
        output: toolOutput(i.contentItems),
        anchor: anchor.success ? anchor.data : undefined,
        status: i.success === false ? 'failed' : (i.status ?? undefined),
      }
    }
    case 'webSearch':
      return { ...base, tool: 'Search web', args: safe(i.query || i.action) }
    case 'imageView':
      return { ...base, tool: 'View image', args: safe(i.path) }
    case 'collabAgentToolCall':
      return {
        ...base,
        tool: i.tool || 'Subagent',
        args: safe(i.prompt || i.receiverThreadIds),
        output: safe(i.agentsStates),
      }
    case 'contextCompaction':
      return { ...base, tool: 'Context compacted' }
    case 'enteredReviewMode':
    case 'exitedReviewMode':
      return { ...base, tool: 'Review', output: safe(i.review) }
    default:
      return { ...base, tool: i.type }
  }
}
export function mergeItem(data: AgentSnapshot, next: AgentItem, done = false) {
  const found = data.items.find((i) => i.id === next.id && i.turn === next.turn)
  if (done && !next.status) {
    next.status = 'completed'
  }
  if (found) {
    if (!next.output && found.output) {
      next.output = found.output
    }
    if (!next.text && found.text) {
      next.text = found.text
    }
    Object.assign(found, next)
  } else {
    data.items.push(next)
  }
}
const start = z.object({ turn: z.object({ id: uid }) })
const completed = z.object({ turn: finishedTurn })
const usage = z.object({
  tokenUsage: z.object({
    last: z.object({ totalTokens: z.number() }),
    total: z.object({ totalTokens: z.number() }),
    modelContextWindow: z.number().nullish(),
  }),
})
const failure = z.object({ willRetry: z.boolean().optional(), error: z.object({ message: z.string() }) })
const plan = z.object({ plan: z.array(z.object({ status: z.string(), step: z.string() })) })
const activity = z.object({ turnId: uid, item: z.unknown() })
const delta = z.object({
  turnId: uid,
  itemId: z.string(),
  delta: z.string().optional(),
  message: z.string().optional(),
})
export function progress(data: AgentSnapshot, method: string, raw: unknown) {
  if (method === 'turn/started') {
    const p = start.safeParse(raw).data
    if (!p || (data.turn && data.turn !== p.turn.id)) {
      return false
    }
    data.turn = p.turn.id
    data.error = undefined
    data.since = Date.now()
    if (data.state !== 'waiting' && data.state !== 'stopping') {
      data.state = 'working'
    }
    data.plan = []
    return true
  }
  if (method === 'turn/completed') {
    const p = completed.safeParse(raw).data
    if (!p || (data.turn && data.turn !== p.turn.id) || (!data.turn && data.state !== 'starting')) {
      return false
    }
    data.turn = undefined
    data.state = p.turn.status === 'failed' ? 'failed' : 'idle'
    data.error = p.turn.error?.message ? redact(p.turn.error.message) : undefined
    data.question = undefined
    if (p.turn.status === 'interrupted') {
      mergeItem(data, {
        type: 'notice',
        text: 'Turn stopped',
        id: 'stopped-' + p.turn.id,
        turn: p.turn.id,
      })
    }
    return true
  }
  if (method === 'thread/tokenUsage/updated') {
    const stats = usage.safeParse(raw).data?.tokenUsage
    if (!stats) {
      return false
    }
    data.usage = {
      used: stats.last.totalTokens,
      total: stats.total.totalTokens,
      window: stats.modelContextWindow || 0,
    }
    return true
  }
  if (method === 'error') {
    const p = failure.safeParse(raw).data
    if (!p || p.willRetry) {
      return false
    }
    data.error = safe(p.error.message || 'Codex encountered an error.')
    return true
  }
  if (method === 'turn/plan/updated') {
    const p = plan.safeParse(raw).data
    if (!p) {
      return false
    }
    data.plan = p.plan.map(
      (step) =>
        (step.status === 'completed' ? '✓ ' : step.status === 'inProgress' ? '› ' : '• ') + step.step,
    )
    return true
  }
  if (method === 'item/started' || method === 'item/completed') {
    const p = activity.safeParse(raw).data
    if (!p) {
      return false
    }
    const item = fromItem(p.item, p.turnId)
    if (!item) {
      return false
    }
    mergeItem(data, item, method === 'item/completed')
    return true
  }
  const p = delta.safeParse(raw).data
  if (!p) {
    return false
  }
  const match = data.items.find((i) => i.id === p.itemId && i.turn === p.turnId)
  if (!match) {
    return false
  }
  if ((method === 'item/agentMessage/delta' || method === 'item/plan/delta') && p.delta !== undefined) {
    match.text = safe((match.text || '') + p.delta, 180_000)
    return true
  }
  if (
    method === 'item/commandExecution/outputDelta' ||
    method === 'item/fileChange/outputDelta' ||
    method === 'item/mcpToolCall/progress'
  ) {
    match.output = redact(((match.output || '') + (p.delta || p.message || '')).slice(-48_000))
    return true
  }
  return false
}
