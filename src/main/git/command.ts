import { cleanEnv, run } from '../system'

const gitOptions = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'submodule.recurse=false',
  '-c',
  'credential.helper=',
  '-c',
  'credential.helper=!gh auth git-credential',
  '-c',
  'protocol.file.allow=never',
  '-c',
  'protocol.ext.allow=never',
]
export async function git(
  cwd: string,
  args: Array<string>,
  input?: string,
  timeout = 45_000,
  indexFile?: string,
) {
  const env = {
    ...cleanEnv(),
    ...(indexFile ? { GIT_INDEX_FILE: indexFile } : null),
    GIT_TERMINAL_PROMPT: '0',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_ASKPASS: '/usr/bin/false',
  }
  return run('git', [...gitOptions, ...args], {
    cwd,
    env,
    timeout,
    ...(input === undefined ? null : { input }),
    maxBuffer: 32 * 1024 * 1024,
  })
}
