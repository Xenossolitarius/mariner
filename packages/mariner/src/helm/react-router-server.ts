// `mariner-fe/helm/react-router/server` (server rendering, experimental): React Router on the server, what a server
// module and `sail dev`'s SSR environment use in place of `mariner-fe/helm/react-router` for an `ssr` app (its history
// module imports it). `createHelmRouter(routes)` is a static handler made once, a preparation per page view (Helm's
// scoped runtime runs it before the app's islands render: the loaders, once per page view, or the data an earlier
// call carried) and a stable router for `<RouterProvider router>`: each member the page view's static router's. The
// app's code is the browser's. Imports react-router (no UNSAFE API of its own), the core by its package name, and the
// browser entry's data strategy over the server's answers
import {
  createPath,
  createStaticHandler,
  createStaticRouter,
  type DataRouter,
  type DataStrategyFunction,
  isRouteErrorResponse,
  matchRoutes,
  parsePath,
  type RouteObject,
  type StaticHandlerContext,
  type To,
} from 'react-router'
import { forApp, type RouterPreparer } from 'mariner-fe/helm'
import {
  createHelmHistory,
  elsewhereRoute,
  type HelmRouterOptions,
  keptStrategy,
  revivedErrors,
  type ServerData,
  serverAnswer,
} from './react-router'
import { ELSEWHERE_PATH, reactRouterTable, tableUnder, underBase } from './normalize'

export { createHelmHistory, elsewhereRoute }
export type { HelmHistoryOptions, HelmRouterOptions, ReactRouterHistory } from './react-router'

/** What a page view prepared for the app's router (`preparedRouter()`): its static router, or why it cannot render */
type Prepared = { router: DataRouter; base: string } | { error: Error }

/** Development, as the server build (or `sail dev`'s process) has `process.env.NODE_ENV` */
const dev = () => {
  try {
    return process.env.NODE_ENV !== 'production'
  } catch {
    return false
  }
}

/**
 * The errors a page view's boundaries caught as the hydration data carries them (React Router's own
 * `serializeErrors`): a thrown response with its status, text and data, an Error with its message and type
 */
const sentErrors = (errors: Record<string, unknown>) => {
  const sent: Record<string, unknown> = {}
  for (const [id, error] of Object.entries(errors)) {
    sent[id] = isRouteErrorResponse(error)
      ? {
          status: error.status,
          statusText: error.statusText,
          data: error.data,
          internal: (error as { internal?: boolean }).internal === true,
          __type: 'RouteErrorResponse',
        }
      : error instanceof Error
        ? { message: error.message, __type: 'Error', ...(error.name !== 'Error' && { __subType: error.name }) }
        : error
  }
  return sent
}

/**
 * In production, what a boundary shows of an Error the server caught: none of its text (React Router's
 * `sanitizeErrors`); a thrown response as it is
 */
const shownErrors = (errors: Record<string, unknown>) => {
  if (dev()) return errors
  const shown: Record<string, unknown> = {}
  for (const [id, error] of Object.entries(errors)) {
    if (error instanceof Error && !isRouteErrorResponse(error)) {
      const sanitized = new Error('Unexpected Server Error')
      sanitized.stack = ''
      shown[id] = sanitized
    } else shown[id] = error
  }
  return shown
}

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
 * signal; a `lazy` route loaded first; the app's own `dataStrategy` around them), or takes the data and errors an
 * earlier call of the page view carried. A loader's redirect leaves the app's islands to the browser. A loader's
 * error renders its route's error boundary (the nearest `ErrorBoundary`/`errorElement` above or at it), carried for
 * the browser to hydrate the same (in production an Error's text is not sent: `Unexpected Server Error`); with no
 * boundary it fails their render. Outside a page view, the router renders nothing (the location no route of the
 * app's matches).
 *
 * A page that answers a form (`submission`: a `POST`) runs the action of the route the URL matches first, once per
 * page view, then the loaders: its data is `useActionData()`'s, on the server and in the browser's first render, its
 * error its boundary's, its `Set-Cookie` values and its redirect the page's. A route without an action renders as for
 * a `GET`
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

  const preparer: RouterPreparer = async ({ url, base, signal, request, carried, submission }) => {
    const path = url ? under(url.pathname, normalizeBase(base)) : null
    const location = locate(path, url?.search ?? '')
    // What an earlier call of the page view carried: each route's data and the errors its boundaries caught
    const kept: ServerData | undefined =
      isRecord(carried) && isRecord(carried.loaderData)
        ? {
            loaderData: carried.loaderData,
            ...(isRecord(carried.actionData) && { actionData: carried.actionData }),
            errors: revivedErrors(isRecord(carried.errors) ? carried.errors : undefined),
          }
        : undefined
    if (isRecord(carried) && typeof carried.redirect === 'string') {
      // The form's action ran in an earlier call of the page view, and sent the visitor there
      const { redirect } = carried
      return { redirect, submitted: true, value: { error: new Error(`a redirect to ${redirect}`) } satisfies Prepared }
    }
    /**
     * What ran here: a loader or an action, the form's action (never again in this page view), and what its response
     * sets (a loader's `Set-Cookie` is not sent)
     */
    const did: { ran: boolean; submitted?: true; cookies?: string[] } = { ran: false }
    /** The routes whose loader (or action) failed here, in the order they did: the one the render names */
    const failed: string[] = []
    // The data an earlier call carried (an error its boundary caught too), else the route's loader (a `lazy` route
    // loaded first), through the app's own strategy when it has one
    const dataStrategy = keptStrategy(
      options.dataStrategy,
      (match, { matches }) => kept && serverAnswer(kept, match, matches),
      false,
      (match, result, { method }) => {
        const action = method === 'POST'
        if (action ? !match.shouldLoad || !match.route.action : !match.route.loader) return
        did.ran = true
        if (action) did.submitted = true
        if (result.type === 'error') failed.push(action ? `${match.route.id} (its action)` : match.route.id)
      },
    )
    // The URL the browser's loaders get (the page base, then the app's location), its location the app's
    const origin = url?.origin ?? 'http://localhost'
    const { pathname = '/', search = '', hash = '' } = parsePath(location)
    const query = (form?: typeof submission) =>
      handler.query(
        new Request(new URL(normalizeBase(base) + location, origin), {
          ...(request && { headers: request.headers }),
          ...(form && { method: 'POST', body: form.body as BodyInit | undefined }),
          signal,
        }),
        // The static handler's strategy takes no router context (`unknown`): the app's own is the browser's
        {
          dataStrategy: dataStrategy as DataStrategyFunction<unknown>,
          normalizePath: () => ({ pathname, search, hash }),
        },
      )
    let context = await query(location === elsewhere || kept ? undefined : submission)
    // No action on the route (React Router's 405, nothing run): not this app's form, the page as for a GET
    if (!(context instanceof Response) && context.statusCode === 405 && submission && !kept && !did.submitted) {
      failed.length = 0
      context = await query()
    }
    if (did.submitted) {
      const set = context instanceof Response ? [context.headers] : Object.values(context.actionHeaders)
      const cookies = set.flatMap((headers) => headers.getSetCookie())
      if (cookies.length > 0) did.cookies = cookies
    }
    if (context instanceof Response) {
      const to = context.headers.get('Location') ?? '/'
      // As the browser's history: a path under the page base (React Router keeps the basename in it), else a URL
      const redirect = /^(?:[a-z][a-z\d+.-]*:|\/\/)/i.test(to) ? to : new URL(normalizeBase(base) + to, origin).href
      return {
        ...did,
        redirect,
        // For the page view's next call, which must not run the action again
        ...(did.submitted && { data: { loaderData: {}, redirect } satisfies ServerData }),
        value: { error: new Error(`a redirect to ${redirect}`) } satisfies Prepared,
      }
    }
    let errors = context.errors
    if (errors) {
      // React Router keys an error by the boundary that caught it: the nearest route above (or at) the one that
      // failed with an `ErrorBoundary`/`errorElement`, else the first match
      // (the error as React Router has it: a thrown `Response` or `data()` made a route error response)
      const [boundaryId, error] = Object.entries(errors)[0]!
      const boundary = context.matches.find((match) => match.route.id === boundaryId)?.route
      // The route named: the first that failed here, else (carried) the boundary's
      const route = failed[0] ?? boundaryId
      if (boundary?.ErrorBoundary == null && boundary?.errorElement == null) {
        const failure = new Error(
          `${String(app)}: React Router's route ${route} failed on the server (${describe(error)}), and no route above it has an error boundary (the island renders in the browser)`,
          { cause: error },
        )
        return { ...did, value: { error: failure } satisfies Prepared }
      }
      // Its boundary renders it, as in the browser: a thrown response is the app's answer, an Error worth a line
      if (failed.length > 0 && !isRouteErrorResponse(error)) {
        console.error(
          `[mariner] ${String(app)}: React Router's route ${route} failed on the server; its error boundary (${boundaryId}) renders it:`,
          error,
        )
      }
      errors = shownErrors(errors)
    }
    // Each route with a loader: React Router notes `undefined` for a matched route without one (a `lazy` one too)
    const loaderData: Record<string, unknown> = {}
    for (const { route } of context.matches) {
      if (route.loader && Object.hasOwn(context.loaderData, route.id))
        loaderData[route.id] = context.loaderData[route.id]
    }
    // An action that gave nothing (`undefined`) has no data to send
    const given = Object.entries(kept?.actionData ?? context.actionData ?? {}).filter(
      ([, value]) => value !== undefined,
    )
    const actionData = given.length > 0 ? Object.fromEntries(given) : null
    const data: ServerData | undefined =
      Object.keys(loaderData).length > 0 || actionData || errors
        ? { loaderData, ...(actionData && { actionData }), ...(errors && { errors: sentErrors(errors) }) }
        : undefined
    return {
      ...did,
      // No loader's data nor error (no route with a loader matched): the browser's router starts initialized
      ...(data && { data }),
      value: {
        router: createStaticRouter(handler.dataRoutes, { ...context, actionData, errors }),
        base: normalizeBase(base),
      } satisfies Prepared,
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
