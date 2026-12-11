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
import { createMarinerHandler } from './mariner-handler'
import { toNodeListener } from './node-adapter'
import { nodeCargo, nodeFiles, nodeServerModules } from './node-files'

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
  port: number
  hostname: string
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
   * `--render-threads` (`SAIL_RENDER_THREADS`; server rendering, experimental): the render service in this many
   * worker threads in each process (`createMarinerHandler`'s `renderThreads`)
   */
  renderThreads?: number
}

/** How long a graceful stop lets the requests being answered finish, in ms */
export const STOP_DEADLINE = 10_000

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
export const serveHandlerOptions = (options: ServeOptions): MarinerHandlerOptions => ({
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
  ...(options.proxy && { proxy: options.proxy }),
  ...(options.warm && { warm: options.warm }),
  ...(options.renderCache !== undefined && { renderCache: options.renderCache }),
})

/**
 * `sail serve`: the handler of the dist dir behind a node:http server, listening at once (`/ready` says `warming` until
 * the handler warmed), or with `whenWarm` once it warmed (a worker: node:cluster hands connections only to listening
 * workers, so none reaches a cold one)
 */
export const createServeServer = (options: ServeOptions, { whenWarm = false }: { whenWarm?: boolean } = {}) => {
  const bundles = loadAppBundles(options.distDir)
  const handler: MarinerHandler = createMarinerHandler(serveHandlerOptions(options))
  const server = http.createServer(toNodeListener(handler))
  server.once('close', () => handler.close())
  if (whenWarm) void handler.warmed.then(() => server.listen(options.port, options.hostname))
  else server.listen(options.port, options.hostname)
  return { server, bundles, handler }
}

/**
 * A graceful stop: `/ready` answers 503 `stopping` at once, the server accepts no more connections, closes its idle
 * ones as they become idle (a keep-alive connection after its response) and every connection past `deadline` ms.
 * Resolves once the server closed
 */
export const stopServer = (server: http.Server, handler: MarinerHandler, deadline = STOP_DEADLINE) =>
  new Promise<void>((resolve) => {
    handler.stopping()
    if (!server.listening) {
      resolve()
      return
    }
    const sweep = setInterval(() => server.closeIdleConnections(), 50)
    const force = setTimeout(() => server.closeAllConnections(), deadline)
    server.close(() => {
      clearInterval(sweep)
      clearTimeout(force)
      resolve()
    })
    server.closeIdleConnections()
  })
