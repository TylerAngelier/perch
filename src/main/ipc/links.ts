import { z } from 'zod'
export const webUrl = (input: string) => {
  const u = new URL(input)
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || !u.hostname) {
    throw new Error('Use an HTTP or HTTPS link.')
  }
  return u.toString()
}
export const codexUrl = (id: string) => 'codex://threads/' + z.string().uuid().parse(id)
export const resumeCommand = (path: string, id: string) =>
  "codex resume --cd '" + path.replaceAll("'", String.raw`'\''`) + "' " + z.string().uuid().parse(id)
