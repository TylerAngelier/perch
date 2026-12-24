import { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import grammarPackage from '@vscode/tree-sitter-wasm/package.json'
import { excludedSource, indexLimit, languageOf } from '../domain/navigation'
import type { Catalog, ObjectFile, Language } from '../domain/navigation'
import { match } from '../../shared/contracts/navigation'
import type { Document } from './syntax'

// One disposable, versioned SQLite index per authenticated profile. Only the
// temporary manifest maps paths to documents. Reusing a blob after a rename
// therefore cannot leak its old path, revision or import context into a result.
const definition = match.extend({
  owner: z.string(),
  scopeStart: z.number(),
  scopeEnd: z.number(),
  startColumn: z.number(),
  endColumn: z.number(),
  hint: z.string(),
  local: z.number(),
  isDefault: z.number(),
})
export type Candidate = z.infer<typeof definition>
const link = z.object({
  source: z.string(),
  name: z.string(),
  local: z.string(),
  reexport: z.number().transform(Boolean),
})
const usage = z.object({
  line: z.number(),
  column: z.number(),
  path: z.string(),
  name: z.string(),
  qualifier: z.string(),
  snippet: z.string(),
})
const counts = z.object({
  total: z.number(),
  scanned: z.number(),
  missing: z.number(),
  partial: z.number(),
})
const objectFile = z.object({ path: z.string(), sha: z.string(), size: z.number() })
const searchLimit = 201
// Bump the extraction revision when declaration or import rules change.
// A grammar package upgrade invalidates old documents automatically.
const parserRevision = '2/' + grammarPackage.version + '/'

export class IndexStore {
  limited = false
  excluded = 0
  private bounded<T>(rows: Array<T>) {
    if (rows.length >= searchLimit) {
      this.limited = true
    }
    return rows
  }
  private db: DatabaseSync
  constructor(file: string) {
    this.db = new DatabaseSync(file)
    this.db.exec(`
      PRAGMA foreign_keys=ON;
      PRAGMA journal_mode=WAL;
      PRAGMA busy_timeout=3000;
      PRAGMA temp_store=MEMORY;
      PRAGMA cache_size=-8192;
      CREATE TABLE IF NOT EXISTS documents(
        id INTEGER PRIMARY KEY,repo TEXT,language TEXT,sha TEXT,partial INTEGER,
        created INTEGER DEFAULT(unixepoch()),UNIQUE(repo,language,sha));
      CREATE TABLE IF NOT EXISTS definitions(
        doc INTEGER REFERENCES documents(id) ON DELETE CASCADE,name TEXT,line INTEGER,"column" INTEGER,
        kind TEXT,signature TEXT,documentation TEXT,owner TEXT,scopeStart INTEGER,scopeEnd INTEGER,
        hint TEXT,local INTEGER,isDefault INTEGER,startColumn INTEGER,endColumn INTEGER);
      CREATE INDEX IF NOT EXISTS byDefinition ON definitions(name,doc);
      CREATE INDEX IF NOT EXISTS definedIn ON definitions(doc);
      CREATE TABLE IF NOT EXISTS uses(
        doc INTEGER REFERENCES documents(id) ON DELETE CASCADE,name TEXT,line INTEGER,"column" INTEGER,qualifier TEXT,snippet TEXT);
      CREATE INDEX IF NOT EXISTS byName ON uses(name,doc);
      CREATE INDEX IF NOT EXISTS usedIn ON uses(doc,line);
      CREATE TABLE IF NOT EXISTS links(doc INTEGER REFERENCES documents(id) ON DELETE CASCADE,source TEXT,name TEXT,local TEXT,reexport INTEGER);
      CREATE INDEX IF NOT EXISTS imports ON links(doc);
      CREATE INDEX IF NOT EXISTS importedName ON links(name,doc);
      CREATE TEMP TABLE active(path TEXT PRIMARY KEY,sha TEXT,language TEXT,size INTEGER,doc INTEGER);
      CREATE INDEX byDoc ON active(doc);
      CREATE INDEX byObject ON active(sha,language);
    `)
    this.db
      .prepare('DELETE FROM documents WHERE created<unixepoch()-604800 OR instr(language,?)<>1')
      .run(parserRevision)
  }
  private transaction(write: () => void) {
    this.db.exec('BEGIN')
    try {
      write()
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  activate(repo: string, tree: Catalog) {
    let excluded = 0
    this.transaction(() => {
      this.db.exec('DELETE FROM active')
      const add = this.db.prepare(`INSERT INTO active(path,sha,language,size,doc)
        VALUES(?,?,?,?, (SELECT id FROM documents WHERE repo=? AND language=? AND sha=?))`)
      for (const { path, sha, size } of tree.files.values()) {
        const lang = languageOf(path)
        if (lang && excludedSource(path)) {
          excluded++
        } else if (lang) {
          const grammar = parserRevision + lang
          add.run(path, sha, grammar, size, repo, grammar, sha)
        }
      }
    })
    this.excluded = excluded
  }
  full() {
    const row = this.db
      .prepare(
        'SELECT (p.page_count-f.freelist_count)*s.page_size AS bytes FROM pragma_page_count p, pragma_page_size s, pragma_freelist_count f',
      )
      .get()
    return Number(row?.bytes) > 256 * 1024 * 1024
  }
  insert(repo: string, file: ObjectFile, lang: Language, data: Document) {
    const grammar = parserRevision + lang
    this.transaction(() => {
      const inserted = this.db
        .prepare('INSERT OR IGNORE INTO documents(repo,language,sha,partial) VALUES(?,?,?,?)')
        .run(repo, grammar, file.sha, Number(data.partial))
      if (inserted.changes) {
        const id = inserted.lastInsertRowid
        const define = this.db.prepare('INSERT INTO definitions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        const use = this.db.prepare('INSERT INTO uses VALUES(?,?,?,?,?,?)')
        const link = this.db.prepare('INSERT INTO links VALUES(?,?,?,?,?)')
        for (const def of data.definitions) {
          define.run(
            id,
            def.name,
            def.line,
            def.column,
            def.kind,
            def.signature,
            def.documentation ?? '',
            def.owner,
            def.scopeStart,
            def.scopeEnd,
            def.hint,
            Number(def.local),
            Number(def.isDefault),
            def.startColumn,
            def.endColumn,
          )
        }
        for (const u of data.occurrences) {
          use.run(id, u.name, u.line, u.column, u.qualifier, u.snippet)
        }
        for (const imp of data.imports) {
          link.run(id, imp.source, imp.name, imp.local, Number(imp.reexport))
        }
      }
      this.db
        .prepare(
          `UPDATE active SET doc=(SELECT id FROM documents WHERE repo=? AND language=? AND sha=?)
        WHERE sha=? AND language=?`,
        )
        .run(repo, grammar, file.sha, file.sha, grammar)
    })
  }
  status() {
    return counts.parse(
      this.db
        .prepare(
          `SELECT count(*) AS total, count(d.id) AS scanned,
      count(*) FILTER (WHERE a.doc IS NULL AND a.size<=?) AS missing,
      count(*) FILTER (WHERE d.partial=1 OR a.size>?) AS partial
      FROM active a LEFT JOIN documents d ON a.doc=d.id`,
        )
        .get(indexLimit, indexLimit),
    )
  }
  missing(priority: Array<string>, fill: boolean) {
    const result: Array<ObjectFile> = []
    const find = this.db.prepare(
      'SELECT path,sha,size FROM active WHERE path=? AND doc IS NULL AND size<=?',
    )
    for (const path of new Set(priority)) {
      const row = find.get(path, indexLimit)
      if (row) {
        result.push(objectFile.parse(row))
      }
      if (result.length === 16) {
        break
      }
    }
    if (fill && result.length < 16) {
      const rows = this.db
        .prepare('SELECT path,sha,size FROM active WHERE doc IS NULL AND size<=? LIMIT 32')
        .all(indexLimit)
      for (const row of rows) {
        if (!result.some((item) => item.path === row.path)) {
          result.push(objectFile.parse(row))
        }
        if (result.length === 16) {
          break
        }
      }
    }
    return result
  }
  definitions(name: string, path?: string): Array<Candidate> {
    return this.bounded(
      definition.array().parse(
        this.db
          .prepare(
            `SELECT path,d.* FROM definitions d JOIN active a ON a.doc=d.doc
      WHERE d.name=? AND (? IS NULL OR path=?) ORDER BY path,line LIMIT ?`,
          )
          .all(name, path ?? null, path ?? null, searchLimit),
      ),
    )
  }
  defaults(path: string) {
    return definition
      .array()
      .parse(
        this.db
          .prepare(
            'SELECT path,d.* FROM active a JOIN definitions d ON a.doc=d.doc WHERE a.path=? AND d.isDefault=1 LIMIT 10',
          )
          .all(path),
      )
  }
  symbols(term: string) {
    return match.array().parse(
      this.db
        .prepare(
          `SELECT path,d.* FROM active a JOIN definitions d ON a.doc=d.doc
      WHERE d.local=0 AND instr(lower(d.name),lower(?))>0
      ORDER BY lower(d.name)=lower(?) DESC, instr(lower(d.name),lower(?)),d.name,path,line LIMIT ?`,
        )
        .all(term, term, term, searchLimit),
    )
  }
  position(path: string, line: number, column: number) {
    const result = this.db
      .prepare(
        `SELECT path,u.* FROM active a JOIN uses u ON a.doc=u.doc
      WHERE path=? AND line=? AND u."column"=?`,
      )
      .get(path, line, column)
    return result ? usage.parse(result) : undefined
  }
  links(path: string) {
    return link
      .array()
      .parse(
        this.db.prepare('SELECT l.* FROM links l JOIN active a ON l.doc=a.doc WHERE path=?').all(path),
      )
  }
  importers(name: string) {
    return this.bounded(
      z.array(z.object({ path: z.string(), ...link.shape })).parse(
        this.db
          .prepare(
            `SELECT path,l.* FROM links l JOIN active a ON l.doc=a.doc
                WHERE l.name=? OR (l.name='*' AND l.reexport=1 AND ?<>'default')
                ORDER BY path LIMIT ?`,
          )
          .all(name, name, searchLimit),
      ),
    )
  }
  references(name: string, path?: string) {
    return this.bounded(
      usage.array().parse(
        this.db
          .prepare(
            `SELECT a.path,u.* FROM uses u JOIN active a ON a.doc=u.doc
      WHERE u.name=? AND (? IS NULL OR a.path=?) ORDER BY a.path,line,u."column" LIMIT ?`,
          )
          .all(name, path ?? null, path ?? null, searchLimit),
      ),
    )
  }
  close() {
    this.db.close()
  }
}
