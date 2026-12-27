import { execFileSync } from 'node:child_process'
import { log } from 'node:console'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'

const root = fileURLToPath(new URL('../dist/chatgpt', import.meta.url))
const existing = z
  .object({ marketplaces: z.array(z.object({ name: z.string(), root: z.string().optional() })) })
  .parse(
    JSON.parse(execFileSync('codex', ['plugin', 'marketplace', 'list', '--json'], { encoding: 'utf8' })),
  )
  .marketplaces.find((item) => item.name === 'perch-local')
if (existing && existing.root !== root) {
  throw new Error(
    'A different clone already provides perch-local. Run the installer from ' +
      existing.root +
      ' or remove its marketplace first.',
  )
}
if (!existing) {
  execFileSync('codex', ['plugin', 'marketplace', 'add', root], { stdio: 'inherit' })
}
execFileSync('codex', ['plugin', 'add', 'perch@perch-local'], { stdio: 'inherit' })
log('Open Perch from the ChatGPT sidebar or add it beside a chat. If it is missing, restart ChatGPT.')
