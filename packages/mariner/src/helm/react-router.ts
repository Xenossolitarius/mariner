// `mariner-fe/helm/react-router`: React Router on Helm. `createHelmRouter(routes)` is
// `createBrowserRouter`'s twin on Helm's history: its `push`/`replace` are page navigations (the page's guards, the
// newest wins, one commit), its listener hears every commit (another app's, back and forward), the app's state is its
// own in each entry. The only module of Mariner's that imports React Router's UNSAFE API (`UNSAFE_createRouter`, as
// `createBrowserRouter` calls it): apps never touch it. Imports react-router and the core by its package name
import {
  createPath,
  type DataRouter,
  type DataStrategyFunction,
  type DataStrategyMatch,
  type DataStrategyResult,
  type DOMRouterOpts,
  type HistoryRouterProps,
  type Location,
  parsePath,
  type RouteObject,
  type To,
  UNSAFE_createRouter,
  UNSAFE_defaultMapRouteProperties,
  UNSAFE_ErrorResponseImpl,
  UNSAFE_hydrationRouteProperties,
} from 'react-router'
import { createElement, startTransition, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { forApp, type HelmServerData } from 'mariner-fe/helm'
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
  routes?: Readonly<Record<string, string>>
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

/** Who waits for the marker's next render */
const waiting: (() => void)[] = []
/** Renders nothing, in a root of its own off the page: that React rendered it says what it rendered before */
const Marker = () => {
  useLayoutEffect(() => {
    for (const done of waiting.splice(0)) done()
  })
  return null
}
let marker: Root | undefined

const marked = () =>
  new Promise<void>((done) => {
    waiting.push(done)
    marker ??= createRoot(document.createElement('div'))
    startTransition(() => marker!.render(createElement(Marker)))
  })

/**
 * Resolves once React rendered the transition it was given last. React renders the roots' transitions in the order they
 * were scheduled, and a root's next one is scheduled once the one it is rendering (the router's `loading` state) ended:
 * the first marker comes after that one, the second after the router's page
 */
const rendered = () => marked().then(marked)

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
        // A data router's listener answers when its loaders did (its types say nothing of it); then React renders,
        // and the page's commit waits for it
        const loaded: unknown = listener({ action, location: at(change.to), delta: change.delta })
        return Promise.resolve(loaded).then(rendered, rendered)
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
 * @internal React Router's hydration data as the server sends it: each route's loader data, what the action gave when
 * the page answers a form, and the errors its boundaries caught. `redirect`: where the form's action sent the visitor,
 * for the page view's next call (nothing rendered)
 */
export type ServerData = {
  loaderData: Record<string, unknown>
  actionData?: Record<string, unknown> | null
  errors?: Record<string, unknown> | null
  redirect?: string
}

/** An error as the hydration data carries it (React Router's own serialization: its `serializeErrors`) */
type SentError = {
  __type?: unknown
  __subType?: unknown
  message?: unknown
  status?: number
  statusText?: string
  data?: unknown
  internal?: boolean
}

/** The error types React Router makes again by name (an Error's `__subType`) */
const ERROR_TYPES = ['EvalError', 'RangeError', 'ReferenceError', 'SyntaxError', 'TypeError', 'URIError']

/**
 * @internal Server rendering (experimental): the errors of hydration data made again, as React Router's own
 * `deserializeErrors` makes the global hydration data's (it leaves `hydrationData` given to the router as it is): a
 * thrown response (`isRouteErrorResponse`) with its status and data, an Error with its message (its type by name, no
 * stack), anything else as it is
 */
export const revivedErrors = (errors: Record<string, unknown> | null | undefined) => {
  if (!errors) return errors
  const revived: Record<string, unknown> = {}
  for (const [id, value] of Object.entries(errors)) {
    const sent = value as SentError | null
    if (sent?.__type === 'RouteErrorResponse') {
      revived[id] = new UNSAFE_ErrorResponseImpl(sent.status!, sent.statusText, sent.data, sent.internal === true)
    } else if (sent?.__type === 'Error') {
      const type = String(sent.__subType)
      const Made = ERROR_TYPES.includes(type)
        ? (globalThis as unknown as Record<string, ErrorConstructor>)[type]!
        : Error
      const error = new Made(String(sent.message))
      error.stack = ''
      revived[id] = error
    } else revived[id] = value
  }
  return revived
}

/** What a match is answered with in place of its loader: the server's data, or the error it threw there */
export type KeptAnswer = { data: unknown } | { error: unknown }

/**
 * @internal Server rendering (experimental): a data strategy over the app's own (else React Router's: each match
 * that loads resolved; in the browser inside `runClientMiddleware` when a route has middleware) where each match
 * `kept` answers for is resolved with that answer instead of its loader (a `lazy` route is still loaded), and `ran`
 * hears each match its loader resolved (its action, when `request` is the form's `POST`)
 */
export const keptStrategy =
  (
    own: DataStrategyFunction | undefined,
    kept: (match: DataStrategyMatch, args: Parameters<DataStrategyFunction>[0]) => KeptAnswer | undefined,
    browser: boolean,
    ran?: (match: DataStrategyMatch, result: DataStrategyResult, request: Request) => void,
  ): DataStrategyFunction =>
  (args) => {
    const wrapped = (one: typeof args): typeof args => ({
      ...one,
      matches: one.matches.map((match) => {
        const answer = kept(match, one)
        if (!answer && !ran) return match
        const resolve: DataStrategyMatch['resolve'] = answer
          ? () =>
              match.resolve(async () => {
                if ('error' in answer) throw answer.error
                return answer.data
              })
          : async (override) => {
              const result = await match.resolve(override)
              ran!(match, result, one.request)
              return result
            }
        return { ...match, resolve }
      }),
    })
    if (own) return own(wrapped(args))
    const load = async (one: typeof args) => {
      const matches = wrapped(one).matches.filter((match) => match.shouldLoad)
      const results = await Promise.all(matches.map((match) => match.resolve()))
      const keyed: Record<string, DataStrategyResult> = {}
      matches.forEach((match, index) => (keyed[match.route.id] = results[index]!))
      return keyed
    }
    return browser && args.matches.some((match) => match.route.middleware) ? args.runClientMiddleware(load) : load(args)
  }

/**
 * @internal Server rendering (experimental): what the server's data answers for one match in place of its loader:
 * the route's data, else the error its boundary caught there (the nearest route above or at it with an
 * `ErrorBoundary`/`errorElement`, as React Router bubbles it: the route that failed, or one with a loader below that
 * boundary), else nothing (its loader runs)
 */
export const serverAnswer = (
  data: ServerData,
  match: DataStrategyMatch,
  matches: DataStrategyMatch[],
): KeptAnswer | undefined => {
  if (Object.hasOwn(data.loaderData, match.route.id)) return { data: data.loaderData[match.route.id] }
  if (!data.errors || !match.shouldLoad) return undefined
  const above = matches.slice(0, matches.indexOf(match) + 1).reverse()
  const boundary = above.find(({ route }) => route.ErrorBoundary != null || route.errorElement != null) ?? matches[0]
  const error = boundary && data.errors[boundary.route.id]
  return error === undefined ? undefined : { error }
}

/** A path without its trailing slash, as patterns match it: a static host serves `/item/1` at `/item/1/` */
const unslashed = (path: string | null) => path?.replace(/(.)\/$/, '$1')

/**
 * Server rendering (experimental): React Router's hydration data the server rendered the app with (its
 * `HelmServerData`, `mariner:helm:data` in its state script), while the page is where the server rendered (path and
 * search, as the core's tables take their loaders' data), its errors made again: the router starts initialized (or,
 * with a `lazy` route, loads it first), no `HydrateFallback`, no loader run
 */
const serverRendered = (app: string | null | undefined): ServerData | undefined => {
  if (!app) return undefined
  const data = serverValue(app, 'mariner:helm:data')?.value as HelmServerData | undefined
  const route = forApp(app).route()
  const router = data?.router as ServerData | undefined
  return router && unslashed(data!.path) === unslashed(route.path) && data!.search === route.search
    ? { ...router, errors: revivedErrors(router.errors) }
    : undefined
}

/** What holds an app's hydration: a promise per router of it that is not ready (the React adapter waits for them) */
const HOLDS = Symbol.for('mariner.hydration.holds')

/** Holds `app`'s hydration until `ready` settles */
const holdHydration = (app: string, ready: Promise<void>) => {
  const all = ((globalThis as Record<symbol, unknown>)[HOLDS] ??= new Map()) as Map<string, Set<Promise<void>>>
  const holds = all.get(app) ?? new Set()
  all.set(app, holds.add(ready))
  void ready.then(() => holds.delete(ready))
}

/**
 * `createBrowserRouter`'s twin on Helm's history: `<RouterProvider router={createHelmRouter(routes)} />`. The
 * routes are registered with Helm from the array (nested paths joined, `id`s as names; a route without one
 * is intercepted, not linked to by name), again when `patchRoutesOnNavigation` or `patchRoutes` adds some. The app is
 * live while a `<RouterProvider>` renders the router, and while it starts (its first loaders: a redirect there is a
 * page navigation). A URL that is not the app's renders nothing. On a page an `ssr` island of the app was rendered on,
 * the router starts from the data its loaders gave the server and the errors its boundaries caught there (the app's
 * own `hydrationData` wins); a router that must load first (a `lazy` route) holds the island's hydration until it
 * did, its loaders answered by the server's data
 */
export const createHelmRouter = (routes: RouteObject[], options: HelmRouterOptions = {}): DataRouter => {
  const { history, core } = createHistory({ app: options.app, basename: options.basename }, false)
  core.link.registerRouter({ routes })
  const patch = options.patchRoutesOnNavigation
  // As `createBrowserRouter` (react-router 8.5), but the history, and no global hydration data: the app's, else what
  // the server rendered it with
  const server = options.hydrationData ? undefined : serverRendered(options.app)
  /** Until it started, the URL it starts at: loads there are answered by the server's data */
  let starting: string | undefined
  const at = (url: string | URL) => {
    const { pathname, search } = new URL(url)
    return pathname + search
  }
  const router = UNSAFE_createRouter({
    basename: options.basename,
    getContext: options.getContext,
    future: options.future,
    history,
    hydrationData: options.hydrationData ?? server,
    routes: [...routes, elsewhereRoute()],
    mapRouteProperties: UNSAFE_defaultMapRouteProperties,
    hydrationRouteProperties: UNSAFE_hydrationRouteProperties,
    dataStrategy: server
      ? keptStrategy(
          options.dataStrategy,
          (match, { request, matches }) =>
            starting === undefined || at(request.url) !== starting ? undefined : serverAnswer(server, match, matches),
          true,
        )
      : options.dataStrategy,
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
  let started!: () => void
  const ready = new Promise<void>((resolve) => (started = resolve))
  let release = () => {}
  router.dispose = () => {
    started()
    release()
    dispose()
    core.destroy()
  }
  Object.defineProperty(router, HISTORY, { value: core.link })
  // React Router knows before it starts whether it must load first (its first loads run within `initialize()`)
  if (!router.state.initialized) {
    // Starting (its first loaders, a lazy route, routes to discover): live meanwhile, and until the navigation its
    // start asked for is the page's (Helm takes a navigation a task after it is asked), so a redirect of its first
    // loaders is a navigation of the page (an island the browser mounts, its router made as its module loaded, before
    // `<RouterProvider>` subscribes); an island the server rendered hydrates once it started (the HTML is the started
    // router's). The server's data answers its loads at the URL it starts at
    starting = at(history.createURL(router.state.location))
    release = core.hold()
    const stop = subscribe(({ initialized }) => initialized && started())
    void ready
      .then(() => {
        starting = undefined
        stop()
        return forApp(options.app ?? null).settled()
      })
      .then(() => release())
    if (options.app) holdHydration(options.app, ready)
  }
  router.initialize()
  return router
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
