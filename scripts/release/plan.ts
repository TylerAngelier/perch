import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { delimiter, isAbsolute, join } from 'node:path'

export function argumentsForRelease(args: Array<string>) {
  const [prefix, flag] = args
  if (
    !prefix ||
    !/^[a-f0-9]{7,40}$/i.test(prefix) ||
    args.length > 2 ||
    (flag !== undefined && flag !== '--publish')
  ) {
    throw new Error('Usage: npm run release -- <7–40 digit commit SHA> [--publish]')
  }
  return { prefix: prefix.toLowerCase(), publish: flag === '--publish' }
}

export function resolveCommit(prefix: string, cwd: string) {
  const git = (...args: Array<string>) =>
    execFileSync('git', ['--no-replace-objects', ...args], {
      cwd,
      encoding: 'utf8',
    }).trim()
  const sha = git('rev-parse', '--disambiguate=' + prefix)
  if (!/^[0-9a-f]{40}$/.test(sha) || !sha.startsWith(prefix) || git('cat-file', '-t', sha) !== 'commit') {
    throw new Error('Supply the unique SHA of a commit available locally.')
  }
  return sha
}

export function releasePlan(sha: string, raw: unknown) {
  if (
    !raw ||
    typeof raw !== 'object' ||
    !('name' in raw) ||
    raw.name !== 'perch' ||
    !('version' in raw) ||
    typeof raw.version !== 'string' ||
    !/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(raw.version) ||
    !('scripts' in raw) ||
    !raw.scripts ||
    typeof raw.scripts !== 'object'
  ) {
    throw new Error('Expected a Perch commit with a stable package version.')
  }
  const current = 'ready' in raw.scripts && 'release:check' in raw.scripts
  if (!current) {
    throw new Error('This revision lacks the required desktop and packaging checks.')
  }
  const version = raw.version
  const zip = 'Perch-' + version + '-darwin-arm64.zip'
  return { sha, version, tag: 'v' + version, zip, checksum: zip + '.sha256' }
}
export type Release = ReturnType<typeof releasePlan>

function digest(path: string) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

export function verifiedAssets(plan: Release, folder: string) {
  const zip = join(folder, plan.zip)
  const checksum = join(folder, plan.checksum)
  const sha256 = digest(zip)
  if (readFileSync(checksum, 'utf8') !== sha256 + '  ' + plan.zip + '\n') {
    throw new Error('Release checksum does not match the archive.')
  }
  return [
    { name: plan.zip, path: zip, sha256 },
    { name: plan.checksum, path: checksum, sha256: digest(checksum) },
  ]
}

// npm prepends the invoking checkout's node_modules/.bin to PATH. Never
// fall back to those tools, a live test configuration or publishing tokens.
export function buildEnvironment(source: NodeJS.ProcessEnv) {
  const env: NodeJS.ProcessEnv = { GH_PROMPT_DISABLED: '1' }
  for (const name of [
    'HOME',
    'USER',
    'LOGNAME',
    'LANG',
    'LC_ALL',
    'TMPDIR',
    'SHELL',
    '__CF_USER_TEXT_ENCODING',
  ]) {
    if (source[name]) {
      env[name] = source[name]
    }
  }
  env.PATH = (source.PATH ?? '')
    .split(delimiter)
    .filter((path) => isAbsolute(path) && !path.includes('/node_modules/'))
    .join(delimiter)
  return env
}
