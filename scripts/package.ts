import { log } from 'node:console'
import { packager } from '@electron/packager'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { runtimeNotices } from './notices.ts'
import { icon } from './icon.ts'
import { z } from 'zod'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
if (process.platform !== 'darwin') {
  throw new Error('Build the macOS bundle on a Mac.')
}
if (process.arch !== 'arm64' && process.arch !== 'x64') {
  throw new Error('Package Perch on an Apple silicon or Intel Mac.')
}
const { name, productName, description, version, author, main, devDependencies } = z
  .object({
    name: z.literal('perch'),
    productName: z.literal('Perch'),
    description: z.string(),
    version: z.string().regex(/^\d+\.\d+\.\d+$/),
    author: z.string(),
    main: z.literal('build/main.cjs'),
    devDependencies: z.object({ electron: z.string() }),
  })
  .parse(JSON.parse(await readFile('package.json', 'utf8')))
const dist = resolve(process.argv.includes('--check') ? 'dist/check' : 'dist')
const tmp = resolve('build', 'package')
const dir = join(tmp, 'app')
const appBuild = join(dir, 'build')
const target = 'darwin-' + process.arch
const filename = productName + '-' + version + '-' + target + '.zip'
await rm(tmp, { recursive: true, force: true })
await mkdir(appBuild, { recursive: true })
await mkdir(dist, { recursive: true })
await Promise.all(
  ['main.cjs', 'preload.cjs', 'navigation.cjs', 'grammars', 'renderer'].map((f) =>
    cp(join('build', f), join(appBuild, f), { recursive: true }),
  ),
)
await writeFile(
  join(dir, 'package.json'),
  JSON.stringify({ name, productName, description, version, author, main }),
)

// Use the exact runtime module list from the bundler. Keep third-party notices readable outside ASAR.
const modules = z.array(z.string()).parse(JSON.parse(await readFile('build/modules.json', 'utf8')))
const notice = join(tmp, 'THIRD-PARTY-NOTICES.txt')
await writeFile(notice, await runtimeNotices(modules))
const [folder] = await packager({
  dir,
  name: productName,
  out: dist,
  electronVersion: devDependencies.electron,
  platform: 'darwin',
  arch: process.arch,
  appBundleId: 'dev.tylerangelier.perch',
  appVersion: version,
  appCategoryType: 'public.app-category.developer-tools',
  darwinDarkModeSupport: true,
  icon: await icon(tmp),
  overwrite: true,
  prune: false,
  asar: true,
  extraResource: [resolve('LICENSE'), notice],
  usageDescription: {},
  extendInfo: { CFBundleDisplayName: productName, NSHighResolutionCapable: true },
})
if (!folder) {
  throw new Error('Packager did not produce an application.')
}
const app = join(folder, productName + '.app')
const exec = (cmd: string, args: Array<string>) => execFileSync(cmd, args, { stdio: 'inherit' })
// Local distribution only. No keychain signing identity or Apple account required.
exec('codesign', ['--force', '--deep', '--sign', '-', '--timestamp=none', app])
exec('codesign', ['--verify', '--strict', '--deep', '--verbose=2', app])
const zip = join(dist, filename)
await rm(zip, { force: true })
exec('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, zip])
const sha = createHash('sha256')
  .update(await readFile(zip))
  .digest('hex')
await writeFile(zip + '.sha256', sha + '  ' + filename + '\n')
log('Packaged', app)
log('SHA256', sha, filename)
