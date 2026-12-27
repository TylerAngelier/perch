import { z } from 'zod'
import {
  agentPrompt,
  draftSchema,
  filePath,
  inboxSchema,
  refSchema,
  shaSchema,
  textBody,
  uid,
  uiSchema,
  verdictSchema,
  activeSessions,
  agentCatalog,
  agentSnapshot,
  profileSchema,
  indexItem,
  inboxPage,
  pullSchema,
  activitySchema,
  commitSchema,
  fileListSchema,
  diffScope,
  fileData,
  checkResult,
  annotationSchema,
  localState,
  workspaceInfo,
  workspacePreview,
  workspace,
  positionSchema,
} from '../domain'
import type { AgentEvent } from '../domain'
import { workload, triageChange, reviewStats } from './triage'
import { safeWrite } from './write'
import { directory, investigation, lookup, revision as codeRevision, sourceFile } from './navigation'

const review = z.object({ ref: refSchema, head: shaSchema })
const fileList = review.extend({ base: shaSchema, scope: diffScope.optional() })
const thread = z.object({ ref: refSchema, id: uid })
const job = z.object({ ref: refSchema, id: z.number().int().positive() })
const revision = z.object({ ref: refSchema, revision: z.string().regex(/^[0-9a-f]{14}$/) })
const editorId = z.string().min(1).max(5000)
const unset = z.void()

const operation = <I extends z.ZodType, O extends z.ZodType>(input: I, output: O) => ({ input, output })

// The main process parses inputs before dispatch. Preload checks replies before
// passing them to the sandbox. Both sides derive their types from this table.
const contract = {
  hosts: operation(unset, z.object({ selected: z.string(), available: z.array(z.string()) })),
  switchHost: operation(z.string().max(300), unset),
  codexVersion: operation(unset, z.string().nullable()),
  init: operation(
    unset,
    z.object({ profile: profileSchema, settings: uiSchema, version: z.string(), active: activeSessions }),
  ),
  settings: operation(uiSchema, unset),
  index: operation(unset, z.array(indexItem)),
  inbox: operation(inboxSchema, inboxPage),
  pull: operation(refSchema, pullSchema),
  seen: operation(z.object({ ref: refSchema, updated: z.string().max(50) }), unset),
  activity: operation(refSchema, activitySchema),
  commits: operation(refSchema, z.array(commitSchema)),
  workload: operation(unset, workload),
  syncInbox: operation(z.enum(['open', 'refresh', 'recover']), unset),
  triage: operation(triageChange, unset),
  reviewSummary: operation(review.extend({ from: shaSchema }), reviewStats.nullable()),
  files: operation(fileList, fileListSchema),
  directory: operation(codeRevision.extend({ more: z.boolean().optional() }), directory),
  readSource: operation(sourceFile, z.string()),
  investigate: operation(investigation, lookup),
  editorAvailable: operation(sourceFile, z.boolean()),
  openEditor: operation(sourceFile, unset),
  pair: operation(fileList.extend({ path: filePath }), fileData),
  viewed: operation(
    review.extend({ paths: z.array(filePath).min(1).max(3000), viewed: z.boolean() }),
    z.boolean(),
  ),
  checks: operation(review, checkResult),
  annotations: operation(job, z.array(annotationSchema)),
  jobLog: operation(job, z.string()),
  publish: operation(safeWrite, z.object({ message: z.string(), url: z.string().optional() })),
  local: operation(refSchema, localState.extend({ external: z.boolean() })),
  draft: operation(z.object({ ref: refSchema, draft: draftSchema }), z.string()),
  drop: operation(z.object({ ref: refSchema, id: z.uuid(), revision: z.uuid() }), unset),
  summary: operation(
    review.extend({
      summary: z.string().max(65_000),
      verdict: verdictSchema,
      summaryRevision: z.uuid().optional(),
    }),
    z.uuid(),
  ),
  getText: operation(z.object({ ref: refSchema, id: editorId }), z.string()),
  saveText: operation(z.object({ ref: refSchema, id: editorId, text: z.string().max(100_000) }), unset),
  position: operation(positionSchema.extend({ ref: refSchema, scope: z.string().max(160) }), unset),
  external: operation(z.string().max(16_000), unset),
  copy: operation(z.string().max(10_000_000), unset),
  workspaces: operation(
    unset,
    z.array(workspaceInfo.extend({ external: z.boolean(), running: z.boolean() })),
  ),
  workspace: operation(refSchema, workspaceInfo),
  workFiles: operation(refSchema, z.array(z.string())),
  reveal: operation(refSchema, unset),
  pin: operation(z.object({ ref: refSchema, pin: z.boolean() }), unset),
  update: operation(review, workspace),
  remove: operation(refSchema, z.boolean()),
  sweep: operation(unset, z.array(z.string())),
  preview: operation(refSchema, workspacePreview),
  commit: operation(revision.extend({ title: textBody }), z.string()),
  push: operation(revision, z.string()),
  catalog: operation(refSchema, agentCatalog),
  active: operation(unset, activeSessions),
  snapshot: operation(thread, agentSnapshot.nullable()),
  more: operation(thread, agentSnapshot),
  start: operation(
    review.extend({
      id: uid.optional(),
      model: z.string().max(150).optional(),
      throughTurn: uid.optional(),
    }),
    agentSnapshot,
  ),
  release: operation(thread, unset),
  reclaim: operation(refSchema, unset),
  handoffCLI: operation(thread, unset),
  handoff: operation(thread, unset),
  rename: operation(thread.extend({ title: z.string().trim().min(1).max(120) }), unset),
  archive: operation(thread.extend({ archived: z.boolean() }), unset),
  prompt: operation(z.object({ ref: refSchema, input: agentPrompt }), agentSnapshot),
  stop: operation(thread, unset),
  dequeue: operation(thread.extend({ index: z.number().int().min(0) }), unset),
  respond: operation(
    z.object({
      threadId: uid,
      id: z.string().max(150),
      decision: z.enum(['accept', 'decline']),
      answers: z.record(z.string(), z.string().max(65_000)).optional(),
    }),
    unset,
  ),
}
export type Operation = keyof typeof contract
export type Params<K extends Operation> = z.output<(typeof contract)[K]['input']>
export type Result<K extends Operation> = z.output<(typeof contract)[K]['output']>
// A mapped view preserves the relationship between method and payload when
// indexing the heterogeneous schema collection with a generic operation.
export const operations: {
  [K in Operation]: {
    input: { parse(value: unknown): Params<K> }
    output: { parse(value: unknown): Result<K> }
  }
} = contract
export type Bridge = {
  call: <K extends Operation>(method: K, arg: Params<K>) => Promise<Result<K>>
  listen: (callback: (event: AgentEvent) => void) => () => void
}

export function parseReply<K extends Operation>(method: K, value: unknown): Result<K> {
  return operations[method].output.parse(value)
}
