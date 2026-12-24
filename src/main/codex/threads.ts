import { homedir } from 'node:os'
import { setTimeout as wait } from 'node:timers/promises'
import type { AgentCatalog, Ref, ThreadLink } from '../../shared/domain'
import { message } from '../system'
import type { Rpc, OpenedThread } from './protocol'
import { reviewProject } from './project'
import { instructions, tools } from './tools'

type Open = {
  ref: Ref
  head: string
  cwd: string
  model: string | undefined
  previous: ThreadLink | null
  throughTurn: string | undefined
}
type Result =
  { kind: 'opened'; id: string; grouped: boolean } | { kind: 'busy' | 'changed'; source: ThreadLink }

// Isolate the App Server protocol from Perch's local session state and database.
export class ThreadClient {
  private readonly rpc: Rpc
  private readonly host: string
  constructor(rpc: Rpc, host: string) {
    this.rpc = rpc
    this.host = host
  }
  async catalog(cwd?: string): Promise<AgentCatalog> {
    const [models, skills] = await Promise.all([
      this.rpc('model/list', { limit: 100 }),
      this.rpc('skills/list', { cwds: [cwd || homedir()] }).catch(() => ({ data: [] })),
    ])
    return {
      models: models.data.flatMap((v) =>
        v.hidden
          ? []
          : [
              {
                id: v.model || v.id,
                name: v.displayName || v.model || v.id,
                efforts: v.supportedReasoningEfforts?.map((o) => o.reasoningEffort) || [],
                defaultEffort: v.defaultReasoningEffort,
                default: !!v.isDefault,
              },
            ],
      ),
      skills: (skills.data[0]?.skills || []).flatMap((s) =>
        s.enabled === false
          ? []
          : [
              {
                name: s.name,
                path: s.path,
                description: s.shortDescription || s.description || '',
              },
            ],
      ),
    }
  }

  async open({ ref, head, cwd, model, previous, throughTurn }: Open): Promise<Result> {
    // Older Codex versions can still review even when project RPCs are unavailable.
    const projectId = await reviewProject(this.rpc).catch(() => undefined)
    const opened = async (thread: OpenedThread): Promise<Result> => {
      // Resume and fork inherit membership and do not accept projectId. Repair
      // legacy threads only after checking the returned ID and acquiring ownership.
      let grouped = !!projectId && thread.projectId === projectId
      if (projectId && !grouped) {
        grouped = await this.rpc('thread/metadata/update', { threadId: thread.id, projectId })
          .then(({ thread: updated }) => updated.id === thread.id && updated.projectId === projectId)
          .catch(() => false)
      }
      return { kind: 'opened', id: thread.id, grouped }
    }
    const common = {
      cwd,
      approvalPolicy: 'on-request',
      sandbox: 'workspace-write',
      developerInstructions: instructions(ref, head, this.host),
      ...(model ? { model } : null),
    }
    if (!previous) {
      const { thread } = await this.rpc('thread/start', { ...common, projectId, dynamicTools: tools })
      return opened(thread)
    }
    const threadId = previous.id
    if (throughTurn) {
      const page = await this.rpc('thread/turns/list', { threadId, limit: 30, sortDirection: 'desc' })
      const latest = page.data.find((turn) => turn.status === 'completed')
      if (latest?.id !== throughTurn || page.data[0]?.status === 'inProgress') {
        return { kind: 'changed', source: previous }
      }
      const { thread } = await this.rpc('thread/fork', {
        ...common,
        threadId,
        lastTurnId: throughTurn,
        excludeTurns: true,
        deferGoalContinuation: true,
      })
      if (thread.id === threadId) {
        throw new Error('Could not create a separate continuation.')
      }
      return opened(thread)
    }
    // Only retry explicit writer contention. Never retry a start or fork.
    for (const delay of [0, 220, 550]) {
      if (delay) {
        await wait(delay)
      }
      try {
        const { thread } = await this.rpc('thread/resume', { ...common, threadId, excludeTurns: true })
        if (thread.id !== threadId) {
          throw new Error('Codex resumed a different thread.')
        }
        return await opened(thread)
      } catch (error) {
        if (!/active writer/i.test(message(error))) {
          throw error
        }
      }
    }
    return { kind: 'busy', source: previous }
  }
  name(ref: Ref, threadId: string, title: string) {
    const name = 'Perch · ' + ref.repo + ' #' + ref.number + ' · ' + title
    return this.rpc('thread/name/set', { threadId, name })
  }
}
