import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const cliPaths = [
  join(homedir(), '.local/bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  join(homedir(), '.volta/bin'),
  join(homedir(), '.cargo/bin'),
  '/usr/bin',
  '/bin',
  '/usr/sbin',
  '/sbin',
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS',
]
export function ensurePath() {
  process.env.PATH = [
    ...new Set([...(process.env.PATH || '').split(':'), ...cliPaths].filter((s) => s.startsWith('/'))),
  ].join(':')
}
export function executable(name: string) {
  const found = (process.env.PATH || '')
    .split(':')
    .filter((d) => d.startsWith('/'))
    .map((d) => join(d, name))
    .find((p) => existsSync(p))
  return found || name
}
export function cleanEnv() {
  const env: NodeJS.ProcessEnv = {}
  for (const k of [
    'HOME',
    'USER',
    'LOGNAME',
    'SHELL',
    'TMPDIR',
    'PATH',
    'LANG',
    'LC_ALL',
    'SSH_AUTH_SOCK',
    'XDG_CONFIG_HOME',
    'GH_CONFIG_DIR',
    'CODEX_HOME',
    '__CF_USER_TEXT_ENCODING',
    'SSL_CERT_FILE',
    'GIT_SSL_CAINFO',
    'NODE_EXTRA_CA_CERTS',
  ]) {
    if (process.env[k]) {
      env[k] = process.env[k]
    }
  }
  return env
}
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
export function redact(s: string) {
  return s
    .replaceAll(/(?:gh[opsur]_|github_pat_|sk-(?:proj-)?)[a-zA-Z0-9_-]{15,}/gi, '[redacted]')
    .replaceAll(/(\bauthorization:[ \t]*)(?:(?:bearer|basic|token)[ \t]+)?[^\s"']+/gi, '$1[redacted]')
    .replaceAll(/(\bbearer[ \t]+)[^\s"']+/gi, '$1[redacted]')
    .replaceAll(
      /(\b(?:GH_TOKEN|GITHUB_TOKEN|GH_ENTERPRISE_TOKEN|GITHUB_ENTERPRISE_TOKEN|OPENAI_API_KEY)[ \t]*=[ \t]*["']?)[^\s"']+/gi,
      '$1[redacted]',
    )
}
export function run(
  file: string,
  args: Array<string>,
  opts: {
    env?: NodeJS.ProcessEnv
    cwd?: string
    timeout?: number
    maxBuffer?: number
    input?: string
  } = {},
): Promise<string> {
  const { input, ...options } = opts
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { encoding: 'utf8', timeout: 30_000, maxBuffer: 10 * 1024 * 1024, windowsHide: true, ...options },
      (e, stdout, stderr) => {
        if (!e) {
          return resolve(stdout)
        }
        if (e.code === 'ENOENT') {
          return reject(new Error('Could not find ' + file + '. Check your installation.'))
        }
        const msg =
          stderr.trim() || (e.killed ? 'Command timed out' : e.message.split('\n')[0] || 'Command failed')
        reject(new Error(redact(msg).slice(-2000)))
      },
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
}
