import type { Services, Platform } from '../bootstrap/services'
import { handle } from './handle'
export function workspacesHandlers(s: Services, platform: Platform) {
  const { trees, agent, github } = s
  return {
    workspaces: handle('workspaces', async () =>
      (await trees.all()).map((w) => ({ ...w, external: agent.external(w), running: agent.busy(w) })),
    ),
    workspace: handle('workspace', (ref) => trees.status(ref)),
    workFiles: handle('workFiles', (ref) => trees.files(ref)),
    reveal: handle('reveal', (ref) => platform.reveal(trees.current(ref).path)),
    pin: handle('pin', ({ ref, pin }) => trees.pin(ref, pin)),
    update: handle('update', async ({ ref, head }) => {
      await agent.releasePR(ref)
      return trees.update(ref, head)
    }),
    remove: handle('remove', async (ref) => {
      await agent.releasePR(ref)
      return trees.remove(ref)
    }),
    sweep: handle('sweep', () => trees.sweep()),
    preview: handle('preview', (ref) => trees.preview(ref)),
    commit: handle('commit', async ({ ref, title, revision }) => {
      await agent.releasePR(ref)
      return trees.commit(ref, title, revision)
    }),
    push: handle('push', async ({ ref, revision }) => {
      await agent.releasePR(ref)
      const result = await trees.push(ref, revision)
      github(ref)
      return result
    }),
  }
}
