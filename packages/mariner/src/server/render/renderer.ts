import { type RenderCacheOptions, type RenderCacheStats, renderCacheProblem, type ServiceCacheOptions } from './cache'
import { createCargoCache, type CargoLoader } from '../serve/cargo-cache'
import type { MarinerFiles } from '../serve/files'
import { onDisk } from '../serve/on-disk'
import { type SpecStore, specStore } from '../serve/spec-store'
import { matchDistRoutes, type MatchedRoutes, type MatchRoutesOptions } from '../serve/route-lookup'
import { createStateCache, loadServeState, servedCargoFiles, unchangingFiles } from '../serve/state'
import { plainRelease, signedRelease } from '../releases/signing'
import type { CanaryConfig } from '../releases/types'
import { urlBase } from '../utils/url'
import {
  createRenderService,
  type RenderCallOptions,
  type RenderIslandsInput,
  type RenderIslandsResult,
  type RenderStreamOptions,
  type ServerModuleLoader,
  type ServiceCargoRun,
} from './service'
import { createRenderPool, threadCache } from './pool'
import type { RenderStreamPart } from './stream'

// `createMarinerRenderer` (server rendering, experimental): the render service in your own server's process. A
// backend renders its page, asks for its islands' HTML in one call per page view, and puts it in. Over a dist dir
// on disk (Node's parts loaded with a dynamic import on first use, as `createMarinerHandler` does), or over `files`
// with the cargo and server module loaders (no Node)

export type MarinerRendererOptions = {
  /**
   * Where `sail build` wrote, on disk (default `dist`): `{dist}/{rootBase}` read through `node:fs`, each built cargo
   * and server module imported with `import()`
   */
  dist?: string
  /** Or the files from elsewhere: `{dist}/{rootBase}` as `MarinerFiles`. Give `serverModules` (and `cargo`) with them */
  files?: MarinerFiles
  /** How a built cargo (`cargo.mjs`) is imported, with `files` (none: runtime and inline cargo is `null`) */
  cargo?: CargoLoader
  /** How a server module (`{app}/server-[hash].mjs`) is imported, with `files` */
  serverModules?: ServerModuleLoader
  /** The URL path the dir is served under (`sail build --rootBase`); default none */
  rootBase?: string
  /**
   * The origin the browser loads the dir from (`https://cdn.example.com`, no path): the islands' `src`, the head's
   * URLs and the server modules' asset URLs are on it. None: root-relative URLs (the page's own origin)
   */
  origin?: string
  /** Overrides: the forwarded `mariner-release` header and `mariner_release` cookie pick releases. Off by default */
  overrides?: boolean
  /** With overrides on, only values signed with this secret (`SAIL_OVERRIDE_SECRET`) */
  overrideSecret?: string
  /** Canaries, by app, in place of the dir's `canary.json` (as `createMarinerHandler`'s) */
  canary?: Record<string, CanaryConfig | null>
  /** How long what it read of the dir is used before it reads it again, in ms. Default 1000 */
  releaseTtl?: number
  /** How long a call may take, in ms (default 3000): past it, the islands not rendered keep their fallbacks */
  timeout?: number
  /** Each cargo run (an app, its data, how long it took, its error) */
  onCargoRun?: (app: string, run: ServiceCargoRun) => void
  /**
   * The cache of islands' renders, for the apps whose release keeps them (`ssr: { cache }`): `false` none, else its size
   * in bytes (`{ maxSize }`, default 64 MiB), and `store`, an unstorage storage shared between processes behind it, or
   * a spec (`redis://…`, `fs:<dir>`: `sail serve --cache-store`'s) the renderer makes it from, unstorage imported then
   * (with `threads` only a spec: each thread makes its own); `storeTimeout`: how long a read of it may take (50 ms)
   */
  cache?: RenderCacheOptions
  /**
   * Renders in this many worker threads (Node, Bun, Deno; with `dist` only), each with its own server modules and its
   * share of the cache: a render that never ends is stopped past its timeout (its thread terminated and replaced, its
   * islands without HTML), and the apps of a call render in parallel on several threads. None: in this thread
   */
  threads?: number
}

export type MarinerRenderer = {
  /**
   * Renders one page view's islands: their HTML and attributes, the head part, a `context` for the next call of the
   * same page view, the page's `Cache-Control` and the cookies to set. Never rejects for what an app does (an
   * island that could not render says why and keeps its fallback); a bad input throws a `TypeError`. `options.signal`
   * ends its renders, `options.timeout` (ms) replaces the renderer's
   */
  renderIslands: (input: RenderIslandsInput, options?: RenderCallOptions) => Promise<RenderIslandsResult>
  /**
   * The same call streamed (a streamed page, experimental): first `{ type: 'start', head }` (each app's stylesheets
   * and pinned module preloaded, before any render: for the page's `<head>`), then each app's part as it finishes,
   * `{ type: 'app', app, islands, head, markup }` (its head without the stylesheets; `markup`: what a page streamed in
   * any order appends, `streamedMarkup`; in order, `inOrderMarkup` per island), then `{ type: 'end', context,
   * cacheControl, cookies }`. Every island needs its `id` (a `TypeError` here otherwise); leaving the loop early, or
   * `signal`'s abort, cancels the renders still running
   */
  renderIslandsStream: (
    input: RenderIslandsInput,
    options?: RenderStreamOptions,
  ) => AsyncIterableIterator<RenderStreamPart>
  /**
   * Which apps have a page at a URL (`/shop/42`, or a whole one): each matching app with its route, params, release and
   * module, most specific first, and a head part that preloads them. With no match and nothing `unread` the page is a
   * 404. Renders nothing and runs no cargo; a `TypeError` for a URL or an option it cannot take
   */
  matchRoutes: (url: string | URL, options?: MatchRoutesOptions) => Promise<MatchedRoutes>
  /** The render cache's counts: renders replayed (`hits`) and made to be kept (`misses`), entries, bytes; none without */
  cacheStats: () => RenderCacheStats | undefined
  /** Forgets the server modules it imported and the renders it kept */
  close: () => void
}

/** Runtime and inline cargo without a loader: `null` (the run says why) */
const noCargo: CargoLoader = () => Promise.reject(new Error('the renderer was given files without a cargo loader'))

/**
 * The render service over a built dist dir (server rendering, experimental): each app's release chosen once per
 * page view as `sail serve` chooses it (an override, a canary by the seed cookie, the live one), its cargo run once,
 * every island rendered by that release's server module in one render scope, each island's `src` pinned to that
 * release
 */
export const createMarinerRenderer = (options: MarinerRendererOptions = {}): MarinerRenderer => {
  if (options.files && !options.serverModules) {
    throw new TypeError('[mariner] createMarinerRenderer with files needs serverModules: how to import a server module')
  }
  const threads = options.threads
  if (threads !== undefined && !(Number.isInteger(threads) && threads >= 1)) {
    throw new TypeError(`[mariner] createMarinerRenderer's threads: a whole number from 1, got ${String(threads)}`)
  }
  if (threads !== undefined && options.files) {
    throw new TypeError('[mariner] createMarinerRenderer with threads needs dist: each thread reads the dir from disk')
  }
  const cacheProblem = renderCacheProblem(options.cache, { specs: true })
  if (cacheProblem)
    throw new TypeError(`[mariner] createMarinerRenderer's ${cacheProblem.replace(/^renderCache/, 'cache')}`)
  if (threads !== undefined && options.cache && options.cache.store && typeof options.cache.store !== 'string') {
    throw new TypeError(
      "[mariner] createMarinerRenderer with threads takes a store's spec, not a store: a store object cannot reach the threads (each makes its own from the spec)",
    )
  }
  const { service, state, choosing, dispose } = rendererService(
    threads === undefined ? options : { ...options, cache: false },
  )
  const rendering =
    threads === undefined
      ? service
      : createRenderPool({
          threads,
          main: service,
          state,
          ...(options.timeout !== undefined && { timeout: options.timeout }),
          ...(options.cache !== undefined && { cache: options.cache }),
          ...(options.onCargoRun && { onCargoRun: options.onCargoRun }),
          spawner: async () =>
            (await import('./pool-node')).nodeSpawner({
              dist: options.dist ?? 'dist',
              rootBase: options.rootBase ?? '',
              ...(options.origin !== undefined && { origin: options.origin }),
              ...(options.overrides !== undefined && { overrides: options.overrides }),
              ...(options.overrideSecret !== undefined && { overrideSecret: options.overrideSecret }),
              ...(options.canary !== undefined && { canary: options.canary }),
              ...(options.releaseTtl !== undefined && { releaseTtl: options.releaseTtl }),
              ...(options.timeout !== undefined && { timeout: options.timeout }),
              cache: threadCache(options.cache, threads),
              cargoRuns: options.onCargoRun !== undefined,
            }),
        })
  return {
    renderIslands: rendering.renderIslands,
    renderIslandsStream: rendering.renderIslandsStream,
    matchRoutes: async (url, asked) =>
      matchDistRoutes(
        await state(),
        url,
        { ...(options.origin !== undefined && { origin: options.origin }), ...asked },
        choosing,
      ),
    cacheStats: rendering.cacheStats,
    close: () => {
      rendering.close()
      void dispose()
    },
  }
}

/**
 * @internal The render service `createMarinerRenderer` makes (and each render thread: `thread.ts`), with the dir's
 * state as it reads it
 */
export const rendererService = (options: MarinerRendererOptions) => {
  const rootBase = options.rootBase ?? ''
  const disk = options.files ? null : onDisk(options.dist ?? 'dist', rootBase)
  const files = options.files ?? disk!.files
  const cargo = options.files ? (options.cargo ?? noCargo) : disk!.cargo
  const caches = { live: createCargoCache(cargo, 256), releases: createCargoCache(cargo, 32) }
  const state = createStateCache(async () => {
    files.reading?.()
    const read = await loadServeState(files, options.canary)
    files.immutable?.(unchangingFiles(read))
    // Only the cargo files the dir still has stay
    const kept = servedCargoFiles(read)
    caches.live.keep(kept.live)
    caches.releases.keep(kept.releases)
    return read
  }, options.releaseTtl)
  // A store's spec: made here (unstorage imported on first use), closed with the renderer
  const spec: SpecStore | undefined =
    options.cache && typeof options.cache.store === 'string' ? specStore(options.cache.store) : undefined
  const cache: ServiceCacheOptions | undefined =
    options.cache && options.cache.store !== undefined
      ? { ...options.cache, store: spec ?? (options.cache.store as Exclude<typeof options.cache.store, string>) }
      : (options.cache as ServiceCacheOptions | undefined)
  const service = createRenderService({
    files,
    state: state.get,
    cargo,
    cargoCaches: caches,
    serverModules: options.serverModules ?? disk!.serverModules,
    rootBase,
    ...(options.origin !== undefined && { origin: options.origin }),
    ...(options.overrides !== undefined && { overrides: options.overrides }),
    ...(options.overrideSecret !== undefined && { overrideSecret: options.overrideSecret }),
    ...(options.timeout !== undefined && { timeout: options.timeout }),
    ...(options.onCargoRun && { onCargoRun: options.onCargoRun }),
    ...(cache !== undefined && { cache }),
  })
  const overrides = options.overrides === true
  /** How a request's releases are chosen, as the service chooses them */
  const choosing = {
    root: urlBase(rootBase),
    overrides,
    accept: overrides && options.overrideSecret ? signedRelease(options.overrideSecret) : plainRelease,
  }
  return { service, state: state.get, choosing, dispose: () => spec?.dispose() ?? Promise.resolve() }
}
