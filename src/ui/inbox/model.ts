import { key, parseRef } from '../../shared/domain'
import type { InboxPage, Ref, PRIndexItem } from '../../shared/domain'

export function directTarget(text: string, host: string, repos: Array<string>) {
  const term = text.trim()
  const repo = repos.length === 1 ? repos[0] : undefined
  if (repo && /^#?\d+$/.test(term)) {
    return parseRef(repo + '#' + term.replace('#', ''), host)
  }
  return parseRef(term, host)
}

export function remoteRows(pages: Array<InboxPage>) {
  const byPR = new Map(pages.flatMap((p) => p.items).map((pr) => [key(pr), pr]))
  return [...byPR.values()]
}

export function localRows(
  recent: Array<PRIndexItem>,
  conversations: boolean,
  term: string,
  exact: Ref | null = null,
) {
  const locals = new Map(recent.map((p) => [key(p), p]))
  const drafts = recent.filter((p) => p.count > 0)
  const chats = recent
    .filter((p) => p.threads > 0)
    .sort((a, b) => (b.lastMessage || 0) - (a.lastMessage || 0))
  const filtered = (conversations ? chats : drafts).filter((p) => {
    if (exact) {
      return key(p) === key(exact)
    }
    return [p.title, key(p), ...(conversations ? p.threadTitles : [])]
      .join(' ')
      .toLowerCase()
      .includes(term.toLowerCase())
  })
  return { locals, drafts, chats, filtered }
}

export type Selection = { scope: string; id: string }
export function selectedIndex(results: ReadonlyArray<Ref>, scope: string, selection?: Selection) {
  return selection?.scope === scope
    ? Math.max(
        0,
        results.findIndex((row) => key(row) === selection.id),
      )
    : 0
}
