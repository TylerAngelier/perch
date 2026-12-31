// Keep the code canvas charcoal in both light and dark surroundings. Worker
// and main-thread renderers must request the same pair of syntax palettes.
export const codeTheme = { light: 'ayu-dark', dark: 'github-dark-default' } as const

// CodeView measures off-screen lines before they exist. Match changes.css.
export const codeLineHeight = 23
