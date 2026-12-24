import type { Services, Platform } from '../bootstrap/services'
import { handle } from './handle'
import { otherHost } from '../../shared/host'
import { activity, commits, pull } from '../github/pull'
import { inbox } from '../github/inbox'
import { annotations, checks, jobLog } from '../github/checks'
import { webUrl } from './links'
export function browsingHandlers(s: Services, platform: Platform) {
  const { api, profile, store, agent, files, queue } = s
  return {
    init: handle('init', () => ({
      profile,
      settings: store.settings(),
      version: platform.version,
      active: agent.active(),
    })),
    settings: handle('settings', (v) => {
      store.set('settings', v)
      queue.configure(v)
    }),
    workload: handle('workload', () => queue.view()),
    triage: handle('triage', (input) => queue.change(input)),
    syncInbox: handle('syncInbox', (reason) => {
      if (reason === 'refresh') {
        void queue.sync(true)
      } else if (reason === 'recover') {
        queue.wake()
      } else {
        queue.open()
      }
    }),
    index: handle('index', () => store.index()),
    inbox: handle('inbox', (f) => {
      if (f.view === 'inbox') {
        throw new Error('Use the actionable inbox for this view.')
      }
      if (otherHost(f.query, api.host)) {
        throw new Error('Switch GitHub hosts to open that pull request.')
      }
      return inbox(api, f, store.settings())
    }),
    pull: handle('pull', async (ref) => {
      const p = await pull(api, ref)
      store.remember(p)
      return p
    }),
    seen: handle('seen', ({ ref, updated }) => store.markSeen(ref, updated)),
    activity: handle('activity', (ref) => activity(api, ref)),
    commits: handle('commits', (ref) => commits(api, ref)),
    reviewSummary: handle('reviewSummary', ({ ref, head, from }) => files.reviewSummary(ref, head, from)),
    files: handle('files', async ({ ref, head, base, scope }) => {
      if (!scope || scope.kind === 'full') {
        await s.viewed.flush({ ref, head })
      }
      return files.withViews(ref, head, base, scope)
    }),
    directory: handle('directory', (input) => s.navigation.directory(input, input.more)),
    readSource: handle('readSource', (file) => s.navigation.read(file)),
    investigate: handle('investigate', (input) => s.navigation.lookup(input)),
    editorAvailable: handle('editorAvailable', (file) => s.navigation.available(file)),
    openEditor: handle('openEditor', async (file) => {
      if (!platform.openEditor) {
        throw new Error('No external editor available.')
      }
      await platform.openEditor(await s.navigation.editorPath(file))
    }),
    pair: handle('pair', ({ ref, head, base, path, scope }) => files.pair(ref, head, base, path, scope)),
    viewed: handle('viewed', ({ ref, head, paths, viewed }) => s.viewed.mark(ref, head, paths, viewed)),
    checks: handle('checks', ({ ref, head }) => checks(api, ref, head)),
    annotations: handle('annotations', ({ ref, id }) => annotations(api, ref, id)),
    jobLog: handle('jobLog', ({ ref, id }) => jobLog(api, ref, id)),
    external: handle('external', (url) => platform.external(webUrl(url))),
    copy: handle('copy', (text) => platform.copy(text)),
  }
}
