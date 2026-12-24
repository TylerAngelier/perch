import { useMemo } from 'react'
import type { TokenEventBase } from '@pierre/diffs'
import type { ChangedFile } from '../../shared/domain'
import type { Destination } from '../../shared/contracts/navigation'

type Target = { item: { id: string } }
type Point = { clientX: number; clientY: number }
export type SymbolTarget = Destination & { name: string; anchor: DOMRect; direct: boolean }
export type Interaction = {
  enter: (spot: SymbolTarget, token: HTMLElement) => void
  leave: () => void
}

const keyword = new Set(
  'const let var class import from default export type function void if else new return async await val true false null this public private protected static final void package def pass self fn pub int boolean number string interface extends implements'.split(
    ' ',
  ),
)
const identifier = /[$_\p{ID_Start}][$\u200c\u200d\p{ID_Continue}]*/gu

// A Shiki token can contain punctuation and multiple identifiers. Pierre
// supplies its source offset and element. Hit-test only that one native
// token, including wrapped spans, without traversing the diff's shadow DOM.
function word(token: TokenEventBase, e: Point) {
  const { tokenText, tokenElement } = token
  if (tokenText.length > 1024) {
    return
  }
  const node = tokenElement.firstChild
  for (const match of tokenText.matchAll(identifier)) {
    const name = match[0]
    if (name.length > 256 || keyword.has(name)) {
      continue
    }
    const offset = match.index
    if (name === tokenText) {
      return { name, offset, anchor: tokenElement.getBoundingClientRect() }
    }
    if (node?.nodeType !== Node.TEXT_NODE || node.textContent !== tokenText) {
      continue
    }
    const range = document.createRange()
    range.setStart(node, offset)
    range.setEnd(node, offset + name.length)
    const rect = [...range.getClientRects()].find(
      (r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom,
    )
    if (rect) {
      return { name, offset, anchor: rect }
    }
  }
}
export function revisionAt(path: string, head: string, base: string, left: boolean, file?: ChangedFile) {
  const before = left || file?.status === 'removed'
  return { path: before ? (file?.oldPath ?? path) : path, sha: before ? base : head }
}
export function useTokens(
  head: string,
  base: string,
  changed: Array<ChangedFile> | undefined,
  interaction: Interaction,
) {
  return useMemo(() => {
    const files = new Map(changed?.map((f) => [f.path, f]))
    function inspect(token: TokenEventBase, e: MouseEvent, ctx: Target, direct: boolean) {
      const target = revisionAt(
        ctx.item.id,
        head,
        base,
        'side' in token && token.side === 'deletions',
        files.get(ctx.item.id),
      )
      if (!/\.(?:[cm]?[jt]sx?|java|go|pyi?|rs)$/i.test(target.path)) {
        return
      }
      const hit = word(token, e)
      if (!hit) {
        return
      }
      const { name, anchor, offset } = hit
      interaction.enter(
        { ...target, name, anchor, direct, line: token.lineNumber, column: token.lineCharStart + offset },
        token.tokenElement,
      )
    }
    return {
      useTokenTransformer: true,
      onTokenEnter: (token: TokenEventBase, e: PointerEvent, ctx: Target) => {
        if (!e.buttons) {
          inspect(token, e, ctx, false)
        }
      },
      onTokenLeave: interaction.leave,
      onTokenClick: (token: TokenEventBase, e: MouseEvent, ctx: Target) => {
        if ((e.metaKey || e.ctrlKey) && e.button === 0) {
          e.preventDefault()
          inspect(token, e, ctx, true)
        }
      },
    }
  }, [head, base, changed, interaction])
}
