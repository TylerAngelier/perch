import { spawn } from 'node:child_process'
import { log } from 'node:console'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'

const scenarios = [
  new URL('../tests/workerNavigation.ts', import.meta.url),
  new URL('../tests/large.ts', import.meta.url),
  new URL('../tests/chatgptServer.ts', import.meta.url),
  new URL('../tests/chatgptDesktop.ts', import.meta.url),
  new URL('../tests/ranges.ts', import.meta.url),
  new URL('../tests/sinceReview.ts', import.meta.url),
  new URL('../tests/inbox.ts', import.meta.url),
  new URL('../tests/navigation.ts', import.meta.url),
  new URL('../tests/enterprise.ts', import.meta.url),
  new URL('../tests/enterpriseGit.ts', import.meta.url),
].map((url) => fileURLToPath(url))
const parallel = process.argv.includes('--xvfb')
if (parallel) {
  // Start the longest scenario first without changing local or release ordering.
  scenarios.sort((a, b) => Number(b.endsWith('/enterprise.ts')) - Number(a.endsWith('/enterprise.ts')))
}
async function worker(index: number) {
  for (let name = scenarios.shift(); name; name = scenarios.shift()) {
    const start = performance.now()
    const args = ['--import', 'tsx', name]
    const child = parallel
      ? spawn(
          'xvfb-run',
          ['-n', String(90 + index), '-s', '-screen 0 1920x1080x24', process.execPath, ...args],
          { stdio: 'inherit' },
        )
      : spawn(process.execPath, args, { stdio: 'inherit' })
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject)
      child.once('exit', resolve)
    })
    log(name, code === 0 ? 'passed' : 'failed', Math.round(performance.now() - start), 'ms')
    if (code !== 0) {
      process.exitCode = 1
      if (!parallel) {
        return
      }
    }
  }
}
await Promise.all(Array.from({ length: parallel ? 3 : 1 }, (_, index) => worker(index)))
