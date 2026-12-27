import { useSyncExternalStore } from 'react'
import type { ComponentType } from 'react'
import type { Anchor, Ref } from '../shared/domain'
import type { Bridge } from '../shared/contracts/ipc'
import type { ChatAction } from '../shared/contracts/chatgpt'

export type Attachment = {
  label: string
  text: string
  anchor?: Anchor
  prompt?: string
  review?: { head: string; id: string }
}

export const inChatGPT =
  typeof document !== 'undefined' && document.documentElement.hasAttribute('data-chatgpt')
export const agentName = inChatGPT ? 'ChatGPT' : 'Codex'
type Extension = {
  bridge: Bridge
  Tools: ComponentType
  Resume: ComponentType<{ pull: Ref; history?: boolean }>
  activeChat: () => string | undefined
  chat: (ref: Ref, action: ChatAction) => Promise<void>
  Ask: ComponentType<{ attachment: Attachment | undefined; close: () => void }>
  theme: () => 'light' | 'dark' | undefined
  worker?: string | undefined
}
export let extension: Extension | undefined
export function installExtension(host: Extension) {
  extension = host
}
function subscribe(update: () => void) {
  window.addEventListener('perch-theme', update)
  return () => window.removeEventListener('perch-theme', update)
}
export function useEffectiveTheme(theme: 'light' | 'dark' | 'system') {
  const fromHost = useSyncExternalStore(subscribe, () => extension?.theme())
  return theme === 'system' ? (fromHost ?? theme) : theme
}
