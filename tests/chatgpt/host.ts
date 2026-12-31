import { readFile } from 'node:fs/promises'
import type { OpenAIMessageParams } from '@openai/mcp-extensions/app'
import type { McpUiInitializeResult } from '@modelcontextprotocol/ext-apps'
import type { Page } from 'playwright-core'
import { panelTools } from '../../src/shared/contracts/chatgpt'
import type { ChatAction, PanelTool } from '../../src/shared/contracts/chatgpt'
import type { Operation, Params } from '../../src/shared/contracts/ipc'
import type { Anchor, LinkedReview, Ref } from '../../src/shared/domain'

export const host = 'https://host.example.test/'
const html = await readFile('dist/chatgpt/plugins/perch/perch.html', 'utf8')
export const shell = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:; worker-src blob:; frame-src 'self'">
<style>
  body { margin: 0 }
  iframe { display: block; border: 0; width: 100vw; height: 100vh }
</style><iframe sandbox="allow-scripts"></iframe>`

type Identity = { host?: string; login?: string }
type AgentDraft = { body: string; ref: Ref; anchor: Anchor; head: string; base: string }
type Panel = {
  surface: 'global' | 'thread' | 'deepLink' | 'patch'
  thread?: string
  url?: string
  initialPath?: string
  rejectedURL?: string
  links?: Array<LinkedReview>
  patch?: string
  legacy?: boolean
}
const file = { name: 'Fix.patch', resourceUri: 'file-handle://patch/123' }
type Request = { jsonrpc: string; id?: string | number } & (
  | { method: 'ui/initialize'; params: { protocolVersion: string } }
  | { method: 'ui/notifications/initialized' | 'ui/update-model-context'; params?: unknown }
  | { method: 'ui/open-link'; params: { url: string } }
  | { method: 'ui/message'; params: OpenAIMessageParams }
  | {
      method: 'resources/read' | 'resources/subscribe' | 'resources/unsubscribe'
      params: { uri: string }
    }
  | {
      method: 'tools/call'
      params:
        | { name: PanelTool; arguments: Identity & { method: Operation; arg?: Params<Operation> } }
        | { name: 'perch_agent_draft'; arguments: Identity & AgentDraft }
        | { name: 'perch_chat'; arguments: Identity & { ref: Ref; action: ChatAction } }
    }
)

// Only the parent has the Electron preload. The packaged app runs in an
// opaque-origin frame and must reach the synthetic fixture via MCP Apps.
export async function mount(w: Page, panel: Panel) {
  await w.goto(host)
  return w.evaluateHandle(
    ({ html, panel, panelTools, file }) => {
      const frame = document.querySelector('iframe')
      if (!frame) {
        throw new Error('Missing app frame')
      }
      const messages: Array<OpenAIMessageParams> = []
      const calls: Array<string> = []
      const opened: Array<string> = []
      const errors: Array<string> = []
      const actions: Array<ChatAction> = []
      const { surface, thread, links = [], url } = panel
      window.addEventListener('message', (event: MessageEvent<Request>) => {
        if (event.source !== frame.contentWindow || event.data?.jsonrpc !== '2.0' || !event.data.method) {
          return
        }
        const { id, method, params } = event.data
        const rpc = {
          reply(result: unknown) {
            frame.contentWindow?.postMessage({ jsonrpc: '2.0', id, result }, '*')
          },
          fail(text: string) {
            errors.push(text)
            this.reply({ isError: true, content: [{ type: 'text', text }] })
          },
        }
        if (method === 'ui/initialize') {
          rpc.reply({
            protocolVersion: params.protocolVersion,
            hostInfo: { name: 'ChatGPT', version: '1.0.0' },
            hostCapabilities: {
              serverTools: {},
              message: { text: {} },
              updateModelContext: { text: {}, structuredContent: {} },
              experimental: panel.legacy ? {} : { 'openai/message': {}, 'openai/resource': {} },
            },
            hostContext: {
              displayMode: 'fullscreen',
              theme: 'light',
              platform: 'desktop',
              ...(panel.rejectedURL || (surface === 'deepLink' && !url)
                ? { toolInfo: { tool: { name: 'perch_link', inputSchema: { type: 'object' as const } } } }
                : null),
              ...(panel.initialPath ? { 'openai/deepLink': { url: panel.initialPath } } : null),
              safeAreaInsets: { top: 10, right: 0, bottom: 14, left: 0 },
            },
          } satisfies McpUiInitializeResult)
        } else if (method === 'ui/notifications/initialized') {
          if (panel.rejectedURL) {
            frame.contentWindow?.postMessage(
              {
                jsonrpc: '2.0',
                method: 'ui/notifications/tool-input',
                params: { arguments: { url: panel.rejectedURL } },
              },
              '*',
            )
            frame.contentWindow?.postMessage(
              {
                jsonrpc: '2.0',
                method: 'ui/notifications/tool-result',
                params: { isError: true, content: [{ type: 'text', text: 'Rejected opener' }] },
              },
              '*',
            )
            return
          }
          frame.contentWindow?.postMessage(
            {
              jsonrpc: '2.0',
              method: 'ui/notifications/tool-result',
              params: {
                content: [],
                structuredContent: surface === 'patch' ? { surface: 'file', file } : { surface, url },
              },
            },
            '*',
          )
        } else if (
          method === 'resources/read' ||
          method === 'resources/subscribe' ||
          method === 'resources/unsubscribe'
        ) {
          calls.push(method)
          if (surface !== 'patch' || params.uri !== file.resourceUri) {
            rpc.fail('Unexpected file handle')
          } else {
            rpc.reply(
              method === 'resources/read' ? { contents: [{ uri: params.uri, text: panel.patch }] } : {},
            )
          }
        } else if (method === 'tools/call') {
          const { name, arguments: args } = params
          if (
            !('method' in args && ['hosts', 'init'].includes(args.method)) &&
            (args.host !== 'fixture.example.test' || args.login !== 'reviewer')
          ) {
            rpc.fail('Missing fixture account on ' + name)
            return
          }
          if (name === 'perch_chat') {
            const { action, ref } = args
            actions.push(action)
            if (action.type === 'link' && thread) {
              links.unshift({ ...ref, id: thread, head: action.head, updated: Date.now() })
            } else if (action.type === 'forget') {
              const index = links.findIndex((item) => item.id === action.id)
              if (index >= 0) {
                links.splice(index, 1)
              }
            }
            rpc.reply({ content: [] })
            return
          }
          if (name === 'perch_agent_draft') {
            const { ref, head, anchor, body } = args
            calls.push(name)
            void window.perch
              .call('draft', { ref, draft: { head, anchor, body, code: '', kind: 'comment' } })
              .then((value) => rpc.reply({ content: [], _meta: { value } }))
              .catch((error: unknown) => rpc.fail(String(error)))
            return
          }
          if (
            (name !== 'perch_read' && name !== 'perch_save') ||
            !panelTools[name].some((method) => method === args.method)
          ) {
            rpc.fail('Unexpected MCP tool ' + name)
            return
          }
          calls.push(name + '.' + args.method)
          const latest = links[0]
          if (args.method === 'index' && latest) {
            const value = [
              {
                repo: latest.repo,
                number: latest.number,
                title: 'Linked test review',
                count: 0,
                threads: links.length,
                threadTitles: [],
                lastMessage: latest.updated,
                hasWorkspace: false,
                updated: latest.updated,
                chats: links,
              },
            ]
            rpc.reply({ content: [], _meta: { value } })
            return
          }
          const events =
            args.method === 'draft' && args.arg && typeof args.arg === 'object' && 'ref' in args.arg
              ? [{ kind: 'local', ref: args.arg.ref }]
              : []
          void window.perch
            .call(args.method, args.arg)
            .then((value) => {
              const link =
                args.method === 'init' ? { thread, resume: links.find((chat) => chat.id === thread) } : {}
              rpc.reply({ content: [], _meta: { value, events, ...link } })
            })
            .catch((error: unknown) => rpc.fail(String(error)))
        } else if (method === 'ui/open-link') {
          opened.push(params.url)
          rpc.reply({})
        } else if (method === 'ui/message') {
          messages.push(params)
          rpc.reply({})
        } else if (id !== undefined) {
          rpc.reply({})
        }
      })
      frame.srcdoc = html.replace('data-chatgpt>', 'data-chatgpt="' + surface + '">')
      return { messages, calls, opened, errors, links, actions, panel }
    },
    { html, panel, panelTools, file },
  )
}

export async function notify(w: Page, method: string, params: object) {
  await w.evaluate(
    ({ method, params }) => {
      document
        .querySelector('iframe')
        ?.contentWindow?.postMessage({ jsonrpc: '2.0', method, params }, '*')
    },
    { method, params },
  )
}

// Inbound MCP tools are registered by the app. They use the same transport
// as calls to the server, but their requests originate in the parent.
export function request(w: Page, method: 'tools/list' | 'tools/call', params: object = {}) {
  return w.evaluate(
    ({ method, params }) => {
      const frame = document.querySelector('iframe')?.contentWindow
      if (!frame) {
        throw new Error('Missing app frame')
      }
      const id = crypto.randomUUID()
      const result = Promise.withResolvers<unknown>()
      const timer = setTimeout(() => result.reject(new Error('Timed out on ' + method)), 5000)
      const lifetime = new AbortController()
      window.addEventListener(
        'message',
        (e: MessageEvent<{ id: string; result: unknown; error?: { message: string } }>) => {
          if (e.source === frame && e.data?.id === id) {
            if (e.data.error) {
              result.reject(new Error(e.data.error.message))
            } else {
              result.resolve(e.data.result)
            }
          }
        },
        { signal: lifetime.signal },
      )
      frame.postMessage({ jsonrpc: '2.0', id, method, params }, '*')
      return result.promise.finally(() => {
        clearTimeout(timer)
        lifetime.abort()
      })
    },
    { method, params },
  )
}
