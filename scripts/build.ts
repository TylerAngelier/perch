import { log } from 'node:console'
import { build } from 'esbuild'
import type { BuildOptions } from 'esbuild'
import { cp, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { languages } from '../src/main/domain/navigation.ts'
process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const production = process.argv.includes('--production')
const outdir = resolve('build')
const start = Date.now()
await rm(outdir, { recursive: true, force: true })
await mkdir('build/renderer', { recursive: true })
await mkdir('build/grammars', { recursive: true })
const grammars = ['tree-sitter.wasm', ...languages.map((lang) => 'tree-sitter-' + lang + '.wasm')]
await Promise.all(
  grammars.map((file) =>
    cp('node_modules/@vscode/tree-sitter-wasm/wasm/' + file, 'build/grammars/' + file),
  ),
)
const shared = {
  bundle: true,
  define: { 'process.env.NODE_ENV': '"production"' },
  legalComments: 'eof',
  metafile: production,
  minify: production,
  sourcemap: !production && 'linked',
  logLevel: 'warning',
} satisfies BuildOptions
const node = {
  ...shared,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron', 'node:*'],
} satisfies BuildOptions
const outputs = await Promise.all([
  build({ ...node, entryPoints: ['src/main/main.ts'], outfile: 'build/main.cjs' }),
  build({ ...node, entryPoints: ['src/main/preload.ts'], outfile: 'build/preload.cjs' }),
  build({ ...node, entryPoints: ['src/main/intelligence/worker.ts'], outfile: 'build/navigation.cjs' }),
  build({
    ...shared,
    entryPoints: { app: 'src/ui/app.tsx', worker: 'src/ui/diff/worker.ts' },
    outdir: 'build/renderer',
    format: 'esm',
    target: 'chrome140',
    platform: 'browser',
    jsx: 'automatic',
    splitting: true,
    chunkNames: 'chunks/[name]-[hash]',
    assetNames: 'assets/[name]-[hash]',
    loader: { '.woff2': 'file', '.svg': 'file', '.wasm': 'file', '.png': 'file' },
  }),
  cp('src/ui/index.html', 'build/renderer/index.html'),
])
if (production) {
  const paths = new Set(outputs.flatMap((x) => (x ? Object.keys(x.metafile?.inputs ?? {}) : [])))
  const modules = [...paths].flatMap(
    (p) => p.match(/^(.+\/)?node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0] || [],
  )
  await writeFile(
    'build/modules.json',
    JSON.stringify([...new Set(modules)].sort((a, b) => a.localeCompare(b))),
  )
}
const sizes = await Promise.all(
  ['main.cjs', 'preload.cjs', 'renderer/app.js', 'renderer/app.css'].map(
    async (x) => x + ' ' + Math.ceil((await stat('build/' + x)).size / 1024) + ' KB',
  ),
)
log('Built Perch in ' + (Date.now() - start) + ' ms · ' + sizes.join(' · '))
