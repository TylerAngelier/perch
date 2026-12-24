import cloudflare from '@cloudflare/oxlint-config'
import { defineConfig } from 'oxlint'

// Apply the same boundary checks to fixtures and production code.
const strict = {
  'typescript/unbound-method': 'error',
  'typescript/only-throw-error': 'error',
  'typescript/no-explicit-any': 'error',
  'typescript/no-non-null-assertion': 'error',
  'typescript/no-unsafe-type-assertion': 'error',
  'typescript/no-unsafe-argument': 'error',
  'typescript/no-unsafe-assignment': 'error',
  'typescript/no-unsafe-call': 'error',
  'typescript/no-unsafe-member-access': 'error',
  'typescript/no-unsafe-return': 'error',
  'typescript/no-floating-promises': 'error',
} as const

export default defineConfig({
  extends: [cloudflare],
  env: cloudflare.env,
  ignorePatterns: [...cloudflare.ignorePatterns, 'vendor/**', 'build/**', 'dist/**', '.local/**'],
  options: { typeAware: true, typeCheck: true, reportUnusedDisableDirectives: 'error' },
  rules: strict,
  overrides: [{ files: ['**/*.test.ts'], rules: strict }],
})
