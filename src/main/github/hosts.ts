import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanEnv, run } from '../system'
import { parseHost, publicHost, requireHost } from '../../shared/host'

export async function cliHosts() {
  const result = await run('gh', ['auth', 'status', '--json', 'hosts', '--jq', '.hosts | keys[]'], {
    env: { ...cleanEnv(), GH_PROMPT_DISABLED: '1' },
    timeout: 5500,
  }).catch(() => '')
  return [
    ...new Set(
      result
        .split('\n')
        .map(parseHost)
        .filter((s): s is string => !!s),
    ),
  ]
}

export async function initialHost(root: string) {
  try {
    return requireHost(readFileSync(join(root, 'github-host'), 'utf8'))
  } catch (error) {
    if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') {
      throw error
    }
  }
  if (process.env.GH_HOST) {
    return requireHost(process.env.GH_HOST)
  }
  const available = await cliHosts()
  return available.length === 1 && available[0] ? available[0] : publicHost
}

export function saveHost(root: string, input: string) {
  const name = join(root, 'github-host')
  writeFileSync(name + '.tmp', requireHost(input) + '\n', { mode: 0o600 })
  renameSync(name + '.tmp', name)
}

// Keep the original GitHub.com layout. Even identical login/repo/PR triples
// on another host must never select the public drafts, sessions or git cache.
export function accountRoot(root: string, input: string, login: string) {
  const host = requireHost(input)
  if (!/^[a-z\d_-][\w.-]{0,149}$/i.test(login)) {
    throw new Error('Unexpected GitHub login.')
  }
  return join(host === publicHost ? root : join(root, 'hosts', host), 'accounts', login.toLowerCase())
}
