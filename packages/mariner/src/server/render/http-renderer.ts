import type { RenderIslandsInput, RenderIslandsResult } from './call'
import type { PageViewRenderer } from './page-view'
import type { RenderCallOptions } from './service'
import { MAX_SOCKET_BUFFER, parseSocketBuffer, SOCKET_BUFFER } from '../serve/socket-mode'

// A render endpoint over HTTP (server rendering, experimental): `mariner-fe/next`'s and `mariner-fe/nuxt`'s HTTP mode,
// a renderer whose calls go to another Mariner server's `POST /{rootBase}/_mariner/render` (`sail serve --render`,
// `createMarinerHandler({ render })`, `sail dev`) through `fetch`, as the other languages' packages call it. Its
// settings default to the environment those packages read: `MARINER_RENDER_URL`, `MARINER_RENDER_SECRET`,
// `MARINER_RENDER_TIMEOUT` (seconds), `MARINER_RENDER_SOCKET`. Node-free and import-free but for types: it runs wherever
// `fetch` does (Next's edge runtime, Workers); a Unix domain socket only with the `fetch` over a socket Node's entries
// give it (`socket-fetch.ts`), an edge runtime calling the URL with one warning. Any failure (no answer, the timeout,
// a status other than `200`, an answer that is no render result) rejects the call: the page view leaves its islands to
// the browser

/** The request headers a call sends along by default (the other packages' `forward_headers`) */
export const FORWARD_HEADERS: readonly string[] = ['cookie', 'mariner-release', 'accept-language', 'user-agent']

/** How long a call may take by default, in ms (`MARINER_RENDER_TIMEOUT`'s default: 1.5 seconds) */
export const HTTP_RENDER_TIMEOUT = 1500

/** The HTTP mode's options: each one given wins over its environment variable */
export type HttpRenderOptions = {
  /**
   * The render endpoint (`https://mariner.internal/mfe/_mariner/render`). Default: `MARINER_RENDER_URL`. None at all:
   * nothing is rendered on the server, the islands mount in the browser
   */
  url?: string
  /** The endpoint's secret (`SAIL_RENDER_SECRET` there), sent as `Authorization: Bearer`. Default: `MARINER_RENDER_SECRET` */
  secret?: string
  /** How long a call may take, in ms. Default: `MARINER_RENDER_TIMEOUT` (seconds), else 1500 */
  timeout?: number
  /**
   * The request headers sent along with each call (lower case; the renders read them, the `cookie` header carries the
   * seed and the override cookie). Default: `cookie`, `mariner-release`, `accept-language`, `user-agent`
   */
  forwardHeaders?: readonly string[]
  /**
   * A Unix domain socket every call connects to (`sail serve --render --socket`), Mariner on the same host: the URL
   * still names the path and the `Host`, and is called as `http` (the socket has no TLS); no proxy applies. Default:
   * `MARINER_RENDER_SOCKET`. In Node's runtime only: an edge runtime warns once and calls the URL
   */
  socket?: string
  /**
   * With `socket`: the size each connection's send and receive buffers are raised to where the system's are lower, in
   * bytes (macOS gives a Unix socket 8 KiB); `false`: the system's. Default: `MARINER_RENDER_SOCKET_BUFFER` (bytes, or
   * with `k`, `m`, `g`; `off`), else 128 KiB. Through node:ffi (Node 26): elsewhere one warning, the system's buffers
   */
  socketBuffer?: number | false
  /** The `fetch` to call with (default: the global one). Given, it makes every call: `socket` is not used */
  fetch?: (url: string, init: RequestInit) => Promise<Response>
}

/**
 * What makes the `fetch` of a socket's calls, its connections' buffers raised to `buffer` (Node's entries:
 * `socket-fetch.ts`; an edge runtime has none)
 */
export type SocketFetch = (path: string, buffer?: number | false) => NonNullable<HttpRenderOptions['fetch']>

/** The settings a renderer is made with: the options over the environment */
export type HttpRenderSettings = {
  url?: string
  secret?: string
  timeout: number
  forwardHeaders: readonly string[]
  socket?: string
  /** With `socket`: its connections' buffers (`false`: the system's) */
  socketBuffer?: number | false
  fetch?: HttpRenderOptions['fetch']
}

type Environment = Record<string, string | undefined>

/** The process's environment where there is one (Node, Bun, Deno's `process`, Next's edge runtime), else none */
export const environment = (): Environment => (globalThis as { process?: { env?: Environment } }).process?.env ?? {}

/** `MARINER_RENDER_TIMEOUT`'s seconds as ms: empty, not a number or not positive, the default */
const timeoutOf = (seconds: string | undefined) => {
  const value = seconds?.trim() ? Number(seconds) : Number.NaN
  return Number.isFinite(value) && value > 0 ? value * 1000 : HTTP_RENDER_TIMEOUT
}

/**
 * The socket's buffer size: the option (a size from 1024 bytes, or `false`), else `MARINER_RENDER_SOCKET_BUFFER`, else
 * {@link SOCKET_BUFFER}; a value that is none warned once and the default taken, as the backend packages do
 */
const socketBufferOf = (given: number | false | undefined, env: Environment, label: string): number | false => {
  if (given === false) return false
  if (given !== undefined) {
    if (Number.isInteger(given) && given >= 1024 && given <= MAX_SOCKET_BUFFER) return given
    throw new TypeError(`[mariner] ${label}: socketBuffer is a whole number of bytes from 1024, or false`)
  }
  const text = env.MARINER_RENDER_SOCKET_BUFFER?.trim()
  if (!text) return SOCKET_BUFFER
  const parsed = parseSocketBuffer(text)
  if (parsed !== undefined) return parsed
  console.warn(
    `[mariner] ${label}: MARINER_RENDER_SOCKET_BUFFER=${JSON.stringify(text)} is no size (bytes from 1024, or with k, m or g; off): 128 KiB`,
  )
  return SOCKET_BUFFER
}

/** The settings from the options, then the environment: a `TypeError` for a URL or timeout that cannot be one */
export const httpRenderSettings = (
  options: HttpRenderOptions,
  label: string,
  env: Environment = environment(),
): HttpRenderSettings => {
  const url = (options.url ?? env.MARINER_RENDER_URL)?.trim() || undefined
  if (url !== undefined) {
    let parsed: URL | undefined
    try {
      parsed = new URL(url)
    } catch {
      parsed = undefined
    }
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      const from = options.url === undefined ? 'MARINER_RENDER_URL' : 'url'
      throw new TypeError(
        `[mariner] ${label}: ${from} is the http(s) URL of a render endpoint (…/_mariner/render), not ${JSON.stringify(url)}`,
      )
    }
  }
  const timeout = options.timeout ?? timeoutOf(env.MARINER_RENDER_TIMEOUT)
  if (typeof timeout !== 'number' || !(timeout > 0)) {
    throw new TypeError(`[mariner] ${label}: timeout is a number of ms above 0`)
  }
  const secret = (options.secret ?? env.MARINER_RENDER_SECRET)?.trim() || undefined
  const forwardHeaders = (options.forwardHeaders ?? FORWARD_HEADERS)
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
  const socket = (options.socket ?? env.MARINER_RENDER_SOCKET)?.trim() || undefined
  const socketBuffer = socket === undefined ? undefined : socketBufferOf(options.socketBuffer, env, label)
  return {
    ...(url !== undefined && { url }),
    ...(secret !== undefined && { secret }),
    timeout,
    forwardHeaders,
    ...(socket !== undefined && { socket, socketBuffer }),
    ...(options.fetch && { fetch: options.fetch }),
  }
}

/** The root base a render URL names (`/mfe/_mariner/render` → `mfe`), else undefined */
export const rootBaseOfUrl = (url: string | undefined) => {
  if (url === undefined) return undefined
  const match = /^\/?(.*?)\/?_mariner\/render\/?$/.exec(new URL(url).pathname)
  return match ? match[1]!.replace(/^\/+|\/+$/g, '') : undefined
}

/** A call's request headers, those `names` lists (empty values left out) */
const forwarded = (headers: Record<string, string | string[] | undefined>, names: readonly string[]) => {
  const kept: Record<string, string> = {}
  for (const name of names) {
    const value = headers[name]
    const text = Array.isArray(value) ? value.join(', ') : value
    if (text) kept[name] = text
  }
  return kept
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** An answer the page view can use: a render result with one island per island asked */
const isResult = (answer: unknown, islands: number): answer is RenderIslandsResult =>
  isRecord(answer) &&
  Array.isArray(answer.islands) &&
  answer.islands.length === islands &&
  answer.islands.every(
    (island) =>
      isRecord(island) &&
      typeof island.app === 'string' &&
      isRecord(island.attributes) &&
      Object.values(island.attributes).every((value) => typeof value === 'string') &&
      (island.html === undefined || typeof island.html === 'string'),
  ) &&
  typeof answer.head === 'string' &&
  typeof answer.context === 'string' &&
  typeof answer.cacheControl === 'string' &&
  Array.isArray(answer.cookies) &&
  answer.cookies.every((cookie) => typeof cookie === 'string')

/** A call that renders nothing because no URL was given: the islands mount in the browser, no warning per page view */
export class NoRenderUrl extends Error {
  /** The page view leaves its islands to the browser without a warning: the renderer warned once */
  readonly quiet = true
}

/** `dist` where no renderer can run (an edge runtime): a quiet error, the islands mount in the browser */
export class NodeOnly extends Error {
  /** The page view leaves its islands to the browser without a warning: the renderer warned once */
  readonly quiet = true
}

/**
 * What renders `dist` in an edge entry (`mariner-fe/next`'s, `mariner-fe/nuxt/server`'s): nothing, the renderer reads a
 * dir on disk. Its first call warns, every call rejects with a quiet `NodeOnly`
 */
export const nodeOnlyRenderer = (label: string, where: string): PageViewRenderer => {
  const message = `[mariner] ${label}: dist renders in Node’s runtime only (${where} has no file system): give url (MARINER_RENDER_URL), a Mariner server’s render endpoint; the islands mount in the browser`
  let warned = false
  return {
    renderIslands: () => {
      if (!warned) {
        warned = true
        console.warn(message)
      }
      return Promise.reject(new NodeOnly(message))
    },
  }
}

/**
 * The renderer over the endpoint the settings name. `socketFetch`: how Node's entries call over the settings' socket
 * (none, an edge runtime's: the URL called, one warning on the first call; a given `fetch` makes the calls itself)
 */
export const createHttpRenderer = (
  settings: HttpRenderSettings,
  label: string,
  socketFetch?: SocketFetch,
): PageViewRenderer => {
  let warned = false
  const { socket } = settings
  const overSocket = socket !== undefined && !settings.fetch && socketFetch !== undefined
  const send =
    settings.fetch ??
    (overSocket ? socketFetch(socket, settings.socketBuffer) : undefined) ??
    ((to: string, init: RequestInit) => fetch(to, init))
  let socketWarned = socket === undefined || overSocket || settings.fetch !== undefined
  const renderIslands = async (
    input: RenderIslandsInput,
    call: RenderCallOptions = {},
  ): Promise<RenderIslandsResult> => {
    const { url } = settings
    if (url === undefined) {
      if (!warned) {
        warned = true
        console.warn(
          `[mariner] ${label}: no render endpoint (url, MARINER_RENDER_URL) and no dist: the islands mount in the browser`,
        )
      }
      throw new NoRenderUrl('no render endpoint')
    }
    if (!socketWarned) {
      socketWarned = true
      console.warn(
        `[mariner] ${label}: MARINER_RENDER_SOCKET (socket) needs Node's runtime: this one calls ${url} over the network`,
      )
    }
    const request = input.request && {
      ...input.request,
      ...(input.request.headers && { headers: forwarded(input.request.headers, settings.forwardHeaders) }),
    }
    const body = JSON.stringify(request ? { ...input, request } : input)
    const timeout = call.timeout ?? settings.timeout
    const timer = AbortSignal.timeout(timeout)
    const signal = call.signal ? AbortSignal.any([timer, call.signal]) : timer
    const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json' }
    if (settings.secret !== undefined) headers.authorization = `Bearer ${settings.secret}`
    const where = overSocket ? `${url} over ${socket}` : url
    const failed = (what: string, cause?: unknown) =>
      new Error(
        timer.aborted
          ? `the render endpoint did not answer within ${timeout} ms (${where})`
          : `the render endpoint ${what} (${where})`,
        ...(cause === undefined ? [] : [{ cause }]),
      )
    let response: Response
    try {
      // Over the socket as http: an https URL keeps its host and path
      response = await send(overSocket ? url.replace(/^https:/i, 'http:') : url, {
        method: 'POST',
        headers,
        body,
        signal,
      })
    } catch (error) {
      throw failed(`could not be reached: ${error instanceof Error ? error.message : String(error)}`, error)
    }
    if (response.status !== 200) {
      let reason = ''
      try {
        const answer: unknown = await response.json()
        if (isRecord(answer) && typeof answer.error === 'string') reason = `: ${answer.error}`
      } catch {
        // No reason to give
      }
      throw failed(`answered ${response.status}${reason}`)
    }
    let answer: unknown
    try {
      answer = await response.json()
    } catch (error) {
      throw failed('answered with no JSON', error)
    }
    if (!isResult(answer, input.islands.length)) throw failed('answered with no render result')
    return answer
  }
  return { renderIslands }
}
