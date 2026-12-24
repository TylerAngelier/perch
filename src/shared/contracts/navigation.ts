import { z } from 'zod'
import { filePath, refSchema, shaSchema } from './common'

export const repositoryPathLimit = 250_000
export const revision = z.object({ ref: refSchema, sha: shaSchema })
export type Revision = z.infer<typeof revision>
export const sourceFile = revision.extend({ path: filePath })
const location = z.object({
  path: filePath,
  line: z.number().int().positive(),
  column: z.number().int().nonnegative(),
})
export type Location = z.infer<typeof location>
export type Destination = Location & { sha: string; provider?: Lookup['provider'] | undefined }
export const match = location.extend({
  name: z.string(),
  kind: z.string(),
  signature: z.string(),
  documentation: z.string().optional(),
})
export type Match = z.infer<typeof match>
export const lookup = z.object({
  provider: z.enum(['semantic', 'structural']),
  results: z.array(match),
  scanned: z.number(),
  total: z.number(),
  more: z.boolean(),
  resolved: z.boolean(),
  warning: z.string().optional(),
  fallback: z.string().optional(),
})
export type Lookup = z.infer<typeof lookup>
export const directory = z.object({ paths: z.array(filePath), incomplete: z.boolean() })

const origin = location.extend({ name: z.string().min(1).max(256) })
export const investigation = revision.extend({
  query: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('symbols'), term: z.string().max(256) }),
    z.object({ kind: z.literal('definition'), origin }),
    z.object({ kind: z.literal('references'), origin }),
  ]),
  expand: z.boolean().optional(),
})
export type Investigation = z.infer<typeof investigation>
export type SourceFile = z.infer<typeof sourceFile>
