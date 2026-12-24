import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Scan proposed source, including new untracked files, without reading live
// screenshots, application data, installed packages or private Git history.
const stage = mkdtempSync(join(tmpdir(), 'perch-scan-'))
try {
  const files = existsSync('.git')
    ? execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], {
        encoding: 'utf8',
      })
        .split('\0')
        .filter(Boolean)
    : readdirSync('.').filter(
        (name) => !['.local', 'dist', 'build', 'node_modules', 'coverage'].includes(name),
      )
  for (const file of files) {
    if (existsSync(file)) {
      cpSync(file, join(stage, file), { recursive: true, verbatimSymlinks: true })
    }
  }
  execFileSync('gitleaks', ['dir', '--redact', '--no-banner', stage], { stdio: 'inherit' })
} finally {
  rmSync(stage, { recursive: true, force: true })
}
