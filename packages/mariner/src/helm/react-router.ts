// `mariner-fe/helm/react-router`: React Router on Helm. `createHelmRouter(routes)` is
// `createBrowserRouter`'s twin on Helm's history: its `push`/`replace` are page navigations (the page's guards, the
// newest wins, one commit), its listener hears every commit (another app's, back and forward), the app's state is its
// own in each entry. The only module of Mariner's that imports React Router's UNSAFE API (`UNSAFE_createRouter`, as
// `createBrowserRouter` calls it): apps never touch it. Imports react-router and the core by its package name
import {
  createPath,
  type DataRouter,
  type DOMRouterOpts,
  type HistoryRouterProps,
  type Location,
  parsePath,
  type RouteObject,
  type To,
  UNSAFE_createRouter,
  UNSAFE_defaultMapRouteProperties,
  UNSAFE_hydrationRouteProperties,
} from 'react-router'
import { forApp, type HelmServerData, type RouteTable } from 'mariner-fe/helm'
import { serverValue } from 'mariner-fe/lighthouse'
import { type Change, createPageHistory, HISTORY, type HistoryLink } from './history'
import { ELSEWHERE, ELSEWHERE_PATH, type ReactRouteObject, reactRouterTable } from './normalize'

/** React Router's `History` (`unstable_HistoryRouter`'s; React Router does not export the type itself) */
export type ReactRouterHistory = HistoryRouterProps['history']

type Action = ReactRouterHistory['action']

/** `createHelmHistory`'s options. Mariner's build fills `app` and `routes` (the table it read from the app's source) */
export type HelmHistoryOptions = {
  /** The app the router is: its routes, its state in each entry, its navigations (null: the page's) */
  app?: string | null
  /** The app's routes as Helm's table (paths under `basename`), registered at once */
  routes?: RouteTable
  /** The `basename` the `<HistoryRouter>` is given (under the page base) */
  basename?: string
}

/**
 * `createHelmRouter`'s options: `createBrowserRouter`'s, and the app. `hydrationData` is what is given, else what the
 * server rendered the app with: React Router's global hydration data is one per page, and a page has several apps
 */
export type HelmRouterOptions = DOMRouterOpts & {
  /** The app the router is: its routes, its state in each entry, its navigations (null: the page's) */
  app?: string | null
}

/** What the app keeps in each entry: React Router's `state` and the location's `key`, as its browser history does */
type EntryState = { usr?: unknown; key?: string } | undefined

const createKey = () => Math.random().toString(36).slice(2, 10)
const ABSOLUTE = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i
const origin = () => (typeof location === 'undefined' ? 'http://localhost' : location.origin)
const pathOf = (to: To) => (typeof to === 'string' ? to : createPath(to))

/** A history over Helm shaped as React Router's; `own`: its listener hears its own navigations too */
const createHistory = (options: HelmHistoryOptions, own: boolean) => {
  const core = createPageHistory({
    app: options.app,
    basename: options.basename,
    live: own ? 'listen' : 'hold',
    own,
    normalize: (router) => reactRouterTable((router as { routes: readonly ReactRouteObject[] }).routes),
  })
  let action = 'POP' as Action
  const at = (path: string): Location => {
    const state = core.state() as EntryState
    const { pathname = '/', search = '', hash = '' } = parsePath(path)
    return { pathname, search, hash, state: state?.usr ?? null, key: state?.key ?? 'default' }
  }
  const write = (to: To, state: unknown, replace: boolean) => {
    if (!own) action = (replace ? 'REPLACE' : 'PUSH') as Action
    const key = (typeof to === 'object' && 'key' in to && typeof to.key === 'string' && to.key) || createKey()
    core.navigate(pathOf(to), { usr: state ?? null, key } satisfies EntryState, replace)
  }
  const actionOf = ({ type, resync }: Change) =>
    (own && !resync && type === 'push' ? 'PUSH' : own && !resync && type === 'replace' ? 'REPLACE' : 'POP') as Action
  const history: ReactRouterHistory = {
    get action() {
      return action
    },
    get location() {
      return at(core.location())
    },
    // React Router's paths are under the page base: the page base is the history's
    createHref: (to) => core.base() + pathOf(to),
    createURL: (to) => new URL(typeof to === 'string' && ABSOLUTE.test(to) ? to : history.createHref(to), origin()),
    encodeLocation(to) {
      const url = new URL(pathOf(to).replace(/ $/, '%20'), 'http://localhost')
      return { pathname: url.pathname, search: url.search, hash: url.hash }
    },
    push: (to, state) => write(to, state, false),
    replace: (to, state) => write(to, state, true),
    // go(0): React Router waits for its listener to hear the URL it restored (a blocker on a change that moved no entry)
    go: (delta) => (delta ? core.go(delta) : core.announce()),
    listen: (listener) =>
      core.listen((change) => {
        action = actionOf(change)
        listener({ action, location: at(change.to), delta: change.delta })
      }),
  }
  if (options.routes) core.register(options.routes)
  return { history, core }
}

/**
 * React Router's `History` over Helm, for declarative mode: `<HistoryRouter history={…}>`
 * (`unstable_HistoryRouter`). Its listener hears every commit, its own navigations too (as `history` v5's), so the
 * router renders where the page is. Mounted (listening), the app is live. Routes in JSX are not known at run time:
 * give the table as `routes` (Mariner's build does), and add `elsewhereRoute()` to them for a quiet URL that is not
 * the app's
 */
export const createHelmHistory = (options: HelmHistoryOptions = {}): ReactRouterHistory => {
  const { history, core } = createHistory(options, true)
  Object.defineProperty(history, HISTORY, { value: core.link })
  return history
}

/**
 * The route of a URL that is not the app's: the history gives React Router its path for any URL none of the app's
 * routes matches, so the app renders nothing there (no "No route matches URL" error boundary, no warning).
 * `createHelmRouter` adds it by itself; declarative mode adds it to its `<Routes>` (`<Route {...elsewhereRoute()} />`)
 */
export const elsewhereRoute = () => ({ id: ELSEWHERE, path: ELSEWHERE_PATH, element: null }) satisfies RouteObject

/**
 * Server rendering (experimental): React Router's hydration data the server rendered the app with (its
 * `HelmServerData`, `mariner:helm:data` in its state script), while the page is where the server rendered (path and
 * search, as the core's tables take their loaders' data): the router starts initialized, no `HydrateFallback`, no
 * loader run
 */
const serverRendered = (app: string | null | undefined) => {
  if (!app) return undefined
  const data = serverValue(app, 'mariner:helm:data')?.value as HelmServerData | undefined
  const route = forApp(app).route()
  return data?.router && data.path === route.path && data.search === route.search
    ? (data.router as DOMRouterOpts['hydrationData'])
    : undefined
}

/**
 * `createBrowserRouter`'s twin on Helm's history: `<RouterProvider router={createHelmRouter(routes)} />`. The
 * routes are registered with Helm from the array (nested paths joined, `id`s as names; a route without one
 * is intercepted, not linked to by name), again when `patchRoutesOnNavigation` or `patchRoutes` adds some. The app is
 * live while a `<RouterProvider>` renders the router. A URL that is not the app's renders nothing. On a page an `ssr`
 * island of the app was rendered on, the router starts from the data its loaders gave the server (the app's own
 * `hydrationData` wins)
 */
export const createHelmRouter = (routes: RouteObject[], options: HelmRouterOptions = {}): DataRouter => {
  const { history, core } = createHistory({ app: options.app, basename: options.basename }, false)
  core.link.registerRouter({ routes })
  const patch = options.patchRoutesOnNavigation
  // As `createBrowserRouter` (react-router 8.5), but the history, and no global hydration data: the app's, else what
  // the server rendered it with
  const hydrationData = options.hydrationData ?? serverRendered(options.app)
  const router = UNSAFE_createRouter({
    basename: options.basename,
    getContext: options.getContext,
    future: options.future,
    history,
    hydrationData,
    routes: [...routes, elsewhereRoute()],
    mapRouteProperties: UNSAFE_defaultMapRouteProperties,
    hydrationRouteProperties: UNSAFE_hydrationRouteProperties,
    dataStrategy: options.dataStrategy,
    patchRoutesOnNavigation:
      patch &&
      (async (args) => {
        await patch(args)
        core.link.registerRouter(router)
      }),
    window: options.window,
    instrumentations: options.instrumentations,
  })
  // Live while rendered: `<RouterProvider>` subscribes in a layout effect, and lets go when it unmounts
  const subscribe = router.subscribe.bind(router)
  const patchRoutes = router.patchRoutes.bind(router)
  const dispose = router.dispose.bind(router)
  router.subscribe = (fn) => {
    const release = core.hold()
    const stop = subscribe(fn)
    return () => {
      stop()
      release()
    }
  }
  router.patchRoutes = (...args) => {
    patchRoutes(...args)
    core.link.registerRouter(router)
  }
  router.dispose = () => {
    dispose()
    core.destroy()
  }
  Object.defineProperty(router, HISTORY, { value: core.link })
  return router.initialize()
}

const linkOf = (router: DataRouter) => {
  const link = (router as unknown as Partial<Record<symbol, HistoryLink>>)[HISTORY]
  if (!link) throw new Error('mariner helm: this router was not made by createHelmRouter()')
  return link
}

/** The blocker `pageGuardsFirst` adds */
const BLOCKER = 'mariner:page-guards'

/**
 * Asks the page's guards (the other apps') before React Router starts a navigation of its own, through its blocker
 * API: one line, `pageGuardsFirst(router)`. Each push or replace is blocked until they answer, then proceeds or is
 * reset. Without it they are asked after React Router's loaders, and a refusal rolls the router back. React Router
 * keeps one blocker at a time: with this, `useBlocker` is not for the app (a page guard is: `useLeaveGuard` from
 * `mariner-fe/helm/react`). Returns the function that removes it
 */
export const pageGuardsFirst = (router: DataRouter): (() => void) => {
  const link = linkOf(router)
  let asked = 0
  router.getBlocker(BLOCKER, ({ nextLocation, historyAction }) => {
    const href = router.createHref(nextLocation)
    // A change the page made already (another app's, back and forward) or a URL the page is at: its guards were asked
    if (String(historyAction) === 'POP' || link.at(href)) return false
    const id = ++asked
    void link.ask(href, String(historyAction) === 'REPLACE').then((go) => {
      const blocker = router.state.blockers.get(BLOCKER)
      if (id !== asked || blocker?.state !== 'blocked') return
      if (go) blocker.proceed()
      else blocker.reset()
    })
    return true
  })
  return () => router.deleteBlocker(BLOCKER)
}
