import type { Node } from '@vscode/tree-sitter-wasm'
import type { Match } from '../../shared/contracts/navigation'
import type { Language } from '../domain/navigation'

type Definition = Omit<Match, 'path'> & {
  owner: string
  scopeStart: number
  scopeEnd: number
  startColumn: number
  endColumn: number
  hint: string
  isDefault: boolean
  local: boolean
}
export type Occurrence = {
  name: string
  line: number
  column: number
  qualifier: string
  snippet: string
}
export type Import = { source: string; name: string; local: string; reexport: boolean }
export type Document = {
  definitions: Array<Definition>
  occurrences: Array<Occurrence>
  imports: Array<Import>
  partial: boolean
}

export const child = (node: Node | undefined | null, key: string) => node?.childForFieldName(key)
export const named = (node: Node | undefined | null) =>
  node?.namedChildren.filter((row) => row !== null) ?? []
export const identifier = (node: Node) => /^(?:[a-z_]+_)?identifier(?:_pattern)?$/.test(node.type)
const kinds = new Map(
  Object.entries({
    function_declaration: 'Function',
    generator_function_declaration: 'Function',
    function_definition: 'Function',
    function_item: 'Function',
    class_declaration: 'Class',
    abstract_class_declaration: 'Class',
    class_definition: 'Class',
    constructor_declaration: 'Constructor',
    record_declaration: 'Record',
    enum_declaration: 'Enum',
    enum_item: 'Enum',
    enum_variant: 'Variant',
    interface_declaration: 'Interface',
    type_alias_declaration: 'Type',
    type_spec: 'Type',
    type_item: 'Type',
    struct_item: 'Struct',
    trait_item: 'Trait',
    method_definition: 'Method',
    method_declaration: 'Method',
    method_signature: 'Method',
    function_signature: 'Function',
    public_field_definition: 'Field',
    property_signature: 'Property',
    field_declaration: 'Field',
    constant_declaration: 'Constant',
    variable_declarator: 'Variable',
    assignment: 'Variable',
    let_declaration: 'Variable',
    const_item: 'Constant',
    static_item: 'Variable',
    var_spec: 'Variable',
    const_spec: 'Constant',
    short_var_declaration: 'Variable',
    required_parameter: 'Parameter',
    optional_parameter: 'Parameter',
    formal_parameter: 'Parameter',
    parameter: 'Parameter',
    parameter_declaration: 'Parameter',
    typed_parameter: 'Parameter',
    default_parameter: 'Parameter',
  }),
)
const containers = new Set(['Class', 'Record', 'Interface', 'Struct', 'Trait', 'Enum'])
const boundary = new Set([
  'block',
  'statement_block',
  'function_body',
  'class_body',
  'interface_body',
  'declaration_list',
  'enum_body',
  'object_type',
  'arrow_function',
  'function_expression',
  'catch_clause',
  'for_statement',
  'for_in_statement',
])
const signatures = new Set(['Method', 'Function', 'Constructor'])
const simplified = (s: string) => s.replaceAll(/\s+/g, ' ').trim().slice(0, 420)
const comments = new Set(['comment', 'line_comment', 'block_comment'])
function docstring(node: Node, body: Node | undefined | null, language: Language) {
  const doc = child(body?.firstNamedChild, 'expression') ?? body?.firstNamedChild?.firstNamedChild
  if (language === 'python' && doc?.type === 'string') {
    return doc.text
      .slice(0, 850)
      .replaceAll(/^['"]+|['"]+$/g, '')
      .trim()
  }
  let previous = node.previousNamedSibling
  const parts: Array<string> = []
  let start = node.startPosition.row
  while (
    previous &&
    comments.has(previous.type) &&
    previous.endPosition.row + 1 >= start &&
    parts.length < 8
  ) {
    parts.unshift(previous.text.slice(0, 850))
    start = previous.startPosition.row
    previous = previous.previousNamedSibling
  }
  return parts
    .join('\n')
    .replaceAll(/^\s*(?:\/+\**|\*+\/?|#) ?|\*\/$/gm, '')
    .trim()
    .slice(0, 800)
}
function declarationName(node: Node) {
  const name =
    child(node, 'name') ??
    child(node, 'pattern') ??
    child(node, 'left') ??
    (node.type === 'typed_parameter' ? node.firstNamedChild : null)
  if (name?.type === 'expression_list') {
    return name.firstNamedChild
  }
  return name
}
export type Scope = {
  start: number
  end: number
  startColumn: number
  endColumn: number
  owner: string
  local: boolean
}
export function examine(node: Node, language: Language, scope: Scope, parent: Node | null) {
  let kind = kinds.get(node.type)
  const directParameter =
    identifier(node) && (parent?.type === 'formal_parameters' || parent?.type === 'parameters')
  if (directParameter) {
    kind = 'Parameter'
  }
  const name = directParameter ? node : kind && declarationName(node)
  const body = child(node, 'body')
  const value = child(node, 'value')
  if (kind === 'Variable' && parent?.type === 'field_declaration') {
    kind = 'Field'
  }
  if (
    kind === 'Variable' &&
    (value?.type === 'arrow_function' || value?.type === 'function_expression')
  ) {
    kind = 'Function'
  }
  if (kind === 'Function' && scope.owner && !scope.local) {
    kind = 'Method'
  }
  let definition: Definition | undefined
  if (kind && name && identifier(name) && name.text.length <= 256) {
    const declarator = node.type === 'variable_declarator'
    const line = declarator && parent ? parent : node
    const declaration = line.parent?.type === 'export_statement' ? line.parent : line
    const type = child(node, 'type') ?? (declarator ? child(parent, 'type') : undefined)
    const hint =
      type?.text.replace(/^:\s*/, '').match(/[\w$]+/)?.[0] ??
      child(value, 'constructor')?.text ??
      child(value, 'type')?.text ??
      ''
    const introduction = declaration.text.slice(0, 520)
    const offset = body?.startIndex ?? child(value, 'body')?.startIndex ?? declaration.endIndex
    const signature = simplified(introduction.slice(0, offset - declaration.startIndex))
      .replace(/[;{]\s*$/, '')
      .trim()
    const docs = kind === 'Parameter' ? '' : docstring(declaration, body, language)
    definition = {
      name: name.text,
      line: name.startPosition.row + 1,
      column: name.startPosition.column,
      kind,
      signature,
      documentation: docs || undefined,
      scopeStart: scope.start,
      scopeEnd: scope.end,
      startColumn: scope.startColumn,
      endColumn: scope.endColumn,
      owner: scope.owner,
      local: scope.local || kind === 'Parameter',
      hint: hint.slice(0, 180),
      isDefault: /^export\s+default\s/.test(introduction),
    }
  }
  let inner = scope
  const callable = kind && signatures.has(kind)
  if (
    boundary.has(node.type) ||
    callable ||
    (kind && containers.has(kind)) ||
    node.type === 'impl_item'
  ) {
    inner = {
      start: node.startPosition.row + 1,
      end: node.endPosition.row + 1,
      startColumn: node.startPosition.column,
      endColumn: node.endPosition.column,
      owner:
        kind && containers.has(kind)
          ? (definition?.name ?? '')
          : node.type === 'impl_item'
            ? (child(node, 'type')?.text ?? '')
            : scope.owner,
      local:
        scope.local ||
        !!callable ||
        node.type === 'arrow_function' ||
        node.type === 'function_expression',
    }
  }
  return { definition, inner }
}
export function occurrence(node: Node, parent: Node | null, lines: Array<string>): Occurrence {
  const { row, column } = node.startPosition
  const text = lines[row] ?? ''
  const qualifier = child(parent, 'object') ?? child(parent, 'operand') ?? child(parent, 'path')
  return {
    name: node.text,
    line: row + 1,
    column,
    qualifier: qualifier && qualifier.endIndex <= node.startIndex ? qualifier.text.slice(-160) : '',
    snippet: text.slice(Math.max(column - 120, 0), column + 150).trim(),
  }
}
