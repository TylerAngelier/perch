import { z } from 'zod'
import { execFileSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { log, error } from 'node:console'

// Dependency Cruiser's JSON reporter returns zero even when a rule fails.
const report = execFileSync(
  'depcruise',
  ['--config', '.dependency-cruiser.cjs', '--output-type', 'json', 'src'],
  {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  },
)
const { modules, summary } = z
  .object({
    modules: z.array(z.object({ source: z.string() })),
    summary: z.object({
      totalCruised: z.number(),
      warn: z.number(),
      error: z.number(),
      violations: z.array(
        z.object({
          rule: z.object({ name: z.string() }),
          from: z.string(),
          to: z.string(),
        }),
      ),
    }),
  })
  .parse(JSON.parse(report))
const graph = new Set(modules.map(({ source }) => source))
for (const path of readdirSync('src', { recursive: true, encoding: 'utf8' })) {
  if (/(?<!\.d|\.test)\.tsx?$/.test(path) && !graph.has('src/' + path)) {
    throw new Error('Missing architecture input ' + path)
  }
}
for (const { rule, from, to } of summary.violations) {
  error(rule.name, from, '→', to)
}
if (summary.error || summary.warn) {
  process.exitCode = 1
}
log('Checked', summary.totalCruised, 'modules including type-only imports.')
