import { inChatGPT } from '../surface'
import {
  Bot,
  ListChecks,
  CheckCheck,
  FilePenLine,
  Inbox as Tray,
  MessagesSquare,
  Search,
  SendHorizontal,
  UserRound,
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import type { View } from '../../shared/domain'

type Item = [View, string, LucideIcon]
export const conversations: Item = inChatGPT
  ? ['conversations', 'Review chats', MessagesSquare]
  : ['conversations', 'Codex reviews', Bot]
export const views: Array<Item> = [
  ['inbox', 'Inbox', ListChecks],
  ...(inChatGPT ? [conversations] : []),
  ['mine', 'My pull requests', UserRound],
  ['requested', 'Requested of me', Tray],
  ['byme', 'Requested by me', SendHorizontal],
  ['reviewed', 'Reviewed', CheckCheck],
  ['involved', 'Involved', MessagesSquare],
  ['drafts', 'Local drafts', FilePenLine],
  ...(inChatGPT ? [] : [conversations]),
  ['search', 'All pull requests', Search],
]
export const requestViews = new Set(['requested', 'direct', 'teams'])
