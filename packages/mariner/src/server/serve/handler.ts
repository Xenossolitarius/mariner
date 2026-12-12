import { FILES, MARINER_DIR, PREVIEW_DIR } from '../../constants'
import { CARGO_PAGE_PARAMETER } from '../../constants/render'
import { BUILT_CARGO_PATTERN } from '../../constants/built-cargo'
import type { PanelCargo, PanelCargoRun } from '../../preview/shared'
import { type AppManifest, codeAtNavigator, createPointerSource, SERVER_MODULE_FILE } from '../build/manifest'
import { type MarinerProxyOptions, proxySettings, SITE, type SiteRoute } from '../proxy/options'
import type { PageCacheStats } from '../proxy/page-cache'
import { createRenderEndpoint } from '../render/endpoint'
import { renderOrigin } from '../render/page'
import {
  type RenderCacheOptions,
  type RenderCacheStats,
  renderCacheProblem,
  type ServiceCacheOptions,
} from '../render/cache'
import type { RenderService, ServerModuleLoader } from '../render/service'
import { pageRoutesOf } from '../helm/tables'
import { pageBeaconsOf } from '../lighthouse/page-beacons'
import {
  cargoModes,
  createFullImportMapScript,
  createNamesOnlyImportMapScript,
  mapRoot,
  OVERRIDE_PARAMETER,
  withChosenReleases,
} from '../import-map/scripts'
import {
  parseReleaseList,
  RELEASE_COOKIE,
  RELEASE_HEADER,
  type ReleaseChoice,
  SEED_COOKIE,
  SEED_MAX_AGE,
} from '../releases/choice'
import { requestChoice } from '../releases/request-choice'
import { plainRelease, signedRelease } from '../releases/signing'
import type { CanaryConfig, ReleaseRecord } from '../releases/types'
import { JS, MIME_TYPES } from '../utils/mime'
import { bytesOf, contentTag } from '../utils/sha256'
import { escapeRegExp, urlBase } from '../utils/url'
import { bytesResponse, fetchResponse, writesHeld } from './bytes-response'
import { callCargo, type CargoLoader, createCargoCache } from './cargo-cache'
import { releaseIndexOf } from './release-index'
import { insideDist, type MarinerFiles } from './files'
import { cargoLiteral, injectInlineCargo } from './inline-cargo'
import { answerOverride } from './override'
import type { PreviewFetch, PreviewFetchOptions } from './preview-fetch'
import { type MarinerOrigin, originFiles } from './remote-files'
import type { SpecStore } from './spec-store'
import {
  createStateCache,
  liveCargoFile,
  loadServeState,
  releaseCargoFile,
  servedCargoFiles,
  type ServeState,
  unchangingFiles,
} from './state'

// The serve handler: a dist dir answered as `(Request) => Promise<Response>`, on any runtime with fetch's
// Request and Response (Node, Deno, Bun, Workers). `sail serve` is it behind a node:http adapter
// (node-adapter.ts); the Nitro module mounts it. Nothing here imports Node, not even lazily: what a dist dir
// on disk and the preview pages need comes in `HandlerParts` (mariner-handler.ts gives Node's), so a bundle of
// this module for Workers has no Node-only chunk

/** Content-hashed files never change, so browsers and CDNs may keep them forever */
export const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable'
/** navigator.js (the code, or a pointer), import maps and everything else: always revalidate */
export const CACHE_REVALIDATE = 'no-cache'
/** What a response that depends on the request's release choice varies by (with the CORS origin) */
export const VARY_RELEASE = 'Origin, Cookie, Mariner-Release'

/** The preview pages (`--preview`): Node only, they read the host template from disk */
export type MarinerPreviewOptions = {
  /** The host template; default `mariner.host.html` in the working directory */
  template?: string
  /** @internal The preview panel's module; default mariner-fe's own `dist/preview/index.mjs` */
  panel?: string
}

/**
 * The render service's endpoint (server rendering, experimental): `POST /{rootBase}/_mariner/render`, a backend's
 * call for its page's islands
 */
export type MarinerRenderOptions = {
  /**
   * The origin the browser loads the dir from (`https://cdn.example.com`, no path): the islands' `src`, the head's
   * URLs and the server modules' asset URLs are on it. None: root-relative URLs (this server's origin)
   */
  origin?: string
  /** How long a call may take, in ms (default 3000): past it, the islands not rendered keep their fallbacks */
  timeout?: number
  /**
   * The secret a caller sends as `Authorization: Bearer <secret>` (`SAIL_RENDER_SECRET`), else 401. None: whoever
   * reaches the server may call it
   */
  secret?: string
}

export { PAGE_MAX_BODY, RENDER_MAX_BODY, RENDER_MAX_ISLANDS } from '../render/endpoint'

export type MarinerHandlerOptions = {
  /**
   * Where `sail build` wrote, on disk (`sail serve --dist`; default `dist`): the files are read from
   * `{dist}/{rootBase}` through `node:fs` (Node, Bun, Deno), each cargo imported with `import()`
   */
  dist?: string
  /**
   * Or the files from elsewhere (a bundle, a store): `{dist}/{rootBase}` as `MarinerFiles` (paths relative to
   * it). Give `cargo` with them
   */
  files?: MarinerFiles
  /**
   * Or the dir on another server, read over fetch: a static host, a bucket, a CDN (`{dist}/{rootBase}` as
   * uploaded: `https://static.example.com/cdn/`), with how to read it (`{ url, headers }`: an `Authorization`
   * for a private bucket). The handler in front of it (at the edge) chooses the releases. It never imports
   * code from the origin: runtime and inline cargo run from `cargo` (the cargo modules, bundled with the
   * server), and without it their data is `null`
   */
  origin?: MarinerOrigin
  /**
   * How a built cargo (`cargo.mjs`, or `cargo.js` of a dir an earlier mariner-fe built) is imported, with `files` or
   * `origin` (with `dist`: Node's `import()`, once per version of the file). With `origin`, a cargo is there when
   * this resolves for its path (`cargo.mjs` is asked first)
   */
  cargo?: CargoLoader
  /** The URL path the dir is served under (`sail build --rootBase`): `cdn` for `/cdn/…`; default none */
  rootBase?: string
  /**
   * Overrides (`sail serve --overrides`; off by default): the `Mariner-Release` header, the `mariner_release`
   * cookie, the override endpoint (`/{rootBase}/_mariner/override`) and, without `overrideSecret`, the releases
   * the import map carries for `?mariner=`. Off, nothing a request says picks a release; a canary still applies
   */
  overrides?: boolean
  /**
   * With overrides on: take only override values signed with this secret (`SAIL_OVERRIDE_SECRET`; `sail releases
   * sign` mints them), in the header, the cookie and the endpoint. The import map then carries no releases:
   * `?mariner=` runs in the browser, where nothing can check a signature
   */
  overrideSecret?: string
  /**
   * Canaries, by app, in place of the app's `_releases/{app}/canary.json` (`sail promote --canary` writes it):
   * `{ release, share }` (share in percent), or null for none. An app not named keeps its file's
   */
  canary?: Record<string, CanaryConfig | null>
  /** How long what it read of the dir (manifests, releases, canaries) is used before it reads it again, in ms. Default 1000 */
  releaseTtl?: number
  /** `sail serve --preview`: the preview pages at `/{rootBase}/_preview/…` (Node only; off by default) */
  preview?: boolean | MarinerPreviewOptions
  /**
   * `sail serve --release-index`: `/{rootBase}/_mariner/releases` answers each app's versions (live, canary,
   * every release kept: the names they export and import, their declarations' files; no cargo), so `sail
   * check --against <url>` sees canaries and releases. Off by default (404)
   */
  releaseIndex?: boolean
  /**
   * Mariner's CORS (default on): any origin may load the files, a request with an `Origin` gets it back with
   * credentials allowed, every answer varies by `Origin`, preflights are answered. Off: no CORS headers at all
   * (something in front answers them)
   */
  cors?: boolean
  /**
   * `sail serve --render` (server rendering, experimental; off by default: 404): the render service's endpoint,
   * `POST /{rootBase}/_mariner/render`, for a backend's server (JSON in and out, no CORS). `true`, or its options
   */
  render?: boolean | MarinerRenderOptions
  /**
   * How an `ssr` app's server module (`{app}/server-[hash].mjs`) is imported, with `files` or `origin` (with `dist`:
   * Node's `import()` of the file): the render endpoint and the proxy need it, and the preview pages render with it
   */
  serverModules?: ServerModuleLoader
  /**
   * Mariner in front of the page (`sail serve --proxy`, server rendering, experimental; off by default): every request
   * outside `/{rootBase}/` (a `rootBase` is needed) goes to the site's server, its HTML pages come back with their
   * `ssr` islands rendered by the render service in this process. The site's origin (`http://localhost:8000`), or
   * its options
   */
  proxy?: string | MarinerProxyOptions
  /**
   * Warming (`sail serve --warm`, experimental): what the handler imports as it is created, before
   * `/{rootBase}/_mariner/ready` answers 200. `modules` (default): every live and canary release's `cargo.mjs`
   * (imported, not run) and, when it renders (`render`, `proxy`, `preview`), every live and canary release's server
   * module; `render`: then each `ssr` app rendered once with empty props (its cargo runs once); `none`: ready at once.
   * A failure leaves that app cold (logged, in `warmed`); warming never keeps the handler from answering
   */
  warm?: WarmLevel
  /**
   * The render service's cache of islands' renders (server rendering, experimental), for the apps whose release keeps
   * them (`ssr: { cache }`), used by the render endpoint, the proxy and the preview pages: `false` none, else its size in
   * bytes (`{ maxSize }`, default 64 MiB). Each process fills its own; `store` (an unstorage storage shared between
   * processes, `storeTimeout` per read, default 50 ms) is a second level behind it: with `createMarinerHandler` a spec
   * too (`redis://…`, `fs:<dir>`: made into a store on first use), and with `renderThreads` only a spec (each thread
   * makes its own)
   */
  renderCache?: RenderCacheOptions
  /**
   * Renders in this many worker threads (server rendering, experimental; a dir on disk, `dist`, only): the render
   * endpoint's, the proxy's and the preview pages' renders. A render that never ends is stopped past its timeout (its
   * thread terminated and replaced, its islands without HTML); a call's apps render on several threads at once; each
   * thread has its own server modules and its share of `renderCache`. None: in the handler's own thread
   */
  renderThreads?: number
}

/** How much the handler warms before it says ready (`MarinerHandlerOptions.warm`) */
export type WarmLevel = 'none' | 'modules' | 'render'
export const WARM_LEVELS: readonly WarmLevel[] = ['none', 'modules', 'render']

/** What warming did (`MarinerHandler.warmed`) */
export type WarmReport = {
  level: WarmLevel
  /** How long it took, in ms */
  ms: number
  /** The `cargo.mjs` modules it imported */
  cargo: number
  /** The server modules it imported */
  modules: number
  /** The `ssr` apps it rendered once (`render`) */
  rendered: number
  /** What failed, by app (`state`: the dist dir could not be read; `app` empty) */
  failures: { app: string; what: 'state' | 'cargo' | 'module' | 'render'; error: string }[]
}

/** The health and readiness probes' paths, under `/{rootBase}/_mariner/` */
export const HEALTH_PATH = 'health'
export const READY_PATH = 'ready'

/**
 * What a cache in front keys a response by (Nitro's `cache` route rule: `varies`, `allowCookies`,
 * `allowQuery`). Under one, a response the request's release choice decides (`cargo-data.js`, an inline cargo
 * `navigator.js`) leaves `Cache-Control` and `Vary` to that cache when everything the choice reads is keyed,
 * and is `no-store` when it is not, when it draws a canary seed (it sets the cookie) or when its cargo failed
 */
export type MarinerCacheKey = {
  /** The cookies the cache keys by (true: the whole `Cookie` header) */
  cookies: string[] | true
  /** The request headers it keys by, in lower case */
  headers: string[]
  /** The query parameters it keys by (true: the whole query) */
  query: string[] | true
}

export type MarinerHandlerContext = {
  /** A cache in front keys this response by these (see `MarinerCacheKey`); absent: none */
  cached?: MarinerCacheKey
  /** The client's IP address: the proxy's `X-Forwarded-For` (`toNodeListener` gives the socket's) */
  address?: string
}

export type MarinerHandler = {
  (request: Request, context?: MarinerHandlerContext): Promise<Response>
  /** Stops what the handler watches (the preview's host template) */
  close: () => void
  /** Resolves once warming finished (`warm`; at once with `none`): what it imported and what failed. Never rejects */
  warmed: Promise<WarmReport>
  /**
   * A graceful stop began: `/{rootBase}/_mariner/ready` answers 503 `stopping` from now on, so a load balancer takes
   * the server out while it finishes what it is answering (`/health` still answers 200)
   */
  stopping: () => void
  /**
   * The render cache's counts (server rendering, experimental): renders replayed (`hits`) and made to be kept (`misses`),
   * entries and bytes; undefined until the handler renders, or without a cache
   */
  renderCacheStats: () => RenderCacheStats | undefined
  /**
   * The proxy's page cache's counts (Mariner in front of the page, experimental): pages answered from it (`hits`) and
   * rendered to be kept (`misses`), pages and bytes; undefined until the proxy answered a request, or without a cache
   */
  pageCacheStats: () => PageCacheStats | undefined
  /**
   * In front of a site (`proxy`): where its WebSocket upgrades go, which fetch cannot carry (`toNodeUpgrade` reads it);
   * undefined without a proxy
   */
  readonly [SITE]?: SiteRoute
}

/**
 * An app's cargo for the preview panel: the last run of a cargo the handler runs per request (runtime, inline,
 * or a build's built cargo whose manifest names no mode), the build's (in its code), or none
 */
const previewCargo = (
  manifest: AppManifest | null | undefined,
  cargoFile: boolean,
  run: PanelCargoRun | undefined,
): PanelCargo => {
  const mode = manifest?.cargo
  if (mode === 'runtime' || mode === 'inline') return { cargo: true, mode, run: run ?? null }
  if (mode === 'build') return { cargo: 'build' }
  if (mode === 'page') return { cargo: 'page' }
  return cargoFile ? { cargo: true, run: run ?? null } : { cargo: false }
}

/**
 * The entry an import map names a release by: its hashed entry, with its integrity; an inline cargo release
 * (`inline`: app → its URL in the map, relative to the app's dir): `navigator.js`, without, as the handler
 * answers it per request
 */
const mapEntry = (app: string, record: ReleaseRecord, inline: Record<string, string>) =>
  inline[app] !== undefined
    ? { entry: inline[app] }
    : { entry: record.manifest.entry, integrity: record.manifest.integrity[record.manifest.entry] }

/**
 * A canary seed in a navigator.js URL (`?mariner_seed=`): where an import map names an inline cargo release,
 * as a module script of another origin sends no cookie. It picks nothing a seed cookie could not
 */
const seedInUrl = (url: URL) => {
  const value = url.searchParams.get(SEED_COOKIE)
  return value && /^[\w-]{1,64}$/.test(value) ? value : undefined
}

/** The request names this entity tag in `If-None-Match` (weak or strong, one of a list, or `*`) */
const notModified = (request: Request, etag: string) => {
  const header = request.headers.get('if-none-match')
  if (!header) return false
  // One tag (what a browser sends): no list to split
  if (!header.includes(',')) return namesTag(header, etag)
  return header.split(',').some((tag) => namesTag(tag, etag))
}

const namesTag = (tag: string, etag: string) => {
  const trimmed = tag.trim()
  return trimmed === '*' || (trimmed.startsWith('W/') ? trimmed.slice(2) : trimmed) === etag
}

/** How many import maps the handler keeps per reading of the dir (one per set of releases requests run) */
const MAPS_KEPT = 64

/** A path's extension in lower case, as `path.extname` gives it (`''` for `.hidden` or none) */
const extensionOf = (file: string) => {
  const name = file.slice(file.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/**
 * @internal What the handler takes from its runtime besides fetch: a dist dir on disk (`dist`: Node's files and
 * `import()`), the preview pages (Node only) and the render service. `createMarinerHandler` gives them, loaded when
 * first used
 */
export type HandlerParts = {
  disk?: (
    dist: string,
    rootBase: string,
  ) => { files: MarinerFiles; cargo: CargoLoader; serverModules?: ServerModuleLoader }
  preview?: () => Promise<{ createPreviewFetch: (options: PreviewFetchOptions) => PreviewFetch }>
  /** The render service (the endpoint, the preview pages' server render): its module, loaded when first used */
  render?: () => Promise<RenderPart>
  /** Mariner in front of the page (`proxy`): its module, loaded when first used */
  proxy?: () => Promise<ProxyPart>
  /** The render service in worker threads (`renderThreads`): its module, loaded when first used */
  renderPool?: () => Promise<RenderPoolPart>
  /**
   * How the proxy asks the site when its options name no `fetch`: Node's client (`node-fetch.ts`), loaded when first
   * used; undefined (or none) where the runtime is not Node: the global `fetch`. With `socket` (a `unix:` origin) the
   * client toward that socket, which the proxy needs
   */
  originFetch?: (socket?: string) => Promise<((request: Request) => Promise<Response>) | undefined>
  /** A cache store made from a spec on first use (`renderCache.store` as a string: `spec-store.ts`) */
  specStore?: (spec: string) => SpecStore
}

/** The render service's module, as the handler loads it */
type RenderPart = typeof import('../render/handler-part')
/** The proxy's module, as the handler loads it */
type ProxyPart = typeof import('../proxy/handler-part')
/** The render threads' module, as the handler loads it */
type RenderPoolPart = typeof import('../render/pool-node')

const noCargo: CargoLoader = () => Promise.reject(new Error('the handler was given files without a cargo loader'))

/** What of a request a response made for it reads besides the overrides' header and cookie */
type RequestReads = { query: boolean; seed: boolean }
const CARGO_DATA_READS: RequestReads = { query: false, seed: true }
const INLINE_NAVIGATOR_READS: RequestReads = { query: true, seed: true }
const INLINE_COPY_READS: RequestReads = { query: false, seed: false }
/** No cargo run (HEAD, or a release without one): the data is `null` */
const NO_RUN = { literal: 'null', failed: false }
/** The release records' dir with its slash: a file under it is never served */
const RELEASES_PREFIX = `${FILES.releasesDir}/`
/** An app's entry file name */
const NAVIGATOR_JS = `${FILES.navigator}.js`

/**
 * The handler of a built dist dir, as `sail serve` answers it: the apps' files (content-hashed ones
 * immutable), `navigator.js` and the import maps of the release each request runs (an override, a canary, the
 * live one), runtime cargo (`cargo-data.js`) and inline cargo (in `navigator.js`) run per request, the
 * override endpoint and, with `preview` (and `parts.preview`), the preview pages. `files` (and `cargo`), or
 * `dist` with `parts.disk`
 */
export const createHandler = (options: MarinerHandlerOptions, parts: HandlerParts = {}): MarinerHandler => {
  const sources = [options.dist, options.files, options.origin].filter((source) => source !== undefined)
  if (sources.length > 1) throw new Error('[mariner] Give the handler one of dist, files and origin')
  if (!options.files && !options.origin && !parts.disk) {
    throw new Error('[mariner] A dist dir on disk needs createMarinerHandler (mariner-fe/server): else give files')
  }
  const disk = options.files || options.origin ? null : parts.disk!(options.dist ?? 'dist', options.rootBase ?? '')
  const files = options.origin
    ? originFiles(options.origin, options.cargo, options.serverModules !== undefined)
    : (options.files ?? disk!.files)
  const load = options.cargo ?? disk?.cargo ?? noCargo
  const root = urlBase(options.rootBase)
  // Made once: `answer()` compares every request's path with them
  const rootPrefix = `${root}/`
  const releasesPath = `${root}/${FILES.releasesDir}`
  const releasesPrefix = `${releasesPath}/`
  const overrides = options.overrides === true
  const secret = overrides && options.overrideSecret ? options.overrideSecret : undefined
  const accept = secret ? signedRelease(secret) : plainRelease
  const cors = options.cors !== false
  const overridePath = `${root}/${MARINER_DIR}/override`
  const choicePath = `${root}/${MARINER_DIR}/choice`
  const releaseIndexPath = `${root}/${MARINER_DIR}/releases`
  const renderPath = `${root}/${MARINER_DIR}/render`
  const pagePath = `${root}/${MARINER_DIR}/page`
  const healthPath = `${root}/${MARINER_DIR}/${HEALTH_PATH}`
  const readyPath = `${root}/${MARINER_DIR}/${READY_PATH}`
  const warmLevel = options.warm ?? 'modules'
  if (!WARM_LEVELS.includes(warmLevel)) {
    throw new TypeError(`[mariner] warm is one of ${WARM_LEVELS.join(', ')}, not ${String(warmLevel)}`)
  }
  const threads = options.renderThreads
  // A store's spec: made by Node's parts, or by each render thread
  const cacheProblem = renderCacheProblem(options.renderCache, {
    specs: parts.specStore !== undefined || threads !== undefined,
  })
  if (cacheProblem) throw new TypeError(`[mariner] ${cacheProblem}`)
  if (threads !== undefined && !(Number.isInteger(threads) && threads >= 1)) {
    throw new TypeError(`[mariner] renderThreads: a whole number from 1, got ${String(threads)}`)
  }
  if (threads !== undefined && (!disk || !parts.renderPool)) {
    throw new TypeError(
      '[mariner] renderThreads needs dist and createMarinerHandler: each thread reads the dir from disk',
    )
  }
  if (threads !== undefined && options.renderCache && typeof options.renderCache.store === 'object') {
    throw new TypeError(
      '[mariner] renderThreads takes renderCache.store as a spec (redis://…, fs:<dir>), not a store: a store object cannot reach the threads (each makes its own from the spec)',
    )
  }
  // The render cache as this thread's service takes it: a spec made into a store (closed with the handler)
  const specMade =
    threads === undefined && options.renderCache && typeof options.renderCache.store === 'string'
      ? parts.specStore!(options.renderCache.store)
      : undefined
  const serviceCache: ServiceCacheOptions | undefined =
    threads !== undefined
      ? false
      : specMade && options.renderCache
        ? { ...options.renderCache, store: specMade }
        : (options.renderCache as ServiceCacheOptions | undefined)
  const appFile = new RegExp(`^${escapeRegExp(root)}/([^/]+)/(${FILES.navigator}|${FILES.cargoData})\\.js$`)
  const importMapFile = new RegExp(`^${escapeRegExp(root)}/${FILES.importMap}\\.(js|json)$`)
  const appCargoFile = new RegExp(`^${escapeRegExp(root)}/[^/]+/${BUILT_CARGO_PATTERN}$`)
  /**
   * A file of the dir no browser gets (a path relative to it): the release records, an app's built cargo, an `ssr`
   * app's server module and its map (those a manifest lists, and any `server-*.mjs` of an app dir no manifest lists as
   * a browser's file: one a build left behind)
   */
  const builtCargo = new RegExp(`^[^/]+/${BUILT_CARGO_PATTERN}$`)
  const isServerOnly = (file: string, current: Pick<ServeState, 'serverOnly' | 'immutable'>) =>
    file === FILES.releasesDir ||
    file.startsWith(RELEASES_PREFIX) ||
    builtCargo.test(file) ||
    current.serverOnly.has(file) ||
    (SERVER_MODULE_FILE.test(file) && !current.immutable.has(file))

  // Each cargo module is imported once per version of its file: the live apps' and the releases' apart
  const liveCargo = createCargoCache(load, 256)
  const releaseCargo = createCargoCache(load, 32)
  const state = createStateCache(async () => {
    files.reading?.()
    const read = await loadServeState(files, options.canary)
    files.immutable?.(unchangingFiles(read))
    // Only the cargo files the dir still has stay
    const kept = servedCargoFiles(read)
    liveCargo.keep(kept.live)
    releaseCargo.keep(kept.releases)
    return read
  }, options.releaseTtl)

  // Each app's last cargo run (runtime, inline), for the preview panel
  const lastRuns = new Map<string, PanelCargoRun>()
  // What a cache rule left unkeyed, said once per path
  const warned = new Set<string>()

  /**
   * The import maps made from a reading of the dir: by kind and the releases a request runs (with the inline apps'
   * URLs), their bytes and entity tag, or null for none. Every request running the same releases gets the same map,
   * so it is made and hashed once per reading (a second at most) instead of per request: its SHA-256 in JavaScript
   * was a tenth of a client page view's CPU. Per-visitor maps (an inline canary's seed in a URL) are kept up to
   * `MAPS_KEPT` per reading, then made per request again
   */
  const maps = new WeakMap<ServeState, Map<string, { bytes: Uint8Array; etag: string } | null>>()
  const importMapOf = (
    current: ServeState,
    chosen: Map<string, ReleaseRecord>,
    inline: Record<string, string>,
    kind: 'js' | 'json',
  ) => {
    let made = maps.get(current)
    if (!made) maps.set(current, (made = new Map()))
    let key: string = kind
    for (const [app, record] of chosen)
      key += inline[app] ? `\n${app}@${record.id} ${inline[app]}` : `\n${app}@${record.id}`
    const known = made.get(key)
    if (known !== undefined) return known
    // ?mariner= only with overrides on and no secret: a static script cannot check a signature
    const body = importMapBody(current, chosen, inline, kind, root, overrides && !secret)
    const bytes = body === null ? null : bytesOf(body)
    const map = bytes && { bytes, etag: contentTag(bytes) }
    if (made.size < MAPS_KEPT) made.set(key, map)
    return map
  }
  // With an origin: the apps whose cargo this server does not have, said once each
  const missingCargo = new Set<string>()
  const cargoMissing = (app: string, mode: string, file: string) => {
    if (missingCargo.has(app)) return
    missingCargo.add(app)
    console.warn(
      `[mariner] ${app} has ${mode} cargo, but this server has no ${file}: a handler over an origin never imports code from it, so the data is null. Give the handler the cargo modules (cargo; the Nitro module bundles them), or build ${app} with build cargo`,
    )
  }

  /**
   * Runs a cargo module for a request: its data as a JavaScript literal, `null` when it fails (or its data
   * has no JSON text). The run is kept for the preview panel
   */
  const runRequestCargo = async (app: string, file: string, cache: ReturnType<typeof createCargoCache>) => {
    let data: unknown = null
    let literal = 'null'
    let error: string | undefined
    const started = performance.now()
    try {
      const info = await files.stat(file)
      if (!info) throw new Error(`${file} is not there`)
      data = (await callCargo(await cache.get(file, info))) ?? null
      literal = cargoLiteral(data)
    } catch (failure) {
      // Cargo failed: the navigator receives null
      data = null
      error = failure instanceof Error ? failure.message : String(failure)
    }
    const ms = Math.round(performance.now() - started)
    lastRuns.set(app, { data, ms, at: Date.now(), ...(error !== undefined && { error }) })
    return { literal, failed: error !== undefined }
  }

  /** An inline cargo release's run: its cargo's data, or `null` when there is none (over an origin: said) */
  const inlineRun = async (app: string, file: string, live: boolean) => {
    if (await files.stat(file)) return runRequestCargo(app, file, live ? liveCargo : releaseCargo)
    if (!options.origin) return NO_RUN
    cargoMissing(app, 'inline', file)
    return { literal: 'null', failed: true }
  }

  const loadPreview = parts.preview
  const previewOptions = options.preview && loadPreview ? (options.preview === true ? {} : options.preview) : null

  // The render service (server rendering, experimental): the endpoint's, and the preview pages' server render. It
  // reads the dir through the handler's state and runs each cargo from the handler's caches. Its module is a part,
  // loaded when first used (the Nitro module's handler has none)
  const renderOptions = options.render ? (options.render === true ? {} : options.render) : null
  const serverModules = options.serverModules ?? disk?.serverModules
  const loadRender = parts.render
  if (renderOptions && !loadRender) {
    throw new Error('[mariner] The render endpoint needs createMarinerHandler (mariner-fe/server)')
  }
  if (renderOptions && !serverModules) {
    throw new TypeError(
      '[mariner] The render endpoint needs serverModules with files or origin: how to import a server module',
    )
  }
  // A bad origin fails now, not on the first call
  if (renderOptions) renderOrigin(renderOptions.origin)
  // Mariner in front of the page: the site's server behind every path outside the root, its pages rendered here
  const proxy = options.proxy === undefined ? null : proxySettings(options.proxy)
  if (proxy && !root) {
    throw new TypeError(
      "[mariner] The proxy needs a rootBase: the paths under /{rootBase}/ are Mariner's, all others the site's",
    )
  }
  if (proxy && (!loadRender || !parts.proxy)) {
    throw new Error('[mariner] The proxy needs createMarinerHandler (mariner-fe/server)')
  }
  if (proxy && !serverModules) {
    throw new TypeError('[mariner] The proxy needs serverModules with files or origin: how to import a server module')
  }
  let rendering: Promise<{ service: RenderService; part: RenderPart }> | undefined
  /** The render service once made (its cache's counts) */
  let made: RenderService | undefined
  const renderService =
    serverModules && loadRender && (renderOptions || previewOptions || proxy)
      ? () =>
          (rendering ??= Promise.all([loadRender(), threads === undefined ? undefined : parts.renderPool!()]).then(
            ([part, pool]) => ({
              part,
              service: (made = inThreads(
                pool,
                part.createRenderService({
                  files,
                  state: state.get,
                  cargo: load,
                  cargoCaches: { live: liveCargo, releases: releaseCargo },
                  serverModules,
                  rootBase: options.rootBase,
                  overrides,
                  ...(secret && { overrideSecret: secret }),
                  ...(renderOptions?.origin !== undefined && { origin: renderOptions.origin }),
                  ...(renderOptions?.timeout !== undefined && { timeout: renderOptions.timeout }),
                  ...(serviceCache !== undefined && { cache: serviceCache }),
                  // The preview panel shows each app's last run
                  onCargoRun: (app, run) => lastRuns.set(app, run),
                }),
              )),
            }),
          ))
      : null
  /**
   * With `renderThreads`, the service in worker threads over the dir on disk (each reads it, imports the modules and
   * runs the cargo itself); this thread's keys the proxy's kept pages
   */
  function inThreads(pool: RenderPoolPart | undefined, service: RenderService): RenderService {
    if (!pool || threads === undefined) return service
    return pool.createRenderPool({
      threads,
      main: service,
      state: state.get,
      ...(renderOptions?.timeout !== undefined && { timeout: renderOptions.timeout }),
      ...(options.renderCache !== undefined && { cache: options.renderCache }),
      onCargoRun: (app, run) => lastRuns.set(app, run),
      spawner: async () =>
        pool.nodeSpawner({
          dist: options.dist ?? 'dist',
          rootBase: options.rootBase ?? '',
          ...(renderOptions?.origin !== undefined && { origin: renderOptions.origin }),
          overrides,
          ...(secret && { overrideSecret: secret }),
          ...(options.canary !== undefined && { canary: options.canary }),
          ...(options.releaseTtl !== undefined && { releaseTtl: options.releaseTtl }),
          ...(renderOptions?.timeout !== undefined && { timeout: renderOptions.timeout }),
          cache: pool.threadCache(options.renderCache, threads),
          cargoRuns: true,
        }),
    })
  }
  let preview: Promise<PreviewFetch> | undefined
  const previewHandler = () => {
    preview ??= Promise.all([loadPreview!(), renderService?.()]).then(([{ createPreviewFetch }, rendered]) => {
      const latest = () => state.latest()
      const settings: PreviewFetchOptions = {
        root,
        mode: 'serve',
        apps: () => latest()?.navigators ?? [],
        // The manifest lists the entry's exports (a build without one: try it)
        mounts: (app) => {
          const exports = latest()?.apps.get(app)?.manifest?.exports
          return !exports || exports.includes('navigator')
        },
        // A build with an import map: it goes first, as on a host page
        importMap: () => latest()?.importMapScript ?? false,
        template: previewOptions?.template,
        panel: previewOptions?.panel,
        cargo: (app) =>
          previewCargo(latest()?.apps.get(app)?.manifest, latest()?.cargo.has(app) ?? false, lastRuns.get(app)),
        warn: (message) => console.warn(`[mariner] ${message}`),
        // The islands of `ssr` apps rendered with their server modules (a page's `?ssr=0`: in the browser only)
        ...(rendered && {
          renderer: rendered.part.servicePreviewRenderer(
            rendered.service,
            (app) => !!latest()?.apps.get(app)?.manifest?.ssr?.server,
          ),
        }),
      }
      return createPreviewFetch(settings)
    })
    return preview
  }

  /** Whether an app's canary can pick its release (as `chooseRelease` checks it) */
  const canaryOn = (current: ServeState, app: string) => {
    const served = current.apps.get(app)
    const canary = served?.canary
    return !!served && !!canary && canary.release !== served.live && served.records.has(canary.release)
  }

  /**
   * What a response the release choice decides reads that the cache in front does not key. `reads`: the query
   * (an inline cargo `navigator.js`), the canary seed (all but an inline release's copy)
   */
  const unkeyed = (cached: MarinerCacheKey, current: ServeState, app: string, reads: RequestReads) => {
    const cookie = (name: string) => cached.cookies === true || cached.cookies.includes(name)
    const query = (name: string) => cached.query === true || cached.query.includes(name)
    const missing: string[] = []
    if (overrides) {
      if (!cached.headers.includes(RELEASE_HEADER)) missing.push(`the ${RELEASE_HEADER} header`)
      if (!cookie(RELEASE_COOKIE)) missing.push(`the ${RELEASE_COOKIE} cookie`)
      if (reads.query && !query(OVERRIDE_PARAMETER)) missing.push(`?${OVERRIDE_PARAMETER}=`)
    }
    if (reads.seed && canaryOn(current, app)) {
      if (!cookie(SEED_COOKIE)) missing.push(`the ${SEED_COOKIE} cookie`)
      if (reads.query && !query(SEED_COOKIE)) missing.push(`?${SEED_COOKIE}=`)
    }
    return missing
  }

  /**
   * `POST {root}/_mariner/render` (server rendering, experimental): a backend's call for its page's islands, answered
   * as `sail dev` answers it (`render/endpoint.ts`); 404 when off
   */
  const renderEndpoint =
    renderService && renderOptions
      ? createRenderEndpoint({
          render: async (input) => (await renderService()).service.renderIslands(input),
          stream: async (input, signal) => (await renderService()).service.renderIslandsStream(input, { signal }),
          ...(renderOptions.secret && { secret: renderOptions.secret }),
        })
      : () => Promise.resolve(new Response(null, { status: 404 }))

  /**
   * `POST {root}/_mariner/page` (server rendering, experimental): a backend's page posted whole, its `ssr` islands
   * rendered as the proxy renders a buffered page (`proxy/page-endpoint.ts`, the proxy's part); on with the render
   * endpoint (its secret too), else 404
   */
  let paging: Promise<(request: Request) => Promise<Response>> | undefined
  const loadProxy = parts.proxy
  const pageEndpoint =
    renderService && renderOptions && loadProxy
      ? async (request: Request) =>
          (
            await (paging ??= loadProxy().then(({ createPageEndpoint }) =>
              createPageEndpoint({
                render: async (input, callOptions) => (await renderService()).service.renderIslands(input, callOptions),
                service: async () => (await renderService()).service,
                ...(renderOptions.secret && { secret: renderOptions.secret }),
                overrides,
              }),
            ))
          )(request)
      : () => Promise.resolve(new Response(null, { status: 404 }))

  /** The proxy, made on first use */
  let proxying: Promise<ReturnType<ProxyPart['createProxy']>> | undefined
  let proxied: ReturnType<ProxyPart['createProxy']> | undefined
  const proxyHandler = () =>
    (proxying ??= Promise.all([parts.proxy!(), proxy!.fetch ? undefined : parts.originFetch?.(proxy!.socket)]).then(
      ([{ createProxy }, client]) =>
        (proxied = createProxy({
          settings: proxy!,
          service: async () => (await renderService!()).service,
          ...(proxy!.timeout !== undefined && { timeout: proxy!.timeout }),
          overrides,
          ...(client && { client }),
        })),
    ))
  /** A path of the site's: outside the root (an unreadable path too: the site answers it) */
  const forSite = (pathname: string | null) =>
    pathname === null || (pathname !== root && !pathname.startsWith(rootPrefix))

  // Warming and stopping: what `/ready` says
  let warm = warmLevel === 'none'
  let stopped = false

  /**
   * `GET`/`HEAD {root}/_mariner/health` and `/ready` (experimental), before anything else (releases, overrides, the
   * proxy): health is 200 whenever the process answers (it checks nothing else: not the site, not the dir); ready is
   * 200 once warming finished, 503 while it warms and once a graceful stop began. `no-store`, no CORS, no secret
   */
  const probe = (request: Request, health: boolean) => {
    const headers = new Headers({ 'Cache-Control': 'no-store' })
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      headers.set('Allow', 'GET, HEAD')
      return bytesResponse(null, { status: 405, headers })
    }
    const status = health ? 'ok' : stopped ? 'stopping' : warm ? 'ready' : 'warming'
    const up = status === 'ok' || status === 'ready'
    headers.set('Content-Type', 'application/json; charset=utf-8')
    if (!up) headers.set('Retry-After', '1')
    const body = request.method === 'HEAD' ? null : JSON.stringify({ status })
    return bytesResponse(body, { status: up ? 200 : 503, headers })
  }

  const answer = async (request: Request, context: MarinerHandlerContext | undefined): Promise<Response> => {
    // The URL is parsed once for the whole request; `asked` is its decoded path, null when it cannot be read
    let parsed: URL | undefined
    let asked: string | null = null
    try {
      parsed = new URL(request.url)
      asked = decodeURIComponent(parsed.pathname)
    } catch {
      // `asked` stays null: the site answers it (proxy), else a 400 below
    }
    if (asked === healthPath || asked === readyPath) return probe(request, asked === healthPath)
    // The render endpoint and the page endpoint: any method (they answer them all, without CORS)
    if (asked === renderPath) return renderEndpoint(request)
    if (asked === pagePath) return pageEndpoint(request)
    // The site's own paths: its server answers them (any method, no CORS of Mariner's)
    if (proxy && forSite(asked)) return (await proxyHandler())(request, context?.address)
    const cached = context?.cached
    const head = request.method === 'HEAD'
    const headers = new Headers()
    // CORS: the origin back (with credentials) when there is one; under a cache that does not key Origin, `*`
    const origin = request.headers.get('origin')
    const echo = cors && !!origin && (!cached || cached.headers.includes('origin'))
    const originVaries = cors && (!cached || echo)
    if (cors) {
      if (echo) {
        headers.set('Access-Control-Allow-Origin', origin!)
        headers.set('Access-Control-Allow-Credentials', 'true')
      } else headers.set('Access-Control-Allow-Origin', '*')
      if (originVaries) headers.set('Vary', 'Origin')
    }
    const releaseVary = originVaries ? VARY_RELEASE : 'Cookie, Mariner-Release'
    const empty = (status: number) => bytesResponse(null, { status, headers })

    if (cors && request.method === 'OPTIONS') {
      // A preflight: `GET, HEAD` (all it answers), the headers asked for (the `Mariner-Release` header from
      // another origin), and private network access when asked (a public page loading from the local network)
      headers.set('Access-Control-Allow-Methods', 'GET, HEAD')
      headers.set('Access-Control-Allow-Headers', request.headers.get('access-control-request-headers') ?? '*')
      if (request.headers.get('access-control-request-private-network') === 'true') {
        headers.set('Access-Control-Allow-Private-Network', 'true')
      }
      headers.set('Access-Control-Max-Age', '600')
      return empty(204)
    }
    if (request.method !== 'GET' && !head) return empty(405)

    if (parsed === undefined || asked === null) return empty(400)
    const url = parsed
    const pathname = asked

    const current = await state.get()

    // An app named `_preview` keeps its files: the preview pages never take an app's URLs
    if (previewOptions && !current.navigators.includes(PREVIEW_DIR)) {
      const previewed = await (await previewHandler()).fetch(request, headers)
      if (previewed) return previewed
    }

    /**
     * Sets the headers of an answer with an entity tag (its type, caching and what it varies by): true when the
     * browser has it already (a `304`)
     */
    const unchanged = (type: string, cache: string, vary: string | undefined, tag: string) => {
      headers.set('Content-Type', type)
      headers.set('Cache-Control', cache)
      headers.set('ETag', tag)
      if (vary) headers.set('Vary', vary)
      if (cached && cache === CACHE_REVALIDATE && !warned.has(pathname)) {
        warned.add(pathname)
        console.warn(
          `[mariner] ${pathname}: a cache rule applies, but every load revalidates it (no-cache): nothing is cached`,
        )
      }
      // Under a cache, the cache answers the conditional requests
      return !cached && notModified(request, tag)
    }
    /** Sends a body with its entity tag (a `304` when the browser has it), its caching and what it varies by */
    const send = (body: Uint8Array | string, type: string, cache: string, vary: string | undefined, etag?: string) => {
      const bytes = bytesOf(body)
      if (unchanged(type, cache, vary, `"${etag ?? contentTag(bytes)}"`)) return empty(304)
      return bytesResponse(head ? null : bytes, { status: 200, headers })
    }

    // The release a request gets for each app: an override it names, a canary, or the live one
    const appMatch = appFile.exec(pathname)
    const atNavigator = appMatch?.[2] === FILES.navigator
    const requested = requestChoice({
      cookie: request.headers.get('cookie') ?? undefined,
      header: request.headers.get(RELEASE_HEADER) ?? undefined,
      // An override in a navigator.js URL counts as the header does (`navigator.js?mariner=app1@pr-123`: what an
      // import map's `?mariner=` names an inline cargo release by, as that module is never a hashed one)
      named: atNavigator ? url.searchParams.getAll(OVERRIDE_PARAMETER).join(',') : undefined,
      urlSeed: atNavigator ? seedInUrl(url) : undefined,
      overrides,
      accept,
    })
    const { cookies, header, headerText, cookie, hadSeed } = requested
    const choose = (app: string) => requested.choose(app, current.apps.get(app))
    /**
     * The URL an import map names an inline cargo release by (relative to its app's dir): `navigator.js`, with the
     * choice the map made (the override as the request gave it, signed ones signed, or the canary seed), so a
     * module request of another origin, which sends no cookie, gets the same release
     */
    const inlineEntry = (app: string, choice: ReleaseChoice) => {
      if (choice.why === 'override') {
        const asGiven = (text: string | undefined) => parseReleaseList(text, (_app, value) => value).get(app)
        const value = header?.get(app) === choice.id ? asGiven(headerText) : asGiven(cookies[RELEASE_COOKIE])
        if (value !== undefined) return `${NAVIGATOR_JS}?${OVERRIDE_PARAMETER}=${encodeURIComponent(`${app}@${value}`)}`
      }
      const seed = requested.seed()
      return current.apps.get(app)?.canary && seed !== undefined
        ? `${NAVIGATOR_JS}?${SEED_COOKIE}=${seed}`
        : NAVIGATOR_JS
    }
    /** The cookie attributes of the cookies it sets: its own path, same-site, never read by scripts */
    const cookieAttributes = () => {
      const secure = request.headers.get('x-forwarded-proto') === 'https' || url.protocol === 'https:'
      return `Path=${root}/; SameSite=Lax; HttpOnly${secure ? '; Secure' : ''}`
    }
    /** A canary drew a seed for this request: the browser keeps it, so it stays on its side */
    const drewSeed = requested.drewSeed
    const keepSeed = () => {
      if (drewSeed())
        headers.set('Set-Cookie', `${SEED_COOKIE}=${requested.seed()}; Max-Age=${SEED_MAX_AGE}; ${cookieAttributes()}`)
    }
    /**
     * The module of an `inline` app on a page that embeds its cargo (`?mariner_cargo=page`, the render service's
     * pinned `src`): `null` for the data, its cargo not run again (the app reads the page's)
     */
    // No query (most requests): no URLSearchParams made
    const pageCargo =
      url.search !== '' && url.searchParams.get(CARGO_PAGE_PARAMETER.name) === CARGO_PAGE_PARAMETER.value
    /**
     * A response made for this request (`cargo-data.js`, an inline cargo `navigator.js`): never kept, or under a
     * cache that keys everything its choice read (and when it set no cookie and its cargo ran), left to it. One
     * with the page's cargo (`null`) is never kept: a cache must not give it to a page without that cargo
     */
    const perRequest = (body: Uint8Array, app: string, reads: RequestReads, failed: boolean) => {
      headers.set('Content-Type', JS)
      const missing = cached ? unkeyed(cached, current, app, reads) : []
      if (cached && missing.length === 0 && !failed && !pageCargo && !drewSeed()) headers.delete('Vary')
      else {
        headers.set('Cache-Control', 'no-store')
        headers.set('Vary', releaseVary)
        if (cached && missing.length > 0 && !warned.has(pathname)) {
          warned.add(pathname)
          console.warn(
            `[mariner] ${pathname}: a cache rule applies, but it does not key ${missing.join(', ')}: answered no-store (nothing is cached)`,
          )
        }
      }
      return bytesResponse(head ? null : body, { status: 200, headers })
    }
    /** A release's `navigator.js`: its entry module's code (linked, and inline cargo), or a pointer to it */
    const releaseNavigator = async (record: ReleaseRecord) => {
      if (!codeAtNavigator(record.manifest)) {
        return { body: bytesOf(createPointerSource(record.manifest.entry, record.manifest.exports)) }
      }
      const file = insideDist(record.app, record.manifest.entry)
      const [body, info] = file ? await Promise.all([files.read(file), files.stat(file)]) : [null, null]
      return body ? { body, etag: info?.etag } : null
    }

    /**
     * An inline cargo release's copy of its navigator.js (`navigator-[hash].js`, `copies`: the releases with that
     * code): the code with the data of a release that has it and that the request runs or may run (an override it
     * names, the live release, the canary's), from that release's cargo; another release's copy gets `null`, as
     * a URL alone never runs a release's cargo. Made per request, as navigator.js is: never immutable
     */
    const inlineCopy = async (file: string, copies: ReleaseRecord[]) => {
      const app = copies[0].app
      const served = current.apps.get(app)
      const code = served ? await files.read(file) : null
      if (!served || !code) return empty(404)
      const canary = canaryOn(current, app) ? served.canary!.release : undefined
      const runs = [header?.get(app), cookie?.get(app), served.live ?? undefined, canary]
        .map((id) => copies.find((record) => record.id === id))
        .find((record) => record !== undefined)
      const live = runs?.id === served.live
      const cargoFile = live ? liveCargoFile(current, app) : releaseCargoFile(served, app, runs?.id ?? '')
      // HEAD runs no cargo, nor a page that embeds it
      const run = head || pageCargo || !runs?.cargo ? NO_RUN : await inlineRun(app, cargoFile, live)
      return perRequest(injectInlineCargo(code, run.literal), app, INLINE_COPY_READS, run.failed)
    }

    if (pathname === overridePath) {
      if (!overrides) return empty(404)
      // The cookie's values as they are (signed ones stay signed: every request checks them again)
      const kept = parseReleaseList(cookies[RELEASE_COOKIE], (app, value) =>
        accept(app, value) === undefined ? undefined : value,
      )
      return answerOverride({
        request,
        url,
        headers,
        current,
        cookie: kept,
        accept,
        signed: !!secret,
        attributes: cookieAttributes(),
      })
    }
    // The release records are the CLI's (a runtime or inline release's cargo is server code)
    if (pathname === releasesPath || pathname.startsWith(releasesPrefix)) return empty(404)
    // An app's built cargo is server code too: the server runs it, a browser never gets it
    if (appCargoFile.test(pathname)) return empty(404)

    if (appMatch?.[2] === FILES.cargoData) {
      // Runtime cargo: run the cargo of the release the request runs (when it says which: else the live one's)
      const app = appMatch[1]
      const served = current.apps.get(app)
      const choice = choose(app)
      const record = choice ? served?.records.get(choice.id) : undefined
      const carried = choice?.why === 'override' || (choice?.why === 'canary' && hadSeed)
      const fromRelease = carried && choice?.id !== served?.live && !!record?.cargo
      const file = fromRelease ? releaseCargoFile(served, app, choice!.id) : liveCargoFile(current, app)
      // Only for runtime cargo (or a build whose manifest names no mode): inline, build and page cargo have none
      const mode = (fromRelease ? record?.manifest : served?.manifest)?.cargo
      if (mode !== 'inline' && mode !== 'build' && mode !== 'page' && (await files.stat(file))) {
        const run = await runRequestCargo(app, file, fromRelease ? releaseCargo : liveCargo)
        return perRequest(bytesOf(`export default ${run.literal};\n`), app, CARGO_DATA_READS, run.failed)
      }
      // Over an origin, a runtime cargo the server does not have: null, never the origin's code
      if (options.origin && mode === 'runtime') {
        cargoMissing(app, mode, file)
        return perRequest(bytesOf('export default null;\n'), app, CARGO_DATA_READS, true)
      }
    }

    if (appMatch?.[2] === FILES.navigator && current.apps.has(appMatch[1])) {
      // navigator.js: the code (or the pointer) of the release the request runs
      const app = appMatch[1]
      const choice = choose(app)
      const served = current.apps.get(app)!
      const live = !choice || choice.id === served.live
      const chosen = choice ? served.records.get(choice.id) : undefined
      // Inline cargo: that release's code with this request's data, from that release's cargo. Never cached
      // (but by a cache in front that keys the choice), never with an entity tag: the next request runs it again
      if ((live ? served.manifest : chosen?.manifest)?.cargo === 'inline') {
        const code = live
          ? await files.read(`${app}/${NAVIGATOR_JS}`)
          : chosen
            ? ((await releaseNavigator(chosen))?.body ?? null)
            : null
        if (code) {
          keepSeed()
          const file = live ? liveCargoFile(current, app) : releaseCargoFile(served, app, chosen!.id)
          // HEAD runs no cargo: it gets the headers alone; a page that embeds the app's cargo gets null
          const run = head || pageCargo ? NO_RUN : await inlineRun(app, file, live)
          return perRequest(injectInlineCargo(code, run.literal), app, INLINE_NAVIGATOR_READS, run.failed)
        }
      }
      if (choice && choice.id !== served.live) {
        keepSeed()
        const source = chosen ? await releaseNavigator(chosen) : null
        if (!source) return empty(404)
        return send(source.body, JS, CACHE_REVALIDATE, releaseVary, source.etag)
      }
      keepSeed()
    }

    /**
     * The release the request runs of every app (each with its record), and the URLs an inline cargo
     * release goes by (app → `navigator.js` with the choice in its query)
     */
    const chooseAll = () => {
      const chosen = new Map<string, ReleaseRecord>()
      const why = new Map<string, ReleaseChoice['why']>()
      const inline: Record<string, string> = {}
      for (const [app, served] of current.apps) {
        const choice = choose(app)
        const record = served.records.get(choice?.id ?? '')
        if (!choice || !record) continue
        chosen.set(app, record)
        why.set(app, choice.why)
        if (record.manifest.cargo === 'inline') inline[app] = inlineEntry(app, choice)
      }
      return { chosen, why, inline }
    }

    if (pathname === releaseIndexPath) {
      if (options.releaseIndex !== true) return empty(404)
      headers.set('Content-Type', MIME_TYPES['.json'])
      headers.set('Cache-Control', 'no-store')
      return bytesResponse(head ? null : JSON.stringify(releaseIndexOf(current)), { status: 200, headers })
    }

    if (pathname === choicePath) {
      // The releases the request runs, for the island runtime on a page without an import map (it asks with
      // credentials, so the cookies come: a module import of another origin sends none). An app the request
      // could get another release of (an override, a canary on) is named by its entry, relative to the dir;
      // the others load their navigator.js, as before (one module per app, whoever imports it)
      const { chosen, why, inline } = chooseAll()
      keepSeed()
      const entries: Record<string, string> = {}
      for (const [app, record] of chosen) {
        if (why.get(app) === 'live' && !canaryOn(current, app)) continue
        entries[app] = `${app}/${mapEntry(app, record, inline).entry}`
      }
      const body = JSON.stringify({
        version: 1,
        entries,
        releases: Object.fromEntries([...chosen].map(([app, record]) => [app, record.id])),
        cargo: chosenCargo(current, chosen),
      })
      headers.set('Content-Type', MIME_TYPES['.json'])
      headers.set('Cache-Control', 'no-store')
      headers.set('Vary', releaseVary)
      return bytesResponse(head ? null : body, { status: 200, headers })
    }

    const mapMatch = importMapFile.exec(pathname)
    if (mapMatch && current.map) {
      // The import map: the releases the request runs, for every app at once (cross-app imports included).
      // Each is named by its content-hashed entry, the live one too: a module script of another origin
      // fetches without cookies, so a stable navigator.js URL would be chosen again, without the seed
      // (an inline cargo release: its navigator.js, with the choice in its URL)
      const { chosen, inline } = chooseAll()
      keepSeed()
      const kind = mapMatch[1] as 'js' | 'json'
      const map = importMapOf(current, chosen, inline, kind)
      if (map) return send(map.bytes, kind === 'js' ? JS : MIME_TYPES['.json'], CACHE_REVALIDATE, releaseVary, map.etag)
    }

    if (!pathname.startsWith(rootPrefix)) return empty(404)

    // Inside the dir only: a request like /app1/../../etc/passwd must not leave it. Without the leading slash, so
    // `insideDist` finds a normal path (the usual one) as it is
    const file = insideDist(pathname.slice(rootPrefix.length))
    // Checked again on the resolved path: `/app1/x%2f..%2fcargo.mjs` only becomes `app1/cargo.mjs` here
    if (file && isServerOnly(file, current)) return empty(404)
    const copies = file ? current.inlineCopies.get(file) : undefined
    if (copies) return inlineCopy(file!, copies)
    const info = file ? await files.stat(file) : null
    if (!file || !info) return empty(404)
    const revalidated = unchanged(
      MIME_TYPES[extensionOf(file)] ?? 'application/octet-stream',
      current.immutable.has(file) ? CACHE_IMMUTABLE : CACHE_REVALIDATE,
      // navigator.js and the maps depend on the request's release, also when it gets the live one
      appMatch || mapMatch ? releaseVary : originVaries ? 'Origin' : undefined,
      `"${info.etag}"`,
    )
    // The bytes only for an answer with a body: a revalidation the browser passes (most of a warm page's requests)
    // reads none (a whole bundle from the disk, before, for each `304`)
    if (revalidated) return empty(304)
    const content = await files.read(file)
    if (!content) return empty(404)
    return bytesResponse(head ? null : content, { status: 200, headers })
  }

  /**
   * Warming: the dir read, every live and canary release's `cargo.mjs` imported through the cargo caches (not run),
   * then, when the handler renders, the server modules through the render service (and with `render` each `ssr` app
   * rendered once). Each failure is logged and leaves that app cold; it never rejects
   */
  const warmUp = async (): Promise<WarmReport> => {
    const started = performance.now()
    const report: WarmReport = { level: warmLevel, ms: 0, cargo: 0, modules: 0, rendered: 0, failures: [] }
    const failed = (app: string, what: WarmReport['failures'][number]['what'], error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      report.failures.push({ app, what, error: message })
      console.warn(`[mariner] warming ${app ? `${app}'s ${what}` : 'the dist dir'}: ${message} (left cold)`)
    }
    try {
      const current = await state.get()
      await Promise.all(
        [...current.apps].flatMap(([app, served]) => {
          const cargoFiles: { file: string; cache: ReturnType<typeof createCargoCache> }[] = []
          if (current.cargo.has(app)) cargoFiles.push({ file: liveCargoFile(current, app), cache: liveCargo })
          const canary = canaryOn(current, app) ? served.canary!.release : undefined
          if (canary && served.cargo.has(canary)) {
            cargoFiles.push({ file: releaseCargoFile(served, app, canary), cache: releaseCargo })
          }
          return cargoFiles.map(async ({ file, cache }) => {
            try {
              const info = await files.stat(file)
              if (!info) throw new Error(`${file} is not there`)
              await cache.get(file, info)
              report.cargo++
            } catch (error) {
              failed(app, 'cargo', error)
            }
          })
        }),
      )
      if (renderService) {
        const rendered = await (await renderService()).service.warm({ render: warmLevel === 'render' })
        report.modules = rendered.modules
        report.rendered = rendered.rendered
        for (const failure of rendered.failures) failed(failure.app, failure.what, failure.error)
      }
    } catch (error) {
      failed('', 'state', error)
    }
    report.ms = Math.round(performance.now() - started)
    return report
  }
  const warmed: Promise<WarmReport> =
    warmLevel === 'none'
      ? Promise.resolve({ level: warmLevel, ms: 0, cargo: 0, modules: 0, rendered: 0, failures: [] })
      : warmUp().finally(() => {
          warm = true
        })

  const handler = async (request: Request, context?: MarinerHandlerContext) => {
    try {
      const response = await answer(request, context)
      // The answers over bytes in memory are look-alikes (`bytesResponse`) that only the node adapter writes as they
      // are: any other server (Workers, Bun, Deno, Nitro, a test) gets fetch's Response
      return writesHeld(context) ? response : fetchResponse(response)
    } catch (error) {
      // A request whose client went away (a proxied page's fetch aborted with it) is no error of the server's
      if (!request.signal.aborted) console.error(`[mariner] ${request.method} ${request.url}:`, error)
      return new Response(null, { status: 500 })
    }
  }
  return Object.assign(handler, {
    close: () => {
      void preview?.then((answering) => answering.close())
      void rendering?.then(({ service }) => service.close())
      void specMade?.dispose().catch(() => {})
    },
    warmed,
    stopping: () => {
      stopped = true
    },
    renderCacheStats: () => made?.cacheStats(),
    pageCacheStats: () => proxied?.cacheStats(),
    [SITE]: proxy
      ? {
          origin: proxy.origin,
          ...(proxy.socket !== undefined && { socket: proxy.socket }),
          forSite: (url: string) => {
            try {
              return forSite(decodeURIComponent(new URL(url).pathname))
            } catch {
              return forSite(null)
            }
          },
        }
      : undefined,
  })
}

/** The cargo mode of each app's chosen release (else its live manifest's), for the page: the apps with a cargo */
const chosenCargo = (current: ServeState, chosen: Map<string, ReleaseRecord>) =>
  cargoModes(
    [...current.apps].map(([app, served]) => ({
      name: app,
      cargo: (chosen.get(app)?.manifest ?? served.manifest)?.cargo ?? null,
    })),
  )

/** The route tables of each app's chosen release (else its live manifest's), for the page: the apps with routes */
const chosenRoutes = (current: ServeState, chosen: Map<string, ReleaseRecord>) =>
  pageRoutesOf(
    [...current.apps].map(([app, served]) => ({
      name: app,
      helm: (chosen.get(app)?.manifest ?? served.manifest)?.helm,
    })),
  )

/** The beacons each app's chosen release (else its live manifest) defines, for the page */
const chosenBeacons = (current: ServeState, chosen: Map<string, ReleaseRecord>) =>
  pageBeaconsOf(
    [...current.apps].map(([app, served]) => ({
      name: app,
      lighthouse: (chosen.get(app)?.manifest ?? served.manifest)?.lighthouse,
    })),
  )

/**
 * The import map for a request: the names-only map of a linked dir (the chosen releases as `chosen`, its URLs
 * built in the page) or the full map (the chosen releases mapped in, with their integrity)
 */
const importMapBody = (
  current: ServeState,
  chosen: Map<string, ReleaseRecord>,
  /** The chosen inline cargo releases' URLs (app → `navigator.js`, with the choice in its query) */
  inline: Record<string, string>,
  kind: 'js' | 'json',
  root: string,
  /** The script carries the releases `?mariner=` can pick (overrides on, without a secret); else none */
  overrides: boolean,
): string | null => {
  // The id of each app's release, for the page's measures and errors (window.__MARINER__.releases)
  const running = Object.fromEntries([...chosen].map(([app, record]) => [app, record.id]))
  // The cargo mode of each app's release (the island preloads a runtime app's cargo-data.js)
  const cargo = chosenCargo(current, chosen)
  // The island runtime and the overlay (with the releases as the dir has them now), as the dir's map has them, and
  // the route tables and the beacons of the releases the request runs
  const beacons = chosenBeacons(current, chosen)
  const page = {
    island: current.island,
    overlay: current.overlay,
    routes: chosenRoutes(current, chosen),
    ...(beacons && { beacons }),
  }
  if (current.map === 'names-only') {
    if (kind === 'json') return null // a linked dir has no importmap.json
    return createNamesOnlyImportMapScript({
      ...page,
      apps: current.namesOnlyApps,
      ...(overrides && { releases: current.entries }),
      chosen: Object.fromEntries([...chosen].map(([app, record]) => [app, mapEntry(app, record, inline).entry])),
      running,
      cargo,
      lighthouse: current.lighthouse,
      helm: current.helm,
      fallback: `${root}/`,
    })
  }
  if (!current.fullMap) return null
  const map = withChosenReleases(
    current.fullMap,
    current.dirs,
    Object.fromEntries([...chosen].map(([app, record]) => [app, mapEntry(app, record, inline)])),
  )
  return kind === 'json'
    ? JSON.stringify(map, null, 2) + '\n'
    : createFullImportMapScript(map, overrides ? current.fullEntries : undefined, current.dirs, running, cargo, {
        ...page,
        root: mapRoot(current.dirs, `${root}/`),
      })
}
