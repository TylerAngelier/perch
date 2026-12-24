import { log, error as logError } from 'node:console'
import { _electron } from 'playwright-core'
import type { Page, ElectronApplication } from 'playwright-core'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { setTimeout as wait } from 'node:timers/promises'
import type { Locator } from 'playwright-core'
import { createRequire } from 'node:module'

export async function desktop(
  run: (page: Page, dir: string, app: ElectronApplication) => Promise<void>,
  data?: string,
  options?: {
    synthetic?: boolean
    alwaysShowScrollbars?: boolean
    enterprise?: { config: string; ca: string }
  },
) {
  const dir = data || mkdtempSync(join(tmpdir(), 'perch-qa-'))
  const bin = process.env.PERCH_BINARY
  const env: Record<string, string> = {}
  const system = new Set([
    'PATH',
    'HOME',
    'USER',
    'LOGNAME',
    'TMPDIR',
    'SHELL',
    'LANG',
    'LC_ALL',
    '__CF_USER_TEXT_ENCODING',
    'DISPLAY',
    'XAUTHORITY',
  ])
  for (const [name, value] of Object.entries(process.env)) {
    if (value !== undefined && (system.has(name) || (!options?.synthetic && !options?.enterprise))) {
      env[name] = value
    }
  }
  env.PERCH_TEST_DATA = dir
  delete env.ELECTRON_RUN_AS_NODE
  if (process.env.PERCH_MINIMAL_PATH === '1') {
    Object.assign(env, { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' })
    for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'OPENAI_API_KEY', 'CODEX_HOME', 'GH_CONFIG_DIR']) {
      delete env[key]
    }
  }
  if (options?.enterprise) {
    Object.assign(env, {
      GH_CONFIG_DIR: options.enterprise.config,
      NODE_EXTRA_CA_CERTS: options.enterprise.ca,
    })
    for (const key of [
      'GH_HOST',
      'GITHUB_TOKEN',
      'GH_TOKEN',
      'GH_ENTERPRISE_TOKEN',
      'GITHUB_ENTERPRISE_TOKEN',
    ]) {
      delete env[key]
    }
  }
  if (options?.synthetic) {
    // The renderer can ask for the profile before the fixture takes over IPC.
    Object.assign(env, { GH_CONFIG_DIR: join(dir, 'empty-gh-config') })
    delete env.GH_HOST
    delete env.GH_TOKEN
    delete env.GITHUB_TOKEN
  }
  mkdirSync('.local/shots', { recursive: true })
  const executablePath: unknown = bin || createRequire(import.meta.url)('electron')
  assert.ok(typeof executablePath === 'string' && executablePath, 'Missing Electron binary')
  const args = bin ? ['--no-first-run'] : ['.', '--no-first-run']
  if (process.platform === 'darwin' && options?.alwaysShowScrollbars) {
    // Exercise non-overlay scrollbars for this process only, even on trackpad Macs.
    args.push('-AppleShowScrollBars', 'Always')
  }
  const app = await _electron.launch({
    env,
    // A clean install resolves and provisions Electron on first use.
    executablePath,
    args,
    timeout: 30_000,
  })
  app.process().stderr?.on('data', (d) => log(String(d).slice(0, 1600)))
  let win = await app.firstWindow({ timeout: 20_000 })
  const errors: Array<Error> = []
  function observe(page: Page) {
    win = page
    win.on('pageerror', (e) => {
      logError('Page error:', e.message.slice(0, 2000), e.stack?.slice(0, 700))
      errors.push(e)
    })
    win.on('console', (m) => {
      if (m.type() === 'error' || m.type() === 'warning') {
        log('Renderer', m.type(), m.text().slice(0, 500))
      }
    })
    win.setDefaultTimeout(15_000)
  }
  observe(win)
  app.on('window', observe)
  try {
    await win.waitForLoadState()
    // Xvfb needs a mapped window for Chromium to produce screenshot frames.
    if (process.platform === 'linux') {
      const window = await app.browserWindow(win)
      await window.evaluate((w: Electron.BrowserWindow) => w.show())
    }
    await win.setViewportSize({ width: 1460, height: 920 })
    await run(win, dir, app)
    if (errors[0]) {
      throw errors[0]
    }
  } catch (error) {
    log('Visible:', (await win.locator('body').innerText()).slice(0, 1000))
    await win.screenshot({ path: '.local/shots/failure.png', timeout: 5000 }).catch(() => {})
    throw error
  } finally {
    await app.close()
    if (!data) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

export async function bounds(locator: Locator) {
  const rect = await locator.boundingBox()
  assert.ok(rect, 'Expected a visible element: ' + locator.toString())
  return rect
}
export async function eventually(
  description: string,
  ready: () => Promise<boolean>,
  timeout = 7000,
  interval = 25,
) {
  const deadline = Date.now() + timeout
  while (!(await ready())) {
    if (Date.now() >= deadline) {
      throw new Error('Timed out waiting for ' + description)
    }
    await wait(interval)
  }
}
