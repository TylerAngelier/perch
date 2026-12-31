import { z } from 'zod'
import { parseHost, publicHost } from '../host'

export const repoName = z
  .string()
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}\/[a-zA-Z0-9_.-]{1,150}$/)
  .refine((value) => !['.', '..'].includes(value.slice(value.indexOf('/') + 1)))
export const refSchema = z.object({ repo: repoName, number: z.number().int().min(1).max(2_147_483_647) })
export type Ref = z.infer<typeof refSchema>
export const shaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)
export const uid = z.string().regex(/^[\w=-]{1,180}$/)
export const textBody = z.string().trim().min(1, 'Enter some text first').max(65_536)
export const filePath = z
  .string()
  .min(1)
  .max(4096)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !p.includes('\0') &&
      p.split('/').every((seg) => seg !== '.' && seg !== '..' && seg !== ''),
  )
export const lineSchema = z
  .object({
    path: filePath,
    side: z.enum(['LEFT', 'RIGHT']),
    line: z.number().int().positive(),
    startLine: z.number().int().positive().optional(),
  })
  .refine((d) => !d.startLine || d.startLine <= d.line, 'Select a line range in order')
export type Anchor = z.infer<typeof lineSchema>
export const reviewComparison = z.object({
  kind: z.literal('since-review'),
  from: shaSchema,
  reviewId: uid,
})
export const draftSchema = z.object({
  noteComparison: reviewComparison.optional(),
  id: z.string().uuid().optional(),
  revision: z.uuid().optional(),
  head: shaSchema,
  anchor: lineSchema.optional(),
  body: textBody,
  code: z.string().max(50_000).default(''),
  kind: z.enum(['comment', 'note']),
})
export type DraftInput = z.infer<typeof draftSchema>
export const verdictSchema = z.enum(['COMMENT', 'REQUEST_CHANGES', 'APPROVE'])
export type Verdict = z.infer<typeof verdictSchema>

export const key = (ref: Ref) => ref.repo.toLowerCase() + '#' + ref.number
export function parseRef(input: string, host = publicHost): Ref | null {
  const match = input
    .trim()
    .match(/^(?:(?:https?:\/\/)?([^/\s]+)\/)?([^/\s]+\/[^/#\s]+)(?:\/pull\/|#)([1-9]\d*)(?:[/?#].*)?$/i)
  if (!match || (match[1] && parseHost(match[1]) !== host)) {
    return null
  }
  const result = refSchema.safeParse({ repo: match[2], number: Number(match[3]) })
  return result.success ? result.data : null
}
// Inspect the path only after parseRef has accepted this PR on the configured host.
export function pullPage(input: string) {
  const path = input.trim().split(/[?#]/, 1)[0]
  const page = path?.match(/\/pull\/[1-9]\d*\/([^/]+)/i)?.[1]?.toLowerCase()
  return page === 'files' || page === 'checks' ? page : undefined
}
const pullPath = (ref: Ref) => '/' + ref.repo + '/pull/' + ref.number
export const urlFor = (ref: Ref, host: string) => 'https://' + host + pullPath(ref)

// ChatGPT and agent Markdown can supply only a path. Check the original
// reference and the browser's normalized destination before opening either.
export function parsePullLink(input: string, host: string) {
  const href = input.startsWith('/') ? 'https://' + host + input : input
  const ref = parseRef(href, host)
  const url = URL.parse(href)
  if (!ref || url?.protocol !== 'https:' || url.host !== host) {
    return null
  }
  const path = pullPath(ref)
  return url.pathname === path || url.pathname.startsWith(path + '/') ? { ref, url: url.href } : null
}
