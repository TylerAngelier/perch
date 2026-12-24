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

export const views: Array<[View, string, LucideIcon]> = [
  ['inbox', 'Inbox', ListChecks],
  ['mine', 'My pull requests', UserRound],
  ['requested', 'Requested of me', Tray],
  ['byme', 'Requested by me', SendHorizontal],
  ['reviewed', 'Reviewed', CheckCheck],
  ['involved', 'Involved', MessagesSquare],
  ['drafts', 'Local drafts', FilePenLine],
  ['conversations', 'Codex reviews', Bot],
  ['search', 'All pull requests', Search],
]
export const requestViews = new Set(['requested', 'direct', 'teams'])
