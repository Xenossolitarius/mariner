// `mariner-fe/helm/tanstack-router/server` (server rendering, experimental): TanStack Router (React) on the server,
// what a server module and `sail dev`'s SSR environment use in place of `mariner-fe/helm/tanstack-router` for an `ssr`
// app (its history module imports it). `createHelmRouter(options)` makes a router per page view (Helm's scoped
// runtime runs its preparation before the app's islands render: `beforeLoad` and the loaders on TanStack's own server
// path, the loaders once per page view) and returns a stable router for `<RouterProvider router>`: each member the
// page view's router's. The app's code is the browser's. Imports @tanstack/react-router, the core by its package name,
// and the browser entry's route tree preparation
import {
  type AnyRoute,
  type AnyRouter,
  createMemoryHistory,
  createRouter,
  isNotFound,
  type Router,
  type RouterHistory,
  type TrailingSlashOption,
} from '@tanstack/react-router'
import { forApp, type RouterPreparer } from 'mariner-fe/helm'
import {
  createHelmHistory,
  type DehydratedMatch,
  type HelmRouterOptions,
  prepareTree,
  revivedError,
  type ServerData,
} from './tanstack-router'
import { ELSEWHERE_PATH, tableUnder, tanstackRouterTable, underBase } from './normalize'

export { createHelmHistory }
export type { DehydratedMatch, HelmHistoryOptions, HelmRouterOptions, ServerData } from './tanstack-router'

/** What a page view prepared for the app's router (`preparedRouter()`): its router, or why it cannot render */
type Prepared = { router: AnyRouter } | { error: Error }

/** A page view's loaders: what an earlier call of it carried (by route id), and whether a loader ran */
type View = { kept: Map<string, { data: unknown } | { error: unknown }>; ran: boolean }

/** Where a page view's router context carries its `View` for the loaders */
const VIEW = Symbol.for('mariner.helm.tanstack.view')

/** What marks a route whose loader answers from a page view's carried data */
const KEPT = Symbol.for('mariner.helm.tanstack.kept')

/** The base as a path prefix: a leading `/`, no trailing one (`''` for none) */
const normalizeBase = (base = '') => {
  const trimmed = base.replace(/\/+$/, '')
  return trimmed && !trimmed.startsWith('/') ? `/${trimmed}` : trimmed
}

/** `path` under `base` (`/` for the base itself), or null outside it */
const under = (path: string, base: string) =>
  !base ? path : path === base || path.startsWith(`${base}/`) ? path.slice(base.length) || '/' : null

const ABSOLUTE = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i

/** A match's raw params, as TanStack's `getMatchedRoutes` gives them */
type Params = Record<string, string | undefined>

type LoaderOption = ((context: { context?: Record<symbol, unknown> }) => unknown) | { handler: LoaderOption }

/**
 * Each route's loader, once per tree: in a page view whose earlier call carried the route's data (or the error it
 * threw), that answer; otherwise the loader itself, noted as run. `beforeLoad` runs every time, as in the browser
 */
const keepLoaders = (routes: Iterable<AnyRoute>) => {
  for (const route of routes) {
    const options = route.options as { loader?: LoaderOption } & { [KEPT]?: true }
    const own = options.loader
    if (!own || options[KEPT]) continue
    options[KEPT] = true
    const handler = (typeof own === 'function' ? own : own.handler) as (context: unknown) => unknown
    const wrapped = (context: { context?: Record<symbol, unknown> }) => {
      const view = context.context?.[VIEW] as View | undefined
      const kept = view?.kept.get(route.id)
      if (kept) {
        if ('error' in kept) throw kept.error
        return kept.data
      }
      if (view) view.ran = true
      return handler(context)
    }
    options.loader = typeof own === 'function' ? wrapped : { ...own, handler: wrapped }
  }
}

/** An error as the hydration data carries it: an `Error` by name and message (no stack), anything else as it is */
const sentError = (error: unknown) =>
  error instanceof Error ? { __type: 'Error', name: error.name, message: error.message } : error

type ServerMatch = {
  id: string
  routeId: string
  updatedAt: number
  status: string
  __beforeLoadContext?: unknown
  loaderData?: unknown
  error?: unknown
  ssr?: unknown
  _notFound?: boolean
}

/** A match as TanStack's `dehydrateMatch` sends it, with its route's id (`r`: what a later call keeps it by) */
const dehydrated = (match: ServerMatch): DehydratedMatch => ({
  i: match.id.replaceAll('/', '#'),
  r: match.routeId,
  u: match.updatedAt,
  s: match.status,
  ...(match.__beforeLoadContext !== undefined && { b: match.__beforeLoadContext }),
  ...(match.loaderData !== undefined && { l: match.loaderData }),
  ...(match.error !== undefined && { e: sentError(match.error) }),
  ...(match.ssr !== undefined && { ssr: match.ssr }),
  ...(match._notFound && { g: true as const }),
})

/** What an earlier call of the page view carried, by route: a loader's data, or the error it threw */
const keptOf = (carried: unknown): View['kept'] => {
  const kept: View['kept'] = new Map()
  const matches = (carried as Partial<ServerData> | undefined)?.matches
  if (!Array.isArray(matches)) return kept
  for (const match of matches) {
    if (typeof match?.r !== 'string') continue
    if (match.s === 'success') kept.set(match.r, { data: match.l })
    else if (match.s === 'error' && 'e' in match) kept.set(match.r, { error: revivedError(match.e) })
  }
  return kept
}

/**
 * `createRouter`'s twin, on the server: the same options, `<RouterProvider router={…}>` unchanged. Each page view
 * has a router of its own at the page's URL, loaded on TanStack's server path (`beforeLoad`, the loaders; a loader
 * once per page view: a later call takes what an earlier one carried). A redirect leaves the app's islands to the
 * browser. A loader's error renders its route's error component (TanStack's default without one) and is logged; the
 * browser hydrates the same (the error's name and message carried, as TanStack's own server rendering sends them).
 * Outside a page view, the router renders nothing (the location only the elsewhere route matches)
 */
export const createHelmRouter = <
  TRouteTree extends AnyRoute,
  TTrailingSlashOption extends TrailingSlashOption = 'never',
  TDefaultStructuralSharingOption extends boolean = false,
  // oxlint-disable-next-line typescript/no-explicit-any -- TanStack's own constraint and default
  TDehydrated extends Record<string, any> = Record<string, any>,
>(
  options: HelmRouterOptions<TRouteTree, TTrailingSlashOption, TDefaultStructuralSharingOption, TDehydrated> & {
    /** @internal the server module (`import.meta.url`) */
    source?: string
  },
): Router<TRouteTree, TTrailingSlashOption, TDefaultStructuralSharingOption, RouterHistory, TDehydrated> => {
  const { app: given, source, ...rest } = options
  const app = given ?? null
  const tree = rest.routeTree && prepareTree(rest.routeTree)
  const basepath = normalizeBase(typeof rest.basepath === 'string' ? rest.basepath : undefined)
  /** The location none of the app's routes matches: TanStack's path for a URL that is not the app's */
  const elsewhere = underBase(basepath, ELSEWHERE_PATH)
  const helm = forApp(app, source === undefined ? undefined : { source })

  /** A router at `location` (the app's path under the page base, its basepath kept), its links under `pageBase` */
  const make = (location: string, pageBase: string, view?: View, origin?: string) => {
    const history = createMemoryHistory({ initialEntries: [location] })
    // The browser's history makes a link's href the page base, then the path (TanStack added its basepath)
    history.createHref = (path) => pageBase + path
    return createRouter({
      ...rest,
      ...(tree && { routeTree: tree }),
      history,
      isServer: true,
      ...(origin && { origin }),
      ...(view && { context: { ...(rest.context as object | undefined), [VIEW]: view } }),
    } as Parameters<typeof createRouter>[0]) as unknown as AnyRouter
  }

  // Outside a page view (or before one prepared the app): a router at the location only the elsewhere route matches
  const inert = make(elsewhere, '')
  keepLoaders(Object.values(inert.routesById as Record<string, AnyRoute>))
  // Its table, as the browser registers it (its own routes' `href`, handles, matches in its render)
  const { table } = tanstackRouterTable(Object.values(inert.routesById as Record<string, AnyRoute>))
  const full = tableUnder(basepath, table)
  const routed = Object.keys(full).length > 0
  if (routed) helm.register(full)

  /**
   * The app's location for the page's path and search under its base: the path when one of its routes matches it
   * under its basepath (TanStack's own matcher, as React Router's server entry uses `matchRoutes`: not Helm's
   * patterns, which would put a second copy of Helm's matcher beside the core), with no route anything under it
   */
  const locate = (path: string | null, search: string) => {
    const inside = path === null ? null : under(path, basepath)
    if (inside === null) return elsewhere
    if (!routed) return path + search
    const [, params, route] = (
      inert as unknown as { getMatchedRoutes: (path: string) => [unknown, Params, unknown] }
    ).getMatchedRoutes(inside)
    // `**`: the rest of a path TanStack matched only in part (its not-found)
    return route && params['**'] === undefined ? path + search : elsewhere
  }

  const preparer: RouterPreparer = async ({ url, base, signal, carried }) => {
    const pageBase = normalizeBase(base)
    const location = locate(url ? under(url.pathname, pageBase) : null, url?.search ?? '')
    const origin = url?.origin ?? 'http://localhost'
    const view: View = { kept: keptOf(carried), ran: false }
    const router = make(location, pageBase, view, origin)
    await (router.load as (options: { _signal: AbortSignal }) => Promise<void>)({ _signal: signal })
    const result = (router as { _serverResult?: { type: string; redirect?: Response } })._serverResult
    if (result?.type === 'redirect' && result.redirect) {
      const to = result.redirect.headers.get('Location') ?? '/'
      // As the browser's history: a path under the page base (TanStack keeps the basepath in it), else a URL
      const redirect = ABSOLUTE.test(to) ? to : new URL(pageBase + to, origin).href
      return { redirect, ran: view.ran, value: { error: new Error(`a redirect to ${redirect}`) } satisfies Prepared }
    }
    const matches = router.state.matches as unknown as ServerMatch[]
    for (const match of matches) {
      if (match.status !== 'error' || isNotFound(match.error)) continue
      // Its error component renders it, as in the browser: worth a line
      console.error(
        `[mariner] ${String(app)}: TanStack Router's route ${match.routeId} failed on the server; its error component renders it:`,
        match.error,
      )
    }
    return {
      ran: view.ran,
      // Always: the browser's router hydrates from them (TanStack renders without Suspense where it hydrates)
      data: { matches: matches.map(dehydrated) } satisfies ServerData,
      value: { router } satisfies Prepared,
    }
  }
  helm.serverRouter?.(preparer)

  const now = () => {
    const prepared = (helm.preparedRouter?.() as Prepared | undefined) ?? { router: inert }
    if ('error' in prepared) throw prepared.error
    return prepared.router as unknown as Record<PropertyKey, unknown>
  }
  // A stable router: every read and write goes to the page view's (TanStack's methods read `this`, the stable one)
  return new Proxy(inert as object, {
    get: (_, key) => {
      const router = now()
      return Reflect.get(router, key, router)
    },
    set: (_, key, value) => Reflect.set(now(), key, value),
    has: (_, key) => key in now(),
  }) as Router<TRouteTree, TTrailingSlashOption, TDefaultStructuralSharingOption, RouterHistory, TDehydrated>
}

/** On the server, nothing to guard (no navigation, a first load): the browser's `pageGuardsFirst` does it there */
export const pageGuardsFirst =
  (_router: AnyRouter): (() => void) =>
  () => {}
