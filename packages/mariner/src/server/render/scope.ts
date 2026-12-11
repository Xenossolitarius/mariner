import { RENDER_GLOBAL } from '../../constants/render'
import { HELM_GLOBAL } from '../../helm/exports'
import { LIGHTHOUSE_GLOBAL } from '../../lighthouse/exports'

// Server rendering (experimental): the render global, what an app's server module (`server-[hash].mjs`) reads of the
// page view it renders. One per process on `globalThis[Symbol.for('mariner.render')]`, shared by every copy of
// mariner-fe/server and read by the server modules without an import. No static import of Node: AsyncLocalStorage
// comes from `globalThis` where the runtime has it there, else from `node:async_hooks` (Node, Bun, Deno, Workers with
// `nodejs_compat`), loaded on the first render

/**
 * What one page view gives the server modules it renders: the scope every module reads during `runRender`, so each
 * app's cargo runs once per page view and every island of the app on the page gets the same value
 */
export type RenderScope = {
  /**
   * App → its cargo's value for this page view: what `useCargo()` returns in the app's server module when the app's
   * cargo is per request (`runtime`, `inline`; `build` cargo is in the module). An app not named gets `null`
   */
  cargo?: Record<string, unknown>
  /**
   * App → the Lighthouse state it starts from (beacon key → value): its own beacons as an earlier call of the same
   * page view left them (its `context`), with `installServerRuntimes()`. Each app of a page view has a graph of its
   * own, holding its own beacons: it renders as if it were alone on the page
   */
  state?: Record<string, Record<string, unknown>>
  /**
   * App → the server module rendering it in this page view (its `__mariner_source__`, the module's URL): with
   * `installServerRuntimes()`, the page view's Lighthouse takes that module's definitions, not another release's
   */
  sources?: Record<string, string>
  /**
   * The page's URL (absolute): with `installServerRuntimes()`, Helm's route for every app of the page view (its path
   * under `base`, its search). Without it, the route is none (`path: null`)
   */
  url?: string
  /** The page's Helm base (`/shop`; `''` or none: the page has none), as `window.__MARINER__.helm.base` gives it */
  base?: string
  /**
   * Filled while rendering: app → the pinias its islands rendered with (the Vue server entry's `pageViewPinia`, what a
   * server build makes the app's `createPinia`), whose stores the renderers embed for the browser (`pageState`)
   */
  pinias?: Record<string, PagePinia[]>
  /**
   * App → the module of the other apps this page view's server modules import (`navigator:{app}`: the server module of
   * the release the page view chose for that app), which a server module reads at each use of the import
   */
  navigators?: Record<string, object>
  /** An island's scope (`renderIsland`): the page view's scope it renders in */
  parent?: RenderScope
  /** An island's scope (`renderIsland`): which island of the page view it is */
  island?: PageIsland
}

/**
 * A pinia an island of the app rendered with: the island's `index` (the first island that used it, when `shared`), its
 * stores' state (`pinia.state.value`), and whether it is the page view's pinia of a pinia made at module scope, which
 * the app's islands share (else one render's own)
 */
export type PagePinia = { index: number; state: () => unknown; shared?: true }

/**
 * An island of a page view, as `renderIsland` is told: its position in the page view's call (a later island's writes
 * win when its app's state is merged), its app (whose state it renders with; else the app of its first Lighthouse
 * call) and its id (the warnings name it)
 */
export type PageIsland = { index: number; app?: string; id?: string }

/**
 * `globalThis[Symbol.for('mariner.render')]` (protocol 1). A server module reads `scope()` when its code calls
 * `useCargo()`, and `origin` once, when it is first evaluated (its asset URLs)
 */
export type RenderGlobal = {
  protocol: 1
  /** The page view being rendered: the scope of the innermost `runRender` the call is in, undefined outside one */
  scope?: () => RenderScope | undefined
  /** Runs `render` in a page view's scope (an AsyncLocalStorage's `run`) */
  run?: <T>(scope: RenderScope, render: () => T) => T
  /** The origin the apps' files are served from (`setRenderOrigin`) */
  origin?: string
  /**
   * Another app's module as a server module's `navigator:{app}` reads it: the page view's (`scope().navigators`), else
   * the last one the process loaded (`provideNavigator`: code at module scope runs outside every page view)
   */
  navigator?: (app: string) => object | undefined
  /** App → the last module of it the process loaded, for {@link RenderGlobal.navigator} outside a page view */
  navigators?: Map<string, object>
}

type Storage<T> = { run<R>(store: T, fn: () => R): R; getStore(): T | undefined }
type StorageClass = new <T>() => Storage<T>

const KEY = Symbol.for(RENDER_GLOBAL)

/** The process's render global, created when there is none */
const renderGlobal = (): RenderGlobal => {
  const host = globalThis as unknown as Record<symbol, RenderGlobal | undefined>
  const existing = host[KEY]
  if (existing && typeof existing === 'object') {
    if (existing.protocol !== 1) {
      throw new Error(`[mariner] the render global speaks protocol ${String(existing.protocol)}, this mariner-fe 1`)
    }
    return existing
  }
  const created: RenderGlobal = { protocol: 1 }
  host[KEY] = created
  return created
}

/** The global's `navigator` lookup, installed by whichever copy gets there first */
const withNavigator = (global: RenderGlobal) => {
  global.navigator ??= (app) => global.scope?.()?.navigators?.[app] ?? global.navigators?.get(app)
  return global
}

/**
 * Notes a module of `app` the process loaded (experimental): what another app's server module reads for its
 * `navigator:{app}` outside a page view (code at module scope, evaluated once per process), the last one loaded. A
 * page view's own come from its scope's `navigators`
 */
export const provideNavigator = (app: string, module: object) => {
  const global = withNavigator(renderGlobal())
  global.navigators ??= new Map()
  global.navigators.set(app, module)
}

let installing: Promise<void> | undefined

/** The global with its storage: the first copy of mariner-fe/server that renders installs it */
const installed = async () => {
  const global = withNavigator(renderGlobal())
  if (global.run && global.scope) return global
  installing ??= (async () => {
    const Storage =
      (globalThis as { AsyncLocalStorage?: StorageClass }).AsyncLocalStorage ??
      ((await import('node:async_hooks')).AsyncLocalStorage as StorageClass)
    // Another copy may have installed it meanwhile: one storage per process
    if (global.run && global.scope) return
    const storage = new Storage<RenderScope>()
    global.scope = () => storage.getStore()
    global.run = (scope, render) => storage.run(scope, render)
  })()
  await installing
  return global
}

/** Development, as the server process runs (`NODE_ENV` other than `production`) */
export const development = () => {
  try {
    return process.env.NODE_ENV !== 'production'
  } catch {
    return false
  }
}

let warnedUnscoped = false

/**
 * The installed Lighthouse is no server's (`installServerRuntimes()`, which the renderers call): a server module
 * loaded before it installed its own, which every page view then shares. Warned once, in development
 */
const warnUnscoped = () => {
  if (warnedUnscoped || !development()) return
  const holder = globalThis as Record<symbol, { scoped?: boolean } | undefined>
  const runtimes = [holder[Symbol.for(LIGHTHOUSE_GLOBAL)], holder[Symbol.for(HELM_GLOBAL)]]
  if (!runtimes.some((runtime) => runtime && runtime.scoped !== true)) return
  warnedUnscoped = true
  console.warn(
    "[mariner] a server module loaded before installServerRuntimes(): its Lighthouse and Helm are the process's, shared by every request. Call installServerRuntimes() (mariner-fe/server) before importing server modules",
  )
}

/**
 * Runs `render` as one page view (experimental): every app's server module it renders reads `scope` (its cargo:
 * `useCargo()` in a `runtime` or `inline` app's server module is `scope.cargo[app]`, else `null`). Scopes nest (the
 * innermost wins) and concurrent renders keep their own (AsyncLocalStorage). The renderer runs each app's cargo once per
 * page view and embeds the same values in the page, so the browser hydrates with what the server rendered. With
 * `installServerRuntimes()`, each app of the page view has a Lighthouse graph of its own (`scope.state`,
 * `scope.sources`)
 */
export const runRender = async <T>(scope: RenderScope, render: () => T | Promise<T>): Promise<T> => {
  warnUnscoped()
  return await (
    await installed()
  ).run!(scope, render)
}

/**
 * Renders one island of the page view of `scope` (experimental; inside `runRender`): its server module reads the page
 * view's scope (its cargo) and, with `installServerRuntimes()`, its Lighthouse is a graph of its own, made from a
 * snapshot of its app's state before its islands rendered (`island.app`). An island sees that state and its own
 * writes, never another island's, so the HTML never depends on the order the islands' renders interleave; after the
 * renders each app's islands' writes are merged in their `index` order. The renderers call it for every island
 */
export const renderIsland = async <T>(
  scope: RenderScope,
  island: PageIsland,
  render: () => T | Promise<T>,
): Promise<T> => {
  const page = scope.parent ?? scope
  return await (
    await installed()
  ).run!({ ...page, parent: page, island }, render)
}

/** The scope of the page view being rendered (an island's, in `renderIsland`; undefined outside `runRender`) */
export const renderScope = (): RenderScope | undefined => renderGlobal().scope?.()

/**
 * Sets the origin the apps' files are served from (experimental), such as `https://mariner.example.com`, or drops it
 * (`undefined`). A server module builds its asset URLs on it (`{origin}/{rootBase}/{app}/logo-[hash].png`, what the
 * browser's `new URL(file, import.meta.url)` gives), once, when it is first evaluated: set it before the first import
 * of a server module. Without it, the build's `--public-url`, else root-relative URLs, which the browser's absolute
 * ones do not match (an attribute hydration leaves as the server rendered it)
 */
export const setRenderOrigin = (origin: string | undefined) => {
  const global = renderGlobal()
  if (origin === undefined) {
    delete global.origin
    return
  }
  let url: URL
  try {
    url = new URL(origin)
  } catch {
    throw new TypeError(`setRenderOrigin: an origin such as https://mariner.example.com, got "${origin}"`)
  }
  if (url.pathname !== '/' || url.search || url.hash) {
    throw new TypeError(`setRenderOrigin: an origin has no path (the root base is the build's), got "${origin}"`)
  }
  global.origin = url.origin
}
