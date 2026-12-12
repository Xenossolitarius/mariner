// `mariner-fe/helm/vue`: Helm in Vue components: any app's route by name, and the routes of an app whose table is
// `defineRoutes`'.
// Imports vue and the core by its package name (kept external in the build, so the app's copy of the core, or the
// page's shared one, is the one used), nothing else. What a component does is attributed to its app: the name
// `createVueNavigator` provides for each mount. Named so an app using vue-router as well imports both without a
// clash (vue-router has `useRoute`, `RouterLink`, `onBeforeRouteLeave`)
import {
  computed,
  type ComputedRef,
  defineComponent,
  getCurrentInstance,
  getCurrentScope,
  h,
  hasInjectionContext,
  inject,
  nextTick,
  onMounted,
  onScopeDispose,
  type SetupContext,
  shallowRef,
} from 'vue'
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

/** What `createVueNavigator` provides the mount's app name as (`Symbol.for`: the same key in every copy) */
const APP = Symbol.for('mariner.app')

/** The component's app: the name its Vue app provides (`createVueNavigator`), else null (the page) */
const appOf = () => (hasInjectionContext() ? inject<string | null>(APP, null) : null)

/** An `'app:name'` route name, not a URL */
const NAME = /^[^\s/?#:]+:[^\s/?#:]+$/

/**
 * `HelmLink`'s props: `to` (a name of `routes`, an `'app:name'` of another app's route, or a URL) with its
 * `params`; `replace` and `state` for the navigation the link starts (they make the link handle its click; without
 * them it is a plain link Helm handles)
 */
export type HelmLinkProps<T extends RouteTable = {}, K extends string = string> = {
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

/**
 * Where the page is, as a read-only ref (`select`: what the component uses of it, computed again only for another
 * match), the same object until it changes. Three forms:
 *
 * - `useHelm('orders:order')`: the route of any app by name (`helm(key)`'s match): `{ params, data? }` while the
 *   page is at it, else null. Typed by `MarinerRoutes`. It never makes that app live
 * - `useHelm(routes)`: what the page's URL matches in the app's own `defineRoutes` table (`null`: none of its routes,
 *   so the component renders nothing of it): `{ name, params, search, data }`. While the component lives, the app is
 *   live: Helm handles navigations to its routes. A table defined unattributed becomes this app's
 * - `useHelm(query)`: the app's own query keys (`defineQuery`), their values in the page's URL. While the component lives, the
 *   app is live: a navigation that changes only such keys is Helm's
 *
 * Either way the commit of a navigation that changes it waits for this component's render; the subscription ends
 * with the component (or the effect scope it was called in)
 */
export function useHelm<K extends keyof MarinerRoutes>(key: K): ComputedRef<HandleMatch<MarinerRoutes[K]> | null>
export function useHelm<K extends keyof MarinerRoutes, S>(
  key: K,
  select: (match: HandleMatch<MarinerRoutes[K]> | null) => S,
): ComputedRef<S>
export function useHelm<P = RouteParams, K extends string = string>(
  key: UndeclaredRoute<K>,
): ComputedRef<HandleMatch<P> | null>
export function useHelm<P = RouteParams, S = unknown, K extends string = string>(
  key: UndeclaredRoute<K>,
  select: (match: HandleMatch<P> | null) => S,
): ComputedRef<S>
export function useHelm<T extends RouteTable, L>(routes: Routes<T, L>): ComputedRef<RouteMatch<T, L> | null>
export function useHelm<T extends RouteTable, L, S>(
  routes: Routes<T, L>,
  select: (match: RouteMatch<T, L> | null) => S,
): ComputedRef<S>
export function useHelm<K extends QueryKeys>(query: Query<K>): ComputedRef<QueryValues<K>>
export function useHelm<K extends QueryKeys, S>(query: Query<K>, select: (values: QueryValues<K>) => S): ComputedRef<S>
export function useHelm(source: string | Routes | Query, select?: (match: never) => unknown): ComputedRef<unknown> {
  const app = appOf()
  const handle = typeof source === 'string' ? forApp(app).helm<RouteParams>(source) : null
  const routes = typeof source !== 'string' && 'current' in source ? source : null
  if (routes && routes.app === null && app !== null) registerRoutes(app, routes)
  const readable = handle ?? (source as Routes | Query)
  const found = (routes ? routes.current() : (readable as Query).peek()) as HandleMatch | null
  // Hydrating (Vue adopted a server node for the component): another app's route as the app's server render saw
  // it, its match without that app's data (each app renders alone on the server: `mariner-fe/server`), until mounted
  let held = !!(getCurrentInstance()?.vnode.el && handle && handle.app !== app && found?.data !== undefined)
  // A shallow ref: the match as Helm holds it (never made reactive), set again for each change
  const match = shallowRef<unknown>(held ? { params: found!.params, data: undefined } : found)
  if (held)
    onMounted(() => {
      held = false
      match.value = handle!.peek()
    })
  let first = true
  const changed = (next: unknown) => {
    if (first) return void (first = false)
    if (held) return
    match.value = next
    // Rendered: Vue re-renders in its next flush
    return nextTick()
  }
  // A server render (no document) renders the match once: no subscription, which nothing would end there
  if (typeof document !== 'undefined') {
    const stop = readable.subscribe(changed)
    if (getCurrentScope()) onScopeDispose(stop)
  }
  return computed(() => (select ? (select as (match: unknown) => unknown)(match.value) : match.value))
}

/** `navigate` as the component's app (`mariner-helm:navigate`'s `app`, its state in the entry) */
export const useHelmNavigate = (): Navigate => forApp(appOf()).navigate

/**
 * Asks `guard` before a navigation that leaves this app's current page (another route of it, other params, or none
 * of its routes), while the component lives: `false` refuses it. Returns the function that removes it sooner
 */
export function useLeaveGuard(guard: Guard): Stop {
  const stop = forApp(appOf()).addGuard((navigation) => !navigation.leaving || guard(navigation))
  if (getCurrentScope()) onScopeDispose(stop)
  return stop
}

const setup = <T extends RouteTable = {}, K extends string = string>(
  props: HelmLinkProps<T, K>,
  { slots }: SetupContext,
) => {
  const helm = forApp(appOf())
  const href = computed(() =>
    linkHref(
      helm,
      props.to,
      (props as { params?: RouteParams }).params,
      props.routes as Pick<Routes, 'href' | 'names'>,
    ),
  )
  const onClick = (event: MouseEvent) => {
    if ((!props.replace && props.state === undefined) || ignored(event)) return
    event.preventDefault()
    helm.navigate(href.value, { replace: props.replace, state: props.state })
  }
  return () => h('a', { href: href.value, onClick }, slots.default?.())
}

/**
 * A plain `<a href>` to a route: `<HelmLink :routes="routes" to="product" :params="{ id }">`, or another app's,
 * `<HelmLink to="app3:product" :params="{ id }">`. Helm handles the click (a link to an app that is
 * not on the page is a page load); with `replace` or `state` the link starts the navigation itself
 */
export const HelmLink = defineComponent(setup, {
  name: 'HelmLink',
  props: {
    to: { type: String, required: true },
    params: Object,
    routes: Object,
    replace: Boolean,
    state: null,
  } as never,
})
