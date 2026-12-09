// `mariner-fe/helm/react-router/server` (server rendering, experimental): React Router on the server, what a server
// module and `sail dev`'s SSR environment use in place of `mariner-fe/helm/react-router` for an `ssr` app (its history
// module imports it). `createHelmRouter(routes)` is a static handler made once, a preparation per page view (Helm's
// scoped runtime runs it before the app's islands render: the loaders, once per page view, or the data an earlier
// call carried) and a stable router for `<RouterProvider router>`: each member the page view's static router's. The
// app's code is the browser's. Imports react-router (no UNSAFE API) and the core by its package name
import {
  createPath,
  createStaticHandler,
  createStaticRouter,
  type DataRouter,
  type DataStrategyFunction,
  type DataStrategyResult,
  matchRoutes,
  parsePath,
  type RouteObject,
  type StaticHandlerContext,
  type To,
} from 'react-router'
import { forApp, type RouterPreparer } from 'mariner-fe/helm'
import { createHelmHistory, elsewhereRoute, type HelmRouterOptions } from './react-router'
import { ELSEWHERE_PATH, reactRouterTable, tableUnder, underBase } from './normalize'

export { createHelmHistory, elsewhereRoute }
export type { HelmHistoryOptions, HelmRouterOptions, ReactRouterHistory } from './react-router'

/** What a page view prepared for the app's router (`preparedRouter()`): its static router, or why it cannot render */
type Prepared = { router: DataRouter; base: string } | { error: Error }

/** React Router's hydration data as the browser's `createHelmRouter` takes it (`HelmServerData.router`) */
type RouterData = { loaderData: Record<string, unknown> }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** The base as a path prefix: a leading `/`, no trailing one (`''` for none) */
const normalizeBase = (base = '') => {
  const trimmed = base.replace(/\/+$/, '')
  return trimmed && !trimmed.startsWith('/') ? `/${trimmed}` : trimmed
}

/** `path` under `base` (`/` for the base itself), or null outside it */
const under = (path: string, base: string) =>
  !base ? path : path === base || path.startsWith(`${base}/`) ? path.slice(base.length) || '/' : null

/** An error's text for the render's failure */
const describe = (error: unknown) =>
  error instanceof Error
    ? error.message
    : isRecord(error) && 'status' in error
      ? `${String(error.status)} ${typeof error.statusText === 'string' ? error.statusText : ''}`.trim()
      : String(error)

/**
 * `createBrowserRouter`'s twin, on the server: the same routes and options, `<RouterProvider router={…}>` unchanged.
 * Each page view runs the loaders of the routes the page's URL matches once (`query`, the request's headers and
 * signal), or takes the data an earlier call of the page view carried; a loader's redirect leaves the app's islands
 * to the browser, a loader's error (or a `lazy` route the URL matches) fails their render. Outside a page view, the
 * router renders nothing (the location no route of the app's matches)
 */
export const createHelmRouter = (
  routes: RouteObject[],
  options: HelmRouterOptions & { /** @internal the server module (`import.meta.url`) */ source?: string } = {},
): DataRouter => {
  const app = options.app ?? null
  const basename = normalizeBase(options.basename)
  const all: RouteObject[] = [...routes, elsewhereRoute()]
  const handler = createStaticHandler(all, { ...(basename && { basename }) })
  /** The location none of the app's routes matches: React Router's path for a URL that is not the app's */
  const elsewhere = underBase(basename, ELSEWHERE_PATH)
  const helm = forApp(app, options.source === undefined ? undefined : { source: options.source })
  // Its table, as the browser registers it (its own routes' `href`, handles, matches in its render)
  const { table } = reactRouterTable(routes)
  if (Object.keys(table).length > 0) helm.register(tableUnder(basename, table))

  /** The app's location for the page's path and search under the base: the browser history's (`locate`) */
  const locate = (path: string | null, search: string) => {
    const owned = path !== null && matchRoutes(routes, path, basename || undefined)
    return owned ? path + search : elsewhere
  }

  const preparer: RouterPreparer = async ({ url, base, signal, request, carried }) => {
    const path = url ? under(url.pathname, normalizeBase(base)) : null
    const location = locate(path, url?.search ?? '')
    const matched = matchRoutes(all, location, basename || undefined) ?? []
    const lazy = matched.find((match) => match.route.lazy)
    if (lazy) {
      const route = lazy.route.id ?? lazy.route.path ?? '/'
      const error = new Error(
        `${String(app)}: React Router's route ${route} is lazy, which server rendering does not support yet (the island renders in the browser)`,
      )
      return { value: { error } satisfies Prepared }
    }
    const kept = isRecord(carried) && isRecord(carried.loaderData) ? carried.loaderData : undefined
    let ran = false
    // The data an earlier call carried, else the route's loader (React Router's own strategy for the rest)
    const dataStrategy: DataStrategyFunction<unknown> = async ({ matches }) => {
      const results: Record<string, DataStrategyResult> = {}
      await Promise.all(
        matches
          .filter((match) => match.shouldLoad)
          .map(async (match) => {
            const id = match.route.id
            if (kept && Object.hasOwn(kept, id)) results[id] = { type: 'data', result: kept[id] }
            else {
              ran = true
              results[id] = await match.resolve()
            }
          }),
      )
      return results
    }
    // The URL the browser's loaders get (the page base, then the app's location), its location the app's
    const origin = url?.origin ?? 'http://localhost'
    const { pathname = '/', search = '', hash = '' } = parsePath(location)
    const context = await handler.query(
      new Request(new URL(normalizeBase(base) + location, origin), {
        ...(request && { headers: request.headers }),
        signal,
      }),
      // The route that failed named, not the boundary it would bubble to (none renders on the server)
      { dataStrategy, normalizePath: () => ({ pathname, search, hash }), skipLoaderErrorBubbling: true },
    )
    if (context instanceof Response) {
      const to = context.headers.get('Location') ?? '/'
      // As the browser's history: a path under the page base (React Router keeps the basename in it), else a URL
      const redirect = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(to) ? to : new URL(normalizeBase(base) + to, origin).href
      return { redirect, ran, value: { error: new Error(`a redirect to ${redirect}`) } satisfies Prepared }
    }
    if (context.errors) {
      const [route, failed] = Object.entries(context.errors)[0]!
      const error = new Error(
        `${String(app)}: React Router's route ${route} failed on the server (${describe(failed)}); error boundaries are not rendered on the server yet`,
        { cause: failed },
      )
      return { ran, value: { error } satisfies Prepared }
    }
    return {
      ran,
      // No loader's data (no route with a loader matched): the browser's router starts initialized without any
      ...(Object.keys(context.loaderData).length > 0 && {
        data: { loaderData: context.loaderData } satisfies RouterData,
      }),
      value: { router: createStaticRouter(handler.dataRoutes, context), base: normalizeBase(base) } satisfies Prepared,
    }
  }
  helm.serverRouter?.(preparer)

  // Outside a page view (or before one prepared the app): the router at the location no route of the app's matches
  const inertContext: StaticHandlerContext = {
    basename: basename || '/',
    location: { pathname: elsewhere, search: '', hash: '', state: null, key: 'default' },
    matches: handler.match(elsewhere) ?? [],
    loaderData: {},
    actionData: null,
    errors: null,
    statusCode: 200,
    loaderHeaders: {},
    actionHeaders: {},
    _match: (location) => handler.match(location),
  }
  const inert: Prepared = { router: createStaticRouter(handler.dataRoutes, inertContext), base: '' }

  const now = () => {
    const prepared = (helm.preparedRouter?.() as Prepared | undefined) ?? inert
    if ('error' in prepared) throw prepared.error
    return prepared
  }
  // A stable object (no Proxy): each member the page view's static router's
  // The browser's history makes a link's href the page base, then the path (React Router added the basename)
  const router: Record<string, unknown> = {
    createHref: (to: To) => now().base + (typeof to === 'string' ? to : createPath(to)),
  }
  for (const key of Object.keys(inert.router)) {
    if (key in router) continue
    Object.defineProperty(router, key, {
      enumerable: true,
      get: () => (now().router as unknown as Record<string, unknown>)[key],
    })
  }
  return router as unknown as DataRouter
}

/** On the server, nothing to guard (no navigation, a first load): the browser's `pageGuardsFirst` does it there */
export const pageGuardsFirst =
  (_router: DataRouter): (() => void) =>
  () => {}
