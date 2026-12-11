import path from 'node:path'
import { claimSocket, socketPathProblem, type ServeSocket } from '../../server/serve/socket'
import { DEFAULT_SOCKET_MODE, parseSocketBuffer, parseSocketMode, SOCKET_BUFFER } from '../../server/serve/socket-mode'
import { CliError } from '../errors'
import {
  OPTIONS_UNUSED,
  PROXY_SOCKET_PROBLEM,
  SOCKET_BUFFER_PROBLEM,
  SOCKET_MODE_PROBLEM,
  SOCKET_PROBLEM,
  SOCKET_STALE,
} from '../messages/serve'
import { ui } from '../ui'

// The socket flags of `sail serve` and `sail dev`, checked when the command runs: the CLI's startup code takes them as
// text (`options.ts` `socketOptions`), so their parsers and the server's socket code stay out of it. A lazy chunk of
// the commands that take them

/** The socket flags as the command took them: `--proxy`, `--socket`, `--socket-mode`, `--socket-buffer` */
export type SocketFlags = { proxy?: string; socket?: string; socketMode?: string; socketBuffer?: string }

/**
 * `--socket <path>` (`sail serve`, `sail dev`): the path made absolute (the file is removed by it at exit), checked for
 * this platform (no Windows, sun_path's size) and claimed: free, or a socket a stopped server left (removed, said).
 * Anything else stops the command: a server answering there, a file that is no socket
 */
export const claimedSocket = async (
  given: string,
  mode = DEFAULT_SOCKET_MODE,
  buffer: number | false = SOCKET_BUFFER,
): Promise<Required<ServeSocket>> => {
  const trimmed = given.trim()
  const problem = trimmed ? socketPathProblem(path.resolve(trimmed)) : 'the socket needs a path'
  if (problem) throw new CliError(SOCKET_PROBLEM(problem))
  const socketPath = path.resolve(trimmed)
  try {
    if ((await claimSocket(socketPath)) === 'stale') ui.info(SOCKET_STALE(socketPath))
  } catch (error) {
    throw new CliError(SOCKET_PROBLEM((error as Error).message))
  }
  return { path: socketPath, mode, buffer }
}

/**
 * `--proxy <origin>`: an http(s) origin as it is; `unix:{path}`, a site on a Unix socket, with its path made absolute
 * and checked for this platform (no Windows, sun_path's size). Whether a server answers there is the proxy's to find
 * out on each request (a `502` until the site starts)
 */
export const siteOrigin = (origin: string) => {
  if (!origin.startsWith('unix:')) return origin
  const given = origin.slice('unix:'.length).trim()
  const problem = given
    ? socketPathProblem(path.resolve(given))
    : "unix: and the site's socket, such as unix:/run/site.sock"
  if (problem) throw new CliError(PROXY_SOCKET_PROBLEM(problem))
  return `unix:${path.resolve(given)}`
}

/**
 * The socket flags checked: the site's origin (`siteOrigin`), and with `--socket` the claimed socket with its mode and
 * buffer size (`--socket-mode`, octal; `--socket-buffer`, a size or `off`); `--socket-mode` or `--socket-buffer`
 * without `--socket` a warning. A bad value stops the command
 */
export const socketSettings = async (flags: SocketFlags) => {
  const proxy = flags.proxy === undefined ? undefined : siteOrigin(flags.proxy)
  if (flags.socket === undefined) {
    const unused = [
      ...(flags.socketMode !== undefined ? ['--socket-mode'] : []),
      ...(flags.socketBuffer !== undefined ? ['--socket-buffer'] : []),
    ]
    if (unused.length > 0) ui.warn(OPTIONS_UNUSED(unused, 'the Unix socket', '--socket <path>'))
    return { proxy }
  }
  const mode = flags.socketMode === undefined ? DEFAULT_SOCKET_MODE : parseSocketMode(flags.socketMode)
  if (mode === undefined) throw new CliError(SOCKET_MODE_PROBLEM(flags.socketMode!))
  const buffer = flags.socketBuffer === undefined ? SOCKET_BUFFER : parseSocketBuffer(flags.socketBuffer)
  if (buffer === undefined) throw new CliError(SOCKET_BUFFER_PROBLEM(flags.socketBuffer!))
  return { proxy, socket: await claimedSocket(flags.socket, mode, buffer) }
}
