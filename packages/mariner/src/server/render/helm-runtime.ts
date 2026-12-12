import { createRuntime as createHelm } from 'mariner-fe/helm'
import type {
  Helm,
  HelmRuntime,
  HelmServerData,
  LoaderContext,
  NavigateOptions,
  NavigateTarget,
  NavigationResult,
  Query,
  QueryInput,
  QueryKeys,
  Route,
  RouteHandle,
  RouterPreparer,
  Routes,
  RouteTable,
  Stop,
} from 'mariner-fe/helm'
import { createRuntime as createGraph } from 'mariner-fe/lighthouse'
import { HELM_DATA, HELM_PROTOCOL } from '../../helm/exports'
import type { HelmErrorInfo } from '../../navigator/types'
import { pathUnder, prefixOf, routeNotes } from '../helm/tables'
import type { HelmRoutes } from '../helm/types'
import type { Submission } from './call'
import { jsonLoss, sameValue } from './json'
import { development, renderScope, type RenderScope } from './scope'

// Server rendering (experimental): Helm on the server. In the browser a page has one Helm every microfrontend shares;
// on a server each app of a page view (`runRender`'s scope) has a Helm of its own, a server-mode runtime (no history,
// no listeners, no guards: a first load) at the page view's URL under its base, over a Lighthouse graph of its own:
// its own tables (replayed from the module the page view renders it with) and the map's tables of every app (the
// manifests' routes: `helm('orders:order').href()` works without orders' module). The route is the page's (the URL is
// the same for every app); the loaders' data is each app's own: `prepareRoutes` runs an app's `defineRoutes` loaders
// (and its router's preparation) before its islands render, and another app's route handle has no data on the server
// (`HelmServerData`, which the browser hydrates with). Its objects are stable (one per app and module, a `Routes` per
// table, a handle per app and key): what a module keeps at module scope works in every page view. A navigation while
// rendering to another URL is the island's redirect (it falls back; `renderRedirect`). No Node

type AnyLoader = (context: LoaderContext) => unknown

declare const __MARINER_VERSION__: string | undefined

/** The mariner-fe version (the runtime object's `version`, as the core's) */
const VERSION = typeof __MARINER_VERSION__ === 'string' ? __MARINER_VERSION__ : '0.0.0-dev'

/** An error of an app's Helm code on the server: on the console, as the core reports one without a document */
const report = (
  error: unknown,
  app: string | null,
  info: HelmErrorInfo,
  where: { route?: string; url?: string } = {},
) => console.error(`[mariner] helm: ${info} failed`, { app, ...where }, error)

/** An `'app:name'` route name (`runtime.ts` `NAME`) */
const NAME = /^[^\s/?#:]+:[^\s/?#:]+$/

/** A table as the process keeps it (`defineRoutes`, `register`) */
type Registration = {
  app: string | null
  /** The module it came from (a server module's URL); undefined: not said (`sail dev`, a library) */
  source?: string
  table: RouteTable
  load: Record<string, AnyLoader | undefined>
  /** The table in a Helm of its own, at no base (`prepareRoutes` matches a path under the page's base with it) */
  matcher: Routes
  /** The same table again from the same app and module (a table made in a render) replaces it */
  id: string
  /** What the app holds: its members act on the table in the page view being rendered */
  stable: Routes
}

/** One app's Helm in a page view */
type AppView = {
  app: string | null
  helm: HelmRuntime
  /** What the app's islands render with, and the browser gets (its state script, the context) */
  data: HelmServerData
  /** It came from the call's context as it is: not embedded again */
  carried: boolean
  /** A loader or a router's preparation ran for it */
  ran: boolean
  /** Each registration replayed in it: its `Routes` there */
  tables: Map<Registration, Routes>
  /** The query keys read in it, by the object a module declared them with */
  queries: WeakMap<QueryKeys, Query>
  /** The registry's version it replayed */
  version: number
  /** What its router prepared (`preparedRouter`) */
  router?: { value: unknown }
}

/** One page view's Helm */
type PageView = {
  /** The page's URL (`RenderScope.url`), absolute */
  url?: URL
  base: string
  path: string | null
  search: string
  sources: Record<string, string>
  state: Record<string, unknown>
  apps: Map<string | null, AppView>
  /** The apps `prepareRoutes` is preparing */
  preparing: Map<string, Promise<void>>
  /** A navigation (or a router's preparation) of an app outside its islands: every island of the app falls back */
  redirects: Map<string | null, string>
  /** The apps whose router ran an action for the page's form */
  submitted: Set<string>
  /** What those actions' responses set (`Set-Cookie` values) */
  cookies: string[]
  /** The apps whose data JSON could not keep (warned once per page view) */
  warned: Set<string>
}

/** A page view's Helm data by app, after its renders (`pageRoutes`) */
export type PageRoutes = {
  /** App → its data (for the next call's `context`) and whether the head embeds it (not as the context carried it) */
  apps: Record<string, { data: HelmServerData; changed: boolean }>
  /**
   * A loader or a router's preparation ran in this page view (this call, or an earlier one whose data it carries): the
   * page is per request
   */
  ran: boolean
}

/** The scoped Helm: Helm's runtime object (protocol 1) and what the renderers use of it */
export type ScopedHelm = HelmRuntime & {
  readonly scoped: true
  noteRoutes(routes: HelmRoutes | undefined): void
  prepareRoutes(options: PrepareRoutesOptions): Promise<void>
  /** `apps`: only those apps' (one app of a call, as its part of the page is given: calls per microfrontend) */
  pageRoutes(scope: RenderScope, apps?: readonly string[]): PageRoutes
  renderRedirect(app?: string | null): string | undefined
  /** The apps whose router ran an action for the page's form in the page view, and what its response set */
  submissions(scope: RenderScope): { apps: ReadonlySet<string>; cookies: readonly string[] } | undefined
  /**
   * Whether the app has a Helm in the page view of `scope`: it has routes there, or something it rendered read a route
   * (a render cache's check: such a render depends on the page's URL)
   */
  usesRoutes(scope: RenderScope, app: string): boolean
}

/**
 * `prepareRoutes`' options: the apps to prepare, the call's signal, the page's request (a router's preparation), and
 * the form the page answers (`submissionOf`): the action of the router's matched route runs first
 */
export type PrepareRoutesOptions = {
  apps: readonly string[]
  signal?: AbortSignal
  request?: Request
  submission?: Submission
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A navigation's result that never commits (a server has no page to move), quietly rejected */
const refused = (reason: unknown): NavigationResult => {
  const result = Promise.reject(reason as Error)
  result.catch(() => {})
  return { committed: result, finished: result }
}

/** A navigation's result already settled at the route */
const stayed = (route: Route): NavigationResult => ({
  committed: Promise.resolve(route),
  finished: Promise.resolve(route),
})

/** Waits for `promise`, at most until the signal aborts */
const within = <T>(signal: AbortSignal | undefined, promise: Promise<T>) =>
  !signal
    ? promise
    : new Promise<T>((resolve, reject) => {
        if (signal.aborted) return reject(signal.reason as Error)
        signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
        promise.then(resolve, reject)
      })

/** A table as text: its patterns and its params' types (`Number`, which JSON leaves out, by its name) */
const tableText = (source: string | undefined, table: RouteTable) =>
  JSON.stringify([source ?? null, table], (_, value: unknown) => (typeof value === 'function' ? value.name : value))

/**
 * A server's Helm runtime: a server-mode Helm per app of a page view (`runRender`'s scope) over a Lighthouse graph of
 * its own, the tables kept for the process by the app and module they came from and replayed in each page view from
 * the module the page view renders the app with, stable objects over them
 */
export const createScopedHelm = (): ScopedHelm => {
  /** The apps' routes as the page's import map notes them (`noteRoutes`) */
  let noted: HelmRoutes = {}
  let notes = routeNotes(noted)
  const registry: Registration[] = []
  /** Bumped on each registration: a page view's app replays what it has not */
  let version = 0
  const byStable = new WeakMap<Routes, Registration>()
  const preparers = new Map<string, { app: string; source?: string; preparer: RouterPreparer }>()
  const views = new WeakMap<RenderScope, PageView>()
  /** An island's redirect (`renderIsland`'s scope) */
  const islandRedirects = new WeakMap<RenderScope, string>()
  const apis = new Map<string, Helm>()
  /** By app, then key: a lookup per `helm(key)` call, no string made to find it */
  const handles = new Map<string | null, Map<string, RouteHandle>>()
  const warned = new Set<string>()
  /** The process's own Helm: what is used outside any page view (no URL, every table) */
  let outside: AppView | undefined

  const warn = (id: string, message: string, always = false, seen = warned) => {
    if (seen.has(id) || !(always || development())) return
    seen.add(id)
    console.warn(`[mariner] helm: ${message}`)
  }

  const viewOf = (scope: RenderScope) => {
    let view = views.get(scope)
    if (!view) {
      let url: URL | undefined
      try {
        url = scope.url ? new URL(scope.url) : undefined
      } catch {
        url = undefined
      }
      const base = prefixOf(scope.base)
      view = {
        ...(url && { url }),
        base,
        path: url ? pathUnder(base, url.pathname) : null,
        search: url?.search ?? '',
        sources: scope.sources ?? {},
        state: scope.state ?? {},
        apps: new Map(),
        preparing: new Map(),
        redirects: new Map(),
        submitted: new Set(),
        cookies: [],
        warned: new Set(),
      }
      views.set(scope, view)
    }
    return view
  }

  /** What the page view's earlier calls carried for the app, when it rendered at this URL and base */
  const carriedData = (view: PageView, app: string | null) => {
    const carried = app === null ? undefined : view.state[app]
    const data = isRecord(carried) ? carried[HELM_DATA] : undefined
    return isRecord(data) && data.path === view.path && data.search === view.search && data.base === view.base
      ? (data as HelmServerData)
      : undefined
  }

  /** A Helm of no page view, at no URL or base */
  const loose = () => {
    const graph = createGraph()
    return createHelm({ server: { base: '' }, lighthouse: (one) => graph.forApp(one) })
  }

  /** A Helm for one app (null: the process's, outside a page view) at the page view's URL, holding `data` */
  const makeView = (app: string | null, view: PageView | undefined, data: HelmServerData, carried: boolean) => {
    const graph = createGraph()
    const helm = createHelm({
      server: { ...(view?.url && { url: view.url.href }), base: view?.base ?? '', ...notes, data },
      lighthouse: (one) => graph.forApp(one),
    })
    const made: AppView = {
      app,
      helm,
      data,
      carried,
      ran: false,
      tables: new Map(),
      queries: new WeakMap(),
      version: -1,
    }
    return made
  }

  /** The registrations an app replays in a page view: its own, from the module the page view renders it with */
  const replayed = (view: PageView | undefined, app: string | null, registration: Registration) => {
    if (!view) return true
    if (registration.app !== app) return false
    const source = app === null ? undefined : view.sources[app]
    return registration.source === undefined || source === undefined || registration.source === source
  }

  /** The app's view replays the registrations made since it last did (a table defined during a render too) */
  const sync = (one: AppView, view: PageView | undefined) => {
    if (one.version === version) return one
    one.version = version
    for (const registration of registry) {
      if (!one.tables.has(registration) && replayed(view, one.app, registration)) replay(one, registration)
    }
    return one
  }

  const replay = (one: AppView, registration: Registration) => {
    const routes = one.helm
      .forApp(registration.app)
      .defineRoutes(registration.table, { load: registration.load as Record<string, never> })
    one.tables.set(registration, routes)
    return routes
  }

  /** The app's view in a page view, made on first use (from the context's data when it rendered at this URL) */
  const appViewOf = (view: PageView, app: string | null, data?: HelmServerData, ran = false) => {
    let one = view.apps.get(app)
    if (!one) {
      const carried = data ? undefined : carriedData(view, app)
      one = makeView(app, view, data ?? carried ?? { path: view.path, search: view.search, base: view.base }, !!carried)
      one.ran = ran
      view.apps.set(app, one)
    }
    return sync(one, view)
  }

  const outsideView = () =>
    sync((outside ??= makeView(null, undefined, { path: null, search: '', base: '' }, false)), undefined)

  /**
   * The Helm a call of `app` acts on: in an island (`renderIsland`) its app's, else in a page view (`runRender`) the
   * caller's; outside one, the process's
   */
  const current = (app: string | null): { one: AppView; view?: PageView; scope?: RenderScope } => {
    const scope = renderScope()
    if (!scope) return { one: outsideView() }
    const page = scope.parent ?? scope
    const view = viewOf(page)
    return { one: appViewOf(view, scope.island?.app ?? app), view, scope }
  }

  /**
   * The table's `Routes` in the page view being rendered: its app's Helm there (its data its own; another app's table
   * the island holds is its app's, replayed there when it was not)
   */
  const routesIn = (registration: Registration) => {
    const { one, view } = current(registration.app)
    const own = view && one.app !== registration.app ? appViewOf(view, registration.app) : one
    return own.tables.get(registration) ?? replay(own, registration)
  }

  const stableRoutes = (registration: Registration): Routes => {
    const routes = {
      get app() {
        return registration.app
      },
      names: Object.keys(registration.table),
      table: registration.table,
      href: (name: string, params?: Record<string, string>) => routesIn(registration).href(name as never, params),
      match: (url: string | URL) => routesIn(registration).match(url),
      current: () => routesIn(registration).current(),
      // A server render renders the match once: called now, nothing to end
      subscribe(fn: (match: unknown) => unknown): Stop {
        call(fn, routesIn(registration).current(), registration.app)
        return () => {}
      },
    } as unknown as Routes
    byStable.set(routes, registration)
    return routes
  }

  /**
   * An app's query keys: their values in the URL of the page view being rendered. Setting them there is a navigation
   * (the island's redirect, when it changes the URL)
   */
  const stableQuery = (app: string | null, keys: QueryKeys): Query => {
    const now = () => {
      const { one } = current(app)
      let query = one.queries.get(keys)
      if (!query) one.queries.set(keys, (query = one.helm.forApp(app).defineQuery(keys)))
      return query
    }
    // Their types checked now (a bad one throws, as in the browser), in a Helm of no page view
    loose().forApp(app).defineQuery(keys)
    return {
      app,
      keys,
      get: () => now().get(),
      peek: () => now().peek(),
      subscribe(fn): Stop {
        call(fn, now().peek(), app)
        return () => {}
      },
      set: (values: QueryInput, options) => navigate(app, now().href(values), options),
      href: (values: QueryInput) => now().href(values),
    }
  }

  /** Calls a subscriber once (a server render), its error reported as the app's */
  const call = (fn: (value: never) => unknown, value: unknown, app: string | null) => {
    try {
      ;(fn as (value: unknown) => unknown)(value)
    } catch (error) {
      report(error, app, 'subscriber')
    }
  }

  /**
   * Keeps a table for the process: the same table from the same app and module again replaces its loaders (a table
   * made in each render). Without a module (`sail dev`), a table naming a route an earlier one of the app names
   * replaces it (the module ran again)
   */
  const register = (
    app: string | null,
    source: string | undefined,
    table: RouteTable,
    load: Record<string, AnyLoader | undefined> = {},
  ) => {
    const id = tableText(source, table)
    const same = registry.find((one) => one.app === app && one.id === id)
    if (same) {
      same.load = load
      return same
    }
    if (source === undefined) {
      const names = Object.keys(table)
      for (let i = registry.length - 1; i >= 0; i--) {
        const one = registry[i]!
        if (one.app === app && one.source === undefined && Object.keys(one.table).some((name) => names.includes(name)))
          registry.splice(i, 1)
      }
    }
    // Its patterns checked now (a bad one throws, as in the browser), matched without a base
    const matcher = loose().forApp(app).defineRoutes(table)
    const registration = { app, table, load, matcher, id } as Registration
    if (source !== undefined) registration.source = source
    registration.stable = stableRoutes(registration)
    registry.push(registration)
    version++
    return registration
  }

  /** `app`'s Helm in the Helm being rendered (the core's, attributed) */
  const helmNow = (app: string | null) => current(app).one.helm.forApp(app)

  /** Where the page is in the Helm being rendered */
  const routeNow = (app: string | null) => helmNow(app).route()

  /**
   * A navigation while rendering: to the URL the page is at (path and search), nothing; to another, the island's
   * redirect (its render falls back, `RenderedIsland.redirect` names the URL) and nothing commits. Outside a render,
   * no page to navigate
   */
  const navigate = (app: string | null, to: NavigateTarget, options: NavigateOptions & { params?: object } = {}) => {
    const { one, view, scope } = current(app)
    if (!view || !scope) throw new Error('mariner helm: no page to navigate (outside a server render)')
    const route = one.helm.forApp(app).route()
    const from = new URL(route.href || 'http://localhost/')
    let target: URL
    try {
      target =
        typeof to === 'string' && NAME.test(to)
          ? new URL(one.helm.forApp(app).href(to as never, options.params as never), from)
          : new URL(typeof to === 'function' ? to(new URL(from)) : to, from)
    } catch (error) {
      report(error, app, 'navigate')
      return refused(error)
    }
    if (target.pathname === from.pathname && target.search === from.search) return stayed(route)
    const redirect = view.url ? target.href : `${target.pathname}${target.search}${target.hash}`
    if (scope.island) islandRedirects.set(scope, redirect)
    else view.redirects.set(app, redirect)
    return refused(
      new DOMException(`mariner helm: a redirect to ${redirect} while rendering on the server`, 'AbortError'),
    )
  }

  /** A route handle for every page view: each call acts on the handle in the Helm being rendered */
  const handleOf = (app: string | null, key: string): RouteHandle => {
    let ofApp = handles.get(app)
    let handle = ofApp?.get(key)
    if (handle) return handle
    if (!NAME.test(key)) throw new Error(`mariner helm: "${key}" is not a route key ('app:name')`)
    const now = () => helmNow(app).helm(key)
    const at = key.indexOf(':')
    handle = {
      key,
      app: key.slice(0, at),
      name: key.slice(at + 1),
      get pattern() {
        return now().pattern
      },
      href: (params?: Record<string, string>) => now().href(params as never),
      navigate: (params?: Record<string, string>, options?: NavigateOptions) =>
        navigate(app, key, { ...options, ...(params && { params }) }),
      get: () => now().get(),
      peek: () => now().peek(),
      subscribe(fn: (match: unknown) => unknown): Stop {
        call(fn, now().peek(), app)
        return () => {}
      },
    } as unknown as RouteHandle
    if (!ofApp) handles.set(app, (ofApp = new Map()))
    ofApp.set(key, handle)
    return handle
  }

  const forApp = (app: string | null, options?: { source?: string }): Helm => {
    const source = options?.source
    const id = JSON.stringify([app, source ?? null])
    let api = apis.get(id)
    if (api) return api
    api = {
      app,
      defineRoutes: (table: RouteTable, given?: { load?: Record<string, AnyLoader> }) =>
        register(app, source, table, given?.load).stable,
      defineQuery: (keys: QueryKeys) => stableQuery(app, keys),
      helm: (key: string) => handleOf(app, key),
      register: (table: RouteTable | Routes) => {
        const found = byStable.get(table as Routes)
        if (!found) return register(app, source, table as RouteTable).stable
        // A table defined unattributed becomes the app's (as in the browser)
        if (found.app !== app) {
          found.app = app
          version++
        }
        return found.stable
      },
      navigate: (to: NavigateTarget, given?: NavigateOptions & { params?: object }) => navigate(app, to, given),
      href: (key: string, params?: Record<string, string>) => helmNow(app).href(key as never, params as never),
      // No navigation on a server: nothing to guard
      addGuard: (): Stop => () => {},
      subscribe(fn: (route: Route) => unknown): Stop {
        call(fn, routeNow(app), app)
        return () => {}
      },
      route: () => routeNow(app),
      state: () => undefined,
      setState: () => {},
      go: () => stayed(routeNow(app)),
      ask: () => Promise.resolve(true),
      settled: () => Promise.resolve(routeNow(app)),
      match: (url: string | URL) => helmNow(app).match(url),
      get base() {
        return helmNow(app).base
      },
      setBase: () =>
        warn(
          'set-base',
          "setHelmBase() does nothing while rendering on the server: the page base is the render call's base",
        ),
      inspect: () => helmNow(app).inspect(),
      preparedRouter: () => current(app).one.router?.value,
      serverRouter: (preparer: RouterPreparer) => {
        if (app !== null)
          preparers.set(JSON.stringify([app, source ?? null]), { app, ...(source && { source }), preparer })
      },
    } as unknown as Helm
    apis.set(id, api)
    return api
  }

  /** The data JSON keeps of an app's loaders (a value it would change is left out, warned once per route) */
  const jsonSafe = (view: PageView, app: string, loaded: Record<string, unknown>) => {
    const kept: Record<string, unknown> = {}
    for (const [name, value] of Object.entries(loaded)) {
      const lost = jsonLoss(value)
      if (lost === undefined) kept[name] = value
      else
        warn(
          `json:${app}:${name}`,
          `${app}:${name}'s loader data is left out of the page: JSON does not keep ${lost} (the browser runs the loader again)`,
          true,
          view.warned,
        )
    }
    return kept
  }

  /**
   * A router's hydration data as JSON keeps it: React Router's `{ loaderData }`, each route's data that JSON would
   * change left out (warned once per route: the browser runs that loader again); TanStack Router's `{ matches }`, a
   * match whose loader data or `beforeLoad` context JSON would change sent as pending without it (the browser loads
   * it again), an error JSON cannot keep sent as a plain one
   */
  const routerSafe = (view: PageView, app: string, data: unknown) => {
    if (isRecord(data) && Array.isArray(data.matches))
      return { ...data, matches: data.matches.map(safeMatch(view, app)) }
    if (!isRecord(data) || !isRecord(data.loaderData)) return jsonLoss(data) === undefined ? data : undefined
    const kept = (values: Record<string, unknown>, what: string, then: string) => {
      const safe: Record<string, unknown> = {}
      for (const [route, value] of Object.entries(values)) {
        const lost = jsonLoss(value)
        if (lost === undefined) safe[route] = value
        else
          warn(
            `json:${app}:${what} ${route}`,
            `${app}'s route ${route}: its ${what} data is left out of the page: JSON does not keep ${lost} (${then})`,
            true,
            view.warned,
          )
      }
      return safe
    }
    const loaderData = kept(data.loaderData, 'loader', 'the browser runs the loader again')
    // What the form's action gave: the browser has no way to get it again
    const actionData = isRecord(data.actionData) && kept(data.actionData, 'action', 'the browser renders without it')
    const sent = { ...data, loaderData, ...(actionData && { actionData }) }
    // The errors its boundaries caught (React Router's serialized form): a thrown response's data JSON cannot keep
    // is left out of it (the boundary renders without it in the browser, a mismatch)
    if (!isRecord(data.errors)) return sent
    const errors: Record<string, unknown> = {}
    for (const [route, value] of Object.entries(data.errors)) {
      const lost = jsonLoss(value)
      if (lost === undefined) errors[route] = value
      else {
        warn(
          `json:${app}:error ${route}`,
          `${app}'s route ${route}: the error its boundary caught is sent without its data: JSON does not keep ${lost}`,
          true,
          view.warned,
        )
        errors[route] = isRecord(value) ? { ...value, data: null } : null
      }
    }
    return { ...sent, errors }
  }

  /** A TanStack Router match (its `dehydrateMatch` form) as JSON keeps it (see `routerSafe`) */
  const safeMatch = (view: PageView, app: string) => (match: unknown) => {
    if (!isRecord(match)) return match
    const route = typeof match.r === 'string' ? match.r : String(match.i)
    const lost = (['l', 'b'] as const)
      .filter((key) => key in match)
      .map((key) => [key, jsonLoss(match[key])] as const)
      .find(([, loss]) => loss !== undefined)
    let safe: Record<string, unknown> = match
    if (lost) {
      warn(
        `json:${app}:route ${route}`,
        `${app}'s route ${route}: its ${lost[0] === 'l' ? 'loader data' : 'beforeLoad context'} is left out of the page: JSON does not keep ${lost[1]} (the browser loads the route again)`,
        true,
        view.warned,
      )
      const { l: _l, b: _b, ...rest } = safe
      safe = { ...rest, s: 'pending' }
    }
    if ('e' in safe) {
      const loss = jsonLoss(safe.e)
      if (loss !== undefined) {
        warn(
          `json:${app}:error ${route}`,
          `${app}'s route ${route}: the error its error component shows is sent without its value: JSON does not keep ${loss}`,
          true,
          view.warned,
        )
        safe = { ...safe, e: { __type: 'Error', name: 'Error', message: 'An error JSON cannot carry' } }
      }
    }
    return safe
  }

  /**
   * Prepares an app for the page view: its data as an earlier call left it at this URL, else its `defineRoutes`
   * loaders whose route the URL matches (in parallel, with the signal; a failure is reported and the island renders
   * without that data, as the browser commits on one) and its router's preparation
   */
  const prepareApp = async (view: PageView, app: string, options: PrepareRoutesOptions) => {
    if (view.apps.has(app)) return
    const source = view.sources[app]
    // The app's router (React Router's server entry): its preparation for this URL
    let preparer: { preparer: RouterPreparer } | undefined
    // The last one that fits (the Map's order), found without copying the Map to an array
    for (const one of preparers.values()) {
      if (one.app === app && (one.source === undefined || source === undefined || one.source === source)) preparer = one
    }
    const prepareRouter = (carried?: unknown) =>
      within(
        options.signal,
        preparer!.preparer({
          url: view.url,
          base: view.base,
          signal: options.signal ?? new AbortController().signal,
          ...(options.request && { request: options.request }),
          ...(carried !== undefined && { carried }),
          ...(carried === undefined && options.submission && { submission: options.submission }),
        }),
      ).catch((error: unknown) => {
        if (!options.signal?.aborted) report(error, app, 'loader', { url: view.url?.href ?? '' })
        return undefined
      })
    // No table of its own, no router and no data an earlier call carried: no Helm for the app unless its code asks for
    // one while rendering (`current` makes it then, as it would be here). Most apps never do, and a Helm with its
    // Lighthouse graph is about 26 KB allocated per app and page view
    const carriedState = view.state[app]
    if (
      !preparer &&
      !(isRecord(carriedState) && isRecord(carriedState[HELM_DATA])) &&
      !registry.some((one) => replayed(view, app, one))
    ) {
      return
    }
    /** Where its router sends the page, and what its action did */
    const noted = (router: Awaited<ReturnType<RouterPreparer>> | undefined) => {
      if (router?.redirect) view.redirects.set(app, router.redirect)
      if (router?.submitted) view.submitted.add(app)
      if (router?.cookies) view.cookies.push(...router.cookies)
    }
    const carried = carriedData(view, app)
    if (carried) {
      // An earlier call's data: the router made from it (its loaders not run again)
      const one = appViewOf(view, app)
      if (!preparer) return
      const router = await prepareRouter(carried.router)
      noted(router)
      if (router) one.router = { value: router.value }
      return
    }
    const own = registry.filter((one) => replayed(view, app, one))
    const loaded: Record<string, unknown> = {}
    let ran = false
    const runs: Promise<unknown>[] = []
    // The path under the base, as each table matches it (most specific route first)
    const under =
      view.url && view.path !== null ? new URL(`${view.path}${view.search}`, 'http://localhost/') : undefined
    for (const registration of under ? own : []) {
      const found = registration.matcher.match(under!) as { name: string; params: Record<string, string> } | null
      const loader = found && registration.load[found.name]
      if (!found || !loader) continue
      ran = true
      const { name, params } = found
      runs.push(
        within(
          options.signal,
          Promise.resolve().then(() =>
            loader({ params, url: new URL(view.url!), signal: options.signal ?? new AbortController().signal }),
          ),
        ).then(
          (data) => {
            loaded[name] = data
          },
          (error: unknown) => {
            if (!options.signal?.aborted) report(error, app, 'loader', { route: name, url: view.url!.href })
          },
        ),
      )
    }
    let router: Awaited<ReturnType<RouterPreparer>> | undefined
    if (preparer) {
      runs.push(
        prepareRouter().then((result) => {
          router = result
        }),
      )
    }
    await Promise.all(runs)
    noted(router)
    const kept = jsonSafe(view, app, loaded)
    let routerData = router?.data === undefined ? undefined : routerSafe(view, app, router.data)
    // A form was given: whatever came of it (an action cut off by the timeout too), the page view's next call runs no
    // action
    if (preparer && options.submission) routerData ??= { loaderData: {} }
    const data: HelmServerData = {
      path: view.path,
      search: view.search,
      base: view.base,
      ...(Object.keys(kept).length > 0 && { loaded: kept }),
      ...(routerData !== undefined && { router: routerData }),
    }
    // Made with the data: its tables take it when they are replayed (the browser's restore)
    const one = appViewOf(view, app, data, ran || router?.ran === true)
    if (router) one.router = { value: router.value }
  }

  /**
   * Runs before the islands render, inside the page view's `runRender` (the renderers call it): each app's
   * preparation, on its own (an app never waits for another's, nor sees its data)
   */
  const prepareRoutes = async (options: PrepareRoutesOptions) => {
    const scope = renderScope()
    if (!scope) throw new Error('prepareRoutes runs inside runRender (the page view it prepares)')
    const view = viewOf(scope.parent ?? scope)
    const waits: Promise<void>[] = []
    for (const app of new Set(options.apps)) {
      let preparing = view.preparing.get(app)
      if (!preparing) view.preparing.set(app, (preparing = prepareApp(view, app, options)))
      waits.push(preparing)
    }
    await Promise.all(waits)
  }

  const pageRoutes = (scope: RenderScope, only?: readonly string[]): PageRoutes => {
    const page = scope.parent ?? scope
    const view = views.get(page)
    const apps: PageRoutes['apps'] = {}
    const asked = (app: string | null) => app !== null && (!only || only.includes(app))
    // Data a loader gave (in this call or an earlier one of the page view): the page is this request's. TanStack
    // Router's data is every match the browser hydrates from: a loader's only when a match holds its data or error
    const loaded = (data: HelmServerData) =>
      data.loaded !== undefined ||
      (isRecord(data.router) && Array.isArray(data.router.matches)
        ? data.router.matches.some((match) => isRecord(match) && ('l' in match || 'e' in match))
        : data.router !== undefined)
    let ran = false
    // An app no call of this page view touched Helm for: what it carried, carried on
    for (const [app, carried] of Object.entries(page.state ?? {})) {
      const data = isRecord(carried) ? carried[HELM_DATA] : undefined
      if (!asked(app) || !isRecord(data) || view?.apps.has(app)) continue
      apps[app] = { data: data as HelmServerData, changed: false }
      ran ||= loaded(data as HelmServerData)
    }
    for (const [app, one] of view?.apps ?? []) {
      // An app with no table of its own: nothing of Helm's for its page (another app's route has no data there)
      if (!asked(app) || app === null || (one.tables.size === 0 && !loaded(one.data) && !one.carried)) continue
      ran ||= one.ran || loaded(one.data)
      const carried = isRecord(page.state?.[app]) ? page.state[app][HELM_DATA] : undefined
      apps[app] = { data: one.data, changed: !one.carried && !sameValue(carried, one.data) }
    }
    return { apps, ran }
  }

  /** The redirect of the island being rendered (else of its app's preparation or a navigation outside its islands) */
  const renderRedirect = (app?: string | null) => {
    const scope = renderScope()
    if (!scope) return undefined
    const page = scope.parent ?? scope
    return islandRedirects.get(scope) ?? views.get(page)?.redirects.get(scope.island?.app ?? app ?? null)
  }

  return {
    protocol: HELM_PROTOCOL,
    version: VERSION,
    scoped: true,
    forApp,
    inspect: () => helmNow(null).inspect(),
    noteRoutes: (routes) => {
      // The same object as the last call: equal, without serializing both
      if (routes === noted || JSON.stringify(routes ?? {}) === JSON.stringify(noted)) return
      noted = routes ?? {}
      notes = routeNotes(noted)
      outside = undefined
    },
    prepareRoutes,
    pageRoutes,
    renderRedirect,
    submissions: (scope) => {
      const view = views.get(scope.parent ?? scope)
      return view && { apps: view.submitted, cookies: view.cookies }
    },
    usesRoutes: (scope, app) => views.get(scope.parent ?? scope)?.apps.has(app) ?? false,
  }
}
