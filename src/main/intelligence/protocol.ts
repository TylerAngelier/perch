import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { z } from 'zod'
import { pathToFileURL } from 'node:url'

const packet = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.unknown().optional(),
})
const config = z.object({ items: z.array(z.unknown()).max(100) })

// No repository-supplied configuration, commands, registrations, edits or
// plugins. Accept only replies to the read-only requests issued below.
export class LanguageSession {
  private child: ChildProcessWithoutNullStreams
  private data: Buffer = Buffer.alloc(0)
  private id = 0
  private pending = new Map<number, { resolve: (reply: unknown) => void; reject: (e: Error) => void }>()
  private timeout: NodeJS.Timeout
  private stopped = false
  private uri: string
  constructor(binary: string, root: string, timeoutMs = 10_000) {
    this.uri = pathToFileURL(root).href
    this.child = spawn(binary, ['--lsp', '--stdio'], {
      cwd: root,
      env: { HOME: root, TMPDIR: root, PATH: '', LANG: 'en_US.UTF-8', GOMAXPROCS: '2' },
      stdio: 'pipe',
    })
    this.timeout = setTimeout(() => this.close(), timeoutMs)
    this.child.stdout.on('data', (chunk: Buffer) => {
      try {
        this.read(chunk)
      } catch {
        this.close()
      }
    })
    this.child.stderr.resume()
    this.child.once('error', () => this.close())
    this.child.stdin.on('error', () => this.close())
    this.child.once('exit', () => this.close())
  }
  private send(value: unknown) {
    const body = JSON.stringify(value)
    this.child.stdin.write('Content-Length: ' + Buffer.byteLength(body) + '\r\n\r\n' + body)
  }
  private read(chunk: Buffer) {
    this.data = Buffer.concat([this.data, chunk])
    while (this.data.length) {
      const split = this.data.indexOf('\r\n\r\n')
      if (split < 0 && this.data.length < 4096) {
        return
      }
      const match = this.data.toString('ascii', 0, split).match(/^Content-Length:\s*(\d+)\s*$/im)
      const length = Number(match?.[1])
      if (split < 0 || split > 4096 || !length || length > 4_194_304) {
        throw new Error('Invalid language server frame.')
      }
      const end = split + 4 + length
      if (this.data.length < end) {
        return
      }
      const msg = packet.parse(JSON.parse(this.data.toString('utf8', split + 4, end)))
      this.data = this.data.subarray(end)
      if (msg.id === undefined) {
        continue
      }
      if (msg.method) {
        const options = config.safeParse(msg.params)
        const value =
          msg.method === 'workspace/configuration' && options.success
            ? { result: options.data.items.map(() => ({})) }
            : msg.method === 'workspace/workspaceFolders'
              ? { result: [{ uri: this.uri, name: 'Perch' }] }
              : { error: { code: -32_601, message: 'Unsupported request' } }
        this.send({ jsonrpc: '2.0', id: msg.id, ...value })
      } else if (typeof msg.id === 'number') {
        const request = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        if (msg.error) {
          request?.reject(new Error('Language server request failed.'))
        } else {
          request?.resolve(msg.result)
        }
      }
    }
  }
  private request(method: string, params: unknown) {
    return new Promise<unknown>((resolve, reject) => {
      if (this.stopped) {
        throw new Error('Language server unavailable.')
      }
      const id = ++this.id
      this.pending.set(id, { resolve, reject })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }
  async open(uri: string, text: string, languageId: string) {
    await this.request('initialize', {
      processId: process.pid,
      rootUri: this.uri,
      workspaceFolders: [{ name: 'Perch', uri: this.uri }],
      capabilities: {
        textDocument: { hover: { contentFormat: ['markdown', 'plaintext'] } },
        general: { positionEncodings: ['utf-16'] },
      },
    })
    this.send({ jsonrpc: '2.0', method: 'initialized', params: {} })
    this.send({
      jsonrpc: '2.0',
      method: 'textDocument/didOpen',
      params: { textDocument: { uri, text, languageId, version: 1 } },
    })
  }
  run(method: 'definition' | 'references' | 'hover', uri: string, line: number, column: number) {
    return this.request('textDocument/' + method, {
      textDocument: { uri },
      position: { line: line - 1, character: column },
      ...(method === 'references' ? { context: { includeDeclaration: false } } : null),
    })
  }
  close() {
    if (this.stopped) {
      return
    }
    this.stopped = true
    clearTimeout(this.timeout)
    this.child.kill('SIGKILL')
    for (const p of this.pending.values()) {
      p.reject(new Error('Language server unavailable or timed out.'))
    }
    this.pending.clear()
  }
}
