import { services } from './services'
import type { Platform } from './services'
import { dispatcher } from '../ipc/handle'
import { browsingHandlers } from '../ipc/browsing'
import { reviewsHandlers } from '../ipc/reviews'
import { workspacesHandlers } from '../ipc/workspaces'
import { agentHandlers } from '../ipc/agent'

export async function startService(
  platform: Platform,
  host?: string,
  runtime?: Parameters<typeof services>[2],
) {
  const svc = await services(platform, host, runtime)
  const dispatch = dispatcher({
    ...browsingHandlers(svc, platform),
    ...reviewsHandlers(svc),
    ...workspacesHandlers(svc, platform),
    ...agentHandlers(svc, platform),
  })
  return { ...svc, dispatch }
}
