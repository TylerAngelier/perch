import assert from 'node:assert/strict'
import { test } from 'node:test'
import { join, resolve } from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { SemanticNavigation, nativeExecutable } from '../src/main/intelligence/semantic'
import { LanguageSession } from '../src/main/intelligence/protocol'
import { ExistingCheckout } from '../src/main/git/navigation'
import type { Investigation } from '../src/shared/contracts/navigation'
const ref = { repo: 'demo/nav', number: 3 }
const sha = 'a'.repeat(40)
const origin = { path: 'src/index.ts', line: 2, column: 14, name: 'delay' }
const request: Investigation = { ref, sha, query: { kind: 'definition', origin } }
const files = new Map([
  ['src/index.ts', "import { delay } from './policy'\nconst value = delay(42)\n"],
  [
    'src/policy.ts',
    '/** Calculate a bounded interval. */\nexport function delay(attempt: number) { return attempt * 500 }\n',
  ],
  ['src/other.ts', 'export function delay(x:string) {return x}'],
  ['src/jobs.ts', "import {delay} from './policy'\nexport const base = delay(1)"],
])
const installed = async () =>
  resolve('node_modules/@typescript/typescript-' + process.platform + '-' + process.arch + '/lib/tsc')
await test('the native TypeScript LSP infers return types and resolves matching references, excluding homonyms', async () => {
  const client = new SemanticNavigation(async () => ({ files, total: 4 }), installed)
  try {
    const reply = await client.lookup(request)
    assert.equal(reply.provider, 'semantic')
    assert.equal(reply.resolved, true)
    assert.equal(reply.results[0]?.path, 'src/policy.ts')
    assert.equal(reply.results[0]?.line, 2)
    assert.match(reply.results[0]?.signature ?? '', /\): number/)
    assert.match(reply.results[0]?.documentation ?? '', /bounded interval/)
    const refs = await client.lookup({ ...request, query: { kind: 'references', origin } })
    assert.equal(refs.provider, 'semantic')
    assert.match(refs.warning ?? '', /project settings and dependencies excluded/)
    assert.ok(refs.results.some((r) => r.path === 'src/jobs.ts' && r.line === 2))
    assert.ok(refs.results.every((r) => r.path !== 'src/other.ts'))
  } finally {
    client.close()
  }
})
await test('missing servers, missing or stale managed worktrees and stale source positions fail closed', async () => {
  const file = { ref, sha, path: origin.path }
  const missing = new ExistingCheckout('/no-root', () => undefined)
  await assert.rejects(missing.editorPath(file), /matching managed/)
  await assert.rejects(missing.sources(file), /matching managed/)
  const stale = new ExistingCheckout('/no-root', () => ({
    ...ref,
    path: '/no-root',
    head: 'b'.repeat(40),
    branch: null,
    pinned: false,
    created: 1,
    updated: 1,
  }))
  await assert.rejects(stale.editorPath(file), /matching managed/)
  const noServer = new SemanticNavigation(
    async () => assert.fail('Must not access a checkout'),
    async () => undefined,
  )
  await assert.rejects(noServer.lookup(request), /not found/)
  const wrong = new SemanticNavigation(async () => ({ files, total: 4 }), installed)
  await assert.rejects(
    wrong.lookup({ ...request, query: { kind: 'definition', origin: { ...origin, column: 0 } } }),
    /position changed/,
  )
})
await test('language sessions exclude project configuration, dependency trees and files outside the source root', async () => {
  const dirty = new Map([
    ...files,
    ['tsconfig.json', '{invalid}'] as const,
    ['node_modules/client/index.ts', 'throw Error()'] as const,
    ['../escape.ts', 'throw Error()'] as const,
  ])
  const client = new SemanticNavigation(async () => ({ files: dirty, total: dirty.size }), installed)
  try {
    const result = await client.lookup(request)
    assert.equal(result.scanned, 4)
    assert.match(result.warning ?? '', /Limited/)
  } finally {
    client.close()
  }
})

await test('native server discovery rejects executable wrappers', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'perch-server-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const script = join(root, 'tsgo')
  await writeFile(script, '#!/bin/sh\nexit 1\n', { mode: 0o700 })
  assert.equal(await nativeExecutable(script), false)
  if (process.platform === 'darwin') {
    assert.equal(await nativeExecutable(await installed()), true)
  }
})

function frame(value: unknown) {
  const body = JSON.stringify(value)
  return 'Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body
}
await test('LSP handles split frames, UTF-8 lengths, protocol errors, process exit and timeouts', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'perch-transport-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const server = join(root, 'transport')
  const uri = 'file:///index.ts'
  async function start(reply: string, timeout = 3000) {
    await writeFile(
      server,
      '#!' +
        process.execPath +
        '\nprocess.stdin.once("data",()=>{' +
        reply +
        '});process.stdin.resume()\n',
      { mode: 0o700 },
    )
    const session = new LanguageSession(server, root, timeout)
    t.after(() => session.close())
    return session
  }
  const success = frame({ id: 1, result: { label: 'Δ · ✓' } })
  const split = await start(
    'const data=Buffer.from(' +
      JSON.stringify(success) +
      '); process.stdout.write(data.subarray(0,5));setTimeout(()=>process.stdout.write(data.subarray(5)), 5)',
  )
  await split.open(uri, '', 'typescript')
  split.close()
  const failed = await start(
    'process.stdout.write(' +
      JSON.stringify(frame({ id: 1, error: { code: -32_603, message: 'failed' } })) +
      ')',
  )
  await assert.rejects(failed.open(uri, '', 'typescript'), /request failed/)
  failed.close()
  const malformed = await start(String.raw`process.stdout.write("Content-Length: 90000000\r\n\r\n")`)
  await assert.rejects(malformed.open(uri, '', 'typescript'), /unavailable/)
  const stopped = await start('process.exit(1)')
  await assert.rejects(stopped.open(uri, '', 'typescript'), /unavailable/)
  const stalled = await start('setInterval(()=>{},5000)', 125)
  await assert.rejects(stalled.open(uri, '', 'typescript'), /timed out/)
})
