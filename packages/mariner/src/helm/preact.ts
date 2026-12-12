// `mariner-fe/helm/preact`: Helm in Preact components: any app's route by name, and the routes of an app whose table
// is `defineRoutes`'. Imports preact and the core by its package name (kept external in the build, so the app's copy
// of the core, or the page's shared one, is the one used), and the context `createPreactNavigator` provides the mount
// with (a chunk the adapter and Lighthouse's binding share): what a component does is attributed to that app. Named as
// the React binding's, so an app using preact-router or wouter as well imports both without a clash
import { type AnchorHTMLAttributes, h, type JSX, type TargetedMouseEvent } from 'preact'
import { useContext, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks'
import {
  forApp,
  type Guard,
  type HandleMatch,
  type Helm,
  type LinkParams,
  type Navigate,
  type Query,
  type QueryKeys,
  type QueryValues,
  registerRoutes,
  type RouteMatch,
  type RouteParams,
  type Routes,
  type RouteTable,
  type Stop,
  type UndeclaredRoute,
} from 'mariner-fe/helm'
import { AppContext } from '../navigator/preact-app'

/** An `'app:name'` route name, not a URL */
const NAME = /^[^\s/?#:]+:[^\s/?#:]+$/

/**
 * `HelmLink`'s props: an anchor's (but `href`), and `to` (a name of `routes`, an `'app:name'` of another app's
 * route, or a URL) with its `params`; `replace` and `state` for the navigation the link starts (they make the
 * link handle its click; without them it is a plain link Helm handles)
 */
export type HelmLinkProps<T extends RouteTable = {}, K extends string = string> = Omit<
  AnchorHTMLAttributes<HTMLAnchorElement>,
  'href'
> & {
  to: K
  routes?: Pick<Routes<T>, 'href' | 'names' | 'table'>
  replace?: boolean
  state?: unknown
} & LinkParams<T, K>

/** The link's URL: a route of the table, another app's route, or `to` itself (a URL) */
const linkHref = (helm: Helm, to: string, params?: RouteParams, routes?: Pick<Routes, 'href' | 'names'>) =>
  routes?.names.includes(to) ? routes.href(to, params) : NAME.test(to) ? helm.href(to, params) : to

/** A click the browser handles itself (another tab, a download, a handler that took it) */
const ignored = (event: MouseEvent) =>
  event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey

/** Helm as the component's app: the one `createPreactNavigator` names, else the page's */
const useAppHelm = () => forApp(useContext(AppContext).app)

/** What `useHelm` reads: a route handle, an app's table, or its query keys */
type Source = { peek(): unknown; subscribe(fn: (match: unknown) => unknown): Stop }

/**
 * Where the page is (`select`: what the component renders of it): the component renders again only when it
 * changes (`Object.is`; with `select`, only when the selected result does), not for another app's navigation. Three
 * forms:
 *
 * - `useHelm('orders:order')`: the route of any app by name (`helm(key)`'s match): `{ params, data? }` while the
 *   page is at it, else null. Typed by `MarinerRoutes`. It never makes that app live
 * - `useHelm(routes)`: what the page's URL matches in the app's own `defineRoutes` table (`null`: none of its routes,
 *   so the component renders nothing of it): `{ name, params, search, data }`. While it is mounted, the app is live:
 *   Helm handles navigations to its routes. A table defined unattributed becomes this app's
 * - `useHelm(query)`: the app's own query keys (`defineQuery`), their values in the page's URL. While it is mounted, the
 *   app is live: a navigation that changes only such keys is Helm's
 *
 * Either way the commit of a navigation that changes what it renders waits for this component's render. Hydrating,
 * another app's route is its match without that app's data (what the app's server render saw), then the page's
 */
export function useHelm<K extends keyof MarinerRoutes>(key: K): HandleMatch<MarinerRoutes[K]> | null
export function useHelm<K extends keyof MarinerRoutes, S>(
  key: K,
  select: (match: HandleMatch<MarinerRoutes[K]> | null) => S,
): S
export function useHelm<P = RouteParams, K extends string = string>(key: UndeclaredRoute<K>): HandleMatch<P> | null
export function useHelm<P = RouteParams, S = unknown, K extends string = string>(
  key: UndeclaredRoute<K>,
  select: (match: HandleMatch<P> | null) => S,
): S
export function useHelm<T extends RouteTable, L>(routes: Routes<T, L>): RouteMatch<T, L> | null
export function useHelm<T extends RouteTable, L, S>(
  routes: Routes<T, L>,
  select: (match: RouteMatch<T, L> | null) => S,
): S
export function useHelm<K extends QueryKeys>(query: Query<K>): QueryValues<K>
export function useHelm<K extends QueryKeys, S>(query: Query<K>, select: (values: QueryValues<K>) => S): S
export function useHelm(source: string | Routes | Query, select?: (match: never) => unknown): unknown {
  const mount = useContext(AppContext)
  const { app } = mount
  if (typeof source !== 'string' && 'current' in source && source.app === null && app !== null)
    registerRoutes(app, source)
  // The route's handle (one per app and key), or the table with its match as the snapshot
  const readable = useMemo(
    (): Source =>
      typeof source === 'string'
        ? forApp(app).helm<RouteParams>(source)
        : 'current' in source
          ? { peek: () => source.current(), subscribe: (fn) => source.subscribe(fn) }
          : (source as Source),
    [app, source],
  )

  // The selected value, computed again only for another match: the same object while the match is the same one.
  // `bare`: another app's route as the app's server render saw it, its match without that app's data
  const selected = (bare?: boolean) => {
    // Nothing read yet: no match is this function
    let input: unknown = selected
    let output: unknown
    return () => {
      const value = readable.peek() as HandleMatch | null
      if (!Object.is(value, input)) {
        input = value
        const shown = bare && value?.data !== undefined ? { ...value, data: undefined } : value
        output = select ? (select as (match: unknown) => unknown)(shown) : shown
      }
      return output
    }
  }
  const snapshot = useMemo(() => selected(), [readable, select])
  // Hydrating another app's route: what the server saw until the component is in the page
  const [bare, setBare] = useState(() => mount.hydrating && typeof source === 'string' && !source.startsWith(`${app}:`))
  const serverSnapshot = useMemo(() => (bare ? selected(true) : snapshot), [bare, snapshot])
  const read = bare ? serverSnapshot : snapshot
  const value = read()

  // What the component rendered last, and the snapshot of its last render: a change it would render the same is
  // nothing for the commit to wait for
  const shown = useRef<{ value: unknown; snapshot: () => unknown }>({ value, snapshot: read })
  const rendered = useRef<(() => void)[]>([])
  const [, rerender] = useState(0)
  /** The commits waiting for this component's render: rendered (or unmounted) */
  const done = () => {
    for (const resolve of rendered.current.splice(0)) resolve()
  }
  useLayoutEffect(() => {
    shown.current = { value, snapshot: read }
    done()
  })
  useLayoutEffect(() => {
    if (bare) setBare(false)
    let first = true
    const stop = readable.subscribe(() => {
      if (first) return void (first = false)
      if (Object.is(shown.current.snapshot(), shown.current.value)) return
      rerender((count) => count + 1)
      // Rendered once this component committed it (or unmounted)
      return new Promise<void>((resolve) => rendered.current.push(resolve))
    })
    // A change between the render and now
    if (!Object.is(shown.current.snapshot(), shown.current.value)) rerender((count) => count + 1)
    return stop
  }, [readable])
  useLayoutEffect(() => done, [])
  return value
}

/** `navigate` as the component's app (`mariner-helm:navigate`'s `app`, its state in the entry) */
export const useHelmNavigate = (): Navigate => useAppHelm().navigate

/**
 * Asks `guard` before a navigation that leaves this app's current page (another route of it, other params, or none
 * of its routes), while the component is mounted: `false` refuses it. Always the guard of the last render. Added in a
 * layout effect (Preact runs `useEffect` after the next frame): it guards from the render that committed it
 */
export function useLeaveGuard(guard: Guard): void {
  const helm = useAppHelm()
  const latest = useRef(guard)
  latest.current = guard
  useLayoutEffect(() => helm.addGuard((navigation) => !navigation.leaving || latest.current(navigation)), [helm])
}

/**
 * A plain `<a href>` to a route: `<HelmLink routes={routes} to="product" params={{ id }}>`, or another app's,
 * `<HelmLink to="app3:product" params={{ id }}>`. Helm handles the click (a link to an app that is
 * not on the page is a page load); with `replace` or `state` the link starts the navigation itself
 */
export function HelmLink<T extends RouteTable = {}, K extends string = string>(
  props: HelmLinkProps<T, K>,
): JSX.Element {
  const { to, routes, replace, state, params, onClick, ...anchor } = props as HelmLinkProps & {
    params?: RouteParams
  }
  const helm = useAppHelm()
  const href = linkHref(helm, to, params, routes as Pick<Routes, 'href' | 'names'> | undefined)
  return h('a', {
    ...anchor,
    href,
    onClick(event: TargetedMouseEvent<HTMLAnchorElement>) {
      ;(onClick as ((event: TargetedMouseEvent<HTMLAnchorElement>) => void) | undefined)?.(event)
      if ((!replace && state === undefined) || ignored(event)) return
      event.preventDefault()
      helm.navigate(href, { replace, state })
    },
  })
}
