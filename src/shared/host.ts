export const publicHost = 'github.com'

// This is both a network authority and a local directory component. Accept
// domain names (including private DNS), IPv4 and an optional HTTPS port.
export function parseHost(input: string): string | undefined {
  const value = input
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, '')
    .replace(/\/$/, '')
  const match = value.match(/^([a-z0-9.-]{1,253})(?::([1-9]\d{0,4}))?$/)
  if (!match?.[1] || Number(match[2]) > 65_535) {
    return
  }
  if (!match[1].split('.').every((label) => /^[a-z0-9](?:[-a-z0-9]{0,61}[a-z0-9])?$/.test(label))) {
    return
  }
  try {
    const parsed = new URL('https://' + value)
    // Reject alternate numeric addresses which URL and gh may interpret differently.
    if (parsed.hostname !== match[1]) {
      return
    }
    return parsed.host
  } catch {
    return
  }
}

export function requireHost(input: string) {
  const host = parseHost(input)
  if (!host) {
    throw new Error('Enter a GitHub hostname, for example github.example.com.')
  }
  return host
}

export function endpoints(input: string) {
  const host = requireHost(input)
  const web = 'https://' + host
  // GitHub Enterprise Cloud with data residency has a dedicated API domain.
  const cloud = host === publicHost || host.endsWith('.ghe.com')
  const api = cloud ? 'https://api.' + host : web
  return {
    host,
    web,
    rest: api + (cloud ? '' : '/api/v3'),
    graphql: api + (cloud ? '/graphql' : '/api/graphql'),
  }
}

export const gitURL = (host: string, repo: string) => endpoints(host).web + '/' + repo + '.git'

// Block searches on the wrong instance, including while the search box is
// debouncing. A pasted private URL must never become a public search term.
export function otherHost(text: string, host: string) {
  const link =
    text.trim().match(/^(?:https?:\/\/|\/\/)([^/\s?#]+)/i) ||
    text.match(
      /(?:^|\s)(?:https?:\/\/)?([a-z0-9.-]+(?::\d+)?)\/[^/\s]+\/[^/#\s]+(?:\/pull(?:\/|\b)|#\d+)/i,
    )
  if (!link?.[1]) {
    return
  }
  const candidate = parseHost(link[1])
  if (candidate !== host) {
    return candidate || 'another host'
  }
}
