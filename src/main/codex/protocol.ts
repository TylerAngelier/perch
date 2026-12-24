import { z } from 'zod'
import { uid } from '../../shared/contracts/common'

// Only depend on fields used by Perch. Unrecognized activity and protocol
// extensions are normal when the CLI updates independently of the app.
const thread = z.object({ thread: z.object({ id: uid, projectId: z.string().nullish() }) })
export type OpenedThread = z.infer<typeof thread>['thread']
const project = z.object({ id: z.string().min(1), name: z.string() })
const error = z.object({ message: z.string() }).nullish()
export const finishedTurn = z.object({
  id: uid,
  status: z.enum(['completed', 'failed', 'interrupted']),
  error,
})
const history = z.object({
  data: z.array(
    finishedTurn.extend({
      status: z.enum(['completed', 'failed', 'interrupted', 'inProgress']),
      items: z.array(z.unknown()).optional(),
    }),
  ),
  nextCursor: z.string().nullish(),
})
const models = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1),
      model: z.string().optional(),
      hidden: z.boolean().optional(),
      displayName: z.string().optional(),
      supportedReasoningEfforts: z.array(z.object({ reasoningEffort: z.string() })).optional(),
      defaultReasoningEffort: z.string(),
      isDefault: z.boolean().optional(),
    }),
  ),
})
const skills = z.object({
  data: z.array(
    z.object({
      skills: z.array(
        z.object({
          name: z.string(),
          path: z.string(),
          enabled: z.boolean().optional(),
          shortDescription: z.string().nullish(),
          description: z.string().optional(),
        }),
      ),
    }),
  ),
})
const ack = z.object({})
const replies = {
  'model/list': models,
  'skills/list': skills,
  'project/list': z.object({ data: z.array(project), nextCursor: z.string().nullish() }),
  'project/create': z.object({ project }),
  'thread/metadata/update': thread,
  'thread/start': thread,
  'thread/read': z.object({ thread: z.object({ id: uid, cwd: z.string() }) }),
  'thread/fork': thread,
  'thread/resume': thread,
  'thread/turns/list': history,
  'thread/name/set': ack,
  'thread/archive': ack,
  'thread/unarchive': ack,
  'thread/unsubscribe': z.object({ status: z.enum(['notLoaded', 'notSubscribed', 'unsubscribed']) }),
  'turn/start': z.object({ turn: z.object({ id: uid }) }),
  'turn/steer': ack,
  'turn/interrupt': ack,
}
export type Method = keyof typeof replies
type Result<M extends Method> = z.output<(typeof replies)[M]>
const decoders: { [M in Method]: { safeParse(raw: unknown): z.ZodSafeParseResult<Result<M>> } } = replies
export function decodeRpc<M extends Method>(method: M, raw: unknown): Result<M> {
  const result = decoders[method].safeParse(raw)
  if (!result.success) {
    throw new Error('Invalid Codex response to ' + method + '.')
  }
  return result.data
}
export type Rpc = <M extends Method>(method: M, params: unknown) => Promise<Result<M>>
export const eventTarget = z.object({
  threadId: uid.optional(),
  thread: z.object({ id: uid }).optional(),
})
export const resolved = z.object({ threadId: uid, requestId: z.union([z.string(), z.number()]) })
export const requestTarget = z.object({ threadId: uid, turnId: uid.nullish() })
