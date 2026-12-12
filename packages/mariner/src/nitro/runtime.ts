import { MARINER_DIR } from '../constants'
import { type MarinerProxyOptions, SITE } from '../server/proxy/options'
import type { ServiceCacheOptions } from '../server/render/cache'
import type { CacheStore } from '../server/render/store'
import type { ServerModule, ServerModuleLoader } from '../server/render/service'
import type { CargoLoader, CargoModule } from '../server/serve/cargo-cache'
import { bundledFiles, type BundledFile } from '../server/serve/files'
import {
  createHandler,
  type HandlerParts,
  type MarinerCacheKey,
  type MarinerHandler,
  type MarinerHandlerOptions,
  type MarinerPreviewOptions,
  type MarinerRenderOptions,
  type WarmLevel,
} from '../server/serve/handler'
import type { CanaryConfig } from '../server/releases/types'
import { urlBase } from '../server/utils/url'
import { type CreateWebSocketProxy, handshakeAnswer, isHandshake, type LoadUpgrade, siteWebSockets } from './websockets'

// What the Nitro module mounts, at run time: the route handler and the middleware in front of it. The module
// (index.ts) writes virtual modules that import these with the dist dir's files, cargo and server modules bundled in.
// Imports nothing of Nitro, h3 or Node, not even lazily: it runs on every preset, Workers included. What only some
// servers need comes in through the lazy imports the virtual module gives: the preview pages (`loadPreview`, Node
// presets only), the render service and the proxy (`loadRender`, `loadProxy`, with `render` or `proxy`)

/** What Mariner reads of an h3 event (Nitro's) */
export type NitroEventLike = {
  req: Request
  context: { routeRules?: { cache?: unknown }; marinerRequest?: Request; [key: string]: unknown }
  res: { headers: Headers; errHeaders: Headers }
}

/** The options of a cache route rule Mariner reads: what it keys a response by */
export type CacheRuleLike = {
  varies?: string[]
  allowCookies?: string[]
  allowQuery?: boolean | string[]
  allowAuthorization?: boolean
}

/**
 * What a cache rule keys a response by, as ocache (Nitro's `cache` rule) keys it: the headers in `varies`
 * (and the credential headers with `allowAuthorization`), the cookies in `allowCookies` (none named: the whole
 * `Cookie` header when `varies` has it), and the query parameters in `allowQuery` (`true`: the whole query;
 * by default none)
 */
export const cacheKeyOf = (rule: CacheRuleLike): MarinerCacheKey => {
  const headers = [
    ...new Set([
      ...(rule.varies ?? []).filter(Boolean).map((name) => name.toLowerCase()),
      ...(rule.allowAuthorization ? ['authorization', 'proxy-authorization'] : []),
    ]),
  ]
  const cookies = (rule.allowCookies ?? []).map((name) => name?.trim()).filter(Boolean)
  return {
    cookies: cookies.length > 0 ? cookies : headers.includes('cookie') ? true : [],
    headers: headers.filter((name) => name !== 'cookie'),
    query: rule.allowQuery === true ? true : (rule.allowQuery || []).filter(Boolean),
  }
}

export type MarinerRouteOptions = {
  rootBase?: string
  /** The dist dir's URL, read over fetch (the files are not bundled, only the cargo) */
  origin?: string
  /** Headers for the origin (with `Authorization` from the environment, `SAIL_ORIGIN_AUTHORIZATION`) */
  originHeaders?: Record<string, string>
  /** The environment variable the origin's `Authorization` is read from at run time */
  originAuthorizationEnv?: string
  /** With an origin: how long what was read of it is used, in ms (default 1000) */
  releaseTtl?: number
  overrides?: boolean
  /** The secret (baked in at build time); without one, `SAIL_OVERRIDE_SECRET` from the environment, read at run time */
  overrideSecret?: string
  /** The environment variable the secret is read from at run time */
  overrideSecretEnv?: string
  canary?: Record<string, CanaryConfig | null>
  /** `/{rootBase}/_mariner/releases` (`sail serve --release-index`) */
  releaseIndex?: boolean
  preview?: MarinerPreviewOptions | false
  /** The dist dir's files, bundled (path → size, tag, lazy import) */
  files: Record<string, BundledFile>
  /** Every built cargo of the dir (`cargo.mjs`, or `cargo.js` of an earlier build), bundled (path → its module) */
  cargo: Record<string, CargoModule>
  /** `cache.defaults` of the Nitro config: merged into every cache rule, as Nitro merges them */
  cacheDefaults?: CacheRuleLike
  /** The preview pages' module (`dist/nitro/preview.mjs`): Node presets with `preview` only */
  loadPreview?: HandlerParts['preview']
  /**
   * The `ssr` apps' server modules (`{app}/server-[hash].mjs` → a lazy import of it, bundled), with `render` or
   * `proxy`: what the render service imports. `scope`: which releases' the module bundled (said when one is missing)
   */
  serverModules?: Record<string, () => Promise<unknown>>
  serverModulesScope?: 'all' | 'live'
  /** The render endpoint (`sail serve --render`); its secret, when not here, from `renderSecretEnv` at run time */
  render?: boolean | MarinerRenderOptions
  /** The environment variable the render secret is read from at run time (default `SAIL_RENDER_SECRET`) */
  renderSecretEnv?: string
  /**
   * Mariner in front of the page (`sail serve --proxy`): the site's origin, or the options (no `fetch`; the page
   * cache's `store` the name of a Nitro storage mount)
   */
  proxy?:
    | string
    | (Omit<MarinerProxyOptions, 'fetch' | 'cache'> & {
        cache?: false | { maxSize?: number; store?: string; storeTimeout?: number }
      })
  /**
   * With `proxy`: the server hands the app each WebSocket's handshake (Nitro's `features.websocket`), and those to the
   * site's paths are passed on to it: on Node's own server over the raw connection (`loadUpgrade`,
   * `dist/nitro/upgrade.mjs`), on Workers by the platform, elsewhere by crossws's proxy
   */
  webSockets?: boolean
  loadUpgrade?: LoadUpgrade
  createWebSocketProxy?: CreateWebSocketProxy
  /** The render service's module (`dist/nitro/render.mjs`), with `render` or `proxy` */
  loadRender?: HandlerParts['render']
  /** The proxy's module (`dist/nitro/proxy.mjs`), with `proxy` */
  loadProxy?: HandlerParts['proxy']
  /**
   * The render service's cache of islands' renders (`false`: none; default the handler's, 64 MiB); its `store` the name
   * of a Nitro storage mount, given by `storage`
   */
  renderCache?: false | { maxSize?: number; store?: string; storeTimeout?: number }
  /** Nitro's storage (`useKV` from `nitro/kv`): the mounts the caches' `store` names (the generated code gives it) */
  storage?: (name: string) => CacheStore
  /**
   * Warming (`/{rootBase}/_mariner/ready`): the handler's `warm`. The module gives a Node preset's `modules` (or the
   * option's) and starts the handler when the server starts (`createMarinerPlugin`); `none` elsewhere, where the
   * platform owns readiness (`/ready` is `/health` there)
   */
  warm?: WarmLevel
}

/** The environment of the process (Node, Bun, Deno's compat, Workers with `nodejs_compat`); empty where there is none */
const environment = () => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {}

/** A cache's options as the module writes them: its `store` a Nitro storage mount's name */
type NamedCache = false | { maxSize?: number; store?: string; storeTimeout?: number }

/** A cache's options with the storage mount its `store` names made a store (Nitro's `useKV(name)`) */
const cacheWithStore = (
  cache: NamedCache,
  storage: ((name: string) => CacheStore) | undefined,
): ServiceCacheOptions => {
  if (!cache || cache.store === undefined) return cache as ServiceCacheOptions
  if (!storage)
    throw new Error(`[mariner] the cache store "${cache.store}" needs Nitro's storage (build the server again)`)
  return { ...cache, store: storage(cache.store) }
}

/** The proxy's options with its page cache's store made (`cacheWithStore`) */
const proxyWithStore = (
  proxy: NonNullable<MarinerRouteOptions['proxy']>,
  storage: ((name: string) => CacheStore) | undefined,
): string | Omit<MarinerProxyOptions, 'fetch'> =>
  typeof proxy === 'string' || proxy.cache === undefined
    ? (proxy as string | Omit<MarinerProxyOptions, 'fetch'>)
    : { ...proxy, cache: cacheWithStore(proxy.cache, storage) }

/** A cargo loader over the bundled cargo modules */
const bundledCargo =
  (table: Record<string, CargoModule>): CargoLoader =>
  async (file) => {
    if (!Object.hasOwn(table, file)) throw new Error(`${file} is not in the server build (build the server again)`)
    return table[file]
  }

/**
 * A server module loader over the bundled ones: each imported once (the module system keeps it), one the build left
 * out an error the render service reports (the islands fall back to the browser)
 */
export const bundledServerModules =
  (table: Record<string, () => Promise<unknown>>, scope: 'all' | 'live' = 'all'): ServerModuleLoader =>
  async (file) => {
    if (!Object.hasOwn(table, file)) {
      throw new Error(
        scope === 'live'
          ? `${file} is not in the server build: serverModules: 'live' bundles the live and canary releases' only (build the server again, or bundle them all)`
          : `${file} is not in the server build (build the server again)`,
      )
    }
    return (await table[file]()) as ServerModule
  }

/** Whether a request is for Mariner's own URLs (`/{rootBase}/…`): any other path is the site's, with `proxy` */
const underRoot = (root: string, request: Request) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url).pathname)
    return pathname === root || pathname.startsWith(`${root}/`)
  } catch {
    return false
  }
}

/** Said once per process */
let warnedSecret = false

/**
 * The route handler: Mariner's handler over the bundled dist dir, given the request as it came in (the
 * middleware kept it: a cache rule hands the handler a request narrowed to what it keys) and what the
 * matched cache rule keys. CORS is the middleware's. With `proxy` it answers every path: a site's path gets the
 * request as h3 gives the handler (under a cache rule, narrowed to what the rule keys: the site and the render see
 * only that, so what the cache stores depends on nothing else)
 */
export const createMarinerRoute = (options: MarinerRouteOptions) => {
  let handler: MarinerHandler | undefined
  const root = urlBase(options.rootBase)
  const handlerOptions = (): MarinerHandlerOptions => {
    const env = environment()
    const secret = options.overrideSecret ?? env[options.overrideSecretEnv ?? 'SAIL_OVERRIDE_SECRET']
    const authorization = env[options.originAuthorizationEnv ?? 'SAIL_ORIGIN_AUTHORIZATION']
    const ttl = options.releaseTtl ?? 1000
    const render = options.render ? (options.render === true ? {} : options.render) : null
    const renderSecret = render ? (render.secret ?? env[options.renderSecretEnv ?? 'SAIL_RENDER_SECRET']) : undefined
    if (render && !renderSecret && !warnedSecret) {
      warnedSecret = true
      console.warn(
        `[mariner] SAIL_RENDER_SECRET is not set: anyone who reaches this server can call its render endpoint (${root}/${MARINER_DIR}/render). Set it in the server's environment and send Authorization: Bearer <secret> from the backend`,
      )
    }
    return {
      ...(options.origin
        ? {
            origin: {
              url: options.origin,
              headers: { ...options.originHeaders, ...(authorization && { Authorization: authorization }) },
              ttl,
            },
            releaseTtl: ttl,
          }
        : // The files are the build's: they never change while it runs
          { files: bundledFiles(options.files), releaseTtl: Number.POSITIVE_INFINITY }),
      cargo: bundledCargo(options.cargo),
      rootBase: options.rootBase,
      overrides: options.overrides === true,
      ...(secret && { overrideSecret: secret }),
      ...(options.canary && { canary: options.canary }),
      ...(options.releaseIndex && { releaseIndex: true }),
      ...(options.preview && { preview: options.preview }),
      ...(options.serverModules && {
        serverModules: bundledServerModules(options.serverModules, options.serverModulesScope),
      }),
      ...(render && { render: { ...render, ...(renderSecret && { secret: renderSecret }) } }),
      ...(options.proxy !== undefined && { proxy: proxyWithStore(options.proxy, options.storage) }),
      ...(options.renderCache !== undefined && { renderCache: cacheWithStore(options.renderCache, options.storage) }),
      warm: options.warm ?? 'none',
      cors: false,
    }
  }
  const parts: HandlerParts = {
    ...(options.loadPreview && { preview: options.loadPreview }),
    ...(options.loadRender && { render: options.loadRender }),
    ...(options.loadProxy && { proxy: options.loadProxy }),
  }
  /** The handler, made on the first request, or when the server starts (`createMarinerPlugin`: it warms then) */
  const start = () => (handler ??= createHandler(handlerOptions(), parts))
  let sockets: ReturnType<typeof siteWebSockets> | undefined
  const route = (event: NitroEventLike) => {
    handler = start()
    const ours = options.proxy === undefined || underRoot(root, event.req)
    const site = ours || !options.webSockets || !isHandshake(event.req) ? undefined : handler[SITE]
    if (site) {
      sockets ??= siteWebSockets({
        site,
        ...(options.loadUpgrade && { loadUpgrade: options.loadUpgrade }),
        ...(options.createWebSocketProxy && { createWebSocketProxy: options.createWebSocketProxy }),
      })
      return handshakeAnswer(event.req, sockets.hooks)
    }
    const request = ours ? (event.context.marinerRequest ?? event.req) : event.req
    const rule = event.context.routeRules?.cache
    const cached =
      rule && typeof rule === 'object'
        ? cacheKeyOf({ ...options.cacheDefaults, ...(rule as CacheRuleLike) })
        : undefined
    // The client's address (srvx's `ip`, Node presets), the proxy's `X-Forwarded-For`
    const address = ours ? undefined : (event.req as Request & { ip?: string }).ip
    return handler(request, cached || address ? { ...(cached && { cached }), ...(address && { address }) } : undefined)
  }
  return Object.assign(route, {
    start,
    /** The server is stopping: `/ready` says so, and the site's WebSockets joined here end (a close would wait for them) */
    stopping: () => {
      handler?.stopping()
      sockets?.close()
    },
  })
}

/** The signals a Node server stops on (srvx's graceful shutdown, Nitro's node presets) */
const STOP_SIGNALS = ['SIGTERM', 'SIGINT'] as const

type SignalProcess = {
  on: (signal: string, listener: () => void) => unknown
  removeListener: (signal: string, listener: () => void) => unknown
  listenerCount: (signal: string) => number
  kill: (pid: number, signal: string) => unknown
  pid: number
}

/**
 * The Nitro plugin of a Node preset (`#mariner/plugin`): the handler made when the server starts, so it warms before
 * the first request (requests are not held: `/ready` says `warming` meanwhile), and `/ready` says `stopping` from the
 * stop signal on (srvx's graceful shutdown then closes the server; Nitro's `close` hook comes only once it closed). A
 * signal nothing else answers ends the process as it would have without the plugin
 */
export const createMarinerPlugin =
  (route: { start: () => MarinerHandler; stopping: () => void }) =>
  (nitroApp: { hooks: { hook: (name: 'close', fn: () => void) => unknown } }) => {
    route.start()
    const { stopping } = route
    nitroApp.hooks.hook('close', stopping)
    const processLike = (globalThis as { process?: Partial<SignalProcess> }).process
    if (typeof processLike?.on !== 'function') return
    const signals = processLike as SignalProcess
    for (const signal of STOP_SIGNALS) {
      const listener = () => {
        stopping()
        if (signals.listenerCount(signal) === 1) {
          signals.removeListener(signal, listener)
          signals.kill(signals.pid, signal)
        }
      }
      signals.on(signal, listener)
    }
  }

/** A request's decoded path; null when it cannot be read */
const pathOf = (request: Request) => {
  try {
    return decodeURIComponent(new URL(request.url).pathname)
  } catch {
    return null
  }
}

/** Mariner's CORS headers for a request's origin: it back, with credentials, or `*` */
const corsHeaders = (origin: string | null): [string, string][] =>
  origin
    ? [
        ['Access-Control-Allow-Origin', origin],
        ['Access-Control-Allow-Credentials', 'true'],
      ]
    : [['Access-Control-Allow-Origin', '*']]

/** Adds names to a `Vary` (unless it varies by everything, or by them already) */
const appendVary = (headers: Headers, names: string) => {
  const all = (headers.get('vary') ?? '')
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean)
  const known = new Set(all.map((name) => name.toLowerCase()))
  if (known.has('*')) return
  for (const name of names.split(',').map((one) => one.trim())) {
    if (name && !known.has(name.toLowerCase())) {
      known.add(name.toLowerCase())
      all.push(name)
    }
  }
  if (all.length > 0) headers.set('Vary', all.join(', '))
}

/**
 * What h3 would put over Mariner's own headers: what the rules inside this middleware (a cache rule's
 * `max-age`) or before it (a `cors` rule's `Vary`) left on the event, which h3 sets over the response's.
 * Mariner's `Cache-Control` stays where it set one (`navigator.js` revalidated, hashed files immutable,
 * `no-store`); where it left it to a cache rule, the rule's goes through. A `Vary` is added to Mariner's,
 * never put in its place. (A `headers` rule sets its headers after this, over everything: the module warns)
 */
const keepOwnHeaders = (event: NitroEventLike, headers: Headers) => {
  const prepared = event.res.headers
  if (headers.has('cache-control')) prepared.delete('cache-control')
  const vary = prepared.get('vary')
  if (vary !== null) {
    appendVary(headers, vary)
    prepared.delete('vary')
  }
}

/**
 * The middleware in front of Mariner's routes, before any cache rule: it keeps the request as it came in
 * (for the handler), keeps Mariner's `Cache-Control` and `Vary` over what route rules would put in their
 * place, and answers CORS as `sail serve` does, on every response, cached or not (a cache rule stores no CORS
 * headers): preflights, the origin back with credentials, `Vary: Origin`. Not Mariner's server-to-server paths
 * (`plainPaths`: the render endpoint, a backend's call, and the health and readiness probes: no CORS, their answers
 * their own)
 */
export const createMarinerMiddleware =
  ({ cors = true, plainPaths = [] }: { cors?: boolean; plainPaths?: string[] } = {}) =>
  async (event: NitroEventLike, next: () => unknown) => {
    const request = event.req
    if (plainPaths.length > 0 && plainPaths.includes(pathOf(request) ?? '')) return next()
    event.context.marinerRequest = request
    const origin = request.headers.get('origin')
    if (cors && request.method === 'OPTIONS') {
      const headers = new Headers(corsHeaders(origin))
      headers.set('Vary', 'Origin')
      headers.set('Access-Control-Allow-Methods', 'GET, HEAD')
      headers.set('Access-Control-Allow-Headers', request.headers.get('access-control-request-headers') ?? '*')
      if (request.headers.get('access-control-request-private-network') === 'true') {
        headers.set('Access-Control-Allow-Private-Network', 'true')
      }
      headers.set('Access-Control-Max-Age', '600')
      return new Response(null, { status: 204, headers })
    }
    // An error h3 answers (a 404 of no route, a 500) gets them too
    if (cors) {
      for (const [name, value] of corsHeaders(origin)) event.res.errHeaders.set(name, value)
      event.res.errHeaders.set('Vary', 'Origin')
    }
    const result = await next()
    if (result instanceof Response) {
      const headers = new Headers(result.headers)
      if (cors) {
        for (const [name, value] of corsHeaders(origin)) headers.set(name, value)
        appendVary(headers, 'Origin')
      }
      keepOwnHeaders(event, headers)
      return new Response(result.body, { status: result.status, statusText: result.statusText, headers })
    }
    if (!cors) return result
    // A 304 a cache rule answers (h3's HTTPResponse), or anything else: through its headers, or h3's
    const headers = (result as { headers?: unknown } | null)?.headers
    if (headers instanceof Headers) {
      for (const [name, value] of corsHeaders(origin)) headers.set(name, value)
      appendVary(headers, 'Origin')
    } else for (const [name, value] of corsHeaders(origin)) event.res.headers.set(name, value)
    return result
  }
