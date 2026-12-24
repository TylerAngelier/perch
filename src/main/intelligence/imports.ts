import { posix } from 'node:path'
import type { Node } from '@vscode/tree-sitter-wasm'
import type { Language } from '../domain/navigation'
import { child, identifier, named } from './syntax'
import type { Import } from './syntax'

const literal = (n: Node | undefined | null) => n?.text.slice(1, -1) ?? ''
const binding = (source: string, name: string, local = name, reexport = false): Import => ({
  source,
  name,
  local,
  reexport,
})
function javascript(node: Node) {
  if (node.type === 'variable_declarator') {
    const value = child(node, 'value')
    if (value?.type !== 'call_expression' || child(value, 'function')?.text !== 'require') {
      return []
    }
    const specifier = child(value, 'arguments')?.firstNamedChild
    if (specifier?.type !== 'string') {
      return []
    }
    const from = literal(specifier)
    const name = child(node, 'name')
    if (name?.type === 'identifier') {
      return [binding(from, '*', name.text)]
    }
    return named(name).map((n) =>
      binding(from, child(n, 'key')?.text ?? n.text, child(n, 'value')?.text ?? n.text),
    )
  }
  const exported = node.type === 'export_statement'
  if (!exported && node.type !== 'import_statement') {
    return []
  }
  const from = literal(child(node, 'source'))
  if (!from) {
    return []
  }
  const result: Array<Import> = []
  if (exported && node.firstNamedChild?.type !== 'export_clause') {
    return [binding(from, '*', '*', true)]
  }
  const clause = node.firstNamedChild
  for (const part of named(clause)) {
    if (part.type === 'identifier') {
      result.push(binding(from, 'default', part.text))
    }
    if (part.type === 'namespace_import') {
      result.push(binding(from, '*', part.lastNamedChild?.text))
    }
    const specs = part.type === 'named_imports' ? named(part) : [part]
    for (const item of specs) {
      const name = child(item, 'name')
      if (name) {
        result.push(binding(from, name.text, child(item, 'alias')?.text, exported))
      }
    }
  }
  return result
}
function rust(node: Node, path = ''): Array<Import> {
  const group = child(node, 'list')
  if (group) {
    const prefix = path + (child(node, 'path')?.text ?? '') + '::'
    return named(group).flatMap((n) => rust(n, prefix))
  }
  const full = path + (node.type === 'use_as_clause' ? (child(node, 'path')?.text ?? '') : node.text)
  const parts = full.split('::')
  const name = parts.pop() ?? ''
  return [binding(parts.join('::'), name, child(node, 'alias')?.text)]
}
export function bindings(node: Node, lang: Language): Array<Import> {
  switch (lang) {
    case 'java': {
      if (node.type !== 'import_declaration') {
        return []
      }
      const qualified = node.firstNamedChild?.text ?? ''
      const parts = qualified.split('.')
      const last = parts.at(-1)
      if (!last) {
        return []
      }
      if (node.lastNamedChild?.type === 'asterisk') {
        return [binding(qualified + '.*', '*')]
      }
      if (/^import\s+static\b/.test(node.text)) {
        parts.pop()
      }
      return [binding(parts.join('.'), last)]
    }
    case 'python': {
      if (!['import_from_statement', 'import_statement'].includes(node.type)) {
        return []
      }
      const from = child(node, 'module_name')
      return named(node)
        .filter((n) => n.id !== from?.id)
        .map((n) => {
          const name = child(n, 'name')?.text ?? n.text
          return from
            ? binding(from.text, name, child(n, 'alias')?.text)
            : binding(name, '*', child(n, 'alias')?.text ?? name.split('.')[0])
        })
    }
    case 'go': {
      if (node.type !== 'import_spec') {
        return []
      }
      const path = literal(child(node, 'path'))
      return [binding(path, '*', child(node, 'name')?.text ?? posix.basename(path))]
    }
    case 'rust': {
      if (node.type !== 'use_declaration') {
        return []
      }
      const arg = child(node, 'argument')
      return arg ? rust(arg) : []
    }
    default:
      return javascript(node)
  }
}
export function alternatives(imp: Import, path: string, lang: Language): Array<string> {
  const value = imp.source
  const dir = posix.dirname(path)
  switch (lang) {
    case 'java':
      return value.endsWith('.*')
        ? [value.slice(0, -2).replaceAll('.', '/') + '/']
        : [value.replaceAll('.', '/') + '.java']
    case 'python': {
      const depth = value.match(/^\.+/)?.[0].length ?? 0
      const suffix = value.slice(depth).replaceAll('.', '/')
      const base = depth ? posix.join(dir, '../'.repeat(depth - 1), suffix) : suffix
      return [base + '.py', base + '/__init__.py', posix.join(base, imp.name + '.py')]
    }
    case 'go':
      return [value + '/', posix.basename(value) + '/']
    case 'rust': {
      const base = value
        .replace(/^crate::/, 'src::')
        .replace(/^super::/, '..::')
        .replaceAll('::', '/')
      return [base + '.rs', base + '/mod.rs', posix.join(dir, base + '.rs')]
    }
    default: {
      const base = value.startsWith('.') ? posix.normalize(posix.join(dir, value)) : value
      const stem = base.replace(/\.[cm]?jsx?$/, '')
      const suffix = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.d.ts']
      return [base, ...suffix.flatMap((ext) => [stem + ext, stem + '/index' + ext])]
    }
  }
}
export function receiverType(qualifier: string) {
  return qualifier.replace(/\(.*$/, '').split('.').at(-1)?.trim() ?? ''
}
export const relevant = (node: Node) => identifier(node) && node.endIndex - node.startIndex <= 256
