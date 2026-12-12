import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import type { AppManifest } from '../build/manifest'
import { builtCargoIn } from '../utils/built-cargo'
import type { MarinerHandler, MarinerHandlerOptions, MarinerRenderOptions, WarmLevel } from './handler'
import type { MarinerProxyOptions } from '../proxy/options'
import type { RenderCacheOptions } from '../render/cache'
import type { CacheStore } from '../render/store'
import type { OpenedStore } from './cache-store'
import { createMarinerHandler } from './mariner-handler'
import { toNodeListener } from './node-adapter'
import { type NodeUpgrade, toNodeUpgrade } from './node-upgrade'
import { nodeCargo, nodeFiles, nodeServerModules } from './node-files'
import { listenOnSocket, type ServeSocket } from './socket'

export { MIME_TYPES } from '../utils/mime'
export { CACHE_IMMUTABLE, CACHE_REVALIDATE, VARY_RELEASE } from './handler'

// `sail serve`: the fetch handler (handler.ts) over node:http (node-adapter.ts)

export type AppBundle = {
  name: string
  cargoPath: string | null
  manifest: AppManifest | null
}

export type ServeOptions = {
  distDir: string
  rootBase: string
  /** The TCP port (with `hostname`); none: the socket alone (`--socket` without `--port`) */
  port?: number
  hostname: string
  /**
   * `--socket <path>` (`SAIL_SOCKET`): the same server on a Unix domain socket too, for callers on this host (a backend
   * in the same VM or pod), made with `mode` (`--socket-mode`, default 660). The caller claims the path first
   * (`socket.ts` `claimSocket`); Node removes the file when the server closes
   */
  socket?: ServeSocket
  /**
   * `--preview`: the preview pages at `/{rootBase}/_preview/…`, against the build (off by default: a
   * production server answers only the build's files and cargo)
   */
  preview?: boolean
  /** The preview pages' host template; default `mariner.host.html` in the working directory */
  previewTemplate?: string
  /**
   * Overrides (`--overrides`; off by default): the `Mariner-Release` header, the `mariner_release` cookie, the
   * override endpoint (`/{rootBase}/_mariner/override`) and, without `overrideSecret`, the releases the import
   * map carries for `?mariner=`. Off, nothing a request says picks a release; a canary still applies
   */
  overrides?: boolean
  /**
   * With overrides on: take only override values signed with this secret (`SAIL_OVERRIDE_SECRET`; `sail releases
   * sign` mints them), in the header, the cookie and the endpoint. The import map then carries no releases:
   * `?mariner=` runs in the browser, where nothing can check a signature
   */
  overrideSecret?: string
  /** How long what it read of the releases (live ones, canaries) is used before it reads them again, in ms. Default 1000 */
  releaseTtl?: number
  /** `--release-index`: `/{rootBase}/_mariner/releases` tells `sail check --against <url>` every version (off by default) */
  releaseIndex?: boolean
  /**
   * `--render` (server rendering, experimental; off by default): the render service's endpoint, `POST
   * /{rootBase}/_mariner/render`, with `--render-origin`, `--render-timeout` and `SAIL_RENDER_SECRET`
   */
  render?: MarinerRenderOptions
  /**
   * `--proxy <origin>` (server rendering, experimental; off by default): Mariner in front of the site, with
   * `--proxy-mode`, `--proxy-base` and `--render-timeout`
   */
  proxy?: MarinerProxyOptions
  /**
   * `--warm` (`SAIL_WARM`): what the server imports before `/{rootBase}/_mariner/ready` says ready: `modules` (default:
   * every live and canary release's cargo and server modules), `render` (then each `ssr` app rendered once), `none`
   */
  warm?: WarmLevel
  /**
   * `--render-cache` (`SAIL_RENDER_CACHE`; server rendering, experimental): the render service's cache of islands'
   * renders, for the apps whose release keeps them (`ssr: { cache }`), in each process: `false` none, else its size
   */
  renderCache?: RenderCacheOptions
  /**
   * `--cache-store <spec>` (`SAIL_CACHE_STORE`; server rendering, experimental): a cache store shared between processes
   * behind each process's render cache and the proxy's page cache (`redis://…`, `fs:<dir>`: `cache-store.ts`), which
   * each process makes from the spec (`openCacheStore`) and gives `createServeServer` (render threads: the spec, each
   * thread its own)
   */
  cacheStore?: string
  /**
   * `--render-threads` (`SAIL_RENDER_THREADS`; server rendering, experimental): the render service in this many
   * worker threads in each process (`createMarinerHandler`'s `renderThreads`)
   */
  renderThreads?: number
}

/** How long a graceful stop lets the requests being answered finish, in ms */
export const STOP_DEADLINE = 10_000

/** Each server's WebSocket upgrades (`--proxy`): a stop ends their tunnels */
const upgrades = new WeakMap<http.Server, NodeUpgrade>()

/** The apps of a dist dir (its dirs with a `navigator.js`): what `sail serve` says it serves when it starts */
export const loadAppBundles = (distDir: string): AppBundle[] => {
  const entries = fs.readdirSync(distDir, { withFileTypes: true })
  const bundles: AppBundle[] = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const navigatorPath = path.join(distDir, entry.name, `${FILES.navigator}.js`)
    if (!fs.existsSync(navigatorPath)) continue

    bundles.push({
      name: entry.name,
      cargoPath: builtCargoIn(path.join(distDir, entry.name)),
      manifest: readJsonSync<AppManifest>(path.join(distDir, entry.name, FILES.manifest)),
    })
  }

  return bundles
}

/**
 * The handler's options for `sail serve`'s: each flag under the same name (`--preview` with its template), and
 * the dir the CLI joined (`{dist}/{rootBase}`) as the files
 */
export const serveHandlerOptions = (options: ServeOptions, store?: CacheStore): MarinerHandlerOptions => ({
  // Render threads read the dir from disk themselves: the handler's `dist` (the dir above the root base's)
  ...(options.renderThreads === undefined
    ? {
        files: nodeFiles(options.distDir),
        cargo: nodeCargo(options.distDir),
        serverModules: nodeServerModules(options.distDir),
      }
    : {
        dist: path.resolve(options.distDir, ...options.rootBase.split('/').flatMap((part) => (part ? ['..'] : []))),
        renderThreads: options.renderThreads,
      }),
  rootBase: options.rootBase,
  overrides: options.overrides === true,
  ...(options.overrideSecret && { overrideSecret: options.overrideSecret }),
  ...(options.releaseTtl !== undefined && { releaseTtl: options.releaseTtl }),
  ...(options.releaseIndex && { releaseIndex: true }),
  ...(options.preview && { preview: { ...(options.previewTemplate && { template: options.previewTemplate }) } }),
  ...(options.render && { render: options.render }),
  // The store behind the proxy's page cache too (none with that cache off)
  ...(options.proxy && {
    proxy:
      store && options.proxy.cache !== false
        ? { ...options.proxy, cache: { ...options.proxy.cache, store } }
        : options.proxy,
  }),
  ...(options.warm && { warm: options.warm }),
  ...(options.renderCache !== undefined && { renderCache: options.renderCache }),
  // The store behind the render cache (none with the cache off); render threads get its spec: each makes its own
  ...(store &&
    options.renderCache !== false && {
      renderCache: {
        ...options.renderCache,
        store: options.renderThreads !== undefined && options.cacheStore !== undefined ? options.cacheStore : store,
      },
    }),
})

/**
 * `sail serve`: the handler of the dist dir behind a node:http server per listener (the TCP port, the Unix socket, or
 * both: one handler), listening at once (`/ready` says `warming` until the handler warmed), or with `whenWarm` once it
 * warmed (a worker: node:cluster hands connections only to listening workers, so none reaches a cold one). `server` is
 * the first of `servers` (the port's when there is one); the handler closes once every server closed, and `store` (the
 * cache store the caller made from `cacheStore`, the server's from then on) with it
 */
export const createServeServer = (
  options: ServeOptions,
  { whenWarm = false, store }: { whenWarm?: boolean; store?: OpenedStore } = {},
) => {
  if (options.port === undefined && !options.socket) throw new TypeError('[mariner] serve: a port, a socket, or both')
  const bundles = loadAppBundles(options.distDir)
  const handler: MarinerHandler = createMarinerHandler(serveHandlerOptions(options, store))
  const listener = toNodeListener(handler)
  // In front of a site: its WebSockets go there (Node answers any other upgrade as the plain request it also is)
  const upgrade = options.proxy ? toNodeUpgrade(handler) : undefined
  const createServer = () => {
    if (!upgrade) return http.createServer(listener)
    const server = http.createServer({ shouldUpgradeCallback: upgrade.wants }, listener)
    server.on('upgrade', upgrade)
    upgrades.set(server, upgrade)
    return server
  }
  const listens: (() => void)[] = []
  const servers: http.Server[] = []
  if (options.port !== undefined) {
    const server = createServer()
    const port = options.port
    servers.push(server)
    listens.push(() => server.listen(port, options.hostname))
  }
  if (options.socket) {
    const server = createServer()
    const socket = options.socket
    servers.push(server)
    listens.push(() => listenOnSocket(server, socket))
  }
  let open = servers.length
  for (const server of servers) {
    server.once('close', () => {
      if (--open > 0) return
      upgrade?.close()
      handler.close()
      void store?.dispose().catch(() => {})
    })
  }
  const listen = () => {
    for (const start of listens) start()
  }
  if (whenWarm) void handler.warmed.then(listen)
  else listen()
  return { server: servers[0]!, servers, bundles, handler }
}

/** Resolves once every server listens; rejects with the first one's listen error (a port in use) */
export const listening = (servers: readonly http.Server[]) =>
  Promise.all(
    servers.map(
      (server) =>
        new Promise<void>((resolve, reject) => {
          if (server.listening) return resolve()
          server.once('listening', resolve)
          server.once('error', reject)
        }),
    ),
  )

/**
 * A graceful stop: `/ready` answers 503 `stopping` at once, the servers accept no more connections, close their idle
 * ones as they become idle (a keep-alive connection after its response) and every connection past `deadline` ms. A
 * WebSocket's tunnel (`--proxy`) ends at once: it has no response to finish, and its client reconnects to a server
 * that stays. Resolves once every server closed (a socket's file removed by Node as its server closes)
 */
export const stopServer = (
  server: http.Server | readonly http.Server[],
  handler: MarinerHandler,
  deadline = STOP_DEADLINE,
) => {
  handler.stopping()
  const servers = Array.isArray(server) ? (server as readonly http.Server[]) : [server as http.Server]
  return Promise.all(
    servers.map(
      (one) =>
        new Promise<void>((resolve) => {
          if (!one.listening) {
            resolve()
            return
          }
          upgrades.get(one)?.close()
          const sweep = setInterval(() => one.closeIdleConnections(), 50)
          const force = setTimeout(() => one.closeAllConnections(), deadline)
          one.close(() => {
            clearInterval(sweep)
            clearTimeout(force)
            resolve()
          })
          one.closeIdleConnections()
        }),
    ),
  ).then(() => undefined)
}
