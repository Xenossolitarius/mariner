// Helm's public types. Type-only: the core entry (`index.ts`) imports nothing of them at run time
import type { HelmErrorDetail, HelmErrorInfo } from '../navigator/types'
import type { NormalizedRoutes, RouteIssue } from './normalize'

export type { HelmErrorDetail, HelmErrorInfo, RouteIssue }

/**
 * What `registerRoutes(router)` gives: the router's routes as a table (each named route under its name, every other
 * one under its pattern) and what a pattern could not say of them (`issues`: a route `skipped`, or `loosened`)
 */
export type RouterRoutes = NormalizedRoutes

/**
 * A router `registerRoutes(router)` takes: a vue-router on `createHelmHistory()` (it has `getRoutes()`), or a
 * React Router data router from `createHelmRouter()` (it has `routes`)
 */
export type RoutedRouter =
  | { getRoutes(): readonly unknown[] }
  | { readonly routes: readonly unknown[]; navigate: unknown }

declare global {
  /**
   * Every app's routes by `'app:name'`, with their params: `'orders:order': { id: string }` (`{}` for none). Type
   * generation fills it from the apps' tables (`.mariner/mariner.d.ts`): `helm('orders:order')` is then that route
   * with its params, and `href`, `navigate` and `useHelm` check them. Any other name takes explicit params
   * (`helm<{ id: string }>('orders:order')`) or any
   */
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged by the apps' declarations
  interface MarinerRoutes {}

  // oxlint-disable-next-line typescript/consistent-type-definitions -- the DOM's map, merged
  interface GlobalEventHandlersEventMap {
    'mariner-helm:navigate': CustomEvent<NavigateDetail>
  }
}

/** Stops what returned it (a subscription, a guard); calling it again does nothing */
export type Stop = () => void

/**
 * What a route's param or a query key holds: a number (`Number`), one of a list (`['list', 'grid']`), or any text
 * (`String`, what a param without a type holds). A value that does not fit is no value: a URL with one in its path is
 * not the route's, and a query key with one is not there. A number is written as JavaScript writes it (`42`, `-1.5`)
 */
export type ParamType = NumberConstructor | StringConstructor | readonly string[]

/** What a value of type `T` ({@link ParamType}) is: `number`, the list's union, else `string` */
export type ParamValue<T> = T extends NumberConstructor ? number : T extends readonly (infer V)[] ? V : string

/**
 * A route: its path pattern (`'/shop/:id'`), or with `params` the types of its params
 * (`{ path: '/shop/:id', params: { id: Number } }`; a `:name` or `:name?` param's, the others are text)
 */
export type RouteDefinition = string | { readonly path: string; readonly params?: Readonly<Record<string, ParamType>> }

/** A route table: each route's name and its definition (`{ product: '/shop/:id' }`) */
export type RouteTable = Readonly<Record<string, RouteDefinition>>

/** Params of a route nothing types: any name, each a string */
export type RouteParams = Record<string, string | undefined>

/** Params given to a route nothing types (`href`, `navigate`): any name, a number written as text */
export type AnyParams = Record<string, string | number | undefined>

/** A pattern's segments */
type Segments<P extends string> = P extends `${infer Head}/${infer Rest}` ? Head | Segments<Rest> : P
/** A param segment's name with its modifier (`id`, `page?`, `rest*`) */
type ParamSegment<P extends string> = Segments<P> extends infer S ? (S extends `:${infer N}` ? N : never) : never
/** A param's name without its modifier */
type ParamKey<S> = S extends `${infer N}?` | `${infer N}*` | `${infer N}+` ? N : S
/** `?` and `*` params may be left out */
type Optional<S> = S extends `${string}?` | `${string}*` ? true : false

/** A definition's pattern, and the types of its params */
type PathOf<R> = R extends { readonly path: infer P extends string } ? P : R extends string ? R : never
type TypesOf<R> = R extends { readonly params: infer T } ? T : {}
/** What the param of segment `S` holds */
type SegmentValue<S, T> = ParamKey<S> extends keyof T ? ParamValue<T[ParamKey<S>]> : string

/**
 * The params of a route, from its pattern's text and its params' types: `ParamsOf<'/shop/:id/reviews/:page?'>` is
 * `{ id: string; page?: string }`, with `{ path, params: { id: Number } }` `{ id: number; … }`. `:name` and `:name+`
 * are required, `:name?` and `:name*` optional; a `*` or `+` param holds its segments joined with `/`. A pattern that
 * is only a `string` takes any params
 */
export type ParamsOf<R extends RouteDefinition> =
  string extends PathOf<R>
    ? RouteParams
    : Flat<
        {
          [S in ParamSegment<PathOf<R>> as Optional<S> extends true ? never : ParamKey<S>]: SegmentValue<S, TypesOf<R>>
        } & {
          [S in ParamSegment<PathOf<R>> as Optional<S> extends true ? ParamKey<S> : never]?: SegmentValue<S, TypesOf<R>>
        }
      >

/** One object type from an intersection (modifiers kept) */
type Flat<T> = { [K in keyof T]: T[K] }

/** The params to give for a route whose match has `P`: as they are, or any when nothing types them */
export type GivenParams<P> = string extends keyof P ? AnyParams : P

/** The params argument: optional when no param is required */
export type ParamArgs<P> = {} extends P ? [params?: GivenParams<P>] : [params: GivenParams<P>]

/** A params prop: optional when no param is required */
type ParamsProp<P> = {} extends P ? { params?: P } : { params: P }

/**
 * A link's params by its `to` (the bindings' `HelmLink`): a name of the link's table takes that route's params,
 * an `'app:name'` that `MarinerRoutes` declares takes its own, any other `'app:name'` or a URL takes any. Anything
 * else is no target (`to: never`)
 */
export type LinkParams<T extends RouteTable, K extends string> = K extends keyof T
  ? ParamsProp<ParamsOf<T[K]>>
  : K extends keyof MarinerRoutes
    ? ParamsProp<MarinerRoutes[K]>
    : K extends `${string}:${string}` | `/${string}`
      ? { params?: AnyParams }
      : { to: never }

/** `N` unless `MarinerRoutes` declares it: a declared name takes its declared params, never others */
export type UndeclaredRoute<N extends string> = N extends keyof MarinerRoutes ? never : N

/** What a loader gets: the route's params, the URL being navigated to, and the navigation's signal (aborted when a newer navigation starts) */
export type LoaderContext<P = RouteParams> = { params: P; url: URL; signal: AbortSignal }

/** What each route's loader returns, by name (`D` of {@link Loaders}): any value, or a promise of it */
export type LoaderResults<T extends RouteTable> = { [N in keyof T]?: unknown }

/**
 * The loaders of a table's routes, by name (`defineRoutes(table, { load: { product: ({ params }) => … } })`): each
 * gets its route's params, and returns `D[N]`. Mapped over `D`, so TypeScript infers what each returns
 */
export type Loaders<T extends RouteTable, D = LoaderResults<T>> = {
  readonly [N in keyof D]: N extends keyof T ? (context: LoaderContext<ParamsOf<T[N]>>) => D[N] : never
}

/** What the loader of route `N` resolves with */
type DataOf<D, N> = N extends keyof D ? Awaited<D[N]> : undefined

/**
 * A URL matched by a table: the route's `name`, its `params` (decoded), the URL's `search` (`''` or `?…`) and what
 * the route's loader gave for this navigation (`undefined` without a loader, before it resolved, or when it failed).
 * A union by `name`: narrow on it to get the route's params. `L`: what the loaders return, by route name
 */
export type RouteMatch<T extends RouteTable = RouteTable, L = {}> = {
  [N in keyof T & string]: {
    readonly name: N
    readonly params: ParamsOf<T[N]>
    readonly search: string
    readonly data: DataOf<L, N> | undefined
  }
}[keyof T & string]

/** `defineRoutes`' options: a loader per route name, run before a navigation to it commits */
export type RoutesOptions<T extends RouteTable, D = LoaderResults<T>> = { load?: Loaders<T, D> }

/**
 * An app's route table, registered with Helm (`defineRoutes`): its URLs (`href`), what a URL matches
 * (`match`), and the page's current match (`current`, `subscribe`). Patterns match the path under the page base.
 * `L`: what its loaders return, by route name
 */
export type Routes<T extends RouteTable = RouteTable, L = {}> = {
  /** The app the table belongs to; null: the page (unattributed until a binding of an app subscribes to it) */
  readonly app: string | null
  readonly names: readonly (keyof T & string)[]
  readonly table: T
  /** The URL of route `name` with `params`, under the page base (`/app/shop/42`) */
  href<N extends keyof T & string>(name: N, ...params: ParamArgs<ParamsOf<T[N]>>): string
  /** What `url` (a URL, or a path resolved against the page's) matches, without data; null: none of the table's routes */
  match(url: string | URL): RouteMatch<T, L> | null
  /**
   * What the page's URL matches now (the same object until it changes). Inside a Lighthouse `computed` or `effect`,
   * a dependency: it runs again when the match changes
   */
  current(): RouteMatch<T, L> | null
  /**
   * Calls `fn` with the current match at once, then each time it changes (another route, other params, search or
   * data; not when the page's URL changes to one that matches the same). While subscribed, the app is live: the
   * Helm handles navigations to its routes. `fn` may return a promise: a navigation's commit waits for it
   * (up to half a second), as for an app saying it rendered
   */
  subscribe(fn: (match: RouteMatch<T, L> | null) => unknown): Stop
}

/** How a navigation moves through the history: a new entry, the current one replaced, or back/forward */
export type NavigationType = 'push' | 'replace' | 'traverse'

/**
 * The page's current URL as Helm committed it. `path`: the path under the page base (`/`-rooted), null
 * outside it; `index`: the history entry's; `type`: how the page got there (`load`: the page's first URL, or one
 * Helm followed without handling it)
 */
export type Route = {
  readonly href: string
  readonly path: string | null
  readonly search: string
  readonly index: number
  readonly type: NavigationType | 'load'
}

/** `navigate`'s options: replace the current entry, `state` for this app in the new entry, `info` for the guards */
export type NavigateOptions = { replace?: boolean; state?: unknown; info?: unknown }

/** `ask`'s options: the navigation the guards are asked about would replace the entry; `info` for them */
export type AskOptions = { replace?: boolean; info?: unknown }

/** What `navigate` returns: `committed` when the apps got the new route, `finished` after they rendered it (both reject when it was aborted or refused) */
export type NavigationResult = { committed: Promise<Route>; finished: Promise<Route> }

/** Where `navigate` goes: a URL, or a function of the URL current when the navigation starts */
export type NavigateTarget = string | URL | ((url: URL) => string | URL)

/** `navigate`'s options for a declared route: its params, optional when it requires none */
type NamedOptions<P> = {} extends P
  ? [options?: NavigateOptions & { params?: P }]
  : [options: NavigateOptions & { params: P }]

/**
 * Navigates the page: to a URL (resolved against the current one), to a function of the current URL, or to a
 * route `'app:name'` with `options.params` (`helm('app:name').navigate(params, options)`'s shortcut). Calls made in
 * one task are one navigation and one history entry (a push unless every call asked to replace; functions applied
 * in order). A URL no live app's route matches is a normal page load
 */
export type Navigate = {
  <K extends keyof MarinerRoutes>(to: K, ...options: NamedOptions<MarinerRoutes[K]>): NavigationResult
  <K extends string>(
    to: UndeclaredRoute<K> | URL | ((url: URL) => string | URL),
    options?: NavigateOptions & { params?: AnyParams },
  ): NavigationResult
}

/**
 * The URL of another app's route, `'app:name'`, under the page base (`helm('app:name').href(params)`'s shortcut).
 * Throws when no table on the page has it
 */
export type Href = {
  <K extends keyof MarinerRoutes>(name: K, ...params: ParamArgs<MarinerRoutes[K]>): string
  <K extends string>(name: UndeclaredRoute<K>, params?: AnyParams): string
}

/**
 * Where the page is, as a route's handle reads it (`helm('orders:order').get()`): the route's `params` (decoded),
 * and `data`, what its loader gave for the page's URL (a `defineRoutes` table's loader, once it resolved; undefined
 * without one)
 */
export type HandleMatch<P = RouteParams> = { readonly params: P; readonly data?: unknown }

/** A route handle's `navigate`: its params (optional when it requires none), then `navigate`'s options */
export type HandleNavigateArgs<P> = {} extends P
  ? [params?: GivenParams<P>, options?: NavigateOptions]
  : [params: GivenParams<P>, options?: NavigateOptions]

/**
 * One route of any app, by its `'app:name'` key (`helm('orders:order')`, from any app): its URL (`href`), a
 * navigation to it (`navigate`), and whether the page is at it, read like a Lighthouse beacon: `get()` (a
 * dependency inside a Lighthouse `computed` or `effect`) and `peek()` give `{ params, data? }` while the page's URL
 * is that route (its table's most specific match), else null; `subscribe(fn)` calls `fn` at once, then after each
 * change (the same object while the params and data are equal; another app's navigation elsewhere calls nothing).
 * Typed by `MarinerRoutes`.
 *
 * The route is found by name when it is used, as `href('app:name')` finds it: among the app's registered tables,
 * else the page's import map's (an app not on the page: `href` is built, `navigate` loads the page, `get()` reads its
 * pattern). A name no table on the page has: `pattern` undefined, `get()` null, `href` and `navigate` throw. A
 * subscription never makes the route's app live (only its own does)
 */
export type RouteHandle<P = RouteParams> = {
  /** `'app:name'` */
  readonly key: string
  /** The app whose route it is */
  readonly app: string
  /** The route's name in its app's table */
  readonly name: string
  /** Its pattern (from the app's table, or the import map's), under the router's base; undefined: unknown here */
  readonly pattern: string | undefined
  /** Its URL with `params`, under the page base; throws when no table on the page has the route */
  href(...params: ParamArgs<P>): string
  /** Navigates there (as the app the handle is attributed to), as `navigate('app:name', { params, …options })` */
  navigate(...args: HandleNavigateArgs<P>): NavigationResult
  get(): HandleMatch<P> | null
  peek(): HandleMatch<P> | null
  /**
   * `fn` with the route's match at once, then after each change, until the returned function is called. `fn` may
   * return a promise: a navigation's commit waits for it (up to half a second), as for an app saying it rendered
   */
  subscribe(fn: (match: HandleMatch<P> | null) => unknown): Stop
}

/** The query keys an app owns, each with what it holds (`{ color: ['red', 'blue'], page: Number, q: String }`) */
export type QueryKeys = Readonly<Record<string, ParamType>>

/** The values of an app's query keys in the page's URL: a key the URL does not have, or whose value does not fit, is not there */
export type QueryValues<K extends QueryKeys = QueryKeys> = { readonly [N in keyof K]?: ParamValue<K[N]> }

/** Values for an app's query keys (`set`, `href`): `undefined` and `null` take the key out of the URL */
export type QueryInput<K extends QueryKeys = QueryKeys> = { readonly [N in keyof K]?: ParamValue<K[N]> | null }

/**
 * The query keys an app owns (`defineQuery({ page: Number })`), read like a beacon: `get()` (a dependency inside a
 * Lighthouse `computed` or `effect`) and `peek()` give their values in the page's URL, the same object until one of
 * them changes; `subscribe(fn)` calls `fn` at once, then after each change. While subscribed, the app is live, and a
 * navigation that changes only such keys is Helm's wherever the page is. Every other key of the URL is left as it is
 */
export type Query<K extends QueryKeys = QueryKeys> = {
  /** The app the keys belong to; null: the page */
  readonly app: string | null
  readonly keys: K
  get(): QueryValues<K>
  peek(): QueryValues<K>
  /** `fn` may return a promise: a navigation's commit waits for it (up to half a second), as for an app saying it rendered */
  subscribe(fn: (values: QueryValues<K>) => unknown): Stop
  /**
   * Changes the keys given (the app's others stay, as do every other app's): a navigation of the page to the same path,
   * a new history entry unless `replace`. The page stays where it is: no scroll, no focus change, no announcement, no
   * View Transition. Calls in one task are one navigation. Throws for a key the app did not declare or a value that
   * does not fit
   */
  set(values: QueryInput<K>, options?: Pick<NavigateOptions, 'replace' | 'info'>): NavigationResult
  /** The page's URL with the keys changed so, for a link (a plain link scrolls, as any other) */
  href(values: QueryInput<K>): string
}

/**
 * A navigation a guard is asked about. `app`: the app that started it (null: the page, the user's back/forward, a
 * link outside any island). `cancelable`: whether the browser lets it be refused before the URL changes; when it is
 * not (a back/forward the browser does not let the page cancel), a refusal moves back to the entry it left.
 * `leaving`: whether it changes the match of the guard's own app (another route, other params, none)
 */
export type PendingNavigation = {
  readonly from: URL
  readonly to: URL
  readonly type: NavigationType
  readonly app: string | null
  readonly info: unknown
  readonly signal: AbortSignal
  readonly cancelable: boolean
  readonly leaving: boolean
}

/** Asked before a navigation Helm handles: `false` (or a promise of it) refuses it, anything else lets it go on */
export type Guard = (navigation: PendingNavigation) => boolean | void | Promise<boolean | void>

/**
 * `mariner-helm:navigate`'s detail, dispatched on `document` after a navigation: its URLs, type, starting app and
 * duration
 */
export type NavigateDetail = { from: string; to: string; type: NavigationType; app: string | null; ms: number }

/**
 * A registered table, as `inspect()` sees it: its app, whether the app is live, each route's pattern. `fromMap`: a
 * table the page's import map named (`window.__MARINER__.helm.routes`, from the app's manifest), for `href` alone:
 * never matched, never live, without the routes the app registers itself
 */
export type RouteTableInfo = {
  app: string | null
  live: boolean
  routes: Readonly<Record<string, string>>
  fromMap?: true
}

/** A live app's match of the page's URL, in `inspect()` */
export type RouteMatchInfo = { app: string | null; name: string; params: Readonly<Record<string, string | number>> }

/** How a navigation ended: committed, aborted (a newer one started, or the browser stopped it), refused by a guard, or failed */
export type NavigationStatus = 'committed' | 'aborted' | 'refused' | 'failed'

/** A navigation in `inspect()`'s log: `refusedBy` the app whose guard refused it, `ms` how long it took, `at` when it ended */
export type NavigationEntry = {
  from: string
  to: string
  type: NavigationType
  app: string | null
  status: NavigationStatus
  refusedBy?: string | null
  ms: number
  at: number
}

/**
 * What `inspect()` gives (the overlay, tests): the registered tables, each live app's match, the last 50 navigations
 * (oldest first), and `subscribe(listener)`, called after each navigation and each table or liveness change
 */
export type HelmInspector = {
  tables(): RouteTableInfo[]
  matches(): RouteMatchInfo[]
  log(): NavigationEntry[]
  subscribe(listener: () => void): Stop
}

/**
 * Helm as one app (or the page) uses it: `mariner-fe/helm`'s functions are the page's (unattributed),
 * `forApp(app)` gives the same attributed to `app` (its tables, guards, subscriptions and navigations: their errors,
 * `inspect()`, the `mariner-helm:navigate` detail)
 */
export type Helm = {
  /** The app this is attributed to; null: the page */
  readonly app: string | null
  /**
   * Defines the app's routes where they are owned: registers the table and returns it typed (`{ shop: '/shop',
   * product: '/shop/:id' }`, or `{ path: '/shop/:id', params: { id: Number } }` for params that are no plain text).
   * Its routes match (and its `href`s are built) under the page base. `options.load`: a loader per route name. Type
   * generation declares them for the other apps (`MarinerRoutes`)
   */
  defineRoutes<const T extends RouteTable, L extends LoaderResults<T> = {}>(
    table: T,
    options?: RoutesOptions<T, L>,
  ): Routes<T, L>
  /** Declares the query keys the app owns (see {@link Query}); `sail check` reports another app declaring one too */
  defineQuery<const K extends QueryKeys>(keys: K): Query<K>
  /**
   * The route `'app:name'` from any app (see {@link RouteHandle}): its `href`, `navigate` (as this app) and its
   * match, `get`/`peek`/`subscribe`. One handle per app and key; never throws but for a key that is not
   * `'app:name'`. Typed by `MarinerRoutes`; any other name takes explicit params (`helm<{ id: string }>(key)`)
   */
  helm<K extends keyof MarinerRoutes>(key: K): RouteHandle<MarinerRoutes[K]>
  helm<P = RouteParams, K extends string = string>(key: UndeclaredRoute<K>): RouteHandle<P>
  /** Registers a table for the app at run time: a plain one, or a `Routes` defined unattributed (it becomes the app's) */
  register<const T extends RouteTable, L = {}>(table: T | Routes<T, L>): Routes<T, L>
  navigate: Navigate
  href: Href
  /** Adds a guard, attributed to the app, until the returned function is called */
  addGuard(guard: Guard): Stop
  /** Calls `fn` with the page's route at once, then after each change; while subscribed, the app is live (see {@link Routes.subscribe}) */
  subscribe(fn: (route: Route) => unknown): Stop
  /** The page's route now: inside a Lighthouse `computed` or `effect`, a dependency */
  route(): Route
  /** The `state` this app's `navigate` gave the current history entry, if any */
  state(): unknown
  /**
   * Sets this app's state in the current history entry without a navigation (`undefined` removes it). Each app has
   * its own: another app's `navigate` or `setState` never overwrites it
   */
  setState(state: unknown): void
  /**
   * Moves `delta` entries through the page's history (back: -1), as the browser's back and forward do: the guards
   * are asked when a live app's route is involved. Its promises are the traversal's (resolved as the browser did it
   * when Helm does not handle it); `delta` 0 resolves with the current route at once
   */
  go(delta: number): NavigationResult
  /**
   * Asks the page's guards about a navigation to `to` without starting it: true when they let it go (or Helm
   * would not handle it), false when one refused or a navigation started meanwhile. When they let it, this app's
   * next navigation there, from the same route, does not ask them again (a router's own guards asked first)
   */
  ask(to: string | URL, options?: AskOptions): Promise<boolean>
  /** Resolves with the page's route once no navigation is in progress or queued (at once when none is) */
  settled(): Promise<Route>
  /** What `url` (or a path resolved against the page's) matches among this app's tables, newest first; null: none */
  match(url: string | URL): { name: string; params: Record<string, string | number> } | null
  /** The page base: the prefix every app's routes are under (`''`: none) */
  readonly base: string
  /** Sets the page base for every app (`/app`; `''` or `/`: none): matches and `href`s follow at once */
  setBase(base: string): void
  inspect(): HelmInspector
  /**
   * @internal Server rendering (experimental), on the server only (`installServerRuntimes()`'s Helm; absent in the
   * browser): what the app's router prepared for the page view being rendered (the value its `serverRouter` preparer
   * gave), undefined when none
   */
  preparedRouter?(): unknown
  /**
   * @internal Server rendering (experimental), on the server only (`installServerRuntimes()`'s Helm; absent in the
   * browser): registers how the app's router prepares a page view (`prepareRoutes` runs it before the islands
   * render), from the module the call comes from
   */
  serverRouter?(preparer: RouterPreparer): void
}

/**
 * Server rendering (experimental): what an app's server render was given of Helm, in its state script's `seen`
 * (`serverValue(app, 'mariner:helm:data')`) and its `context` entry: where it rendered (the route's path under the
 * base, its search, the base), its own `defineRoutes` loaders' data and its router's hydration data. Only the app's
 * own: another app's routes had no data in its render. The browser's Helm takes the data while the page is where the
 * server rendered (no loader runs again for it), and takes the base when the page gives none
 */
export type HelmServerData = {
  /** The route's path under the base (`Route.path`; null: the URL is outside the base, or there was none) */
  path: string | null
  /** The URL's search (`?…`, or `''`) */
  search: string
  /** The page base it rendered under (`''`: none) */
  base: string
  /** Route name (of the app's own tables) → its loader's data for that URL (JSON) */
  loaded?: Record<string, unknown>
  /** The app's router's hydration data (React Router's `{ loaderData, actionData?, errors? }`) */
  router?: unknown
}

/**
 * @internal Server rendering (experimental): a router's preparation of one page view (`Helm.serverRouter`), run by
 * `prepareRoutes` before the islands render. `carried`: the hydration data an earlier call of the page view gave at
 * the same URL. It gives what `preparedRouter()` returns during the renders (`value`), the hydration data for the
 * browser (`data`, JSON), a redirect (every island of the app falls back), and whether a loader ran (`no-store`).
 * `submission`: the form the page answers (a `POST`), its headers the `request`'s: the matched route's action runs
 * first (`submitted`), its response's `Set-Cookie` values in `cookies`
 */
export type RouterPreparer = (context: {
  url: URL | undefined
  base: string
  signal: AbortSignal
  request?: Request
  carried?: unknown
  submission?: { body?: string | Uint8Array }
}) => Promise<{
  value?: unknown
  data?: unknown
  redirect?: string
  ran?: boolean
  submitted?: boolean
  cookies?: string[]
}>

/**
 * What the first copy of `mariner-fe/helm` to run installs at `globalThis[Symbol.for('mariner.helm')]`, and
 * every later copy uses instead of its own (one Helm per page, whatever bundled each app). `protocol`: what this
 * object offers; a copy expecting another one warns and keeps a Helm of its own that follows the page's
 * navigations without handling any. `version`: the mariner-fe version of the copy that installed it
 */
export type HelmRuntime = {
  readonly protocol: number
  readonly version: string
  /**
   * Helm attributed to `app` (null: the page), one object per app. `options.source`: the module the calls come from
   * (an app's server module passes its URL; a server's runtime keeps its route tables by it, the browser's ignores it)
   */
  forApp(app: string | null, options?: { source?: string }): Helm
  inspect(): HelmInspector
}
