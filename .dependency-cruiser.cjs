const privileged = '^(node:|electron$|node_modules/electron/|src/main/|vendor/t3/client/)'

module.exports = {
  forbidden: [
    { name: 'no-cycles', severity: 'error', from: {}, to: { circular: true } },
    {
      name: 'resolve-imports',
      severity: 'error',
      from: { path: '^src/' },
      to: { couldNotResolve: true },
    },
    {
      name: 'renderer-stays-sandboxed',
      severity: 'error',
      from: { path: '^src/ui/' },
      to: { path: privileged },
    },
    {
      name: 'no-node-in-renderer',
      severity: 'error',
      from: { path: '^src/(ui|shared)/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'no-ui-in-main',
      severity: 'error',
      from: { path: '^src/main/' },
      to: { path: '^src/ui/|^vendor/t3/ui/' },
    },
    {
      name: 'shared-is-portable',
      severity: 'error',
      from: { path: '^src/shared/' },
      to: { pathNot: '^src/shared/|^node_modules/zod/' },
    },
    {
      name: 'preload-is-a-bridge',
      severity: 'error',
      from: { path: '^src/main/preload[.]ts$' },
      to: { pathNot: '^src/shared/|^node_modules/electron/|^electron$' },
    },
    {
      name: 'github-independent-of-agent',
      severity: 'error',
      from: { path: '^src/main/github/' },
      to: { path: '^src/main/(codex|git|bootstrap|ipc)/|^vendor/t3/' },
    },
    {
      name: 'git-independent-of-providers',
      severity: 'error',
      from: { path: '^src/main/git/' },
      to: { path: '^src/main/(github|codex|storage)/|^vendor/t3/' },
    },
    {
      name: 'storage-has-no-provider-dependencies',
      severity: 'error',
      from: { path: '^src/main/storage/' },
      to: { path: '^src/main/(github|codex|git)/|^vendor/t3/' },
    },
    {
      name: 'application-uses-ports',
      severity: 'error',
      from: { path: '^src/main/application/' },
      to: { pathNot: '^src/(main/(application|domain)|shared)/' },
    },
    {
      name: 'domain-is-pure',
      severity: 'error',
      from: { path: '^src/main/domain/' },
      to: { pathNot: '^src/(main/domain|shared)/' },
    },
    {
      name: 'no-electron-in-services',
      severity: 'error',
      from: { path: '^src/main/(application|ipc|codex|git|storage|github)/' },
      to: { path: '^node_modules/electron/|^electron$' },
    },
    {
      name: 'one-composition-root',
      severity: 'error',
      from: { path: '^src/main/(application|github|codex|storage|git)/' },
      to: { path: '^src/main/(ipc|bootstrap)/' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '[.]test[.]ts$' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['import', 'node', 'default'],
      extensions: ['.ts', '.tsx', '.d.ts', '.js', '.mjs', '.json'],
    },
  },
}
