import type { Services, Platform } from '../bootstrap/services'
import { handoff } from '../application/sessions'
import { handle } from './handle'
import { resumeCommand, codexUrl } from './links'
export function agentHandlers(s: Services, platform: Platform) {
  const { agent, trees, store } = s
  return {
    codexVersion: handle('codexVersion', () => s.codexVersion()),
    catalog: handle('catalog', (ref) => agent.catalog(ref)),
    active: handle('active', () => agent.active()),
    snapshot: handle('snapshot', ({ ref, id }) => agent.snapshot(ref, id)),
    more: handle('more', ({ ref, id }) => agent.more(ref, id)),
    start: handle('start', ({ ref, head, id, model, throughTurn }) =>
      agent.open(ref, head, id, model, throughTurn),
    ),
    release: handle('release', ({ ref, id }) => agent.release(ref, id)),
    reclaim: handle('reclaim', (ref) => agent.reclaim(ref)),
    handoffCLI: handle('handoffCLI', async ({ ref, id }) => {
      const cmd = resumeCommand(trees.current(ref).path, id)
      await handoff(agent, ref, id, () => platform.copy(cmd))
    }),
    handoff: handle('handoff', async ({ ref, id }) => {
      const url = codexUrl(id)
      if (agent.external(ref) && store.local(ref).active === id) {
        store.thread(ref, id)
        await platform.external(url)
        return
      }
      await handoff(agent, ref, id, async () => {
        try {
          await platform.external(url)
        } catch {
          throw new Error(
            'Install the ChatGPT desktop app to open this thread, or copy its ID for the CLI.',
          )
        }
      })
    }),
    rename: handle('rename', ({ ref, id, title }) => agent.rename(ref, id, title)),
    archive: handle('archive', ({ ref, id, archived }) => agent.archive(ref, id, archived)),
    prompt: handle('prompt', ({ ref, input }) => agent.prompt(ref, input)),
    stop: handle('stop', ({ ref, id }) => agent.stop(ref, id)),
    dequeue: handle('dequeue', ({ ref, id, index }) => agent.dequeue(ref, id, index)),
    respond: handle('respond', ({ threadId, ...answer }) => agent.reply(threadId, answer)),
  }
}
