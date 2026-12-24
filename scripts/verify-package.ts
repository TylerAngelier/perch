import { strict as assert } from 'node:assert'
import { execFileSync } from 'node:child_process'
import { log } from 'node:console'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { extractFile, listPackage } from '@electron/asar'
import { z } from 'zod'
import { languages } from '../src/main/domain/navigation.ts'

const pkg = z.object({
  name: z.literal('perch'),
  productName: z.literal('Perch'),
  main: z.literal('build/main.cjs'),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
})
const expected = pkg.parse(JSON.parse(readFileSync('package.json', 'utf8')))
assert.equal(process.platform, 'darwin', 'Verify the macOS release on a Mac.')
assert.equal(process.arch, 'arm64', 'Use Apple silicon for Perch releases.')
const filename = 'Perch-' + expected.version + '-darwin-arm64.zip'
const zip = resolve(process.argv.includes('--check') ? 'dist/check' : 'dist', filename)
const sha = createHash('sha256').update(readFileSync(zip)).digest('hex')
assert.equal(readFileSync(zip + '.sha256', 'utf8'), sha + '  ' + filename + '\n')

function inspect(app: string) {
  execFileSync('codesign', ['--verify', '--strict', '--deep', app], { stdio: 'inherit' })
  const info = (key: string) =>
    execFileSync('plutil', ['-extract', key, 'raw', join(app, 'Contents/Info.plist')], {
      encoding: 'utf8',
    }).trim()
  assert.equal(info('CFBundleIdentifier'), 'dev.tylerangelier.perch')
  assert.equal(info('CFBundleShortVersionString'), expected.version)
  const binary = join(app, 'Contents/MacOS/Perch')
  assert.equal(execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim(), 'arm64')
  const resources = join(app, 'Contents/Resources')
  const archive = join(resources, 'app.asar')
  assert.ok(!existsSync(archive + '.unpacked'), 'Unexpected unpacked code')
  const paths = listPackage(archive, { isPack: false })
  const required = [
    '/package.json',
    '/build',
    '/build/main.cjs',
    '/build/preload.cjs',
    '/build/navigation.cjs',
    '/build/grammars',
    '/build/grammars/tree-sitter.wasm',
    ...languages.map((lang) => '/build/grammars/tree-sitter-' + lang + '.wasm'),
    '/build/renderer',
    '/build/renderer/app.css',
    '/build/renderer/app.js',
    '/build/renderer/index.html',
    '/build/renderer/worker.js',
    '/build/renderer/assets',
    '/build/renderer/chunks',
  ]
  for (const name of required) {
    assert.ok(paths.includes(name), 'Missing ' + name)
  }
  for (const path of paths) {
    assert.ok(
      required.includes(path) ||
        /^\/build\/renderer\/(?:chunks\/[\w.-]+\.js|assets\/[\w.-]+\.(?:woff2|svg|wasm|png))$/.test(path),
      'Unexpected archive entry ' + path,
    )
  }
  assert.deepEqual(pkg.parse(JSON.parse(extractFile(archive, 'package.json').toString())), expected)
  const bytes = readFileSync(archive)
  if (process.env.HOME) {
    assert.ok(!bytes.includes(process.env.HOME + '/'), 'Found a local home directory in the bundle.')
  }
  assert.ok(
    !/(?<![a-zA-Z0-9_-])(?:gh[opsur]_|github_pat_|sk-(?:proj-)?)[a-zA-Z0-9_-]{18,}/.test(
      bytes.toString('utf8'),
    ),
    'Token-shaped text in the bundle.',
  )
  assert.equal(readFileSync(join(resources, 'LICENSE'), 'utf8'), readFileSync('LICENSE', 'utf8'))
  const notices = readFileSync(join(resources, 'THIRD-PARTY-NOTICES.txt'), 'utf8')
  for (const lib of [
    'T3 Code',
    '@vscode/tree-sitter-wasm',
    '@pierre/diffs',
    'lucide-react',
    'react-dom',
    'react-markdown',
  ]) {
    assert.ok(notices.includes(lib), 'Missing notice for ' + lib)
  }
  log('Verified ZIP, signature, architecture, metadata, notices and', paths.length, 'runtime paths.')
  return binary
}

const temp = mkdtempSync(join(tmpdir(), 'perch-bundle-'))
try {
  // Launch the downloaded form of the product, including its actual preload.
  execFileSync('ditto', ['-x', '-k', zip, temp])
  assert.deepEqual(readdirSync(temp), ['Perch.app'])
  const executable = inspect(join(temp, 'Perch.app'))
  for (const test of ['tests/navigation.ts', 'tests/enterprise.ts']) {
    execFileSync(process.execPath, ['--import', 'tsx', test], {
      env: { ...process.env, PERCH_BINARY: executable },
      stdio: 'inherit',
    })
  }
  log('Verified the packaged application with code navigation and two loopback hosts.')
} finally {
  rmSync(temp, { recursive: true, force: true })
}
