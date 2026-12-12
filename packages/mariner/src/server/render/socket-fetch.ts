import type net from 'node:net'
import type { Agent, buildConnector } from 'undici'
import { onBun } from '../../utils/runtime'
import type { SocketFetch } from './http-renderer'

// The render calls over a Unix domain socket (server rendering, experimental): the `fetch` Node's entries of
// `mariner-fe/next` and `mariner-fe/nuxt/server` give `createHttpRenderer` for `MARINER_RENDER_SOCKET` (`socket`).
// undici's own `fetch` through an `Agent` that connects to the socket, one per path and buffer size in the process, so
// its connections are kept between calls as fetch's are. The dispatcher is the call's own: no proxy of the environment
// applies (Node's `NODE_USE_ENV_PROXY`, an `EnvHttpProxyAgent` set as the global dispatcher). Each connection's buffers
// are raised to the size (`MARINER_RENDER_SOCKET_BUFFER`, `socketBuffer`; 128 KiB where the system's are lower: macOS
// gives a Unix socket 8 KiB) as undici's connector hands it over, through node:ffi (`serve/socket-buffer.ts`
// `connectionRaiser`); where it cannot (Node 22, 24), one warning and the system's buffers. undici and the buffer code
// are imported on the first call: the HTTP mode without a socket never loads them. On Bun its own fetch takes the
// socket's path (Bun puts a module of its own in undici's place, whose `Agent` connects to the URL's host)

const agents = new Map<string, Agent>()
const warned = new Set<string>()

const warnOnce = (path: string, problem: string) => {
  if (warned.has(problem)) return
  warned.add(problem)
  console.warn(
    `[mariner] the render calls over ${path} keep the system's socket buffers (MARINER_RENDER_SOCKET_BUFFER): ${problem}`,
  )
}

/** undici's connector to the socket, raising each connection's buffers once it connected */
const connector = async (
  undici: typeof import('undici'),
  path: string,
  buffer: number,
): Promise<buildConnector.connector | { socketPath: string }> => {
  const { connectionRaiser } = await import('../serve/socket-buffer')
  const raiser = connectionRaiser(buffer)
  if (raiser === undefined) return { socketPath: path }
  if ('problem' in raiser) {
    warnOnce(path, raiser.problem)
    return { socketPath: path }
  }
  const connect = undici.buildConnector({ socketPath: path })
  return (options, callback) =>
    connect(options, (...args) => {
      const [error, socket] = args
      if (!error && socket) {
        const raise = raiser(socket as net.Socket)
        if (raise && 'problem' in raise) warnOnce(path, raise.problem)
      }
      callback(...args)
    })
}

/** Bun's fetch over the socket: it says once that the buffers stay the system's */
const bunFetch = async (path: string, buffer: number | false, url: string, init?: RequestInit) => {
  if (buffer !== false) {
    const raiser = (await import('../serve/socket-buffer')).connectionRaiser(buffer)
    if (raiser && 'problem' in raiser) warnOnce(path, raiser.problem)
  }
  return fetch(url, { ...init, unix: path } as RequestInit)
}

/** The `fetch` of the calls over the socket at `path`, its connections' buffers raised to `buffer` */
export const socketFetch: SocketFetch = (path, buffer = false) => {
  let loaded: Promise<typeof import('undici')> | undefined
  const key = `${buffer}:${path}`
  return async (url, init) => {
    if (onBun()) return bunFetch(path, buffer, url, init)
    const undici = await (loaded ??= import('undici'))
    let dispatcher = agents.get(key)
    if (!dispatcher) {
      const connect = buffer === false ? { socketPath: path } : await connector(undici, path, buffer)
      dispatcher = agents.get(key) ?? new undici.Agent({ connect })
      agents.set(key, dispatcher)
    }
    const answer = await undici.fetch(url, { ...(init as Parameters<typeof undici.fetch>[1]), dispatcher })
    return answer as unknown as Response
  }
}
