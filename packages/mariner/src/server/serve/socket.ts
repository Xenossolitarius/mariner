import cluster from 'node:cluster'
import fs from 'node:fs'
import net from 'node:net'
import { raiseServerBuffers, SOCKET_BUFFER } from './socket-buffer'
import { DEFAULT_SOCKET_MODE } from './socket-mode'

// `sail serve --socket <path>` and `sail dev --socket <path>`: a server on a Unix domain socket, for callers on the same
// host (a backend in the same VM, a container in the same Kubernetes pod with the socket in a shared `emptyDir`): no
// port to pick or collide on, access by the file's owner and mode. What a path must be (no Windows: libuv's `listen` on
// a path there is a named pipe, out of scope; at most sun_path's size), a file a crash left behind (removed only when it
// is a socket nothing answers on), the mode it is made with (the process's umask during the bind, then `chmod`), and
// its removal: Node unlinks a socket it listened on when the server closes; a process that exits without closing
// (a second Ctrl+C) removes it on `exit` while it is still the file it made (its device and inode)

export { DEFAULT_SOCKET_MODE, modeText, parseSocketMode } from './socket-mode'

/**
 * A server's Unix socket: its absolute path, the file's mode (default {@link DEFAULT_SOCKET_MODE}) and the size its
 * connections' send and receive buffers are raised to where the system's are lower (default {@link SOCKET_BUFFER};
 * `false`: the system's, `--socket-buffer off`; `socket-buffer.ts`)
 */
export type ServeSocket = { path: string; mode?: number; buffer?: number | false }

/**
 * The size of `sockaddr_un`'s `sun_path` on this platform, in bytes: 108 on Linux, 104 on macOS and the BSDs. A path
 * takes it with its closing NUL, which curl (PHP) needs: at most one byte less
 */
export const sunPathSize = (platform: NodeJS.Platform = process.platform) =>
  platform === 'linux' || platform === 'android' ? 108 : 104

const platformName = (platform: NodeJS.Platform) =>
  platform === 'darwin' ? 'macOS' : platform === 'linux' || platform === 'android' ? 'Linux' : platform

/** Why a server cannot listen on this path here (Windows, a path too long for `sun_path`), else undefined */
export const socketPathProblem = (socketPath: string, platform: NodeJS.Platform = process.platform) => {
  if (platform === 'win32') {
    return 'a Unix socket is not available on Windows (a path there would be a named pipe, which Mariner does not support): use the TCP port'
  }
  if (!socketPath) return 'the socket needs a path'
  const bytes = Buffer.byteLength(socketPath)
  const size = sunPathSize(platform)
  if (bytes >= size) {
    return `the socket's path is ${bytes} bytes; a Unix socket's path is at most ${size - 1} bytes on ${platformName(platform)} (sun_path holds ${size} with its closing NUL): choose a shorter one (${socketPath})`
  }
  return undefined
}

/** Why a server cannot take the path; `code` says what is there */
export class SocketInUse extends Error {
  constructor(
    message: string,
    readonly code: 'answers' | 'not-a-socket' | 'unreadable',
  ) {
    super(message)
    this.name = 'SocketInUse'
  }
}

/** Whether something accepts a connection on the socket within `timeout` ms: `true`, `false` (refused, gone), or the error */
const answers = (socketPath: string, timeout: number) =>
  new Promise<boolean | NodeJS.ErrnoException>((resolve) => {
    const client = net.connect({ path: socketPath })
    const done = (result: boolean | NodeJS.ErrnoException) => {
      clearTimeout(timer)
      client.destroy()
      resolve(result)
    }
    // A server too busy to accept within the time still holds the file: it answers
    const timer = setTimeout(() => done(true), timeout)
    client.once('connect', () => done(true))
    client.once('error', (error: NodeJS.ErrnoException) =>
      done(error.code === 'ECONNREFUSED' || error.code === 'ENOENT' ? false : error),
    )
  })

/**
 * Makes the path free for a server to listen on: nothing there (`'free'`), or a socket nothing answers on, which a
 * server that stopped without closing (a crash, `kill -9`) left behind, removed (`'stale'`). Rejects with a
 * {@link SocketInUse} when a server answers on it, when it is not a socket (a regular file, a directory, a link: never
 * removed), or when it cannot be checked
 */
export const claimSocket = async (socketPath: string, { timeout = 1000 }: { timeout?: number } = {}) => {
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(socketPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'free' as const
    throw new SocketInUse(`${socketPath} cannot be checked: ${(error as Error).message}`, 'unreadable')
  }
  if (!stat.isSocket()) {
    throw new SocketInUse(
      `${socketPath} exists and is not a socket (${stat.isDirectory() ? 'a directory' : stat.isSymbolicLink() ? 'a symbolic link' : 'a file'}): Mariner never removes it. Choose another path, or remove it yourself`,
      'not-a-socket',
    )
  }
  const answer = await answers(socketPath, timeout)
  if (answer === true) {
    throw new SocketInUse(`another server answers on ${socketPath}: stop it first, or choose another path`, 'answers')
  }
  if (answer !== false) {
    throw new SocketInUse(`${socketPath} cannot be checked: ${answer.message}`, 'unreadable')
  }
  // Left by a server that stopped without closing it
  try {
    fs.unlinkSync(socketPath)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw new SocketInUse(
        `${socketPath} is a socket nothing answers on, and it cannot be removed: ${(error as Error).message}`,
        'unreadable',
      )
    }
  }
  return 'stale' as const
}

/**
 * Sets the process's umask so that what it creates now gets `mode` (a socket's bind), and returns the umask to put
 * back; undefined where a umask cannot be set (a worker thread), the caller's `chmod` then the only one
 */
export const umaskFor = (mode: number): number | undefined => {
  try {
    return process.umask(~mode & 0o777)
  } catch {
    return undefined
  }
}

/** The socket's mode set exactly (a umask can only take bits away); a failure is a warning, the server runs on */
export const chmodSocket = (socket: ServeSocket) => {
  try {
    fs.chmodSync(socket.path, socket.mode ?? DEFAULT_SOCKET_MODE)
  } catch (error) {
    console.warn(`[mariner] the socket ${socket.path}'s mode could not be set: ${(error as Error).message}`)
  }
}

/**
 * The server listens on the socket, made with the socket's mode: the umask set for the bind (synchronous in this
 * process; in a cluster worker the primary binds, see `cluster.ts`) and put back, then `chmod` once it listens, and its
 * connections' buffers raised ({@link raiseServerBuffers}; in a round-robin worker the primary's listener is). The
 * file goes when the server closes (Node's), or when the process exits without closing it ({@link removeOnExit}; not
 * in a cluster worker, whose primary holds the file for every worker). The caller claimed the path first
 * ({@link claimSocket})
 */
export const listenOnSocket = (server: net.Server, socket: ServeSocket) => {
  server.once('listening', () => {
    chmodSocket(socket)
    raiseServerBuffers(server, socket.path, socket.buffer ?? SOCKET_BUFFER)
    if (cluster.isWorker) return
    const identity = socketIdentity(socket.path)
    if (identity) server.once('close', removeOnExit(socket.path, identity))
  })
  const restore = umaskFor(socket.mode ?? DEFAULT_SOCKET_MODE)
  try {
    server.listen(socket.path)
  } finally {
    if (restore !== undefined) process.umask(restore)
  }
}

/**
 * The file now at the path, as its device, inode and birth time (null when there is none). The birth time tells a file
 * made there since apart: Linux gives a new file the inode number one just removed had
 */
export const socketIdentity = (socketPath: string) => {
  try {
    const stat = fs.lstatSync(socketPath)
    return stat.isSocket() ? { dev: stat.dev, ino: stat.ino, born: stat.birthtimeMs } : null
  } catch {
    return null
  }
}

/**
 * Removes the socket a server of this process made, when the process exits without closing it (a second Ctrl+C, an
 * exit while stopping): only while the path is still that file (another server may have made its own there since).
 * Synchronous: it runs on `exit`. Returns the function that stops watching
 */
export const removeOnExit = (socketPath: string, identity: { dev: number; ino: number; born: number }) => {
  const remove = () => {
    const now = socketIdentity(socketPath)
    if (!now || now.dev !== identity.dev || now.ino !== identity.ino || now.born !== identity.born) return
    try {
      fs.unlinkSync(socketPath)
    } catch {
      // Gone, or not ours to remove
    }
  }
  process.once('exit', remove)
  return () => {
    process.off('exit', remove)
  }
}
