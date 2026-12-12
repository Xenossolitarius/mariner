// `mariner-fe/helm/tanstack-router`: TanStack Router (React) on Helm. `createHelmRouter(options)` is `createRouter`'s
// twin on Helm's history: the router's `push`/`replace` are page navigations (the page's guards, the newest wins, one
// commit), it hears every commit (another app's, back and forward), the app's state is its own in each entry, and a
// URL that is not the app's renders nothing. Imports @tanstack/react-router, React and the core by their package names
import { type ComponentType, createElement } from 'react'
import {
  type AnyRoute,
  type AnyRouter,
  createHistory,
  createRoute,
  createRouter,
  type HistoryLocation,
  Outlet,
  type Router,
  type RouterConstructorOptions,
  type RouterHistory,
  type TrailingSlashOption,
  useLocation,
  useRouter,
} from '@tanstack/react-router'
import { hydrate } from '@tanstack/react-router/ssr/client'
import { forApp, type HelmServerData } from 'mariner-fe/helm'
import { serverValue } from 'mariner-fe/lighthouse'
import { type Change, createPageHistory, HISTORY, type HistoryLink } from './history'
import { ELSEWHERE_PATH, type TanStackRouteObject, tanstackRouterTable } from './normalize'

/** `createHelmHistory`'s options. Mariner's build fills `app` (and `routes`, when it read them) */
export type HelmHistoryOptions = {
  /** The app the router is: its routes, its state in each entry, its navigations (null: the page's) */
  app?: string | null
  /** The app's routes as Helm's table (paths under `basepath`), registered at once */
  routes?: Readonly<Record<string, string>>
  /** The router's `basepath` (under the page base): its locations keep it, the router strips it */
  basepath?: string
}

/** `createHelmRouter`'s options: `createRouter`'s without `history`, and the app */
export type HelmRouterOptions<
  TRouteTree extends AnyRoute,
  TTrailingSlashOption extends TrailingSlashOption = 'never',
  TDefaultStructuralSharingOption extends boolean = false,
  // oxlint-disable-next-line typescript/no-explicit-any -- TanStack's own constraint and default
  TDehydrated extends Record<string, any> = Record<string, any>,
> = Omit<
  RouterConstructorOptions<
    TRouteTree,
    TTrailingSlashOption,
    TDefaultStructuralSharingOption,
    RouterHistory,
    TDehydrated
  >,
  'history'
> & {
  /** The app the router is: its routes, its state in each entry, its navigations (null: the page's) */
  app?: string | null
}

/** A location's history state as TanStack keeps it (`ParsedHistoryState`) */
type EntryState = HistoryLocation['state']

const createKey = () => Math.random().toString(36).slice(2, 10)

/** TanStack's `parseHref` (its history does not export it): the href as it is, split */
const parse = (href: string, state: EntryState): HistoryLocation => {
  const hashAt = href.indexOf('#')
  const end = hashAt < 0 ? href.length : hashAt
  const searchAt = href.slice(0, end).indexOf('?')
  const pathEnd = searchAt < 0 ? end : searchAt
  return { href, pathname: href.slice(0, pathEnd), search: href.slice(pathEnd, end), hash: href.slice(end), state }
}

/** The action TanStack's subscribers hear for a commit of the page */
const actionOf = ({ type, delta, resync }: Change) =>
  resync
    ? ({ type: 'REPLACE' } as const)
    : type === 'push'
      ? ({ type: 'PUSH' } as const)
      : type === 'traverse'
        ? delta === -1
          ? ({ type: 'BACK' } as const)
          : delta === 1
            ? ({ type: 'FORWARD' } as const)
            : ({ type: 'GO', index: delta } as const)
        : ({ type: 'REPLACE' } as const)

/** The router's routes as a table (`registerRoutes(router)`) */
const routesOf = (router: object) =>
  tanstackRouterTable(Object.values((router as { routesById: Record<string, TanStackRouteObject> }).routesById))

/**
 * TanStack Router's `RouterHistory` over Helm: give it to `createRouter({ history })` when the router is not made by
 * `createHelmRouter`. Its `push`/`replace` are page navigations, its subscribers hear every commit of the page (as
 * `PUSH`, `REPLACE`, `BACK`, `FORWARD` or `GO`) and a URL that is not the app's is the location only the route
 * `createHelmRouter` adds matches. The app is live while the router is rendered (`<RouterProvider>` subscribes)
 */
export const createHelmHistory = (options: HelmHistoryOptions = {}): RouterHistory => {
  const app = options.app ?? null
  const page = forApp(app)
  const core = createPageHistory({ app, basename: options.basepath, live: 'hold', own: false, normalize: routesOf })
  /** The entry's state: the app's own there, its index the page's; a key made once for an entry it has none in */
  const stateOf = (kept: unknown): EntryState => {
    const index = page.route().index
    const own = kept as Partial<EntryState> | null | undefined
    if (own && typeof own === 'object' && typeof own.__TSR_key === 'string') return { ...own, __TSR_index: index }
    const key = createKey()
    return { key, __TSR_key: key, __TSR_index: index }
  }
  /** Where the router is: what it read first, then its own navigations (at once) and the page's commits it heard */
  let current = parse(core.location(), stateOf(core.state()))
  let blockers: Parameters<RouterHistory['block']>[0][] = []
  const write = (path: string, state: EntryState, replace: boolean) => {
    current = parse(path, state)
    core.navigate(path, state, replace)
  }
  const history = createHistory({
    getLocation: () => current,
    // Helm's: the page's entries are not the router's to count
    getLength: () => (typeof window === 'undefined' ? 1 : window.history.length),
    pushState: (path, state) => write(path, state, false),
    replaceState: (path, state) => write(path, state, true),
    go: (delta) => core.go(delta),
    back: () => core.go(-1),
    forward: () => core.go(1),
    // Its paths are under the page base (TanStack adds its `basepath` itself)
    createHref: (path) => core.base() + path,
    getBlockers: () => blockers,
    setBlockers: (next) => (blockers = next),
    // A traversal is heard when the page commits it, as every other change
    notifyOnIndexChange: false,
  })
  /** What the router's `load` promised for the change it was told of: it resolves once React rendered it */
  let loads: unknown[] = []
  core.listen((change) => {
    current = parse(change.to, stateOf(core.state()))
    loads = []
    history.notify(actionOf(change))
    return Promise.all(loads)
  })
  // Live while subscribed: `<RouterProvider>`'s transitioner subscribes in a layout effect, and lets go as it unmounts
  const subscribe = history.subscribe
  history.subscribe = (listener) => {
    const release = core.hold()
    const stop = subscribe((change) => void loads.push((listener as (given: typeof change) => unknown)(change)))
    return () => {
      stop()
      release()
    }
  }
  const destroy = history.destroy
  history.destroy = () => {
    destroy()
    core.destroy()
  }
  Object.defineProperty(history, HISTORY, { value: core.link })
  if (options.routes) core.register(options.routes)
  return history
}

/** What marks a route tree `createHelmRouter` prepared */
const PREPARED = Symbol.for('mariner.helm.tanstack')

/**
 * @internal (the server entry's too) Prepares the app's route tree once: the route of a URL that is not the app's
 * (`/@mariner-elsewhere`, a child of the root), and the root's component rendering nothing there (the app's layout
 * included), its own elsewhere
 */
export const prepareTree = (tree: AnyRoute) => {
  const marked = tree as AnyRoute & { [PREPARED]?: true }
  if (marked[PREPARED]) return tree
  marked[PREPARED] = true
  const own = tree.options.component as (ComponentType & { preload?: () => Promise<void> }) | undefined
  const MarinerRoot = () => {
    const router = useRouter()
    const elsewhere = useLocation({ select: (location) => location.pathname === ELSEWHERE_PATH })
    return elsewhere ? null : createElement((own ?? router.options.defaultComponent ?? Outlet) as ComponentType)
  }
  if (own?.preload) MarinerRoot.preload = own.preload
  tree.options.component = MarinerRoot
  const elsewhere = createRoute({ getParentRoute: () => tree, path: ELSEWHERE_PATH, component: () => null })
  tree.children = [...((tree.children as AnyRoute[] | undefined) ?? []), elsewhere]
  return tree
}

/**
 * @internal Server rendering (experimental): a match as the server sends it (TanStack's `dehydrateMatch`): its
 * id (`/` as `#`), its route's id, `updatedAt`, status, and when set its `beforeLoad` context, loader data, error (an
 * `Error` as `{ __type: 'Error', name, message }`), `ssr` and not-found mark
 */
export type DehydratedMatch = {
  i: string
  /** The route's id: what a later call of the page view keeps its loader's answer by (TanStack ignores it) */
  r?: string
  u: number
  s: string
  b?: unknown
  l?: unknown
  e?: unknown
  ssr?: unknown
  g?: true
}

/** @internal Server rendering (experimental): TanStack Router's part of the app's `HelmServerData` */
export type ServerData = { matches: DehydratedMatch[] }

/**
 * @internal (the server entry's too) An error made again from the server's `{ __type: 'Error', name, message }` (no
 * stack); anything else as it is
 */
export const revivedError = (sent: unknown) => {
  const error = sent as { __type?: unknown; name?: unknown; message?: unknown } | null
  if (error?.__type !== 'Error') return sent
  const made = new Error(String(error.message))
  made.name = typeof error.name === 'string' ? error.name : 'Error'
  made.stack = ''
  return made
}

/** A path without its trailing slash, as patterns match it: a static host serves `/item/1` at `/item/1/` */
const unslashed = (path: string | null) => path?.replace(/(.)\/$/, '$1')

/**
 * Server rendering (experimental): the matches the server rendered the app with (its `HelmServerData`,
 * `mariner:helm:data` in its state script), while the page is where the server rendered (path and search)
 */
const serverRendered = (app: string | null | undefined): ServerData | undefined => {
  if (!app) return undefined
  const data = serverValue(app, 'mariner:helm:data')?.value as HelmServerData | undefined
  const route = forApp(app).route()
  const router = data?.router as ServerData | undefined
  return router &&
    Array.isArray(router.matches) &&
    unslashed(data!.path) === unslashed(route.path) &&
    data!.search === route.search
    ? { matches: router.matches.map((match) => ('e' in match ? { ...match, e: revivedError(match.e) } : match)) }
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

/** TanStack's bootstrap global, which `hydrate` reads before its first await */
type TsrGlobal = { $_TSR?: unknown }

/**
 * Hydrates `router` from the server's matches: TanStack's own `hydrate`, given them as its bootstrap global for the
 * call (a page has several apps; the global is put back at once, `hydrate` having read it)
 */
const hydrateFrom = (router: AnyRouter, server: ServerData) => {
  const global = globalThis as TsrGlobal
  const had = Object.hasOwn(global, '$_TSR')
  const before = global.$_TSR
  global.$_TSR = { router: { matches: server.matches }, buffer: [], initialized: false }
  try {
    return hydrate(router)
  } finally {
    if (had) global.$_TSR = before
    else delete global.$_TSR
  }
}

/**
 * `createRouter`'s twin on Helm's history: `<RouterProvider router={createHelmRouter({ routeTree })} />`. The routes
 * are registered with Helm from the tree (each under its id as flat-file routing names files: `posts.$postId`,
 * `posts.index`), the app is live while a `<RouterProvider>` renders the router, and a URL that is not the app's
 * renders nothing (not even the root route's component). On a page an `ssr` island of the app was rendered on, the
 * router starts from the matches the server rendered (TanStack's own hydration: no loader run), holding the island's
 * hydration until it did
 */
export const createHelmRouter = <
  TRouteTree extends AnyRoute,
  TTrailingSlashOption extends TrailingSlashOption = 'never',
  TDefaultStructuralSharingOption extends boolean = false,
  // oxlint-disable-next-line typescript/no-explicit-any -- TanStack's own constraint and default
  TDehydrated extends Record<string, any> = Record<string, any>,
>(
  options: HelmRouterOptions<TRouteTree, TTrailingSlashOption, TDefaultStructuralSharingOption, TDehydrated>,
): Router<TRouteTree, TTrailingSlashOption, TDefaultStructuralSharingOption, RouterHistory, TDehydrated> => {
  const { app, ...rest } = options
  if (rest.routeTree) prepareTree(rest.routeTree)
  const history = createHelmHistory({ app, basepath: typeof rest.basepath === 'string' ? rest.basepath : undefined })
  const router = createRouter({ ...rest, history } as RouterConstructorOptions<
    TRouteTree,
    TTrailingSlashOption,
    TDefaultStructuralSharingOption,
    RouterHistory,
    TDehydrated
  >) as Router<TRouteTree, TTrailingSlashOption, TDefaultStructuralSharingOption, RouterHistory, TDehydrated>
  linkOf(router).registerRouter(router)
  const server = serverRendered(app)
  if (server) {
    const ready = hydrateFrom(router as unknown as AnyRouter, server).catch((error: unknown) => {
      console.error(`[mariner] helm: ${app}'s router could not take the server's matches`, error)
    })
    if (app) holdHydration(app, ready)
  }
  return router
}

const linkOf = (router: object) => {
  const history = (router as { history?: object }).history
  const link = history && (history as Partial<Record<symbol, HistoryLink>>)[HISTORY]
  if (!link) throw new Error('mariner helm: this router is not on a history made by createHelmHistory()')
  return link
}

/**
 * Asks the page's guards (the other apps') before TanStack Router starts a navigation of its own: a blocker on its
 * history, one line, `pageGuardsFirst(router)`. Without it they are asked after the router committed, and a refusal
 * takes the router back to where the page is. TanStack keeps every blocker: the app's `useBlocker` still works.
 * Returns the function that removes it
 */
export const pageGuardsFirst = (router: AnyRouter): (() => void) => {
  const link = linkOf(router)
  const history = router.history as RouterHistory
  return history.block({
    enableBeforeUnload: false,
    blockerFn: async ({ nextLocation, action }) => {
      const href = history.createHref(nextLocation.href)
      if (link.at(href)) return false
      return !(await link.ask(href, action === 'REPLACE'))
    },
  })
}
