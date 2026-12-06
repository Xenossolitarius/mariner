import { spawn as nodeSpawn } from 'node:child_process'

/** The program that opens a URL in the browser, with its arguments */
export type Opener = { command: string; args: string[] }

/**
 * How to open a URL on this platform: `open` (macOS), `explorer.exe` (Windows), `xdg-open` (others).
 * `BROWSER` names another program; `BROWSER=none` opens nothing (null)
 */
export const opener = (
  url: string,
  platform: NodeJS.Platform = process.platform,
  env: Record<string, string | undefined> = process.env,
): Opener | null => {
  const browser = env.BROWSER?.trim()
  if (browser?.toLowerCase() === 'none') return null
  if (browser) return { command: browser, args: [url] }
  if (platform === 'darwin') return { command: 'open', args: [url] }
  if (platform === 'win32') return { command: 'explorer.exe', args: [url] }
  return { command: 'xdg-open', args: [url] }
}

type Spawn = (
  command: string,
  args: string[],
  options: { detached: boolean; stdio: 'ignore' },
) => {
  once(event: 'error' | 'spawn', listener: () => void): unknown
  unref(): void
}

/** Opens the URL in the browser, detached from the dev server; resolves false when nothing could open it */
export const openBrowser = (
  url: string,
  {
    spawn = nodeSpawn as Spawn,
    platform,
    env,
  }: { spawn?: Spawn; platform?: NodeJS.Platform; env?: Record<string, string | undefined> } = {},
) =>
  new Promise<boolean>((resolve) => {
    const program = opener(url, platform, env)
    if (!program) return resolve(false)
    try {
      const child = spawn(program.command, program.args, { detached: true, stdio: 'ignore' })
      child.once('error', () => resolve(false))
      child.once('spawn', () => {
        child.unref()
        resolve(true)
      })
    } catch {
      resolve(false)
    }
  })

/**
 * The page `o` (and `--open`) opens: `--open`'s URL, a path on the dev server (`/demo.html`), or, with
 * no URL, the dev index page
 */
export const openTarget = (open: string | boolean | undefined, server: { url: string; indexUrl: string }) =>
  typeof open === 'string' ? new URL(open, server.url).href : server.indexUrl
