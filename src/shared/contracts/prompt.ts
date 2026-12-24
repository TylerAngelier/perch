import { z } from 'zod'
import { textBody, uid } from './common'
export const agentPrompt = z.object({
  threadId: uid,
  text: textBody,
  model: z.string().max(150).optional(),
  effort: z
    .enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'])
    .optional(),
  how: z.enum(['send', 'queue', 'steer']).default('send'),
  skill: z.string().max(4096).optional(),
})
export type AgentPrompt = z.infer<typeof agentPrompt>
