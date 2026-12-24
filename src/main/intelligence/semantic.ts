import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { access, mkdir, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { z } from 'zod'
import { filePath } from '../../shared/contracts/common'
import type { Investigation, Lookup, Match, SourceFile } from '../../shared/contracts/navigation'
import type { IntelligenceProvider, LocalSources } from '../domain/navigation'
import { LanguageSession } from './protocol'

const position = z.object({
  line: z.number().int().nonnegative(),
  character: z.number().int().nonnegative(),
})
const range = z.object({ start: position, end: position })
const location = z.union([
  z.object({ uri: z.string(), range }),
  z
    .object({ targetUri: z.string(), targetSelectionRange: range })
    .transform((v) => ({ uri: v.targetUri, range: v.targetSelectionRange })),
])
const hover = z.object({
  contents: z.union([z.string(), z.object({ value: z.string() }).transform((o) => o.value)]),
})
function description(raw: unknown) {
  const result = hover.safeParse(raw)
  if (!result.success) {
    return undefined
  }
  const text = result.data.contents
  const code = text.match(/```\w*\r?\n([\s\S]*?)\r?\n```/)
  return {
    signature: (code?.[1] ?? text).trim().slice(0, 600),
    documentation: code ? text.replace(code[0], '').trim().slice(0, 1000) : '',
  }
}

// Accept 64-bit Mach-O or universal binaries, never a script or package
// manager shim. The system installation itself is a trust boundary.
export async function nativeExecutable(path: string) {
  await access(path, constants.X_OK)
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await fd.stat()
    if (!info.isFile() || info.mode & 0o002) {
      return false
    }
    const header = Buffer.alloc(4)
    if ((await fd.read(header, 0, 4, 0)).bytesRead !== header.length) {
      return false
    }
    return [0xfe_ed_fa_cf, 0xca_fe_ba_be, 0xca_fe_ba_bf].some(
      (magic) => header.readUInt32LE() === magic || header.readUInt32BE() === magic,
    )
  } finally {
    await fd.close()
  }
}

// Resolve only the native executable of a system-wide TypeScript install.
// Never consult PATH, project package managers, tsconfig files or wrappers.
export async function compiler() {
  if (process.platform !== 'darwin') {
    return undefined
  }
  for (const prefix of ['/opt/homebrew', '/usr/local']) {
    const modules = join(prefix, 'lib/node_modules')
    const native = '@typescript/typescript-darwin-' + process.arch
    for (const path of [
      join(modules, 'typescript/node_modules', native, 'lib/tsc'),
      join(modules, native, 'lib/tsc'),
      join(prefix, 'bin/tsgo'),
    ]) {
      const real = await realpath(path).catch(() => undefined)
      if (!real || !real.startsWith(prefix + '/')) {
        continue
      }
      if (await nativeExecutable(real).catch(() => false)) {
        return real
      }
    }
  }
  return undefined
}
const typescript = /\.(?:[cm]?[jt]s|[jt]sx)$/i
const languageId = (path: string) =>
  /\.tsx$/i.test(path)
    ? 'typescriptreact'
    : /\.jsx$/i.test(path)
      ? 'javascriptreact'
      : /\.[cm]?ts$/i.test(path)
        ? 'typescript'
        : 'javascript'
type Source = (file: SourceFile) => Promise<LocalSources>

// A short-lived, source-only project lets the server resolve imports and
// infer types without ever opening a repository as a language-server root.
export class SemanticNavigation implements IntelligenceProvider {
  private source: Source
  private binary: typeof compiler
  private session: LanguageSession | undefined
  private stopped = false
  private busy = false
  constructor(source: Source, binary = compiler) {
    this.source = source
    this.binary = binary
  }
  async lookup(request: Investigation): Promise<Lookup> {
    const { query } = request
    if (query.kind === 'symbols' || !typescript.test(query.origin.path)) {
      throw new Error('No TypeScript source.')
    }
    if (this.busy || this.stopped) {
      throw new Error('Semantic navigation is busy.')
    }
    this.busy = true
    let root: string | undefined
    try {
      const executable = await this.binary()
      if (!executable) {
        throw new Error('TypeScript language server not found.')
      }
      const { origin } = query
      const { files, total } = await this.source({
        ref: request.ref,
        sha: request.sha,
        path: origin.path,
      })
      const source = files.get(origin.path)
      if (
        source === undefined ||
        source.split('\n')[origin.line - 1]?.slice(origin.column, origin.column + origin.name.length) !==
          origin.name
      ) {
        throw new Error('Source position changed.')
      }
      root = await mkdtemp(join(await realpath(tmpdir()), 'perch-language-'))
      const paths = new Map<string, string>()
      for (const [path, text] of files) {
        if (
          !typescript.test(path) ||
          !filePath.safeParse(path).success ||
          /(^|\/)(node_modules|\.git)(\/|$)/i.test(path)
        ) {
          continue
        }
        const target = join(root, path)
        await mkdir(dirname(target), { recursive: true, mode: 0o700 })
        await writeFile(target, text, { flag: 'wx', mode: 0o600 })
        paths.set(pathToFileURL(target).href, path)
      }
      await writeFile(
        join(root, 'tsconfig.json'),
        JSON.stringify({
          compilerOptions: {
            noEmit: true,
            noResolve: true,
            allowJs: true,
            checkJs: true,
            types: [],
            plugins: [],
            module: 'esnext',
            moduleResolution: 'bundler',
            jsx: 'preserve',
            target: 'esnext',
            skipLibCheck: true,
          },
          typeAcquisition: { enable: false },
          files: [...paths.values()].map((p) => './' + p),
        }),
        { mode: 0o600 },
      )
      if (this.stopped) {
        throw new Error('Navigation closed.')
      }
      const session = (this.session = new LanguageSession(executable, root))
      const uri = pathToFileURL(join(root, origin.path)).href
      await session.open(uri, source, languageId(origin.path))
      const locations = await session.run(query.kind, uri, origin.line, origin.column)
      const raw = location
        .array()
        .parse(locations === null ? [] : Array.isArray(locations) ? locations : [locations])
      const info =
        query.kind === 'definition'
          ? description(await session.run('hover', uri, origin.line, origin.column))
          : undefined
      const results: Array<Match> = []
      for (const row of raw.slice(0, 200)) {
        const path = paths.get(row.uri)
        const { line, character: column } = row.range.start
        const text = path && files.get(path)?.split('\n')[line]
        if (!path || !text || column >= text.length) {
          continue
        }
        results.push({
          path,
          line: line + 1,
          column,
          name: origin.name,
          kind: query.kind === 'definition' ? 'Definition' : 'Reference',
          signature: info?.signature || text.trim().slice(0, 350),
          documentation: info?.documentation,
        })
      }
      if (!results.length) {
        throw new Error('No verified semantic matches.')
      }
      const partial = paths.size !== total || results.length !== raw.length
      const warning = partial
        ? 'Limited to the loaded TypeScript and JavaScript sources'
        : query.kind === 'references'
          ? 'Isolated JS/TS sources · project settings and dependencies excluded'
          : undefined
      return {
        provider: 'semantic',
        results,
        scanned: paths.size,
        total,
        more: false,
        resolved: query.kind === 'definition' && raw.length === 1,
        ...(warning ? { warning } : null),
      }
    } finally {
      this.session?.close()
      this.session = undefined
      this.busy = false
      if (root) {
        await rm(root, { recursive: true, force: true })
      }
    }
  }
  close() {
    this.stopped = true
    this.session?.close()
  }
}
