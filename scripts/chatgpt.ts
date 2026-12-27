// The installed server runs under this exact executable.
import './check-toolchain.ts'
import { build } from 'esbuild'
import type { BuildOptions } from 'esbuild'
import { log } from 'node:console'
import { cp, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { runtimeModules, runtimeNotices } from './notices.ts'
import { languages } from '../src/main/domain/navigation.ts'

process.chdir(fileURLToPath(new URL('..', import.meta.url)))
const destination = resolve('dist/chatgpt')
await mkdir(resolve('dist'), { recursive: true })
const root = await mkdtemp(resolve('dist/chatgpt-build-'))
const plugin = root + '/plugins/perch'
const manifest = 'plugins/perch/plugin.json'
const { version } = z.object({ version: z.string() }).parse(JSON.parse(await readFile(manifest, 'utf8')))
try {
  await mkdir(plugin + '/.codex-plugin', { recursive: true })
  await mkdir(root + '/.agents/plugins', { recursive: true })
  await mkdir(plugin + '/grammars', { recursive: true })
  const settings = {
    bundle: true,
    define: { 'process.env.NODE_ENV': '"production"', __PERCH_VERSION__: JSON.stringify(version) },
    minify: true,
    metafile: true,
    legalComments: 'eof',
    logLevel: 'warning',
  } satisfies BuildOptions
  const node = { ...settings, platform: 'node', target: 'node26' } satisfies BuildOptions
  const grammars = ['tree-sitter.wasm', ...languages.map((lang) => 'tree-sitter-' + lang + '.wasm')]
  const [bundle, layout, server, worker] = await Promise.all([
    build({
      ...settings,
      entryPoints: ['src/ui/chatgpt/entry.ts'],
      platform: 'browser',
      format: 'iife',
      target: 'chrome140',
      jsx: 'automatic',
      outfile: plugin + '/perch.js',
      write: false,
      loader: { '.woff2': 'dataurl', '.svg': 'dataurl', '.wasm': 'dataurl', '.png': 'dataurl' },
    }),
    build({ ...settings, entryPoints: ['src/ui/chatgpt/layout.css'], write: false }),
    build({
      ...node,
      entryPoints: ['src/main/chatgpt/server.ts'],
      format: 'esm',
      outfile: plugin + '/server.mjs',
      banner: {
        js: "import {createRequire} from 'node:module';const require=createRequire(import.meta.url);const __dirname=import.meta.dirname;",
      },
    }),
    build({
      ...node,
      entryPoints: ['src/main/intelligence/worker.ts'],
      format: 'cjs',
      outfile: plugin + '/navigation.cjs',
    }),
    ...grammars.map((file) =>
      cp('node_modules/@vscode/tree-sitter-wasm/wasm/' + file, plugin + '/grammars/' + file),
    ),
    cp(manifest, plugin + '/.codex-plugin/plugin.json'),
    cp('LICENSE', plugin + '/LICENSE'),
    cp('assets/Perch.svg', plugin + '/perch.svg'),
    cp('plugins/marketplace.json', root + '/.agents/plugins/marketplace.json'),
    writeFile(
      plugin + '/.mcp.json',
      JSON.stringify(
        { mcpServers: { perch: { command: process.execPath, args: ['./server.mjs'], cwd: '.' } } },
        null,
        2,
      ) + '\n',
    ),
  ])
  const modules = runtimeModules([bundle, layout, server, worker])
  await writeFile(plugin + '/THIRD-PARTY-NOTICES.txt', await runtimeNotices(modules))
  const script = bundle.outputFiles.find((f) => f.path.endsWith('.js'))?.text
  const styles = bundle.outputFiles.find((f) => f.path.endsWith('.css'))?.text
  const responsive = layout.outputFiles[0]?.text
  if (!script || !styles || !responsive) {
    throw new Error('Missing Perch panel assets.')
  }
  // The host loads a single MCP resource. Keep the language grammars, workers,
  // fonts and stylesheet local without a network listener or CDN.
  const packed = gzipSync(JSON.stringify([styles + responsive, script]), { level: 9 }).toString('base64')
  const html = `<!doctype html>
<html lang="en" data-chatgpt><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light dark"><title>Perch</title></head>
<body><div id="root">Opening Perch…</div>
<script>
(async () => {
  const bytes = Uint8Array.from(atob("${packed}"), c => c.charCodeAt(0))
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  const [css, js] = await new Response(stream).json()
  const style = document.createElement('style')
  style.textContent = css
  document.head.append(style)
  const script = document.createElement('script')
  script.textContent = js
  document.body.append(script)
  script.remove()
})().catch(() => { document.getElementById('root').textContent = 'Unable to load Perch. Reopen this panel.' })
</script></body></html>`
  await writeFile(plugin + '/perch.html', html)
  await rm(destination, { recursive: true, force: true })
  await rename(root, destination)
  log('Built Perch for ChatGPT · ' + Math.ceil(Buffer.byteLength(html) / 1024) + ' KB · ' + destination)
} finally {
  await rm(root, { recursive: true, force: true })
}
