import { Resvg } from '@resvg/resvg-js'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'

export async function icon(dir: string) {
  const vector = await readFile('assets/Perch.svg')
  const path = join(dir, 'Perch.iconset')
  await mkdir(path, { recursive: true })
  for (const size of [16, 32, 128, 256, 512]) {
    for (const n of [1, 2]) {
      const bytes = new Resvg(vector, { fitTo: { mode: 'width', value: size * n } }).render().asPng()
      await writeFile(join(path, 'icon_' + size + 'x' + size + (n === 2 ? '@2x' : '') + '.png'), bytes)
    }
  }
  const out = join(dir, 'Perch.icns')
  execFileSync('iconutil', ['-c', 'icns', path, '-o', out])
  return out
}
