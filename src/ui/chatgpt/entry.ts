const script = (text: string) => URL.createObjectURL(new Blob([text], { type: 'text/javascript' }))

// A sandbox can expose Worker but disallow blob URLs. Some browsers report
// this asynchronously, so test with a tiny script before starting a pool.
async function workerURL(source: string | null | undefined) {
  if (!source || typeof Worker === 'undefined' || !URL.createObjectURL) {
    return
  }
  const url = script('postMessage(true)')
  const ready = Promise.withResolvers<boolean>()
  let probe: Worker | undefined
  const timer = setTimeout(() => ready.resolve(false), 1000)
  try {
    probe = new Worker(url)
    probe.onmessage = () => ready.resolve(true)
    probe.onerror = (error) => {
      error.preventDefault()
      ready.resolve(false)
    }
    return (await ready.promise) ? script(source) : undefined
  } catch {
    return
  } finally {
    clearTimeout(timer)
    probe?.terminate()
    URL.revokeObjectURL(url)
  }
}

if (typeof document === 'undefined') {
  void import('../diff/worker')
} else {
  // MCP apps have no relative asset origin. Let both workers share the same
  // bundled language set, and fall back to the main thread in stricter hosts.
  const worker = workerURL(document.currentScript?.textContent)
  void import('./boot')
    .then(({ boot }) => boot(worker))
    .catch((error: unknown) => {
      const root = document.getElementById('root')
      if (root) {
        root.textContent =
          'Could not open Perch. ' + (error instanceof Error ? error.message : 'Reopen this panel.')
      }
    })
}
