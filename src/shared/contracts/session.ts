import { z } from 'zod'
import { lineSchema, refSchema } from './common'

const linkState = z.enum(['idle', 'starting', 'working', 'waiting', 'released', 'failed', 'stopping'])
const item = z.object({
  id: z.string(),
  type: z.string(),
  text: z.string().optional(),
  phase: z.string().optional(),
  status: z.string().optional(),
  command: z.string().optional(),
  output: z.string().optional(),
  exitCode: z.number().optional(),
  durationMs: z.number().optional(),
  tool: z.string().optional(),
  args: z.string().optional(),
  paths: z.array(z.string()).optional(),
  created: z.number().optional(),
  turn: z.string(),
  anchor: lineSchema.optional(),
})
export type AgentItem = z.infer<typeof item>
const question = z.object({
  id: z.string(),
  method: z.string(),
  title: z.string(),
  detail: z.string(),
  choices: z.array(z.object({ label: z.string(), value: z.string() })).optional(),
  questions: z
    .array(
      z.object({
        id: z.string(),
        question: z.string(),
        secret: z.boolean().optional(),
        options: z.array(z.object({ label: z.string(), description: z.string() })).optional(),
      }),
    )
    .optional(),
})
export type AgentQuestion = z.infer<typeof question>
export const agentSnapshot = z.object({
  ref: refSchema,
  handoff: z
    .object({
      throughTurn: z.string().optional(),
      skipped: z.boolean(),
      unavailable: z.boolean().optional(),
    })
    .optional(),
  id: z.string(),
  items: z.array(item),
  state: linkState,
  turn: z.string().optional(),
  error: z.string().optional(),
  question: question.optional(),
  queue: z.array(z.string()),
  usage: z.object({ used: z.number(), total: z.number(), window: z.number() }).optional(),
  plan: z.array(z.string()).optional(),
  since: z.number().optional(),
  head: z.string(),
  hasMore: z.boolean().optional(),
})
export type AgentSnapshot = z.infer<typeof agentSnapshot>
export const activeSessions = z.array(agentSnapshot.pick({ ref: true, id: true, state: true }))
export const eventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('agent'), data: agentSnapshot }),
  z.object({ kind: z.literal('local'), ref: refSchema }),
  z.object({ kind: z.literal('toast'), text: z.string() }),
  z.object({ kind: z.literal('command'), command: z.string() }),
  z.object({
    kind: z.literal('open'),
    ref: refSchema,
    source: z.literal('inbox').optional(),
    target: z.enum(['files', 'checks']).optional(),
  }),
  z.object({ kind: z.literal('workload') }),
  z.object({ kind: z.literal('github'), ref: refSchema }),
])
export type AgentEvent = z.infer<typeof eventSchema>
export const agentCatalog = z.object({
  models: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      efforts: z.array(z.string()),
      defaultEffort: z.string(),
      default: z.boolean(),
    }),
  ),
  skills: z.array(z.object({ name: z.string(), path: z.string(), description: z.string() })),
})
export type AgentCatalog = z.infer<typeof agentCatalog>
