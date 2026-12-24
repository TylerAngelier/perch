import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import runtime from '@vscode/tree-sitter-wasm'
import type { Node, Parser } from '@vscode/tree-sitter-wasm'
import type { Language } from '../domain/navigation'
import { indexLimit } from '../domain/navigation'
import { examine, named, occurrence } from './syntax'
import type { Document, Scope } from './syntax'
import { bindings, relevant } from './imports'

type Visit = { node: Node; parent: Node | null; scope: Scope; depth: number }
const empty = (): Document => ({ definitions: [], occurrences: [], imports: [], partial: true })

// Only the build's fixed set of WASM grammars is eligible. Parsing is
// serialized in a worker so grammar state never crosses parser calls.
export class Parsers {
  private dir: string
  private parsers = new Map<Language, Parser>()
  private initialization: Promise<void> | undefined
  constructor(directory: string) {
    this.dir = directory
  }
  private async get(language: Language) {
    const known = this.parsers.get(language)
    if (known) {
      return known
    }
    this.initialization ??= runtime.Parser.init({ locateFile: () => join(this.dir, 'tree-sitter.wasm') })
    await this.initialization
    const binary = await readFile(join(this.dir, 'tree-sitter-' + language + '.wasm'))
    const grammar = await runtime.Language.load(binary)
    const parser = new runtime.Parser()
    parser.setLanguage(grammar)
    this.parsers.set(language, parser)
    return parser
  }
  async parse(language: Language, text: string | null): Promise<Document> {
    if (text === null || Buffer.byteLength(text) > indexLimit || text.includes('\0')) {
      return empty()
    }
    const parser = await this.get(language)
    const tree = parser.parse(text)
    if (!tree) {
      return empty()
    }
    try {
      const root = tree.rootNode
      if (root.descendantCount > 75_000) {
        return empty()
      }
      const doc: Document = { ...empty(), partial: root.hasError }
      const lines = text.split('\n')
      const queue: Array<Visit> = [
        {
          node: root,
          parent: null,
          depth: 0,
          scope: {
            start: 1,
            end: lines.length,
            startColumn: 0,
            endColumn: text.length,
            owner: '',
            local: false,
          },
        },
      ]
      while (queue.length) {
        const next = queue.pop()
        if (!next) {
          break
        }
        const { node, parent, depth, scope } = next
        if (
          depth > 180 ||
          doc.occurrences.length >= 12_000 ||
          doc.definitions.length >= 2500 ||
          doc.imports.length > 1500
        ) {
          doc.partial = true
          break
        }
        const { definition, inner } = examine(node, language, scope, parent)
        if (definition) {
          doc.definitions.push(definition)
        }
        if (relevant(node)) {
          doc.occurrences.push(occurrence(node, parent, lines))
        }
        for (const imp of bindings(node, language)) {
          if (imp.source.length <= 1024 && imp.name.length <= 256 && imp.local.length <= 256) {
            doc.imports.push(imp)
          } else {
            doc.partial = true
          }
        }
        for (const n of named(node).reverse()) {
          queue.push({ node: n, parent: node, depth: depth + 1, scope: inner })
        }
      }
      return doc
    } finally {
      tree.delete()
    }
  }
  close() {
    for (const parser of this.parsers.values()) {
      parser.delete()
    }
    this.parsers.clear()
  }
}
