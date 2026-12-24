import { posix } from 'node:path'
import type { Investigation, Match } from '../../shared/contracts/navigation'
import type { Catalog, Language } from '../domain/navigation'
import { languageOf } from '../domain/navigation'
import { alternatives, receiverType } from './imports'
import type { Import } from './syntax'
import type { Candidate, IndexStore } from './indexStore'

type Origin = Exclude<Investigation['query'], { kind: 'symbols' }>['origin']
type Resolution = { choices: Array<Candidate>; priority: Array<string>; bound: boolean; valid: boolean }

function targets(tree: Catalog, from: string, lang: Language, link: Import) {
  const paths = alternatives(link, from, lang)
  if (lang === 'typescript' || lang === 'tsx' || lang === 'javascript') {
    return paths.filter((path) => tree.files.has(path))
  }
  const hits: Array<string> = []
  for (const file of tree.files.keys()) {
    if (languageOf(file) !== lang) {
      continue
    }
    if (
      paths.some((path) =>
        path.endsWith('/')
          ? ('/' + posix.dirname(file) + '/').endsWith('/' + path)
          : file === path || file.endsWith('/' + path),
      )
    ) {
      hits.push(file)
    }
    if (hits.length === 80) {
      break
    }
  }
  return hits
}
function local(db: IndexStore, origin: Origin, name: string) {
  const candidates = db
    .definitions(name, origin.path)
    .filter(
      (d) =>
        (origin.line > d.scopeStart ||
          (origin.line === d.scopeStart && origin.column >= d.startColumn)) &&
        (origin.line < d.scopeEnd || (origin.line === d.scopeEnd && origin.column < d.endColumn)),
    )
    .sort(
      (a, b) =>
        b.scopeStart - a.scopeStart ||
        b.startColumn - a.startColumn ||
        a.scopeEnd - b.scopeEnd ||
        a.endColumn - b.endColumn,
    )
  const first = candidates[0]
  return candidates.filter(
    (d) =>
      d.scopeStart === first?.scopeStart &&
      d.scopeEnd === first.scopeEnd &&
      d.startColumn === first.startColumn &&
      d.endColumn === first.endColumn,
  )
}
function related(a: string, b: string) {
  const x = languageOf(a),
    y = languageOf(b)
  const scripts = new Set(['typescript', 'javascript', 'tsx'])
  return x === y || !!(x && y && scripts.has(x) && scripts.has(y))
}

// Follow explicit bindings first. Preserve ambiguity (including overloads)
// instead of assuming that the first matching repository symbol is correct.
export function resolveSymbol(db: IndexStore, tree: Catalog, origin: Origin): Resolution {
  const { path, name } = origin
  const lang = languageOf(path)
  const token = db.position(path, origin.line, origin.column)
  const priority = [path]
  const empty = { choices: [], priority, bound: false, valid: false }
  if (!lang || token?.name !== name) {
    return empty
  }
  const receiver = receiverType(token.qualifier)
  const qualifier =
    receiver && receiver !== 'this' && receiver !== 'self'
      ? local(db, origin, receiver)[0]?.hint || receiver
      : ''
  const declared = local(db, origin, name)
  const bindings = db
    .links(path)
    .filter((imp) => !imp.reexport && (imp.local === (qualifier || name) || imp.local === '*'))
  const direct = declared.filter((d) => d.line === origin.line && d.column === origin.column)
  if (direct.length) {
    return { choices: direct, priority, bound: true, valid: true }
  }
  if (!qualifier && declared.length && (!bindings.length || declared[0]?.local)) {
    return { choices: declared, priority, bound: true, valid: true }
  }
  const seen = new Set<string>()
  function follow(from: string, imp: Import, find: string, depth: number): Array<Candidate> {
    const language = languageOf(from)
    if (depth > 5 || seen.size >= 48) {
      db.limited = true
    }
    if (!language || depth > 5 || seen.size >= 48) {
      return []
    }
    const key = JSON.stringify([from, imp.source, find])
    if (seen.has(key)) {
      return []
    }
    seen.add(key)
    const hits: Array<Candidate> = []
    const files = targets(tree, from, language, imp)
    if (files.length >= 80) {
      db.limited = true
    }
    for (const target of files) {
      priority.push(target)
      const results =
        find === 'default' ? db.defaults(target) : db.definitions(find, target).filter((d) => !d.local)
      hits.push(...results)
      if (!results.length) {
        for (const link of db.links(target)) {
          if (link.reexport && (link.local === find || link.local === '*')) {
            hits.push(...follow(target, link, link.name === '*' ? find : link.name, depth + 1))
          }
        }
      }
    }
    return hits
  }
  const explicit = bindings.flatMap((link) =>
    follow(path, link, qualifier || link.name === '*' ? name : link.name, 0),
  )
  if (explicit.length) {
    return { choices: explicit, priority, bound: true, valid: true }
  }
  if (bindings.length) {
    return { ...empty, valid: true }
  }
  const candidates = db.definitions(name).filter((d) => !d.local && related(path, d.path))
  const owners = candidates.filter((d) => qualifier && d.owner === qualifier)
  if (owners.length) {
    return { choices: owners, priority, bound: false, valid: true }
  }
  const sameFolder = candidates.filter((d) => posix.dirname(d.path) === posix.dirname(path))
  if ((lang === 'java' || lang === 'go') && sameFolder.length) {
    return { choices: sameFolder, priority, bound: false, valid: true }
  }
  return { choices: candidates, priority, bound: false, valid: true }
}

// Walk the reverse import graph so that a name exported from a barrel
// and renamed again by the caller still points at the original definition.
function importedNames(db: IndexStore, tree: Catalog, target: Candidate) {
  const names = new Map<string, Set<string>>()
  const pending = [{ path: target.path, name: target.name }]
  if (target.isDefault) {
    pending.push({ path: target.path, name: 'default' })
  }
  const visited = new Set<string>()
  while (pending.length) {
    const next = pending.shift()
    if (!next) {
      break
    }
    const key = JSON.stringify([next.path, next.name])
    if (visited.has(key)) {
      continue
    }
    if (visited.size >= 48) {
      db.limited = true
      break
    }
    visited.add(key)
    for (const link of db.importers(next.name)) {
      const lang = languageOf(link.path)
      if (!lang || !related(next.path, link.path)) {
        continue
      }
      const paths = targets(tree, link.path, lang, link)
      if (paths.length >= 80) {
        db.limited = true
      }
      if (!paths.includes(next.path)) {
        continue
      }
      const name = link.local === '*' ? next.name : link.local
      const localNames = names.get(link.path) ?? new Set<string>()
      localNames.add(name)
      names.set(link.path, localNames)
      if (link.reexport) {
        pending.push({ path: link.path, name })
      }
    }
  }
  return names
}

export function references(
  db: IndexStore,
  tree: Catalog,
  origin: Origin,
  match: Resolution,
): Array<Match> {
  if (!match.valid) {
    return []
  }
  const target = match.choices.length === 1 ? match.choices[0] : undefined
  const name = target?.name ?? origin.name
  const usage = db.references(name, target?.local ? target.path : undefined)
  const imports = target && !target.local ? importedNames(db, tree, target) : undefined
  for (const [path, names] of imports ?? []) {
    for (const alias of names) {
      if (alias !== name) {
        usage.push(...db.references(alias, path))
      }
      if (usage.length > 200) {
        db.limited = true
        break
      }
    }
    if (usage.length > 200) {
      break
    }
  }
  const seen = new Set<string>()
  const rows: Array<Match> = []
  for (const u of usage) {
    const key = JSON.stringify([u.path, u.line, u.column])
    if (!related(origin.path, u.path) || seen.has(key)) {
      continue
    }
    if (match.choices.some((d) => d.path === u.path && d.line === u.line && d.column === u.column)) {
      continue
    }
    if (target?.local && (u.line < target.scopeStart || u.line > target.scopeEnd)) {
      continue
    }
    if (target && !u.qualifier) {
      const nearer = local(db, u, u.name)
      if (
        nearer.length &&
        !nearer.some(
          (d) => d.line === target.line && d.column === target.column && d.path === target.path,
        )
      ) {
        continue
      }
      if (
        !target.local &&
        !imports?.get(u.path)?.has(u.name) &&
        db.links(u.path).some((link) => (link.local === u.name || link.name === u.name) && !link.reexport)
      ) {
        continue
      }
    }
    seen.add(key)
    rows.push({
      name: u.name,
      path: u.path,
      line: u.line,
      column: u.column,
      kind: 'Reference',
      signature: u.snippet,
    })
  }
  return rows
}
