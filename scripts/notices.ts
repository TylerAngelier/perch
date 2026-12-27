import { readFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { BuildResult } from 'esbuild'
import { z } from 'zod'

export function runtimeModules(outputs: Array<BuildResult | void>) {
  const paths = new Set(outputs.flatMap((x) => (x ? Object.keys(x.metafile?.inputs ?? {}) : [])))
  const modules = [...paths].flatMap(
    (p) => p.match(/^(.+\/)?node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0] || [],
  )
  return [...new Set(modules)].sort((a, b) => a.localeCompare(b))
}

export async function runtimeNotices(modules: Array<string>) {
  const metadata = z.object({ name: z.string(), version: z.string(), license: z.string() })
  const notices = await Promise.all(
    modules.map(async (path) => {
      const { name, version, license } = metadata.parse(
        JSON.parse(await readFile(join(path, 'package.json'), 'utf8')),
      )
      const licenses = (await readdir(path, { withFileTypes: true })).filter(
        (d) => d.isFile() && /^(licen[sc]e|copying|notice)\b/i.test(d.name),
      )
      const notes = await Promise.all(licenses.map((f) => readFile(join(path, f.name), 'utf8')))
      if (name === 'lru_map') {
        notes.push((await readFile(join(path, 'README.md'), 'utf8')).split('# MIT license').at(-1) ?? '')
      }
      // This release omits the repository license from its npm tarball.
      // https://github.com/cfworker/cfworker/blob/2469ac93befbd7540150676f107b1d2c90a953c8/LICENSE.md
      if (name === '@cfworker/json-schema' && version === '4.2.0' && !notes.length) {
        notes.push(await readFile('vendor/cfworker/LICENSE.md', 'utf8'))
      }
      if (!notes.length) {
        throw new Error('Check license for ' + name)
      }
      return [name + ' ' + version + ' · ' + license, ...notes].join('\n\n')
    }),
  )
  return ['T3 Code', await readFile('vendor/t3/LICENSE', 'utf8'), ...notices].join('\n\n')
}
