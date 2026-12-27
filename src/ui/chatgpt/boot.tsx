import { App } from '@modelcontextprotocol/ext-apps'
import { OpenAIExtensions, OpenAIFileEntrypointInputSchema } from '@openai/mcp-extensions/app'
import { installExtension } from '../surface'
import { connectPanel } from './bridge'
import { ReviewTools } from './tools'
import { Ask } from './ask'
import { ResumeChat } from './reviewChats'
import { createRoot } from 'react-dom/client'
import { PatchViewer } from './patchViewer'
import '../style.css'
import './patchViewer.css'

export async function boot(workerReady: Promise<string | undefined>) {
  const app = new App(
    { name: 'Perch', version: __PERCH_VERSION__ },
    { tools: { listChanged: true }, availableDisplayModes: ['fullscreen'] },
    { autoResize: false },
  )
  const extensions = new OpenAIExtensions(app)
  const { navigate, bridge, chat, activeChat } = connectPanel(app)
  const fileView = document.documentElement.dataset.chatgpt === 'patch'
  const fileInput = Promise.withResolvers<unknown>()
  extensions.onNavigate = ({ url }) => navigate(url)
  extensions.deepLink.onDeepLink(navigate)
  app.ontoolinput = (params) => {
    if (fileView) {
      fileInput.resolve(params.arguments)
    }
  }
  app.ontoolresult = ({ structuredContent }) => {
    if (fileView) {
      fileInput.resolve(structuredContent)
    } else if (typeof structuredContent?.url === 'string') {
      navigate(structuredContent.url)
    }
  }
  function update() {
    const context = app.getHostContext()
    const root = document.documentElement
    const insets = { top: 0, left: 0, right: 0, bottom: 0, ...context?.safeAreaInsets }
    for (const { x, y, width, height } of extensions.occludingRects || []) {
      if (width > innerWidth / 2 && y + height >= innerHeight - 1) {
        insets.bottom = Math.max(insets.bottom, innerHeight - y)
      } else if (width > innerWidth / 2 && y <= 1) {
        insets.top = Math.max(insets.top, y + height)
      } else if (height > innerHeight / 2 && x <= 1) {
        insets.left = Math.max(insets.left, x + width)
      } else if (height > innerHeight / 2 && x + width >= innerWidth - 1) {
        insets.right = Math.max(insets.right, innerWidth - x)
      }
    }
    for (const [edge, size] of Object.entries(insets)) {
      root.style.setProperty('--perch-safe-' + edge, size + 'px')
    }
    window.dispatchEvent(new Event('perch-theme'))
  }
  app.onhostcontextchanged = update
  window.addEventListener('resize', update)
  const [worker] = await Promise.all([workerReady, app.connect()])
  update()
  installExtension({
    bridge,
    worker,
    Resume: ResumeChat,
    chat,
    activeChat,
    Tools: () => <ReviewTools app={app} />,
    Ask: (props) => <Ask extensions={extensions} {...props} />,
    theme: () => app.getHostContext()?.theme,
  })
  if (fileView) {
    const timer = setTimeout(() => fileInput.resolve(undefined), 10_000)
    const { file } = OpenAIFileEntrypointInputSchema.parse(await fileInput.promise)
    clearTimeout(timer)
    const root = document.getElementById('root')
    if (!root) {
      throw new Error('Missing patch viewer.')
    }
    createRoot(root).render(<PatchViewer extensions={extensions} file={file} worker={worker} />)
  } else {
    const initial = extensions.deepLink.getCurrent()?.url
    if (initial && initial !== '/') {
      navigate(initial, 'initial')
    }
    await import('../app')
  }
}
declare const __PERCH_VERSION__: string
