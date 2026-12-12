// `mariner-fe/helm/lit`: Helm in Lit elements, as reactive controllers: any app's route by name, and the routes of an
// app whose table is `defineRoutes`'. Imports the core by its package name (kept external in the build, so the app's
// copy of the core, or the page's shared one, is the one used), Lit's types only, and the mount lookup the adapter
// shares (a chunk of its own): what an element does is attributed to the app of the mount it is in. Named as the other
// bindings' (`helmLink` a function: Lit has no components), so an app using a router of its own imports both
import type { ReactiveController, ReactiveControllerHost } from 'lit'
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
import { litMount } from '../navigator/lit-app'

/** A Lit element: a controller's host */
export type LitHost = ReactiveControllerHost & object

/** What `useHelm` gives: the match (or the selection) the element shows, read in its `render` */
export type HelmValue<T> = { readonly value: T }

/** An `'app:name'` route name, not a URL */
const NAME = /^[^\s/?#:]+:[^\s/?#:]+$/

/** The link's URL: a route of the table, another app's route, or `to` itself (a URL) */
const linkHref = (helm: Helm, to: string, params?: RouteParams, routes?: Pick<Routes, 'href' | 'names'>) =>
  routes?.names.includes(to) ? routes.href(to, params) : NAME.test(to) ? helm.href(to, params) : to

/** A click the browser handles itself (another tab, a download, a handler that took it) */
const ignored = (event: MouseEvent) =>
  event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey

/** Whether the host's next render adopts the server's shadow DOM (Lit's hydration support notes it) */
const hydrating = (host: LitHost) => (host as { _$needsHydration?: boolean })._$needsHydration === true

/** Whether the host rendered once already (a host connected again: what a controller follows starts again at once) */
const updated = (host: LitHost) => (host as { hasUpdated?: boolean }).hasUpdated === true

/** What `useHelm` reads: a route handle, an app's table, or its query keys */
type Source = { peek(): unknown; subscribe(fn: (match: unknown) => unknown): Stop }

class HelmController implements ReactiveController, HelmValue<unknown> {
  readonly #host: LitHost
  readonly #source: string | Routes | Query
  readonly #select: ((match: unknown) => unknown) | undefined
  #readable: Source | undefined
  #match: unknown
  #shown: unknown
  /** Hydrating another app's route: its match without that app's data, until the element hydrated */
  #bare = false
  #stop: Stop | undefined

  constructor(host: LitHost, source: string | Routes | Query, select: ((match: unknown) => unknown) | undefined) {
    this.#host = host
    this.#source = source
    this.#select = select
    host.addController(this)
  }

  /** The route and its match, once: when the element first renders (its mount is known by then) */
  #attach(): Source {
    if (this.#readable) return this.#readable
    const source = this.#source
    const { app } = litMount(this.#host)
    if (typeof source !== 'string' && 'current' in source && source.app === null && app !== null)
      registerRoutes(app, source)
    const readable: Source =
      typeof source === 'string'
        ? forApp(app).helm<RouteParams>(source)
        : 'current' in source
          ? { peek: () => source.current(), subscribe: (fn) => source.subscribe(fn) }
          : (source as Source)
    this.#readable = readable
    this.#bare = hydrating(this.#host) && typeof source === 'string' && !source.startsWith(`${app}:`)
    this.#match = readable.peek()
    this.#shown = this.#shownOf(this.#match)
    return readable
  }

  /** The value shown for a match (as the server saw it while `bare`), selected */
  #shownOf(value: unknown) {
    const match = value as HandleMatch | null
    const shown = this.#bare && match?.data !== undefined ? { ...match, data: undefined } : match
    return this.#select ? this.#select(shown) : shown
  }

  get value() {
    this.#attach()
    return this.#shown
  }

  /** Shows the match now: true when what the element shows changed (it updates) */
  #follow(force: boolean) {
    const next = this.#attach().peek()
    if (!force && Object.is(next, this.#match)) return false
    this.#match = next
    const selected = this.#shownOf(next)
    if (Object.is(selected, this.#shown)) return false
    this.#shown = selected
    this.#host.requestUpdate()
    return true
  }

  /**
   * Subscribed from the first update on (never on the server; a table's subscription makes the app live): a commit
   * that changes what the element shows waits for its update
   */
  #subscribe() {
    this.#stop ??= this.#attach().subscribe(() => (this.#follow(false) ? this.#host.updateComplete : undefined))
  }

  hostConnected() {
    if (!updated(this.#host)) return
    this.#subscribe()
    this.#follow(false)
  }

  hostUpdate() {
    this.#subscribe()
  }

  hostUpdated() {
    if (!this.#bare) return
    // Hydrated: the page's match from now on (an update after this one, not inside it)
    this.#bare = false
    queueMicrotask(() => this.#follow(true))
  }

  hostDisconnected() {
    this.#stop?.()
    this.#stop = undefined
  }
}

/**
 * Where the page is (`select`: what the element shows of it), as a controller of the element `host`: read `.value` in
 * its `render`; the element updates when it changes (`Object.is`; with `select`, only when the selected result does),
 * not for another app's navigation. Make it as the element is made (`#order = useHelm(this, 'orders:order')`). Three
 * forms:
 *
 * - `useHelm(host, 'orders:order')`: the route of any app by name (`helm(key)`'s match): `{ params, data? }` while
 *   the page is at it, else null. Typed by `MarinerRoutes`. It never makes that app live
 * - `useHelm(host, routes)`: what the page's URL matches in the app's own `defineRoutes` table (`null`: none of its
 *   routes): `{ name, params, search, data }`. While the element is in the page, the app is live: Helm handles
 *   navigations to its routes. A table defined unattributed becomes this app's
 * - `useHelm(host, query)`: the app's own query keys (`defineQuery`), their values in the page's URL. While the element is in the page, the
 *   app is live: a navigation that changes only such keys is Helm's
 *
 * Either way, from its first update on, the commit of a navigation that changes what it shows waits for the
 * element's update. Hydrating, another app's route is its match without that app's data (what the app's server render
 * saw), then the page's
 */
export function useHelm<K extends keyof MarinerRoutes>(
  host: LitHost,
  key: K,
): HelmValue<HandleMatch<MarinerRoutes[K]> | null>
export function useHelm<K extends keyof MarinerRoutes, S>(
  host: LitHost,
  key: K,
  select: (match: HandleMatch<MarinerRoutes[K]> | null) => S,
): HelmValue<S>
export function useHelm<P = RouteParams, K extends string = string>(
  host: LitHost,
  key: UndeclaredRoute<K>,
): HelmValue<HandleMatch<P> | null>
export function useHelm<P = RouteParams, S = unknown, K extends string = string>(
  host: LitHost,
  key: UndeclaredRoute<K>,
  select: (match: HandleMatch<P> | null) => S,
): HelmValue<S>
export function useHelm<T extends RouteTable, L>(
  host: LitHost,
  routes: Routes<T, L>,
): HelmValue<RouteMatch<T, L> | null>
export function useHelm<T extends RouteTable, L, S>(
  host: LitHost,
  routes: Routes<T, L>,
  select: (match: RouteMatch<T, L> | null) => S,
): HelmValue<S>
export function useHelm<K extends QueryKeys>(host: LitHost, query: Query<K>): HelmValue<QueryValues<K>>
export function useHelm<K extends QueryKeys, S>(
  host: LitHost,
  query: Query<K>,
  select: (values: QueryValues<K>) => S,
): HelmValue<S>
export function useHelm(
  host: LitHost,
  source: string | Routes | Query,
  select?: (match: never) => unknown,
): HelmValue<unknown> {
  return new HelmController(host, source, select as ((match: unknown) => unknown) | undefined)
}

/**
 * `navigate` as the app of the element `host` (`mariner-helm:navigate`'s `app`, its state in the entry): the mount
 * is looked up when it is called
 */
export const useHelmNavigate = (host: LitHost): Navigate =>
  ((...args: Parameters<Navigate>) => forApp(litMount(host).app).navigate(...args)) as Navigate

class GuardController implements ReactiveController {
  readonly #host: LitHost
  readonly #guard: Guard
  #stop: Stop | undefined

  constructor(host: LitHost, guard: Guard) {
    this.#host = host
    this.#guard = guard
    host.addController(this)
  }

  #add() {
    this.#stop ??= forApp(litMount(this.#host).app).addGuard(
      (navigation) => !navigation.leaving || this.#guard(navigation),
    )
  }

  hostConnected() {
    if (updated(this.#host)) this.#add()
  }

  hostUpdate() {
    this.#add()
  }

  hostDisconnected() {
    this.#stop?.()
    this.#stop = undefined
  }
}

/**
 * Asks `guard` before a navigation that leaves this app's current page (another route of it, other params, or none
 * of its routes), while the element `host` is in the page (from its first update): `false` refuses it. Make it as
 * the element is made
 */
export function useLeaveGuard(host: LitHost, guard: Guard): void {
  new GuardController(host, guard)
}

/**
 * `helmLink`'s options: `routes` (the app's table, for a name of it), the link's `params`, and `replace` and `state`
 * for the navigation the link starts
 */
export type HelmLinkOptions<T extends RouteTable = {}, K extends string = string> = {
  routes?: Pick<Routes<T>, 'href' | 'names' | 'table'>
  replace?: boolean
  state?: unknown
} & LinkParams<T, K>

/** A link's attributes: its URL, and the click handler for an anchor (`<a href=${link.href} @click=${link.onClick}>`) */
export type HelmLinkAttributes = { readonly href: string; readonly onClick: (event: MouseEvent) => void }

/**
 * A link to a route, in the element `host`'s `render`: `helmLink(this, 'product', { routes, params: { id } })`, or
 * another app's, `helmLink(this, 'app3:product', { params: { id } })`; `to` may be a URL too. Bind both:
 * `<a href=${link.href} @click=${link.onClick}>` (the server writes the `href`). The click starts the navigation as
 * the element's app (with `replace` and `state`), unless the browser keeps it (a modifier key, another button, a
 * `target`, a `download`, a handler that prevented it). A plain `<a href>` to the same URL navigates as the app too,
 * with no `replace` or `state`. A link to an app that is not on the page is a page load
 */
export function helmLink<T extends RouteTable = {}, K extends string = string>(
  host: LitHost,
  to: K,
  ...[options]: {} extends LinkParams<T, K> ? [options?: HelmLinkOptions<T, K>] : [options: HelmLinkOptions<T, K>]
): HelmLinkAttributes {
  const own = (options ?? {}) as HelmLinkOptions & { params?: RouteParams }
  const helm = forApp(litMount(host).app)
  const href = linkHref(helm, to, own.params, own.routes as Pick<Routes, 'href' | 'names'> | undefined)
  return {
    href,
    onClick(event: MouseEvent) {
      const anchor = event.currentTarget as Partial<HTMLAnchorElement> | null
      if (ignored(event) || (anchor?.target && anchor.target !== '_self') || anchor?.hasAttribute?.('download')) return
      event.preventDefault()
      helm.navigate(href, { replace: own.replace, state: own.state })
    },
  }
}
