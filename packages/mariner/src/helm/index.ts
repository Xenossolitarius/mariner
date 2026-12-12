// `mariner-fe/helm`: Helm, the page router every app on the page shares, whatever its framework. Imports only
// `mariner-fe/lighthouse` (the route is a beacon in its graph), by that name. Every app bundles a copy, so the first
// copy used installs its runtime at `globalThis[Symbol.for('mariner.helm')]` and every later one uses that one:
// one navigation listener, one set of tables and guards per page. Nothing happens on import: the runtime is
// installed by the first call
import { createRuntime, PROTOCOL, VERSION } from './runtime'
import type { Helm, HelmRuntime, Href, Navigate, RoutedRouter, RouterRoutes, RouteTable, Routes } from './types'

export type {
  AnyParams,
  AskOptions,
  Guard,
  HandleMatch,
  HandleNavigateArgs,
  Helm,
  HelmErrorDetail,
  HelmErrorInfo,
  HelmInspector,
  HelmRuntime,
  HelmServerData,
  Href,
  LinkParams,
  LoaderContext,
  LoaderResults,
  Loaders,
  Navigate,
  NavigateDetail,
  NavigateOptions,
  NavigateTarget,
  NavigationEntry,
  NavigationResult,
  NavigationStatus,
  NavigationType,
  ParamArgs,
  ParamsOf,
  ParamType,
  ParamValue,
  PendingNavigation,
  Query,
  QueryInput,
  QueryKeys,
  QueryValues,
  Route,
  RouteDefinition,
  RouteHandle,
  RouteMatch,
  RouteMatchInfo,
  RouteParams,
  RouterPreparer,
  RouteTable,
  RouteTableInfo,
  RoutedRouter,
  RouteIssue,
  RouterRoutes,
  Routes,
  RoutesOptions,
  Stop,
  UndeclaredRoute,
} from './types'

/** Where the page's runtime is: the same key in every copy */
const RUNTIME = Symbol.for('mariner.helm')

let runtime: HelmRuntime | undefined
let unattributed: Helm | undefined

/**
 * The page's runtime: the one installed (when it speaks this copy's protocol), else this copy's, installed now. A
 * runtime of another protocol is left alone: this copy warns once and keeps a Helm of its own, which follows the
 * page's navigations (`mariner-helm:navigate`, back and forward) without handling any
 */
const installed = (): HelmRuntime => {
  if (runtime) return runtime
  const holder = globalThis as { [RUNTIME]?: HelmRuntime }
  const found = holder[RUNTIME]
  if (found?.protocol === PROTOCOL) return (runtime = found)
  if (found) {
    console.warn(
      `[mariner] helm: protocol ${String(found.protocol)} on the page (mariner-fe ${String(found.version)}), ` +
        `${PROTOCOL} here (mariner-fe ${VERSION}): this copy keeps a Helm of its own, which handles no navigation`,
    )
    return (runtime = createRuntime({ passive: true }))
  }
  return (runtime = holder[RUNTIME] = createRuntime())
}

const api = () => (unattributed ??= installed().forApp(null))

type Call = (...args: unknown[]) => unknown

/** `name` of the page's Helm (unattributed: see {@link forApp}), looked up when called */
const delegate =
  (name: 'defineRoutes' | 'defineQuery' | 'helm' | 'navigate' | 'href' | 'addGuard' | 'subscribe') =>
  (...args: unknown[]) =>
    (api()[name] as Call)(...args)

/**
 * Defines an app's routes where they are owned: registers the table with Helm and returns it typed,
 * `defineRoutes({ shop: '/shop', product: '/shop/:id' })`. Unattributed here (the page's): the first app whose
 * binding subscribes to it (`useHelm`) makes it its own, as `registerRoutes(app, routes)` and
 * `forApp(app).defineRoutes` do at once. In a Mariner build an app's own import is already its
 */
export const defineRoutes = delegate('defineRoutes') as Helm['defineRoutes']

/**
 * Declares the query keys an app owns, `defineQuery({ color: ['red', 'blue'], page: Number })`, and returns them to
 * read (`get`, `peek`, `subscribe`) and change (`set`, `href`): see {@link Query}
 */
export const defineQuery = delegate('defineQuery') as Helm['defineQuery']

/**
 * The route `'app:name'` of any app, from any app: `helm('orders:order')` → its `href(params)`, `navigate(params)`
 * and its match (`get`, `peek`, `subscribe`: `{ params, data? }` while the page is at it, else null). Typed by
 * `MarinerRoutes` (see {@link RouteHandle})
 */
export const helm = delegate('helm') as Helm['helm']

/** Where a router's Helm history is found (`helm/history.ts` `HISTORY`): on its history, or on the router */
const HISTORY = Symbol.for('mariner.helm.history')

type Linked = { [HISTORY]?: { registerRouter(router: object): RouterRoutes } }

/**
 * Registers routes for an app at run time. `registerRoutes(app, table)`: a plain table, or `Routes` defined
 * unattributed. `registerRoutes(router)`: a vue-router on `createHelmHistory()` (`router.getRoutes()`) or a React
 * Router data router from `createHelmRouter()` (`router.routes`), for its app: their paths normalized into
 * Helm's patterns, only the routes the app has not registered yet (routes added at run time, a list the build
 * could not read), and what a pattern cannot say reported (in `issues`, and warned in development)
 */
export function registerRoutes(router: RoutedRouter): RouterRoutes
export function registerRoutes<const T extends RouteTable, L = {}>(app: string, table: T | Routes<T, L>): Routes<T, L>
export function registerRoutes(app: string | RoutedRouter, table?: RouteTable | Routes): Routes | RouterRoutes {
  if (typeof app === 'string') return installed().forApp(app).register(table!)
  const router = app as Linked & { options?: { history?: Linked } }
  const link = router[HISTORY] ?? router.options?.history?.[HISTORY]
  if (!link)
    throw new Error(
      "mariner helm: registerRoutes(router) takes a router on Helm's history (createHelmHistory, createHelmRouter)",
    )
  return link.registerRouter(router)
}

/** Navigates the page (see {@link Navigate}): `navigate('orders:order', { params })` is `helm('orders:order').navigate(params)` */
export const navigate = delegate('navigate') as Navigate
/** The URL of a route by name (see {@link Href}): `href('orders:order', params)` is `helm('orders:order').href(params)` */
export const href = delegate('href') as Href
export const addGuard = delegate('addGuard') as Helm['addGuard']
export const subscribe = delegate('subscribe') as Helm['subscribe']

/** The page's route now (see {@link Helm.route}) */
export const currentRoute = () => api().route()

/** Sets the page base for every app: the path their routes are under (`/app`); `''` or `/`: none */
export const setHelmBase = (base: string) => api().setBase(base)

/** The page's tables, matches and navigations (see {@link HelmInspector}) */
export const inspect = () => installed().inspect()

/**
 * Helm attributed to `app`: the same functions, with what it does named after the app (its tables, its
 * guards and subscriptions: their errors and `inspect()`; the navigations it starts: `mariner-helm:navigate`'s `app`).
 * One object per app. null: the page's, unattributed (what the plain exports use). The bindings
 * (`mariner-fe/helm/vue`, `/react`) attribute through the mount's app on their own. `options.source`: the module the
 * calls come from (an app's server module passes its URL, which a server's runtime keeps its route tables by)
 */
export const forApp = (app: string | null, options?: { source?: string }): Helm => installed().forApp(app, options)

/**
 * @internal A Helm of its own, not installed (Mariner's server renderer: one per app of a page view it renders, in
 * server mode: `server` gives the URL, base and the map's routes; `lighthouse` its own graph)
 */
export { createRuntime }
