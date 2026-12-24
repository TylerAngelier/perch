import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  net,
  Notification,
  protocol,
  powerMonitor,
  session,
  shell,
  screen,
} from 'electron'
import type { MenuItemConstructorOptions } from 'electron'
import { setTimeout as wait } from 'node:timers/promises'
import { join, resolve, sep } from 'node:path'
import { getCACertificates, setDefaultCACertificates } from 'node:tls'
import { cliHosts, initialHost, saveHost } from './github/hosts'
import { publicHost, requireHost } from '../shared/host'
import { pathToFileURL } from 'node:url'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { z } from 'zod'
import type { AgentEvent } from '../shared/domain'
import { startService } from './bootstrap/start'
import type { Platform } from './bootstrap/services'
import { operations } from '../shared/contracts/ipc'
import { redact, message, ensurePath, run } from './system'

function isValidationError(error: unknown): error is z.ZodError {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    error.name === 'ZodError' &&
    'issues' in error &&
    Array.isArray(error.issues)
  )
}
app.name = 'Perch'
ensurePath()
// Also honor corporate CAs installed in the OS trust store for internal GitHub.
setDefaultCACertificates([...new Set([...getCACertificates('default'), ...getCACertificates('system')])])
const testRoot = process.env.PERCH_TEST_DATA
const testing = Boolean(testRoot)
const root = testRoot ? resolve(testRoot) : join(app.getPath('appData'), 'Perch')
mkdirSync(root, { recursive: true, mode: 0o700 })
app.setPath('userData', root)
const base = 'perch://app/'
const ui = resolve(__dirname, 'renderer')
const savedBounds = join(root, 'bounds.json')
const policy =
  "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://avatars.githubusercontent.com; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'perch',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      codeCache: true,
    },
  },
])
let win: BrowserWindow | undefined
let selected: Promise<string> | undefined
const selectedHost = () => (selected ??= initialHost(root))
let choosing = false,
  switching = false
const pending = new Set<Promise<unknown>>()
let client: ReturnType<typeof startService> | undefined
let active: Awaited<typeof client> | undefined
let shuttingDown = false,
  canQuit = false
const emit = (e: AgentEvent) => {
  if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
    win.webContents.send('perch:event', e)
  }
}
const show = () => {
  if (testing) {
    return
  }
  if (!win || win.isDestroyed()) {
    makeWindow()
  }
  if (!win) {
    return
  }
  if (win.isMinimized()) {
    win.restore()
  }
  win.show()
  win.focus()
}
const platform: Platform = {
  root,
  version: app.getVersion(),
  emit,
  badge: (count) => {
    if (!testing) {
      app.dock?.setBadge(count ? String(count) : '')
    }
  },
  notify: (ref, title, source) => {
    if (testing || !Notification.isSupported() || win?.isFocused()) {
      return
    }
    const owner = active?.profile
    const n = new Notification({ title, body: ref.repo + ' #' + ref.number, silent: true })
    n.on('click', () => {
      if (active?.profile !== owner || switching) {
        return
      }
      show()
      emit({ kind: 'open', ref, source })
    })
    n.show()
  },
  copy: (text) => clipboard.writeText(text),
  external: (url) => shell.openExternal(url),
  reveal: (path) => shell.showItemInFolder(path),
  openEditor: async (path) => {
    if (testing) {
      return
    }
    const code = '/Applications/Visual Studio Code.app'
    const editor =
      existsSync(code) && !path.toLowerCase().endsWith('.code-workspace')
        ? code
        : '/System/Applications/TextEdit.app'
    await run('/usr/bin/open', ['-a', editor, path], { timeout: 8000 })
  },
}
function service() {
  if (!client) {
    client = selectedHost()
      .then((host) => startService(platform, host))
      .then((s) => {
        // Never change a working profile just because gh gained or lost a
        // second host between launches.
        try {
          saveHost(root, s.profile.host)
        } catch {
          /* A read-only preference can be retried next launch. */
        }
        active = s
        s.queue.start()
        setTimeout(() => void sweep(), 2000).unref()
        return s
      })
      .catch((error: unknown) => {
        client = undefined
        throw error
      })
  }
  return client
}
async function switchHost(raw: unknown) {
  const host = requireHost(operations.switchHost.input.parse(raw))
  if (choosing) {
    throw new Error('A host switch is already in progress.')
  }
  if (host === active?.profile.host) {
    return
  }
  if (active?.agent.hasActivity()) {
    throw new Error('Finish or stop active Codex turns before switching hosts.')
  }
  choosing = true
  let next: Awaited<ReturnType<typeof startService>> | undefined
  try {
    // Verify credentials before interfering with this window or its account.
    next = await startService(platform, host)
    switching = true
    await active?.viewed.flush()
    await Promise.allSettled(pending)
    if (shuttingDown || !win || win.isDestroyed()) {
      throw new Error('Perch is closing.')
    }
    if (sweeping) {
      throw new Error('Perch is checking worktrees. Try again in a moment.')
    }
    if (active?.agent.hasActivity()) {
      throw new Error('Finish or stop active Codex turns before switching hosts.')
    }
    saveHost(root, host)
    const prior = win
    const old = active
    await old?.agent.shutdown()
    if (shuttingDown || prior.isDestroyed()) {
      throw new Error('Perch is closing.')
    }
    old?.queue.stop()
    old?.navigation.close()
    old?.store.close()
    selected = Promise.resolve(host)
    client = Promise.resolve(next)
    active = next
    active.queue.start()
    next = undefined
    // No renderer cache or late IPC from the previous window may cross accounts.
    makeWindow(prior.getNormalBounds())
    prior.destroy()
    setTimeout(() => void sweep(), 2000).unref()
  } finally {
    next?.navigation.close()
    next?.store.close()
    switching = false
    choosing = false
  }
}
let sweeping = false
async function sweep() {
  if (!active || sweeping || switching || shuttingDown) {
    return
  }
  sweeping = true
  try {
    const removed = await active.trees.sweep()
    if (removed.length) {
      emit({
        kind: 'toast',
        text: 'Cleaned up ' + removed.length + ' inactive worktree' + (removed.length === 1 ? '' : 's'),
      })
    }
  } catch {
    /* Skip until the next pass if GitHub is offline. */
  } finally {
    sweeping = false
  }
}
function bounds() {
  try {
    const b = z
      .object({ x: z.number(), y: z.number(), width: z.number().min(950), height: z.number().min(600) })
      .parse(JSON.parse(readFileSync(savedBounds, 'utf8')))
    const area = screen.getDisplayMatching(b).workArea
    if (
      b.x < area.x + area.width - 100 &&
      b.x + b.width > area.x + 100 &&
      b.y >= area.y &&
      b.y < area.y + area.height - 80
    ) {
      return b
    }
  } catch {
    /* Use the default size when saved bounds are missing or invalid. */
  }
  const d = screen.getPrimaryDisplay().workAreaSize
  return {
    width: Math.min(1560, Math.round(d.width * 0.94)),
    height: Math.min(1040, Math.round(d.height * 0.93)),
  }
}
function makeWindow(position = bounds()) {
  const w = new BrowserWindow({
    ...position,
    title: 'Perch',
    minWidth: 960,
    minHeight: 620,
    show: false,
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 16, y: 16 },
    backgroundColor: '#f8f9fc',
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      webSecurity: true,
      webviewTag: false,
      allowRunningInsecureContent: false,
      spellcheck: true,
      backgroundThrottling: !testing,
    },
  })
  win = w
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e) => e.preventDefault())
  w.webContents.on('will-attach-webview', (e) => e.preventDefault())
  w.webContents.on('context-menu', (_, p) => {
    const template: Array<MenuItemConstructorOptions> = p.isEditable
      ? [
          { role: 'undo' },
          { role: 'redo' },
          { type: 'separator' },
          { role: 'cut' },
          { role: 'copy' },
          { role: 'paste' },
          { role: 'selectAll' },
        ]
      : p.selectionText
        ? [{ role: 'copy' }]
        : []
    if (template.length) {
      Menu.buildFromTemplate(template).popup({ window: w })
    }
  })
  w.on('close', (e) => {
    if (!w.isFullScreen() && !w.isMaximized()) {
      try {
        writeFileSync(savedBounds, JSON.stringify(w.getNormalBounds()), { mode: 0o600 })
      } catch {
        /* Window state is best effort during shutdown. */
      }
    }
    if (process.platform === 'darwin' && !shuttingDown && !testing) {
      e.preventDefault()
      w.hide()
    }
  })
  w.on('closed', () => {
    if (win === w) {
      win = undefined
    }
  })
  w.once('ready-to-show', () => {
    if (!testing) {
      w.show()
    }
  })
  void w.loadURL(base)
}
function command(label: string, accelerator: string, command: string): MenuItemConstructorOptions {
  return {
    label,
    accelerator,
    click: () => {
      show()
      emit({ kind: 'command', command })
    },
  }
}
function menu() {
  const settings = command('Settings…', 'CmdOrCtrl+,', 'settings')
  const mac = process.platform === 'darwin'
  const template: Array<MenuItemConstructorOptions> = [
    ...(mac
      ? [
          {
            label: 'Perch',
            submenu: [
              { role: 'about' },
              { type: 'separator' },
              settings,
              { type: 'separator' },
              { role: 'services' },
              { type: 'separator' },
              { role: 'hide' },
              { role: 'hideOthers' },
              { role: 'unhide' },
              { type: 'separator' },
              { role: 'quit' },
            ],
          } as MenuItemConstructorOptions,
        ]
      : []),
    {
      label: 'Review',
      submenu: [
        command('Open pull request…', 'CmdOrCtrl+O', 'open'),
        command('Inbox', 'CmdOrCtrl+1', 'inbox'),
        command('Close tab', 'CmdOrCtrl+W', 'close'),
        command('Next tab', 'Ctrl+Tab', 'nextTab'),
        command('Previous tab', 'Ctrl+Shift+Tab', 'prevTab'),
        { type: 'separator' },
        command('Refresh', 'CmdOrCtrl+R', 'refresh'),
        command('Find in diff…', 'CmdOrCtrl+F', 'find'),
        command('Open repository file…', 'CmdOrCtrl+P', 'quickOpen'),
        command('Search symbols…', 'CmdOrCtrl+T', 'symbols'),
        command('Go back', 'CmdOrCtrl+[', 'codeBack'),
        command('Go forward', 'CmdOrCtrl+]', 'codeForward'),
        command('Finish review…', 'CmdOrCtrl+Shift+Enter', 'finish'),
        command('Toggle Codex', 'CmdOrCtrl+Shift+C', 'codex'),
        ...(mac ? [] : [settings, { role: 'quit' } as MenuItemConstructorOptions]),
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        command('Commands…', 'CmdOrCtrl+K', 'commands'),
        command('Keyboard shortcuts', 'CmdOrCtrl+/', 'shortcuts'),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        ...(!app.isPackaged ? [{ role: 'toggleDevTools' } as MenuItemConstructorOptions] : []),
      ],
    },
    { role: 'windowMenu' },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}
function boot() {
  app.on('second-instance', show)
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || testing) {
      app.quit()
    }
  })
  app.on('activate', show)
  app.on('before-quit', (e) => {
    if (canQuit) {
      return
    }
    e.preventDefault()
    if (shuttingDown) {
      return
    }
    if (!testing && active?.agent.hasActivity()) {
      const choice = dialog.showMessageBoxSync({
        type: 'warning',
        message: 'Codex is still working',
        detail:
          'Quitting will interrupt active turns and clear queued messages. Your drafts and conversation history will stay here.',
        buttons: ['Keep working', 'Quit Perch'],
        cancelId: 0,
        defaultId: 0,
      })
      if (choice !== 1) {
        return
      }
    }
    shuttingDown = true
    active?.queue.stop()
    active?.navigation.close()
    void (async () => {
      try {
        await Promise.race([
          Promise.all([active?.agent.shutdown(), active?.viewed.flush(), active?.publisher.drainEdits()]),
          wait(4500),
        ])
        if (!sweeping) {
          active?.store.close()
        }
      } finally {
        canQuit = true
        app.quit()
      }
    })()
  })
  void app.whenReady().then(() => {
    powerMonitor.on('resume', () => {
      if (!switching && !shuttingDown) {
        active?.queue.wake()
      }
    })
    protocol.handle('perch', async (request) => {
      try {
        const u = new URL(request.url)
        if (u.host !== 'app' || request.method !== 'GET') {
          return new Response(null, { status: 403 })
        }
        const name = u.pathname === '/' ? 'index.html' : decodeURIComponent(u.pathname.slice(1))
        const path = resolve(ui, name)
        if (!path.startsWith(ui + sep) || !/^[\w./-]+\.(?:html|js|css|svg|woff2|wasm|png)$/.test(name)) {
          return new Response(null, { status: 403 })
        }
        const r = await net.fetch(pathToFileURL(path).toString())
        const headers = new Headers(r.headers)
        headers.set('Content-Security-Policy', policy)
        headers.set('Referrer-Policy', 'no-referrer')
        headers.set('X-Content-Type-Options', 'nosniff')
        return new Response(r.body, { status: r.status, headers })
      } catch {
        return new Response(null, { status: 404 })
      }
    })
    session.defaultSession.webRequest.onBeforeRequest(
      { urls: ['https://avatars.githubusercontent.com/*'] },
      (_, done) => {
        done({ cancel: active?.profile.host !== publicHost })
      },
    )
    session.defaultSession.setPermissionCheckHandler(() => false)
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, cb) => cb(false))
    session.defaultSession.on('will-download', (event) => event.preventDefault())
    ipcMain.handle('perch:call', async (event, method, payload) => {
      try {
        if (
          shuttingDown ||
          !win ||
          event.sender !== win.webContents ||
          event.senderFrame !== win.webContents.mainFrame ||
          event.senderFrame?.url !== base
        ) {
          throw new Error('Unknown window.')
        }
        if (typeof method !== 'string') {
          throw new Error('Invalid action.')
        }
        if (switching) {
          throw new Error('Switching GitHub hosts…')
        }
        if (method === 'hosts') {
          operations.hosts.input.parse(payload)
          const [host, available] = await Promise.all([
            selectedHost().catch(() => publicHost),
            cliHosts(),
          ])
          return { ok: true, value: { selected: host, available } }
        }
        if (method === 'switchHost') {
          return { ok: true, value: await switchHost(payload) }
        }
        const request = service().then((ctx) => ctx.dispatch(method, payload))
        pending.add(request)
        try {
          return { ok: true, value: await request }
        } finally {
          pending.delete(request)
        }
      } catch (error) {
        return {
          ok: false,
          error: isValidationError(error)
            ? error.issues
                .map((i) => i.path.join('.') + ' ' + i.message)
                .join(', ')
                .slice(0, 500)
            : redact(message(error)).slice(0, 2000),
        }
      }
    })
    setInterval(() => void sweep(), 86_400_000).unref()
    menu()
    makeWindow()
  })
}
if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  boot()
}
