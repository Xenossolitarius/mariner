import { type CacheStore, storeProblem, storeTimeoutProblem } from '../render/store'

// Mariner in front of the page (server rendering, experimental): the proxy's options as `createMarinerHandler({ proxy })`
// and `sail serve --proxy` take them, checked, and the headers it speaks with the origin. Imports only the store's
// checks (import-free themselves): the serve handler imports it statically, the proxy itself is a part loaded on first
// use

/**
 * How a page with `ssr` islands goes out: `buffered`, read whole (up to `maxBody`), its islands rendered in one call,
 * then sent; `in-order`, streamed as it comes, each `ssr` island held until its app rendered it (what follows waits),
 * then written in place; `any-order`, streamed as it comes with each `ssr` island a `stream` island showing its
 * fallback, each app's result written before the page's last `</body>` as its render ends
 */
export type ProxyMode = 'buffered' | 'in-order' | 'any-order'

export const PROXY_MODES: readonly ProxyMode[] = ['buffered', 'in-order', 'any-order']

/** Mariner in front of the page (`sail serve --proxy`, server rendering, experimental) */
export type MarinerProxyOptions = {
  /**
   * The site's server (`http://localhost:8000`: an origin, no path): every request outside `/{rootBase}/` goes there,
   * its pages come back with their `ssr` islands rendered. Or `unix:/run/site.sock`: the site's server on a Unix domain
   * socket of this host, spoken to in plain HTTP, each request with the visitor's `Host` (Node's client: not with
   * `fetch`)
   */
  origin: string
  /** The page's mode when the origin's `Mariner-Stream` header names none: `buffered` (default), `in-order`, `any-order` */
  mode?: ProxyMode
  /**
   * The pages' Helm base (`/shop`; `''`: none) when the origin's `Mariner-Base` header gives none: the apps' routes
   * match the page URL's path under it
   */
  base?: string
  /**
   * An island that redirects while it renders (a route guard, a loader's `redirect()`) redirects the visitor: the page
   * is answered `302` with the island's target (default `false`: the page goes out, the island's app navigates once it
   * runs in the browser). Buffered pages only: a streamed page's status is sent before its islands render. The origin's
   * `Mariner-Island-Redirects` header (`1` or `0`) chooses for its page
   */
  islandRedirects?: boolean
  /**
   * A form an app's React Router rendered (`<Form method="post">`), sent before the app ran in the browser or without
   * JavaScript, runs its route's action on the server (default `false`). The form goes to the site as any `POST`; when
   * the site answers it with a `200` HTML page, the page's islands render with the action's data (`useActionData()`),
   * buffered whatever the mode, the action's cookies are set and its `redirect()` is the page's (`303`). Only a form
   * of the page's own site, up to `maxBody`. The origin's `Mariner-Island-Actions: 0` header leaves its page alone: a
   * form of the site's own at the same URL would run the action too
   */
  islandActions?: boolean
  /** How long a page's renders may take, in ms (default: the render endpoint's `timeout`, else 3000) */
  timeout?: number
  /**
   * The largest page a buffered render reads, in bytes (default 4 MiB): a larger one goes out as it came. With
   * `islandActions` the largest form too: a larger one goes to the site alone
   */
  maxBody?: number
  /**
   * How the origin is fetched (default: on Node undici's client, else the global `fetch`): a Workers service binding's,
   * a test's. Not with a `unix:` origin
   */
  fetch?: (request: Request) => Promise<Response>
  /**
   * The cache of whole pages (default on, {@link PROXY_CACHE_SIZE} bytes; `false`: none): a buffered page is kept when
   * the site's answer says a shared cache may keep it (`public` or `s-maxage`, no `private`, `no-store`, `no-cache` or
   * `Set-Cookie`) and every app rendered on it keeps its renders (`ssr: { cache }`), for the shortest of their times;
   * with `store`, in a cache store shared between processes too
   */
  cache?: ProxyCacheOptions
}

/**
 * The proxy's cache of whole pages: `false` none, else its size in bytes (default {@link PROXY_CACHE_SIZE}), and
 * `store`, an unstorage storage shared between processes behind it (`storeTimeout`: how long a read of it may take,
 * default 50 ms)
 */
export type ProxyCacheOptions = false | { maxSize?: number; store?: CacheStore; storeTimeout?: number }

/** The proxy's page cache's size by default, in bytes */
export const PROXY_CACHE_SIZE = 64 * 1024 * 1024

/** The proxy's options, checked: the origin without a trailing slash, the mode, base and body limit settled */
export type ProxySettings = Required<
  Pick<MarinerProxyOptions, 'mode' | 'maxBody' | 'islandRedirects' | 'islandActions'>
> &
  Pick<MarinerProxyOptions, 'base' | 'timeout' | 'fetch'> & {
    /** The site's origin (`http://localhost:8000`), or `unix:{path}` for a site on a socket */
    origin: string
    /** The site's Unix domain socket (a `unix:` origin): each request goes there with the visitor's `Host` */
    socket?: string
    /** The page cache's size in bytes and its store; `false`: none */
    cache: false | { maxSize: number; store?: CacheStore; storeTimeout?: number }
  }

/** Headers that belong to one connection, never forwarded (and those its `Connection` names): the proxy's and the upgrades' */
export const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
] as const

/**
 * Where a handler in front of a site sends what fetch cannot carry: a WebSocket's upgrade (`toNodeUpgrade`, Node's
 * `node:http`). `origin` the site's (`http://localhost:8000`) or `unix:{path}` with `socket`; `forSite(url)` whether a
 * request's absolute URL is the site's (outside `/{rootBase}/`)
 */
export type SiteRoute = { origin: string; socket?: string; forSite: (url: string) => boolean }

/** The handler's `SiteRoute`, when it is in front of a site (`proxy`) */
export const SITE = Symbol.for('mariner.site')

/** The request header the proxy sends the origin: the page is Mariner's to render (`1`) */
export const PROXY_HEADER = 'mariner-proxy'
/** The origin's answer: how this page goes out (`buffered`, `in-order`, `any-order`; `false`, `true` as Laravel's) */
export const STREAM_HEADER = 'mariner-stream'
/** The origin's answer: this page's Helm base */
export const BASE_HEADER = 'mariner-base'
/** The origin's answer: whether an island's redirect is this page's (`1`, `true`; `0`, `false`) */
export const REDIRECTS_HEADER = 'mariner-island-redirects'
/** The origin's answer to a form: whether the apps' actions may take it (`1`, `true`; `0`, `false`) */
export const ACTIONS_HEADER = 'mariner-island-actions'

/** An on/off header's value (`1`, `true`, `0`, `false`), else undefined */
export const switchOf = (value: string | null | undefined) => {
  const given = value?.trim().toLowerCase()
  if (given === '1' || given === 'true') return true
  if (given === '0' || given === 'false') return false
  return undefined
}

/** Whether a `Content-Type` is one a browser sends a form with (`<form method="post">`, its three encodings) */
export const isFormType = (type: string | null | undefined) =>
  /^\s*(application\/x-www-form-urlencoded|multipart\/form-data|text\/plain)\s*(;|$)/i.test(type ?? '')

/** A buffered page's largest size, in bytes */
export const PROXY_MAX_BODY = 4 * 1024 * 1024

/** An origin naming a site on a Unix domain socket: `unix:/run/site.sock` */
export const SOCKET_ORIGIN = 'unix:'

/** The socket's path a `unix:` origin names (trimmed; `''` when it names none), else undefined */
export const socketOfOrigin = (origin: string) =>
  origin.startsWith(SOCKET_ORIGIN) ? origin.slice(SOCKET_ORIGIN.length).trim() : undefined

/** A page base as the render service takes it: `''`, or a path starting with `/` (no query or hash) */
export const isPageBase = (base: string) => base === '' || /^\/[^?#]*$/.test(base)

/** The proxy's options (a string: the origin), checked; a `TypeError` names what is wrong */
export const proxySettings = (proxy: string | MarinerProxyOptions): ProxySettings => {
  const options = typeof proxy === 'string' ? { origin: proxy } : proxy
  const socket = typeof options.origin === 'string' ? socketOfOrigin(options.origin) : undefined
  let origin: string
  if (socket !== undefined) {
    if (!socket) throw new TypeError(`proxy.origin: unix: and the site's socket, such as unix:/run/site.sock`)
    if (options.fetch) {
      throw new TypeError('proxy.fetch: not with a unix: origin (the socket is spoken to with Node’s client)')
    }
    origin = `${SOCKET_ORIGIN}${socket}`
  } else {
    let url: URL
    try {
      url = new URL(options.origin)
    } catch {
      throw new TypeError(`proxy.origin: the site's origin, such as http://localhost:8000, got "${options.origin}"`)
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new TypeError(`proxy.origin: an http or https origin, got "${options.origin}"`)
    }
    if (url.pathname !== '/' || url.search || url.hash) {
      throw new TypeError(`proxy.origin: an origin has no path (each request keeps its own), got "${options.origin}"`)
    }
    origin = url.origin
  }
  const mode = options.mode ?? 'buffered'
  if (!PROXY_MODES.includes(mode)) {
    throw new TypeError(`proxy.mode: buffered, in-order or any-order, got "${String(mode)}"`)
  }
  if (options.base !== undefined && (typeof options.base !== 'string' || !isPageBase(options.base))) {
    throw new TypeError("proxy.base: a path starting with / (no query or hash), or ''")
  }
  for (const name of ['islandRedirects', 'islandActions'] as const) {
    if (options[name] !== undefined && typeof options[name] !== 'boolean') {
      throw new TypeError(`proxy.${name}: a boolean`)
    }
  }
  for (const name of ['timeout', 'maxBody'] as const) {
    const value = options[name]
    if (value !== undefined && !(Number.isFinite(value) && value > 0)) {
      throw new TypeError(`proxy.${name}: a positive number`)
    }
  }
  const cache = options.cache
  if (cache !== undefined && cache !== false) {
    if (typeof cache !== 'object' || cache === null || Array.isArray(cache)) {
      throw new TypeError('proxy.cache: false or { maxSize, store }')
    }
    const other = Object.keys(cache).find((key) => key !== 'maxSize' && key !== 'store' && key !== 'storeTimeout')
    if (other !== undefined) {
      throw new TypeError(`proxy.cache has no option ${other}: false or { maxSize, store, storeTimeout }`)
    }
    const size = cache.maxSize
    if (size !== undefined && !(typeof size === 'number' && Number.isFinite(size) && size >= 1024)) {
      throw new TypeError('proxy.cache.maxSize: a number of bytes from 1024')
    }
    const problem =
      (cache.store !== undefined ? storeProblem(cache.store, 'proxy.cache.store') : undefined) ??
      storeTimeoutProblem(cache.storeTimeout, 'proxy.cache.storeTimeout')
    if (problem) throw new TypeError(problem)
  }
  return {
    origin,
    ...(socket !== undefined && { socket }),
    mode,
    islandRedirects: options.islandRedirects ?? false,
    islandActions: options.islandActions ?? false,
    maxBody: options.maxBody ?? PROXY_MAX_BODY,
    cache:
      cache === false
        ? false
        : {
            maxSize: Math.floor(cache?.maxSize ?? PROXY_CACHE_SIZE),
            ...(cache?.store && { store: cache.store }),
            ...(cache?.storeTimeout !== undefined && { storeTimeout: cache.storeTimeout }),
          },
    ...(options.base !== undefined && { base: options.base }),
    ...(options.timeout !== undefined && { timeout: options.timeout }),
    ...(options.fetch && { fetch: options.fetch }),
  }
}
