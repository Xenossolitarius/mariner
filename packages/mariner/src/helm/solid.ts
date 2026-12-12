// `mariner-fe/helm/solid`: Helm in Solid 2 components: any app's route by name, and the routes of an app whose table is
// `defineRoutes`'. Imports solid-js, @solidjs/web and the core by its package name (kept external in the build, so the
// app's copy of the core, or the page's shared one, is the one used), and the context `createSolidNavigator` provides
// the mount with (a chunk the adapter and Lighthouse's binding share): what a component does is attributed to that
// app. Named as the other bindings', so an app using a router of its own (@solidjs/router) imports both
import { type Accessor, type Component, createComponent, createSignal, flush, merge, omit, onSettled } from 'solid-js'
import { dynamic, type JSX } from '@solidjs/web'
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
import { solidMount } from '../navigator/solid-app'

/** An `'app:name'` route name, not a URL */
const NAME = /^[^\s/?#:]+:[^\s/?#:]+$/

/**
 * `HelmLink`'s props: an anchor's (but `href`), and `to` (a name of `routes`, an `'app:name'` of another app's
 * route, or a URL) with its `params`; `replace` and `state` for the navigation the link starts (they make the
 * link handle its click; without them it is a plain link Helm handles)
 */
export type HelmLinkProps<T extends RouteTable = {}, K extends string = string> = Omit<
  JSX.AnchorHTMLAttributes<HTMLAnchorElement>,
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

/** What `useHelm` reads: a route handle, an app's table, or its query keys */
type Source = { peek(): unknown; subscribe(fn: (match: unknown) => unknown): Stop }

/**
 * Where the page is (`select`: what the component shows of it), as an accessor: what reads it follows it when it
 * changes (`Object.is`; with `select`, only when the selected result does), not for another app's navigation. Call
 * it while the component runs. Three forms:
 *
 * - `useHelm('orders:order')`: the route of any app by name (`helm(key)`'s match): `{ params, data? }` while the
 *   page is at it, else null. Typed by `MarinerRoutes`. It never makes that app live
 * - `useHelm(routes)`: what the page's URL matches in the app's own `defineRoutes` table (`null`: none of its routes,
 *   so the component shows nothing of it): `{ name, params, search, data }`. While it is in the page, the app is
 *   live: Helm handles navigations to its routes. A table defined unattributed becomes this app's
 * - `useHelm(query)`: the app's own query keys (`defineQuery`), their values in the page's URL. While it is in the page, the
 *   app is live: a navigation that changes only such keys is Helm's
 *
 * Either way, once the component settled, the commit of a navigation that changes what it shows is in the page when
 * Solid applied it (at once). Hydrating, another app's route is its match without that app's data (what the app's
 * server render saw), then the page's once the component settled
 */
export function useHelm<K extends keyof MarinerRoutes>(key: K): Accessor<HandleMatch<MarinerRoutes[K]> | null>
export function useHelm<K extends keyof MarinerRoutes, S>(
  key: K,
  select: (match: HandleMatch<MarinerRoutes[K]> | null) => S,
): Accessor<S>
export function useHelm<P = RouteParams, K extends string = string>(
  key: UndeclaredRoute<K>,
): Accessor<HandleMatch<P> | null>
export function useHelm<P = RouteParams, S = unknown, K extends string = string>(
  key: UndeclaredRoute<K>,
  select: (match: HandleMatch<P> | null) => S,
): Accessor<S>
export function useHelm<T extends RouteTable, L>(routes: Routes<T, L>): Accessor<RouteMatch<T, L> | null>
export function useHelm<T extends RouteTable, L, S>(
  routes: Routes<T, L>,
  select: (match: RouteMatch<T, L> | null) => S,
): Accessor<S>
export function useHelm<K extends QueryKeys>(query: Query<K>): Accessor<QueryValues<K>>
export function useHelm<K extends QueryKeys, S>(query: Query<K>, select: (values: QueryValues<K>) => S): Accessor<S>
export function useHelm(source: string | Routes | Query, select?: (match: never) => unknown): Accessor<unknown> {
  const mount = solidMount()
  const { app } = mount
  if (typeof source !== 'string' && 'current' in source && source.app === null && app !== null)
    registerRoutes(app, source)
  const readable: Source =
    typeof source === 'string'
      ? forApp(app).helm<RouteParams>(source)
      : 'current' in source
        ? { peek: () => source.current(), subscribe: (fn) => source.subscribe(fn) }
        : (source as Source)
  // Hydrating another app's route: its match without that app's data, until the component settled
  let bare = mount.hydrating && typeof source === 'string' && !source.startsWith(`${app}:`)

  /** The value shown for a match (as the server saw it while `bare`), selected */
  const shownOf = (value: unknown) => {
    const match = value as HandleMatch | null
    const shown = bare && match?.data !== undefined ? { ...match, data: undefined } : match
    return select ? (select as (match: unknown) => unknown)(shown) : shown
  }
  let match = readable.peek()
  let shown = shownOf(match)
  const [version, setVersion] = createSignal(0)

  /** Shows the match now: true when what the component shows changed */
  const follow = (force: boolean) => {
    const next = readable.peek()
    if (!force && Object.is(next, match)) return false
    match = next
    const selected = shownOf(next)
    if (Object.is(selected, shown)) return false
    shown = selected
    setVersion((count) => count + 1)
    return true
  }

  // Subscribed once the component settled (whatever reads it: the table's subscription makes the app live). Never
  // on the server
  onSettled(() => {
    if (bare) {
      bare = false
      follow(true)
    }
    return readable.subscribe(() => {
      // The commit is in the page once Solid applied it: at once (in one of Solid's own flushes, as it goes on)
      if (follow(false)) flush()
    })
  })

  return () => {
    version()
    return shown
  }
}

/** `navigate` as the component's app (`mariner-helm:navigate`'s `app`, its state in the entry) */
export const useHelmNavigate = (): Navigate => forApp(solidMount().app).navigate

/**
 * Asks `guard` before a navigation that leaves this app's current page (another route of it, other params, or none
 * of its routes), while the component is in the page (from when it settled): `false` refuses it. Call it while the
 * component runs
 */
export function useLeaveGuard(guard: Guard): void {
  const helm = forApp(solidMount().app)
  onSettled(() => helm.addGuard((navigation) => !navigation.leaving || guard(navigation)))
}

/** The anchor: no computation per link (the tag never changes) */
const Anchor = /* @__PURE__ */ dynamic(() => 'a', { static: true }) as unknown as Component<Record<string, unknown>>

/** The props `HelmLink` takes for itself; the others are the anchor's */
const OWN = ['to', 'routes', 'params', 'replace', 'state', 'onClick'] as const

/**
 * A plain `<a href>` to a route: `<HelmLink routes={routes} to="product" params={{ id }}>`, or another app's,
 * `<HelmLink to="app3:product" params={{ id }}>`. Helm handles the click (a link to an app that is not on the page is
 * a page load); with `replace` or `state` the link starts the navigation itself. Its `href` follows its props
 */
export function HelmLink<T extends RouteTable = {}, K extends string = string>(
  props: HelmLinkProps<T, K>,
): JSX.Element {
  const own = props as HelmLinkProps & { params?: RouteParams; onClick?: unknown }
  const helm = forApp(solidMount().app)
  const href = () => linkHref(helm, own.to, own.params, own.routes as Pick<Routes, 'href' | 'names'> | undefined)
  return createComponent(
    Anchor,
    merge(omit(props as Record<string, unknown>, ...OWN), {
      get href() {
        return href()
      },
      onClick(event: MouseEvent) {
        const click = own.onClick
        // The anchor's own handler (Solid's `onClick`: a function, or `[handler, data]`)
        if (typeof click === 'function') (click as (event: MouseEvent) => void)(event)
        else if (Array.isArray(click) && typeof click[0] === 'function') {
          ;(click[0] as (data: unknown, event: MouseEvent) => void)(click[1], event)
        }
        if ((!own.replace && own.state === undefined) || ignored(event)) return
        event.preventDefault()
        helm.navigate(href(), { replace: own.replace, state: own.state })
      },
    }),
  ) as JSX.Element
}
