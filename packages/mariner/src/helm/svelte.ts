// `mariner-fe/helm/svelte`: Helm in Svelte 5 components: any app's route by name, and the routes of an app whose table
// is `defineRoutes`'. Imports svelte and the core by its package name (kept external in the build, so the app's copy
// of the core, or the page's shared one, is the one used), and the mount `createSvelteNavigator` puts in every mount's
// context: what a component does is attributed to that app. `HelmLink` is a Svelte component, shipped as its source
// (the app's Svelte compiles it). Named as the other bindings', so an app using a router of its own imports both
import { onMount, tick } from 'svelte'
import { createSubscriber } from 'svelte/reactivity'
import {
  forApp,
  type Guard,
  type HandleMatch,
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
import { svelteMount } from '../navigator/svelte-app'

export { default as HelmLink } from 'mariner-fe/helm/svelte/HelmLink.svelte'
export type { HelmLinkProps } from 'mariner-fe/helm/svelte/HelmLink.svelte'

/** A value a component reads reactively: `current` (in markup, a `$derived` or an `$effect`, Svelte tracks it) */
export type HelmValue<T> = { readonly current: T }

/** What `useHelm` reads: a route handle, an app's table, or its query keys */
type Source = { peek(): unknown; subscribe(fn: (match: unknown) => unknown): Stop }

/**
 * Where the page is (`select`: what the component shows of it), as `.current`: Svelte updates what reads it when it
 * changes. Call it while the component initialises (its `<script>`). Three forms:
 *
 * - `useHelm('orders:order')`: the route of any app by name (`helm(key)`'s match): `{ params, data? }` while the
 *   page is at it, else null. Typed by `MarinerRoutes`. It never makes that app live
 * - `useHelm(routes)`: what the page's URL matches in the app's own `defineRoutes` table (`null`: none of its routes,
 *   so the component shows nothing of it): `{ name, params, search, data }`. While it is mounted, the app is live:
 *   Helm handles navigations to its routes. A table defined unattributed becomes this app's
 * - `useHelm(query)`: the app's own query keys (`defineQuery`), their values in the page's URL. While it is mounted, the
 *   app is live: a navigation that changes only such keys is Helm's
 *
 * Either way, once the component is mounted, the commit of a navigation waits for Svelte to update what reads it.
 * Hydrating, another app's route is its match without that app's data (what the app's server render saw), then the
 * page's once the component is mounted
 */
export function useHelm<K extends keyof MarinerRoutes>(key: K): HelmValue<HandleMatch<MarinerRoutes[K]> | null>
export function useHelm<K extends keyof MarinerRoutes, S>(
  key: K,
  select: (match: HandleMatch<MarinerRoutes[K]> | null) => S,
): HelmValue<S>
export function useHelm<P = RouteParams, K extends string = string>(
  key: UndeclaredRoute<K>,
): HelmValue<HandleMatch<P> | null>
export function useHelm<P = RouteParams, S = unknown, K extends string = string>(
  key: UndeclaredRoute<K>,
  select: (match: HandleMatch<P> | null) => S,
): HelmValue<S>
export function useHelm<T extends RouteTable, L>(routes: Routes<T, L>): HelmValue<RouteMatch<T, L> | null>
export function useHelm<T extends RouteTable, L, S>(
  routes: Routes<T, L>,
  select: (match: RouteMatch<T, L> | null) => S,
): HelmValue<S>
export function useHelm<K extends QueryKeys>(query: Query<K>): HelmValue<QueryValues<K>>
export function useHelm<K extends QueryKeys, S>(query: Query<K>, select: (values: QueryValues<K>) => S): HelmValue<S>
export function useHelm(source: string | Routes | Query, select?: (match: never) => unknown): HelmValue<unknown> {
  const mount = svelteMount()
  const { app } = mount
  if (typeof source !== 'string' && 'current' in source && source.app === null && app !== null)
    registerRoutes(app, source)
  const readable: Source =
    typeof source === 'string'
      ? forApp(app).helm<RouteParams>(source)
      : 'current' in source
        ? { peek: () => source.current(), subscribe: (fn) => source.subscribe(fn) }
        : (source as Source)
  // Hydrating another app's route: its match without that app's data, until the component is mounted
  let bare = mount.hydrating && typeof source === 'string' && !source.startsWith(`${app}:`)

  /** The value shown: the match (as the server saw it while `bare`), selected */
  const read = () => {
    const value = readable.peek() as HandleMatch | null
    const shown = bare && value?.data !== undefined ? { ...value, data: undefined } : value
    return select ? (select as (match: unknown) => unknown)(shown) : shown
  }
  // What the component showed last: a change it would show the same is nothing to update or wait for
  let shown: unknown = read()
  let changed: (() => void) | undefined
  const track = createSubscriber((update) => {
    changed = update
    return () => {
      changed = undefined
    }
  })

  // Subscribed once mounted (whatever reads it: the table's subscription makes the app live)
  onMount(() => {
    if (bare) {
      bare = false
      if (!Object.is(read(), shown)) changed?.()
    }
    let first = true
    return readable.subscribe(() => {
      if (first) return void (first = false)
      if (Object.is(read(), shown) || !changed) return
      changed()
      // Svelte updates what reads it once its pending changes are applied
      return tick()
    })
  })
  return {
    get current() {
      track()
      shown = read()
      return shown
    },
  }
}

/** `navigate` as the component's app (`mariner-helm:navigate`'s `app`, its state in the entry) */
export const useHelmNavigate = (): Navigate => forApp(svelteMount().app).navigate

/**
 * Asks `guard` before a navigation that leaves this app's current page (another route of it, other params, or none
 * of its routes), while the component is mounted: `false` refuses it. Call it while the component initialises
 */
export function useLeaveGuard(guard: Guard): void {
  const helm = forApp(svelteMount().app)
  onMount(() => helm.addGuard((navigation) => !navigation.leaving || guard(navigation)))
}
