import { z } from 'zod'
import type { App } from '@modelcontextprotocol/ext-apps'
import { panelTool } from '../../shared/contracts/chatgpt'
import type { ChatAction } from '../../shared/contracts/chatgpt'
import { parseReply } from '../../shared/contracts/ipc'
import type { Bridge } from '../../shared/contracts/ipc'
import {
  eventSchema,
  parsePullLink,
  pullPage,
  uiSchema,
  linkedReview,
  refSchema,
} from '../../shared/domain'
import type { AgentEvent, Settings, Ref } from '../../shared/domain'
import { requireHost } from '../../shared/host'

export function connectPanel(app: App) {
  let identity: { host?: string; login?: string } = {}
  const listeners = new Set<(input: AgentEvent) => void>()
  const emit = (event: AgentEvent) => {
    for (const callback of listeners) {
      callback(event)
    }
  }
  const inThread =
    document.documentElement.dataset.chatgpt === 'thread' ||
    document.documentElement.dataset.chatgpt === 'deepLink'
  let current: string | undefined
  async function chat(ref: Ref, action: ChatAction) {
    if (!identity.login || !identity.host) {
      throw new Error('Connect GitHub before linking a review.')
    }
    const result = await app.callServerTool({
      name: 'perch_chat',
      arguments: { ...identity, ref, action },
    })
    if (result.isError) {
      throw new Error(
        result.content.find((block) => block.type === 'text')?.text || 'Could not open the review chat.',
      )
    }
  }
  let settings: Settings | undefined
  // null means the opener rejected the URL. It must block both path-only
  // fallback and automatic resumption, even when auth has not completed yet.
  let pending: string | null | undefined
  const navigate = (url: string | null, source: 'event' | 'initial' = 'event') => {
    if (!identity.host || !identity.login || !listeners.size) {
      // A tool result can supply a full URL before connect finishes. Host context
      // is a fallback for initial navigation and must not replace that URL.
      if (source !== 'initial' || pending === undefined) {
        pending = url
      }
      return
    }
    if (url === '/') {
      emit({ kind: 'command', command: 'inbox' })
      return
    }
    const link = url && parsePullLink(url, identity.host)
    if (link) {
      emit({ kind: 'open', source: 'inbox', ref: link.ref, target: pullPage(link.url) })
    } else {
      emit({ kind: 'toast', text: 'Open a pull request from your connected GitHub host.' })
    }
  }
  function flushNavigation() {
    if (pending !== undefined && identity.login && listeners.size) {
      const url = pending
      pending = undefined
      navigate(url)
    }
  }
  const bridge: Bridge = {
    listen(callback) {
      listeners.add(callback)
      flushNavigation()
      return () => listeners.delete(callback)
    },
    async call(method, arg) {
      if (method === 'active') {
        return parseReply(method, [])
      }
      if (method === 'codexVersion') {
        return parseReply(method, null)
      }
      if (method === 'editorAvailable') {
        return parseReply(method, false)
      }
      if (method === 'copy') {
        if (!navigator.clipboard) {
          throw new Error('Clipboard access is unavailable. Select the text and copy it manually.')
        }
        await navigator.clipboard.writeText(String(arg))
        return parseReply(method, undefined)
      }
      if (method === 'external') {
        const url = new URL(String(arg))
        if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
          throw new Error('Use an HTTP or HTTPS link.')
        }
        const result = await app.openLink({ url: url.href })
        if (result.isError) {
          throw new Error('ChatGPT could not open this link.')
        }
        return parseReply(method, undefined)
      }
      const request = identity
      let payload: unknown = arg
      if (method === 'settings' && settings) {
        const latest = uiSchema.parse(arg)
        const prior = settings
        const changes = Object.fromEntries(
          Object.entries(latest).filter(
            ([key, value]) =>
              JSON.stringify(prior[uiSchema.keyof().parse(key)]) !== JSON.stringify(value),
          ),
        )
        if (inThread) {
          Reflect.deleteProperty(changes, 'tabs')
          Reflect.deleteProperty(changes, 'current')
        }
        settings = latest
        if (!Object.keys(changes).length) {
          return parseReply(method, undefined)
        }
        payload = changes
      }
      const result = await app.callServerTool({
        name: panelTool(method),
        arguments: { method, ...(payload === undefined ? null : { arg: payload }), ...request },
      })
      if (result.isError) {
        throw new Error(
          result.content.find((item) => item.type === 'text')?.text ||
            'ChatGPT could not complete this action.',
        )
      }
      if (!result._meta) {
        throw new Error('The Perch response was incomplete. Reopen this panel to reconnect.')
      }
      if (request !== identity) {
        throw new Error('The connected account changed.')
      }
      const { value, events } = result._meta
      if (method === 'init') {
        const info = parseReply('init', value)
        identity = { host: info.profile.host, login: info.profile.login }
        // Opening a panel should never silently attach another chat's PR.
        current = inThread ? z.uuid().safeParse(result._meta.thread).data : undefined
        const resume = linkedReview.safeParse(result._meta.resume).data
        info.settings.current =
          pending === undefined &&
          current &&
          resume?.id === current &&
          document.documentElement.dataset.chatgpt === 'thread'
            ? refSchema.parse(resume)
            : null
        if (inThread) {
          info.settings.tabs = info.settings.current ? [info.settings.current] : []
        }
        settings = info.settings
        flushNavigation()
        return parseReply(method, info)
      }
      if (method === 'switchHost') {
        pending = undefined
        current = undefined
        settings = undefined
        identity = { host: requireHost(String(arg)) }
        window.dispatchEvent(new Event('perch-reconnect'))
      }
      const parsed = parseReply(method, value)
      if (Array.isArray(events)) {
        for (const e of events) {
          emit(eventSchema.parse(e))
        }
      }
      return parsed
    },
  }
  return { navigate, bridge, chat, activeChat: () => current }
}
