import { z } from 'zod'
import { initialTriage, triagePreferences } from './triage'
import { refSchema, repoName } from './common'
const filterKeys = [
  'inbox',
  'mine',
  'requested',
  'direct',
  'teams',
  'byme',
  'reviewed',
  'involved',
  'drafts',
  'conversations',
  'search',
  'saved',
] as const
export const inboxSchema = z.object({
  view: z.enum(filterKeys),
  query: z.string().max(1500),
  cursor: z.string().max(2000).optional(),
  sort: z.enum(['updated', 'created', 'comments']),
  order: z.enum(['asc', 'desc']),
  state: z.enum(['open', 'closed', 'merged', 'all']),
})
export type InboxFilter = z.infer<typeof inboxSchema>
export type View = InboxFilter['view']
export const uiSchema = z.object({
  tabs: z.array(refSchema).max(100),
  current: refSchema.nullable(),
  lastView: z.enum(filterKeys).default('inbox'),
  triage: triagePreferences.default(initialTriage),
  theme: z.enum(['system', 'light', 'dark']),
  style: z.enum(['unified', 'split']),
  wrap: z.boolean(),
  semanticNavigation: z.boolean().default(false),
  ignoreWhitespace: z.boolean(),
  saved: z
    .array(
      z.object({
        name: z.string().max(80),
        query: z.string().max(1500),
        state: z.enum(['open', 'closed', 'merged', 'all']).optional(),
      }),
    )
    .max(100),
  notify: z.boolean(),
  model: z.string().max(150),
  effort: z.string().max(50),
  repos: z.array(repoName).max(100),
  orgs: z.array(z.string().regex(/^[\w.-]{1,120}$/)).max(50),
  autoRefresh: z.boolean(),
  hideGenerated: z.boolean(),
  sidebarWidth: z.number().min(150).max(640),
  chatWidth: z.number().min(250).max(1200),
  cleanup: z.boolean(),
  closedDays: z.number().int().min(1).max(3650),
  idleDays: z.number().int().min(1).max(3650),
})
export type Settings = z.infer<typeof uiSchema>
export const defaults: Settings = {
  tabs: [],
  current: null,
  lastView: 'inbox',
  triage: initialTriage,
  theme: 'system',
  style: 'unified',
  wrap: true,
  semanticNavigation: false,
  ignoreWhitespace: false,
  saved: [],
  notify: true,
  model: '',
  effort: '',
  repos: [],
  orgs: [],
  autoRefresh: true,
  hideGenerated: true,
  sidebarWidth: 228,
  chatWidth: 380,
  cleanup: true,
  closedDays: 1,
  idleDays: 14,
}
