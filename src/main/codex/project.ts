import type { Rpc } from './protocol'

const name = 'perch-reviews'

// The project groups chats only. Each thread keeps its own PR checkout.
export async function reviewProject(rpc: Rpc): Promise<string> {
  let cursor: string | null | undefined
  do {
    const page = await rpc('project/list', { cursor, limit: 100 })
    const found = page.data.find((project) => project.name === name)
    if (found) {
      return found.id
    }
    cursor = page.nextCursor
  } while (cursor)

  // Two PRs can start concurrently, even in separate clients sharing a Codex home.
  const { project } = await rpc('project/create', {
    name,
    roots: [],
    idempotencyKey: 'perch-reviews-v1',
  })
  if (project.name !== name) {
    throw new Error('Codex returned a different review project.')
  }
  return project.id
}
