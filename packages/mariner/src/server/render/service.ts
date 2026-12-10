import { LRUCache } from 'lru-cache'
import { FILES } from '../../constants'
import { takesCallCargo } from '../../config/cargo'
import type { SsrCachePolicy } from '../../config/ssr'
import { CARGO_PAGE_PARAMETER, PINIA_STATE, SERVER_MODULE_SOURCE } from '../../constants/render'
import type { AnyProps, RenderContext, RenderResult } from '../../navigator/types'
import type { AppManifest } from '../build/manifest'
import { pageRoutesOf } from '../helm/tables'
import { pageBeaconsOf } from '../lighthouse/page-beacons'
import { pageSeedCookie, RELEASE_HEADER } from '../releases/choice'
import { requestChoice } from '../releases/request-choice'
import { plainRelease, signedRelease } from '../releases/signing'
import type { ReleaseRecord } from '../releases/types'
import { callCargo, type CargoCache, type CargoLoader, createCargoCache } from '../serve/cargo-cache'
import { insideDist, type MarinerFileInfo, type MarinerFiles } from '../serve/files'
import { liveCargoFile, releaseCargoFile, type ServeState, type ServedApp } from '../serve/state'
import { urlBase } from '../utils/url'
import {
  createRenderCache,
  type IslandRecord,
  islandKey,
  type RenderCacheOptions,
  type RenderCacheStats,
  recordSize,
  renderCacheProblem,
} from './cache'
import {
  checkRenderInput,
  decodeContexts,
  encodeContext,
  headersOf,
  narrowedRequest,
  type PageViewContext,
  type RenderedApp,
  type RenderedIsland,
  type RenderIslandsInput,
  type RenderIslandsResult,
  requestOf,
  sentCargo,
  varyCookies,
} from './call'
import { jsonLoss } from './json'
import {
  CARGO_NOT_TAKEN,
  cssLink,
  describeError,
  embeddedCargo,
  lighthouseParts,
  modulePreload,
  NO_RENDER,
  REDIRECTED,
  RENDER_TIMED_OUT,
  renderOrigin,
  within,
} from './page'
import { islandPinias, replayPinias } from './pinia'
import {
  appRouteData,
  installServerRuntimes,
  islandInputs,
  islandState,
  type IslandState,
  noteBeacons,
  noteRoutes,
  pageState,
  prepareRoutes,
  renderRedirect,
  replayIsland,
  routesRan,
  usesRoutes,
} from './runtimes'
import { renderIsland, type RenderScope, runRender, setRenderOrigin } from './scope'
import { checkStreamInput, streamParts } from './stream'

// Server rendering (experimental): the render service, delivery 1 of ROADMAP F. A backend renders its page and asks
// for its islands' HTML: one call per page view (or several, carrying `context`), answered with each island's HTML,
// the island's `src` pinned to the release that rendered it, and the head part (each app's CSS file, its cargo, the
// Lighthouse state of each app). One page view, one render context: each app's release chosen once (as `sail serve`
// chooses per request), its cargo run once, every island of the app rendered with it in one `runRender`, each in a
// snapshot of its app's Lighthouse (`renderIsland`: each app renders as if it were alone on the page). No imports of
// Node: the serve handler hosts it (bundled for Workers too); the server modules come through a loader, as the cargo
// modules do

export {
  checkRenderInput,
  type RenderedIsland,
  type RenderIslandInput,
  type RenderIslandsInput,
  type RenderIslandsResult,
  type RenderRequestInfo,
} from './call'

/**
 * What an app's server module exports: its navigator, with `render`, and its own URL (`__mariner_source__`: the source
 * its Lighthouse definitions name, so a page view takes those of the release it renders)
 */
export type ServerModule = {
  navigator?: { render?: (props: AnyProps, context: RenderContext) => Promise<RenderResult> }
  [SERVER_MODULE_SOURCE]?: string
}

/** A server module's navigator that renders */
type ServerNavigator = { render: (props: AnyProps, context: RenderContext) => Promise<RenderResult> }

/**
 * Imports an app's server module (`{app}/server-[hash].mjs`, its path in the dir, with its size and tag). Node's:
 * `import()` of the file. Content-hashed: one module per file
 */
export type ServerModuleLoader = (file: string, info: MarinerFileInfo) => Promise<ServerModule>

/** One cargo run, as the preview panel shows it */
export type ServiceCargoRun = { data: unknown; ms: number; at: number; error?: string }

export type RenderServiceOptions = {
  files: MarinerFiles
  /** The dir as read (the serve handler's state cache) */
  state: () => Promise<ServeState>
  /** How a built cargo (`cargo.mjs`) is imported */
  cargo: CargoLoader
  /** The cargo modules a serve handler keeps (shared with it), else the service's own */
  cargoCaches?: { live: CargoCache; releases: CargoCache }
  serverModules: ServerModuleLoader
  rootBase?: string
  /**
   * The origin the browser loads the apps from (`https://cdn.example.com`): the islands' `src` and the head's URLs are
   * on it, and the server modules' asset URLs (`setRenderOrigin`, before the first import). None: root-relative URLs
   */
  origin?: string
  /** Overrides on: the `mariner-release` header and the `mariner_release` cookie pick releases */
  overrides?: boolean
  /** Take only override values signed with it */
  overrideSecret?: string
  /** How long a call may take (its cargo runs, the imports, the renders), in ms. Default {@link RENDER_SERVICE_TIMEOUT} */
  timeout?: number
  /** Each cargo run */
  onCargoRun?: (app: string, run: ServiceCargoRun) => void
  /**
   * The cache of islands' renders, for the apps whose release keeps them (`ssr: { cache }`): `false` none, else its size
   * in bytes (`{ maxSize }`, default 64 MiB). In the process: each process fills its own
   */
  cache?: RenderCacheOptions
}

/** How long a call may take by default (ms): past it, the islands not rendered keep their fallbacks */
export const RENDER_SERVICE_TIMEOUT = 3000

/** The page's request came over HTTPS (the seed cookie is `Secure`): its forwarded protocol, else its URL */
const secureRequest = (headers: Map<string, string>, input: RenderIslandsInput) =>
  headers.get('x-forwarded-proto') === 'https' || (input.request?.url ?? '').toLowerCase().startsWith('https:')

/** Whole milliseconds since `begin` (a `performance.now()` reading) */
const since = (begin: number) => Math.round(performance.now() - begin)

/** A canary of the app is on: who gets which release depends on the seed */
const canaryOn = (served: ServedApp) =>
  !!served.canary &&
  served.canary.share > 0 &&
  served.canary.release !== served.live &&
  served.records.has(served.canary.release)

/**
 * An app's release and server module for the call, before its cargo runs or its module loads: what the stream's start
 * part needs
 */
type AppChoice =
  | { app: string; ok: false; error: string; ms: number }
  | {
      app: string
      ok: true
      record?: ReleaseRecord
      manifest: AppManifest
      /** The server module's path and file info */
      file: string
      info: MarinerFileInfo
      /** The release is the one an earlier call of the page view rendered */
      fromContext: boolean
      /** Its head part was given by an earlier call of the page view */
      given: boolean
    }

/** What the service decided for an app of the call */
type AppPlan =
  | { app: string; ok: false; error: string; ms: number }
  | {
      app: string
      ok: true
      /** The release (undefined: the dir has no release records: the live manifest's) */
      record?: ReleaseRecord
      manifest: AppManifest
      /** Its cargo is the page view's (a run per request, the call's, the context's): its value goes in the head */
      perRequest: boolean
      cargo: unknown
      /** Its head part was given by an earlier call of the page view */
      given: boolean
      /** The module's navigator (and its source, `__mariner_source__`), or why it could not be loaded */
      module: { navigator: ServerNavigator; source?: string } | { error: string }
      /** The server module's path */
      file: string
      ms: number
    }

/**
 * One island's render: its HTML (else why not, and where it navigated), what it gives the head, how long it took, and
 * whether it is a kept render replayed
 */
type IslandRender = { html?: string; head?: string; error?: string; redirect?: string; ms: number; cached?: true }

/**
 * An island's Lighthouse state as the cache keeps it: each value a copy JSON gives back (`undefined` kept), so what
 * the app does with its objects later never changes it; undefined when a value is not JSON (not kept)
 */
const keptState = (state: IslandState | undefined): IslandState | undefined => {
  if (!state) return undefined
  const copy = (value: unknown) =>
    value === undefined ? { value } : jsonLoss(value) === undefined ? { value: structuredJson(value) } : undefined
  const writes: IslandState['writes'] = []
  for (const [key, value] of state.writes) {
    const kept = copy(value)
    if (!kept) return undefined
    writes.push([key, kept.value])
  }
  const reads: IslandState['reads'] = []
  for (const [key, value, own] of state.reads) {
    const kept = copy(value)
    if (!kept) return undefined
    reads.push([key, kept.value, own])
  }
  return { writes, reads, unset: [...state.unset] }
}

/** A JSON value's copy */
const structuredJson = (value: unknown): unknown => JSON.parse(JSON.stringify(value)) as unknown

/** A cacheable island's empty state: kept as none */
const emptyState = (state: IslandState) =>
  state.writes.length === 0 && state.reads.length === 0 && state.unset.length === 0

/**
 * One app's part of a call: its plan, its islands (rendered, at `indexes` in the call), its head part, and its state for
 * the next call's context
 */
type AppPart = {
  app: string
  plan: AppPlan
  indexes: number[]
  islands: RenderedIsland[]
  head: string[]
  state?: Record<string, unknown>
}

/**
 * How a call renders: streamed, the start part's head once every app's release is chosen (`onStart`: the app parts
 * then leave their stylesheets out) and each app's part as it finishes (`onApp`); a signal that ends its renders (a
 * client gone)
 */
/**
 * A call's options: `signal` cancels the renders still running (the client went away), `timeout` (ms) is the call's in
 * place of the service's
 */
export type RenderCallOptions = {
  signal?: AbortSignal
  timeout?: number
  /**
   * `false`: a call no other call of the page view follows (the proxy's buffered page): its result's `context` is
   * `''`, the token (the page view's releases, cargo and state, as JSON then base64url) not made
   */
  context?: false
}

type CallOptions = RenderCallOptions & { onStart?: (head: string) => void; onApp?: (part: RenderedApp) => void }

/** `renderIslandsStream`'s options: `signal` cancels the renders still running (the client went away) */
export type RenderStreamOptions = RenderCallOptions

/**
 * The render service over a dist dir (`files`, read through the serve handler's state): `renderIslands` renders one
 * page view's islands. A call never rejects for what the apps do (an island that could not render says why); only a
 * bad input throws
 */
export const createRenderService = (options: RenderServiceOptions) => {
  // Lighthouse per page view, before any server module is imported (each one's core keeps the runtime it finds)
  installServerRuntimes()
  const origin = renderOrigin(options.origin)
  const root = urlBase(options.rootBase)
  const base = `${origin}${root}`
  const timeout = options.timeout ?? RENDER_SERVICE_TIMEOUT
  const overrides = options.overrides === true
  const accept = overrides && options.overrideSecret ? signedRelease(options.overrideSecret) : plainRelease
  const caches = options.cargoCaches ?? {
    live: createCargoCache(options.cargo, 256),
    releases: createCargoCache(options.cargo, 32),
  }
  // The islands' renders the apps let it keep (`ssr: { cache }`)
  const cacheProblem = renderCacheProblem(options.cache)
  if (cacheProblem) throw new TypeError(`[mariner] ${cacheProblem}`)
  const cache = options.cache === false ? undefined : createRenderCache(options.cache ?? {})

  // Each server module, imported once (content-hashed: a new build is a new file), the 64 most recently used kept; a
  // failed import is tried again
  const modules = new LRUCache<string, Promise<ServerModule>>({ max: 64 })
  let originSet = false
  const loadModule = (file: string, info: MarinerFileInfo) => {
    let loading = modules.get(file)
    if (loading) return loading
    // The asset URLs a server module builds when it is first evaluated are on the origin: set it before
    if (origin && !originSet) {
      setRenderOrigin(origin)
      originSet = true
    }
    loading = options.serverModules(file, info)
    const loaded = loading
    // Only this import: a later one of the same file stays
    loading.catch(() => {
      if (modules.peek(file) === loaded) modules.delete(file)
    })
    modules.set(file, loading)
    return loading
  }

  /** Runs an app's cargo for the page view: its value, `null` when it fails (as `sail serve`) */
  const runCargo = async (app: string, file: string, live: boolean) => {
    const started = performance.now()
    let data: unknown = null
    let error: string | undefined
    try {
      const info = await options.files.stat(file)
      if (!info) throw new Error(`${file} is not there`)
      data = (await callCargo(await (live ? caches.live : caches.releases).get(file, info))) ?? null
    } catch (failure) {
      data = null
      error = describeError(failure)
    }
    options.onCargoRun?.(app, {
      data,
      ms: Math.round(performance.now() - started),
      at: Date.now(),
      ...(error !== undefined && { error }),
    })
    return data
  }

  let noted: ServeState | undefined

  const renderCall = async (given: RenderIslandsInput, call: CallOptions = {}): Promise<RenderIslandsResult> => {
    const input = checkRenderInput(given)
    const started = performance.now()
    const elapsed = () => Math.round(performance.now() - started)
    const current = await options.state()
    // The beacons the dir's live apps define and their routes, as their import map notes them (again when the dir
    // changed)
    if (current !== noted) {
      noted = current
      noteBeacons(
        pageBeaconsOf(
          [...current.apps].map(([app, served]) => ({ name: app, lighthouse: served.manifest?.lighthouse })),
        ),
      )
      noteRoutes(pageRoutesOf([...current.apps].map(([app, served]) => ({ name: app, helm: served.manifest?.helm }))))
    }
    const previous = decodeContexts(input.context)
    const headers = headersOf(input.request)
    const requested = requestChoice({
      cookie: headers.get('cookie'),
      header: headers.get(RELEASE_HEADER),
      // The page view's seed, drawn by an earlier call (its cookie is on its way to the browser)
      urlSeed: previous?.seed,
      // The backend's, for a visitor without one: what a canary takes (every call of the page view the same)
      ...(input.seed !== undefined && { drawnSeed: input.seed }),
      overrides,
      accept,
    })
    let varies = previous?.varies === true

    const controller = new AbortController()
    const limit = call.timeout ?? timeout
    const timer = setTimeout(() => controller.abort(new Error(RENDER_TIMED_OUT(limit))), limit)
    // The caller's signal (a streamed call's client gone) ends the renders as the timeout does
    const cancel = () => controller.abort(call.signal!.reason)
    if (call.signal?.aborted) cancel()
    else call.signal?.addEventListener('abort', cancel, { once: true })
    const { signal } = controller
    try {
      /** An app's release and server module for this page view: no cargo run, no import */
      const choose = async (app: string): Promise<AppChoice> => {
        const fail = (error: string): AppChoice => ({ app, ok: false, error, ms: elapsed() })
        const served = current.apps.get(app)
        if (!served) return fail(`${app} is not in the dist dir`)
        // The release: the one an earlier call of the page view rendered, else the request's choice
        const known = previous && Object.hasOwn(previous.releases, app) ? previous.releases[app] : undefined
        let record: ReleaseRecord | undefined
        let fromContext = false
        const kept = typeof known === 'string' ? served.records.get(known) : undefined
        if (kept) {
          record = kept
          fromContext = true
        } else if (known === null && served.records.size === 0 && served.manifest) fromContext = true
        else {
          const choice = requested.choose(app, served)
          if (choice) record = served.records.get(choice.id)
          // The page depends on the request: an override chose, or a canary is on (its seed decided)
          if (choice?.why === 'override' || canaryOn(served)) varies = true
        }
        const manifest = record?.manifest ?? (served.records.size === 0 ? served.manifest : null)
        if (!manifest) return fail(`${app} has no live release to render`)
        const server = manifest.ssr?.server
        if (!server) return fail(`${app} has no server module: build it with ssr: true`)
        const file = insideDist(app, server)
        const info = file ? await options.files.stat(file) : null
        if (!file || !info) return fail(`${app}'s server module ${server} is not in the dist dir`)
        const given = fromContext && previous !== null && previous.apps.includes(app)
        return { app, ok: true, ...(record && { record }), manifest, file, info, fromContext, given }
      }

      /** An app's release, cargo and module for this page view */
      const plan = async (chosen: Promise<AppChoice>): Promise<AppPlan> => {
        const one = await chosen
        if (!one.ok) return one
        const { app, record, manifest, file, info, fromContext, given } = one
        const served = current.apps.get(app)!
        const fail = (error: string): AppPlan => ({ app, ok: false, error, ms: elapsed() })
        const mode = manifest.cargo
        const sent = sentCargo(input, app)
        // A call's cargo the app's code cannot read (`build`, no cargo): its islands fall back with their `src`, so
        // the browser mounts them with the app's own data. No cargo run, no import
        if (sent && !takesCallCargo(mode)) {
          const module = { error: CARGO_NOT_TAKEN(app, mode) }
          const refused = { manifest, perRequest: false, cargo: null, given, module, file, ms: elapsed() }
          return { app, ok: true, ...(record && { record }), ...refused }
        }
        // The page view's cargo: the call's, else the value an earlier call embedded, else a run of the release's
        // cargo (`page`: none, the page gives it or it is null)
        const carried =
          fromContext && previous && Object.hasOwn(previous.cargo, app) ? { value: previous.cargo[app] } : undefined
        const value = sent ?? carried
        const perRequest = mode === 'runtime' || mode === 'inline' || (mode === 'page' && value !== undefined)
        // Another release than the live one runs its own cargo (none kept: `null`, as `sail serve` gives it)
        const other = record && record.id !== served.live ? record : undefined
        const cargo = !perRequest
          ? Promise.resolve(null)
          : value
            ? Promise.resolve(value.value)
            : !other
              ? runCargo(app, liveCargoFile(current, app), true)
              : other.cargo
                ? runCargo(app, releaseCargoFile(served, app, other.id), false)
                : Promise.resolve(null)
        const module = loadModule(file, info).then(
          (loaded): { navigator: ServerNavigator; source?: string } | { error: string } => {
            if (typeof loaded?.navigator?.render !== 'function') return { error: NO_RENDER(app) }
            const source = loaded[SERVER_MODULE_SOURCE]
            return { navigator: loaded.navigator as ServerNavigator, ...(typeof source === 'string' && { source }) }
          },
          (error: unknown) => ({ error: describeError(error) }),
        )
        let data: unknown
        let loaded: Awaited<typeof module>
        try {
          ;[data, loaded] = await within(signal, Promise.all([cargo, module]))
        } catch (error) {
          // Past the timeout without its cargo: nothing for the page, the island renders in the browser
          return fail(describeError(error))
        }
        return {
          app,
          ok: true,
          ...(record && { record }),
          manifest,
          perRequest,
          cargo: data,
          given,
          module: loaded,
          file,
          ms: elapsed(),
        }
      }

      // Each app's islands, by their position in the call (an app's islands keep their order)
      const positions = new Map<string, number[]>()
      for (let index = 0; index < input.islands.length; index++) {
        const app = input.islands[index]!.app
        const at = positions.get(app)
        if (at) at.push(index)
        else positions.set(app, [index])
      }
      const apps = [...positions.keys()]
      const nonce = input.nonce ?? ''
      // The apps whose cargo script the page has: their head part leaves it out
      const embedded = input.embedded
      // Every app's plan at once, started outside the page view's scope: a server module's first evaluation (its
      // module-scope code) never runs inside a page view
      const choices = new Map<string, Promise<AppChoice>>()
      for (const app of apps) choices.set(app, choose(app))
      const plans = new Map<string, Promise<AppPlan>>()
      for (const app of apps) plans.set(app, plan(choices.get(app)!))

      /** The module an app's islands load: its release's entry, pinned (an inline app's without another cargo run) */
      const srcOf = (app: string, manifest: AppManifest) => {
        const entry = insideDist(app, manifest.entry) ?? `${app}/${FILES.navigator}.js`
        const flag = manifest.cargo === 'inline' ? `?${CARGO_PAGE_PARAMETER.name}=${CARGO_PAGE_PARAMETER.value}` : ''
        return `${base}/${entry}${flag}`
      }
      /** An app's stylesheets: its release's CSS files, linked */
      const stylesheets = (app: string, manifest: AppManifest) => {
        const links: string[] = []
        for (const css of manifest.ssr?.css ?? []) {
          const path = insideDist(app, css)
          if (path) links.push(cssLink(app, `${base}/${path}`, nonce))
        }
        return links
      }

      // Streamed: the start part once every release is chosen (no cargo run, no render): each app's stylesheets and
      // its islands' module, in first-island order, for the apps that can render and that no earlier call gave
      const { onStart } = call
      if (onStart) {
        void Promise.all(choices.values()).then(
          (chosen) => {
            const early: string[] = []
            for (const one of chosen) {
              if (!one.ok || one.given) continue
              for (const link of stylesheets(one.app, one.manifest)) early.push(link)
              early.push(modulePreload(srcOf(one.app, one.manifest), nonce))
            }
            onStart(early.join('\n'))
          },
          () => {},
        )
      }

      // One render scope for the page view: each app's cargo and module as its plan gives them, each app's Lighthouse
      // state as an earlier call of it left it (its Lighthouse definitions are those of the module rendering it)
      const request = requestOf(input.request?.url, headers)
      const scope: RenderScope = {
        cargo: { ...previous?.cargo },
        ...(previous?.state && { state: previous.state }),
        sources: {},
        ...(input.request?.url && { url: input.request.url }),
        ...(input.base !== undefined && { base: input.base }),
      }

      /** A kept render replayed for an island of the page view: its state in its app's, its HTML as it rendered */
      const replayed = (record: IslandRecord, where: { index: number; app: string; id?: string }, begin: number) => {
        if (record.lighthouse) replayIsland(scope, where, record.lighthouse)
        if (record.pinias) replayPinias(scope, where.app, where.index, record.pinias)
        cache!.hit()
        const render: IslandRender = {
          html: record.html,
          ...(record.head !== undefined && { head: record.head }),
          ms: since(begin),
          cached: true,
        }
        return render
      }

      /**
       * The cache's id of what an app's islands render from in this page view, besides their props and ids (its key's
       * JSON text: never a hash): its server module (the release), the page's origin, for an app with routes its path,
       * search, base and Helm data, its cargo, its Lighthouse snapshot and the beacons noted, the Pinia state the
       * context carried, and the request parts its `vary` names. Undefined when one of them is not JSON: not kept
       */
      const partOf = (app: string, file: string, policy: SsrCachePolicy, routed: boolean) => {
        const inputs = islandInputs(scope, app)
        if (!inputs || jsonLoss(inputs.snapshot) !== undefined) return undefined
        const cargo = scope.cargo?.[app] ?? null
        if (jsonLoss(cargo) !== undefined) return undefined
        let page: URL | undefined
        try {
          page = input.request?.url ? new URL(input.request.url) : undefined
        } catch {
          page = undefined
        }
        const route = routed
          ? [page ? `${page.pathname}${page.search}` : null, input.base ?? '', appRouteData(scope, app) ?? null]
          : null
        const carried = scope.state?.[app]
        const pinia = carried && Object.hasOwn(carried, PINIA_STATE) ? carried[PINIA_STATE] : null
        const varied = (policy.vary?.headers ?? []).map((name) => headers.get(name) ?? null)
        const cookies = varyCookies(headers.get('cookie'), policy.vary?.cookies)
        try {
          return cache!.part(
            JSON.stringify([
              app,
              file,
              page?.origin ?? null,
              route,
              cargo,
              inputs.snapshot,
              inputs.notes,
              pinia,
              varied,
              (policy.vary?.cookies ?? []).map((name) => cookies[name] ?? null),
            ]),
          )
        } catch {
          return undefined
        }
      }

      /**
       * One app's part of the page view, on its own (as a call for that app alone renders it): its plan, its routes
       * (its loaders, its router's preparation), its islands, each in a snapshot of its app's Lighthouse, and its head
       * part (its CSS file and cargo when new to the page view, its Lighthouse and Pinia state, its renders' heads)
       */
      const renderApp = async (app: string): Promise<AppPart> => {
        const one = await plans.get(app)!
        const indexes = positions.get(app)!
        const failed = !one.ok ? one.error : 'error' in one.module ? one.module.error : undefined
        if (one.ok && one.perRequest) scope.cargo![app] = one.cargo
        if (one.ok && 'source' in one.module && one.module.source) scope.sources![app] = one.module.source
        if (failed === undefined) await prepareRoutes({ apps: [app], signal, ...(request && { request }) })
        // Its release keeps its renders (`ssr: { cache }`): they see only the request parts its key holds, and with
        // the cache on, each island's render is looked up by its inputs
        const policy = failed === undefined && one.ok && input.cache !== false ? one.manifest.ssr?.cache : undefined
        const routed = one.ok && one.manifest.helm !== undefined
        const appRequest = policy ? narrowedRequest(input.request?.url, headers, policy.vary, routed) : request
        const part = policy && cache && one.ok ? partOf(app, one.file, policy, routed) : undefined
        const renders = await Promise.all(
          indexes.map(async (index): Promise<IslandRender> => {
            if (failed !== undefined || !one.ok || 'error' in one.module) return { error: failed, ms: one.ms }
            const island = input.islands[index]!
            const { navigator } = one.module
            const begin = performance.now()
            const where = { index, app: island.app, ...(island.id !== undefined && { id: island.id }) }
            // Kept for its inputs: a render kept, or one in flight (another page view's, or an island of this one
            // with the same props), is replayed as if it had rendered here
            const props = island.props ?? {}
            const key =
              part !== undefined && jsonLoss(props) === undefined ? islandKey(part, props, island.id) : undefined
            let settle: ((record: IslandRecord | undefined, maxAge: number) => void) | undefined
            if (key !== undefined) {
              const kept = cache!.get(key)
              if (kept) return replayed(kept, where, begin)
              const waiting = cache!.pending(key)
              if (waiting) {
                const record = await within(signal, waiting).catch(() => undefined)
                if (record) return replayed(record, where, begin)
              } else settle = cache!.claim(key)
              cache!.miss()
            }
            let record: IslandRecord | undefined
            try {
              const context: RenderContext = {
                signal,
                ...(island.id !== undefined && { id: island.id }),
                ...(appRequest && { request: appRequest }),
              }
              // In a snapshot of its app's Lighthouse: never another island's writes, nor another app's state. A
              // redirect (its app's preparation, a navigation while it rendered) leaves the island to the browser
              const { result, redirect, left } = await within(
                signal,
                renderIsland(scope, where, async () => {
                  const before = renderRedirect(island.app)
                  if (before) return { redirect: before }
                  const result = await navigator.render(props, context)
                  const redirect = renderRedirect(island.app)
                  // What it left, for the cache: its Lighthouse state and the pinias it made. Not kept when the app
                  // read a route while its key holds none (no table or link in its manifest): it depends on the URL
                  const left = settle &&
                    !redirect &&
                    (routed || !usesRoutes(scope, island.app)) && {
                      lighthouse: islandState(),
                      pinias: islandPinias(scope, island.app, index),
                    }
                  return { result, redirect, left }
                }),
              )
              if (redirect) return { error: REDIRECTED(redirect), redirect, ms: since(begin) }
              if (typeof result?.html !== 'string') throw new Error(`${island.app}'s render gave no html`)
              const head = typeof result.head === 'string' ? result.head : undefined
              if (left && left.pinias) {
                const lighthouse =
                  left.lighthouse && !emptyState(left.lighthouse) ? keptState(left.lighthouse) : undefined
                if (!left.lighthouse || emptyState(left.lighthouse) || lighthouse) {
                  const made = {
                    html: result.html,
                    ...(head !== undefined && { head }),
                    ...(lighthouse && { lighthouse }),
                    ...(left.pinias.length > 0 && { pinias: left.pinias }),
                  }
                  const size = recordSize(made)
                  if (size !== undefined) record = { ...made, size }
                }
              }
              return { html: result.html, ...(head !== undefined && { head }), ms: since(begin) }
            } catch (error) {
              return { error: describeError(error), ms: since(begin) }
            } finally {
              settle?.(record, policy!.maxAge)
            }
          }),
        )

        // Its head part: new to the page view, its CSS file (streamed: in the start part) and its cargo; its
        // Lighthouse state (what its islands wrote, merged in their order, and read of other apps'); then what its
        // renders gave
        const head: string[] = []
        if (one.ok && !one.given) {
          if (!onStart) head.push(...stylesheets(one.app, one.manifest))
          if (one.perRequest && !embedded?.includes(one.app)) head.push(embeddedCargo(one.app, one.cargo, nonce))
        }
        const lighthouse = lighthouseParts(pageState(scope, [app]), [app], nonce)
        head.push(...lighthouse.head)
        for (const render of renders) if (render.head) head.push(render.head)

        // The island's module is the app's: one `src` for all its islands
        const src = one.ok ? srcOf(one.app, one.manifest) : undefined
        const islands = indexes.map((index, i): RenderedIsland => {
          const island = input.islands[index]!
          const render = renders[i]!
          const attributes: Record<string, string> =
            src === undefined ? {} : render.html !== undefined ? { src, ssr: '' } : { src }
          return {
            app: island.app,
            ...(island.id !== undefined && { id: island.id }),
            ...(render.html !== undefined && { html: render.html }),
            attributes,
            ...(one.ok && one.record && { release: one.record.id }),
            ms: render.ms,
            ...(render.error !== undefined && { error: render.error }),
            ...(render.redirect !== undefined && { redirect: render.redirect }),
            ...(render.cached && { cached: true as const }),
          }
        })
        // Streamed: the app's part as soon as it is done, whatever the others are doing
        call.onApp?.({ app, islands, head: head.join('\n') })
        return {
          app,
          plan: one,
          indexes,
          islands,
          head,
          ...(lighthouse.state[app] && { state: lighthouse.state[app] }),
        }
      }

      const parts = await runRender(scope, () => Promise.all(apps.map(renderApp)))

      // The call's answer: each island in its place, the apps' head parts in the page's app order (one call per
      // microfrontend, joined in that order, gives the same head), the page view's context
      const islands: RenderedIsland[] = []
      // The context's releases, cargo and apps: what the context carried, then each app of the call that could render.
      // Without a prototype, an app's name is always an own key (`__proto__` too, as the spreads made it)
      const releases: Record<string, string | null> = Object.assign(Object.create(null), previous?.releases)
      const cargo: Record<string, unknown> = Object.assign(Object.create(null), previous?.cargo)
      const contextApps = new Set(previous?.apps)
      for (const part of parts) {
        const { indexes, islands: rendered, plan: one } = part
        for (let i = 0; i < indexes.length; i++) islands[indexes[i]!] = rendered[i]!
        if (!one.ok) continue
        releases[one.app] = one.record?.id ?? null
        contextApps.add(one.app)
        if (one.perRequest) cargo[one.app] = one.cargo
      }
      // The state: each app of the call's, and what the context carried of the apps it has not
      const others: string[] = []
      for (const app of Object.keys(previous?.state ?? {})) if (!positions.has(app)) others.push(app)
      const state: Record<string, Record<string, unknown>> = Object.assign(
        Object.create(null),
        lighthouseParts(pageState(scope, others), others).state,
      )
      for (const part of parts) if (part.state) state[part.app] = part.state
      const seed = requested.seed() ?? previous?.seed
      const context: PageViewContext = {
        v: 1,
        releases,
        cargo,
        apps: [...contextApps],
        ...(seed !== undefined && { seed }),
        ...(varies && { varies: true }),
        ...(Object.keys(state).length > 0 && { state }),
      }
      const drew = requested.drewSeed()
      const perRequest = Object.keys(cargo).length > 0
      return {
        islands,
        head: parts.flatMap((part) => part.head).join('\n'),
        // A plain property (a getter here takes JSON.stringify off its fast path: the endpoint's whole answer, the
        // islands' HTML too); none for a call no other call follows (`context: false`: the proxy's buffered page)
        context: call.context === false ? '' : encodeContext(context),
        // A loader ran: the page is this request's
        cacheControl: perRequest || varies || drew || routesRan(scope) ? 'no-store' : 'no-cache',
        cookies: drew ? [pageSeedCookie(requested.seed()!, secureRequest(headers, input))] : [],
      }
    } finally {
      clearTimeout(timer)
      call.signal?.removeEventListener('abort', cancel)
    }
  }

  /**
   * One page view's islands (or a part of it, carrying `context`), answered when every app is done. `options.signal`
   * ends its renders, `options.timeout` replaces the service's
   */
  const renderIslands = (input: RenderIslandsInput, options: RenderCallOptions = {}) =>
    renderCall(input, {
      ...(options.signal && { signal: options.signal }),
      ...(options.timeout !== undefined && { timeout: options.timeout }),
      ...(options.context === false && { context: false as const }),
    })

  /**
   * The same call streamed: the start part (each app's stylesheets and pinned module, once every release is chosen),
   * each app's part as it finishes (its islands, its head part without the stylesheets, and its `markup` for a page
   * streamed in any order), then the end part (`context`, `cacheControl`, `cookies`). Every island needs its `id`; a
   * bad input throws a `TypeError` here, before any render
   */
  const renderIslandsStream = (input: RenderIslandsInput, options: RenderStreamOptions = {}) => {
    const checked = checkStreamInput(input)
    return streamParts(
      (hooks, signal) =>
        renderCall(checked, { ...hooks, signal, ...(options.timeout !== undefined && { timeout: options.timeout }) }),
      options.signal,
    )
  }

  /**
   * Warming (the serve handler's `warm`): imports the server module of every app's live release and of its canary,
   * so the first page view renders with them loaded; with `render`, then renders each `ssr` app whose module loaded
   * once with empty props, in one call (its cargo runs once). A failure leaves that app cold and is reported
   */
  const warm = async ({ render = false }: { render?: boolean } = {}): Promise<ServiceWarm> => {
    const current = await options.state()
    const failures: ServiceWarm['failures'] = []
    const warmApps: string[] = []
    let imported = 0
    await Promise.all(
      [...current.apps].map(async ([app, served]) => {
        // The live release's manifest (a dir without records: the live manifest) and the canary's
        const live = served.records.size === 0 ? served.manifest : served.records.get(served.live ?? '')?.manifest
        const canary = canaryOn(served) ? served.records.get(served.canary!.release)?.manifest : undefined
        const servers = new Set([live, canary].flatMap((manifest) => manifest?.ssr?.server ?? []))
        if (servers.size === 0) return
        let ok = false
        for (const server of servers) {
          try {
            const file = insideDist(app, server)
            const info = file ? await options.files.stat(file) : null
            if (!file || !info) throw new Error(`${server} is not in the dist dir`)
            const loaded = await loadModule(file, info)
            if (typeof loaded?.navigator?.render !== 'function') throw new Error(NO_RENDER(app))
            imported++
            ok = true
          } catch (error) {
            failures.push({ app, what: 'module', error: describeError(error) })
          }
        }
        if (ok) warmApps.push(app)
      }),
    )
    let rendered = 0
    if (render && warmApps.length > 0) {
      warmApps.sort()
      try {
        const result = await renderIslands(
          { islands: warmApps.map((app) => ({ app, props: {}, id: `mariner-warm-${app}` })) },
          { timeout: WARM_RENDER_TIMEOUT },
        )
        for (const island of result.islands) {
          if (island.error === undefined) rendered++
          else failures.push({ app: island.app, what: 'render', error: island.error })
        }
      } catch (error) {
        for (const app of warmApps) failures.push({ app, what: 'render', error: describeError(error) })
      }
    }
    return { modules: imported, rendered, failures }
  }

  return {
    renderIslands,
    renderIslandsStream,
    warm,
    /** The render cache's counts (undefined: no cache) */
    cacheStats: (): RenderCacheStats | undefined => cache?.stats(),
    /** Forgets the server modules it imported and the renders it kept (a new call imports and renders them again) */
    close: () => {
      modules.clear()
      cache?.clear()
    },
  }
}

/** How long warming's render of each `ssr` app may take, in ms (a first render compiles the app's code) */
export const WARM_RENDER_TIMEOUT = 30_000

/** What the service's `warm` did: the server modules it imported, the apps it rendered, what failed */
export type ServiceWarm = {
  modules: number
  rendered: number
  failures: { app: string; what: 'module' | 'render'; error: string }[]
}

export type RenderService = ReturnType<typeof createRenderService>
