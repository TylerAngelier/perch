import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { log } from 'node:console'

const node = readFileSync(new URL('../.node-version', import.meta.url), 'utf8').trim()
const pkg: unknown = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const npm = 'npm@' + execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim()
if (
  !pkg ||
  typeof pkg !== 'object' ||
  !('packageManager' in pkg) ||
  typeof pkg.packageManager !== 'string'
) {
  throw new Error('Pin the npm version in package.json.')
}
if (process.versions.node !== node || npm !== pkg.packageManager) {
  throw new Error(
    'Expected Node ' +
      node +
      ' and ' +
      pkg.packageManager +
      '. Found Node ' +
      process.versions.node +
      ' and ' +
      npm +
      '.',
  )
}
log('Node', node, npm)
