# Helm API

Helm, the page router: `mariner-fe/helm` (the core), `mariner-fe/helm/vue`, `mariner-fe/helm/react`, `mariner-fe/helm/preact`, `mariner-fe/helm/svelte`, `mariner-fe/helm/solid` and `mariner-fe/helm/lit` (the bindings), `mariner-fe/helm/vue-router`, `mariner-fe/helm/react-router` and `mariner-fe/helm/tanstack-router` (the histories), and `mariner-fe/helm/react-router/server` and `mariner-fe/helm/tanstack-router/server` (React Router's and TanStack Router's on the server, experimental). See the [Helm guide](../guide/helm) for how to use it.

```ts
import {
  defineRoutes,
  defineQuery,
  helm,
  registerRoutes,
  navigate,
  href,
  addGuard,
  subscribe,
  currentRoute,
  setHelmBase,
  inspect,
  forApp,
} from 'mariner-fe/helm'
import { useHelm, useHelmNavigate, useLeaveGuard, HelmLink } from 'mariner-fe/helm/vue' // or /react, /preact, /svelte, /solid
import { useHelm, useHelmNavigate, useLeaveGuard, helmLink } from 'mariner-fe/helm/lit'
import { createHelmHistory, elsewhereRoute, pageGuardsFirst } from 'mariner-fe/helm/vue-router'
import { createHelmRouter, createHelmHistory, elsewhereRoute, pageGuardsFirst } from 'mariner-fe/helm/react-router'
import { createHelmRouter, createHelmHistory, pageGuardsFirst } from 'mariner-fe/helm/tanstack-router'
```

In an app built by Mariner (`sail dev` and every build), the core's functions are attributed to the app: the build binds them to its name, as with [`forApp(app)`](#forapp). The histories get the app and the routes the build read from the app's source. On the host page, through the import map, the functions are the page's (unattributed, `app: null`). Nothing happens on import: the page's Helm is installed by the first call.

The API has [Lighthouse](../guide/lighthouse)'s shape, three verbs for one thing: **`define…` where it is owned** ([`defineRoutes(table)`](#defineroutes) and [`defineQuery(keys)`](#definequery), as `defineBeacon(key, options)`), **`name(key)` for a handle from any app** ([`helm('app:name')`](#helm), as `lighthouse(key)`: `get`, `peek`, `subscribe`, and what the thing does, here `href` and `navigate`), **`useName(key, select?)` in components** ([`useHelm('app:name', select?)`](#vue-mariner-fe-helm-vue), as `useLighthouse(key, select?)`). A handle can be taken before its owner loads: it finds the route by name when used. `href('app:name', params)` and `navigate('app:name', { params })` remain as shortcuts for the handle's.

## defineRoutes

```ts
function defineRoutes<const T extends RouteTable, L extends LoaderResults<T> = {}>(
  table: T,
  options?: { load?: Loaders<T, L> },
): Routes<T, L>

type RouteTable = Readonly<Record<string, RouteDefinition>> // route name → its definition
type RouteDefinition = string | { path: string; params?: Record<string, ParamType> } // a pattern, or with types
type ParamType = NumberConstructor | StringConstructor | readonly string[] // Number, String, or a list of values
```

Defines the app's routes where they are owned: registers the table for the app and returns it typed. Patterns are whole segments: static text, `:name`, `:name?` (optional), `:name*` (any number of segments), `:name+` (one or more); a leading `/`; no RegExps. Matching is case-sensitive, the most specific pattern first; a pattern is matched against the path under the [page base](#sethelmbase). A bad pattern throws.

`params` gives types to the params of `:name` and `:name?` (`{ path: '/shop/:id', params: { id: Number } }`): `Number` (a number as JavaScript writes it: `42`, `-1.5`, not `042` or `1e3`) or a list of the values allowed (`['list', 'grid']`); the others, and one typed `String`, are text. A URL whose value does not fit does not match the route; `href` and `navigate` throw for one. A typed param is more specific than a text one at the same place. A type for a param the pattern does not have, or for a `*` or `+` one, throws.

`load`: a loader per route name, `({ params, url, signal }) => value | Promise<value>`. Before a navigation to the route commits, the loaders of every live table whose route matches run in parallel, with the navigation's `signal` (aborted when a newer one starts); the match's `data` is the result. A loader that throws or rejects is reported (`info: 'loader'`), and the navigation commits without its data. On the page's first URL, the loader runs when the table becomes live.

### Routes

```ts
type Routes<T extends RouteTable, L = {}> = {
  readonly app: string | null
  readonly names: readonly (keyof T & string)[]
  readonly table: T
  href<N extends keyof T & string>(name: N, ...params: ParamArgs<ParamsOf<T[N]>>): string // under the page base
  match(url: string | URL): RouteMatch<T, L> | null // without data
  current(): RouteMatch<T, L> | null // the page's match now (a Lighthouse dependency)
  subscribe(fn: (match: RouteMatch<T, L> | null) => unknown): () => void
}

type RouteMatch<T, L> = {
  // one member per route name: narrow on `name`
  readonly name: N
  readonly params: ParamsOf<T[N]> // decoded strings, or what the route's `params` say
  readonly search: string // '' or '?…'
  readonly data: Awaited<L[N]> | undefined // the loader's result for this navigation
}
```

`subscribe(fn)` calls `fn` with the current match at once, then when it changes (another route, other params, search or data; the same object otherwise, so another app's navigation does not call it). **While subscribed, the app is live**: Helm handles navigations to its routes. `fn` may return a promise: the commit waits for it (at most 500 ms), as for an app saying it rendered. `ParamsOf<'/shop/:id/:tab?'>` is `{ id: string; tab?: string }`; with `{ path: '/shop/:id/:tab?', params: { id: Number } }` it is `{ id: number; tab?: string }`.

## defineQuery

```ts
function defineQuery<const K extends QueryKeys>(keys: K): Query<K>

type QueryKeys = Readonly<Record<string, ParamType>> // { color: ['red', 'blue'], page: Number, q: String }

type Query<K extends QueryKeys> = {
  readonly app: string | null
  readonly keys: K
  get(): QueryValues<K> // a dependency inside a Lighthouse computed or effect
  peek(): QueryValues<K>
  subscribe(fn: (values: QueryValues<K>) => unknown): () => void
  set(values: QueryInput<K>, options?: { replace?: boolean; info?: unknown }): NavigationResult
  href(values: QueryInput<K>): string
}
```

Declares the query keys the app owns, each with what it holds (a [param's types](#defineroutes)). `QueryValues<K>` has every key optional: a key the URL does not have, or whose value does not fit, is not there; of a repeated key the first value counts.

- `get()`, `peek()`: the app's keys in the page's URL, the same object until one of their values changes.
- `subscribe(fn)`: `fn` with the values at once, then after each change. **While subscribed, the app is live**, and a navigation that stays on the path and changes only keys live apps declared is Helm's, at any URL. `fn` may return a promise: the commit waits for it, as for a table's subscriber.
- `set(values, options?)`: a navigation to the same path with the keys given changed (`undefined` and `null` take one out), every other key left as it is: a new history entry, or with `replace` the current one. Guards are asked and loaders run; there is no scroll, focus change, announcement or View Transition when every navigation of the task is a `set`. Calls in one task are one navigation. When the URL already says so, it resolves at once. It throws for a key that is not in `keys` and for a value that does not fit.
- `href(values)`: the page's URL with that change, for a link (which scrolls, as any link).

The manifest records the keys (`helm.query`), and `sail check` fails when two apps that may be on one page declare the same one. Defined on the page (no app), the keys are the page's: `forApp('shop').defineQuery(…)` names their app.

## helm

```ts
function helm<K extends keyof MarinerRoutes>(key: K): RouteHandle<MarinerRoutes[K]>
function helm<P = RouteParams>(key: string): RouteHandle<P> // a name MarinerRoutes does not declare

type RouteHandle<P> = {
  readonly key: string // 'orders:order'
  readonly app: string // 'orders'
  readonly name: string // 'order'
  readonly pattern: string | undefined // '/orders/:id' (without its types); undefined: no table on the page has the route
  href(...params: ParamArgs<P>): string // under the page base
  navigate(...args: [params: P, options?: NavigateOptions]): NavigationResult // params optional when none is required
  get(): HandleMatch<P> | null // a dependency inside a Lighthouse computed or effect
  peek(): HandleMatch<P> | null
  subscribe(fn: (match: HandleMatch<P> | null) => unknown): () => void
}

type HandleMatch<P> = { readonly params: P; readonly data?: unknown } // data: the route's loader's result
```

One route of any app, by its `'app:name'` key, from any app: `helm('orders:order').href({ id: '1' })` → `'/orders/1'`. One handle per app and key. The route is looked up by name when the handle is used, among the app's tables, newest first: the ones registered on the page, then the one the import map noted (`window.__MARINER__.helm.routes`, for apps not on the page). So a handle can be taken before the app loads, or when it never does (a link there is a page load).

- `href(params)`: the URL; params are encoded, a `*`/`+` param split on `/`. It throws when no table has the route, a required param is missing, or a value does not fit the param's type.
- `navigate(params, options?)`: a navigation there, as [`navigate`](#navigate) with the name, started by the app the handle belongs to (its `forApp`).
- `get()`, `peek()`: `{ params, data? }` while the page's URL is the route (the most specific match of its table), else `null`. The same object while the params and data are equal. `data` is what a `defineRoutes` loader resolved with.
- `subscribe(fn)`: `fn` with the match at once, then after each change (and when the route's table is registered later). Another app's navigation elsewhere calls nothing. `fn` may return a promise: the commit waits for it, as for a table's subscriber. A subscription follows only: it never makes the route's app (or the subscribing one) live. An error in `fn` is reported as the subscribing app's (`info: 'subscriber'`).

**A name no table on the page has** is not an error: `pattern` is `undefined`, `get()` and `peek()` are `null`, `subscribe` calls `fn` with `null` and follows the route once its app registers it; `href` and `navigate` throw (`mariner helm: no route "orders:order" on this page`), as the shortcuts do. A key that is not `'app:name'` throws at once.

## registerRoutes

```ts
function registerRoutes<const T extends RouteTable, L = {}>(app: string, table: T | Routes<T, L>): Routes<T, L>
function registerRoutes(router: RoutedRouter): RouterRoutes

type RouterRoutes = { table: Record<string, string>; issues: RouteIssue[] }
type RouteIssue = { path: string; name?: string; problem: string; outcome: 'skipped' | 'loosened' }
```

Registers routes at run time. With an app's name: a plain table, or `Routes` defined unattributed (they become the app's). With a router (a vue-router on [`createHelmHistory()`](#createhelmhistory-vue-router), a data router from [`createHelmRouter()`](#createhelmrouter)): its routes as patterns, the ones the app has not registered yet (routes added at run time, a list the build could not read), with what a pattern could not say in `issues` (warned in development). A router on another history throws. Routes registered only here are not in the manifest: `sail check` does not see them.

## navigate

```ts
// a declared name: `options` (with `params`) required when its pattern requires params
function navigate<K extends keyof MarinerRoutes>(
  to: K,
  options?: NavigateOptions & { params?: MarinerRoutes[K] },
): NavigationResult
function navigate(
  to: string | URL | ((url: URL) => string | URL),
  options?: NavigateOptions & { params?: AnyParams }, // a string or a number each
): NavigationResult

type NavigateOptions = { replace?: boolean; state?: unknown; info?: unknown }
type NavigationResult = { committed: Promise<Route>; finished: Promise<Route> }
```

Navigates the page: to a route by name (`'app:name'`, with `options.params`: the shortcut for [`helm(name).navigate(params, options)`](#helm); built with [`href`](#href) at the call, so an unknown name throws there), to a URL (resolved against the current one), or to a function of the URL current when the navigation starts. A declared name requires its params (`params` is optional when none is required). Calls made in one task are one navigation and one history entry: functions applied in order, a push unless every call asked to `replace`, the last `info` wins.

`replace`: replace the current entry. `state`: the app's own part of the new entry ([`forApp(app).state()`](#the-helm-object)); another app's navigation never overwrites it. `info`: for the guards (`PendingNavigation.info`).

`committed` resolves when the apps got the new route, `finished` after they rendered it (at most 500 ms later). Both reject (an `AbortError`) when the navigation is refused or overtaken by a newer one. A URL no live app's route matches is a page load: its promises never settle.

## href

```ts
function href<K extends keyof MarinerRoutes>(name: K, ...params: ParamArgs<MarinerRoutes[K]>): string
function href(name: string, params?: AnyParams): string // a string or a number each
```

The URL of another app's route, `'app:name'`, under the page base: `href('orders:order', { id: '1' })` → `'/orders/1'`, the shortcut for [`helm('orders:order').href({ id: '1' })`](#helm). It searches the app's tables, newest first: the ones registered on the page, and the ones the import map noted (`window.__MARINER__.helm.routes`, for apps not on the page). It throws when no table has the route, or a required param is missing. Params are encoded; a `*`/`+` param is split on `/`.

## addGuard

```ts
function addGuard(guard: Guard): () => void

type Guard = (navigation: PendingNavigation) => boolean | void | Promise<boolean | void>

type PendingNavigation = {
  readonly from: URL
  readonly to: URL
  readonly type: 'push' | 'replace' | 'traverse'
  readonly app: string | null // the app that started it; null: the page, back/forward, a link outside any app
  readonly info: unknown
  readonly signal: AbortSignal // aborted when a newer navigation starts
  readonly cancelable: boolean // false: a traversal the browser does not let the page cancel
  readonly leaving: boolean // whether it changes the match of the guard's own app
}
```

Asked before every navigation Helm handles, in the order added, one after another. `false` (or a promise of it) refuses: a push or replace does not happen, a cancelable traversal is canceled, another traversal is undone (the page goes back to the entry it left). A guard that throws is reported (`info: 'guard'`) and lets it go on. Returns the function that removes the guard. A refused navigation is logged `refused` with `refusedBy`, the guard's app.

## subscribe, currentRoute

```ts
function subscribe(fn: (route: Route) => unknown): () => void
function currentRoute(): Route

type Route = {
  readonly href: string
  readonly path: string | null // under the page base; null outside it
  readonly search: string
  readonly index: number // the history entry's
  readonly type: 'push' | 'replace' | 'traverse' | 'load'
}
```

The page's route, whichever app's: `subscribe` calls `fn` at once and after each change (and keeps the subscribing app live); `currentRoute()` is a dependency inside a Lighthouse `computed` or `effect`. The route is the beacon `mariner:helm` in [Lighthouse](./lighthouse)'s graph, owned by `mariner`.

## setHelmBase

```ts
function setHelmBase(base: string): void
```

Sets the page base for every app: the path their routes are under (`/shop`; `''` or `/`: none), at once (matches and `href`s follow). Without a call, the base is `window.__MARINER__.helm.base`, read when Helm starts. A URL outside the base is no app's.

## inspect

```ts
function inspect(): HelmInspector

type HelmInspector = {
  tables(): { app: string | null; live: boolean; routes: Record<string, string>; fromMap?: true }[]
  matches(): { app: string | null; name: string; params: Record<string, string | number> }[] // each live app's
  log(): NavigationEntry[] // the last 50, oldest first
  subscribe(listener: () => void): () => void // after each navigation, each table or liveness change
}

type NavigationEntry = {
  from: string
  to: string
  type: 'push' | 'replace' | 'traverse'
  app: string | null
  status: 'committed' | 'aborted' | 'refused' | 'failed'
  refusedBy?: string | null
  ms: number
  at: number
}
```

What the [overlay](../guide/helm#the-overlay) shows. `fromMap`: a table the import map noted, for `href` and route handles only (never matched by a navigation, never live). A listener that throws is reported (`info: 'inspect'`).

## forApp

```ts
function forApp(app: string | null): Helm
```

Helm attributed to `app`: the same functions, with the app's tables, guards, subscriptions and navigations named after it (`mariner-helm:navigate`'s `app`, the errors, `inspect()`). One object per app; `null` is the page's. The build binds an app's import of `mariner-fe/helm` to `forApp(app)`; the bindings use the app the adapter mounted.

### The `Helm` Object

```ts
type Helm = {
  readonly app: string | null
  defineRoutes: typeof defineRoutes
  defineQuery: typeof defineQuery
  helm: typeof helm // its handles' navigate: as this app
  register(table: RouteTable | Routes): Routes // registerRoutes(app, table)
  navigate: Navigate
  href: Href
  addGuard(guard: Guard): () => void
  subscribe(fn: (route: Route) => unknown): () => void
  route(): Route // currentRoute()
  state(): unknown // this app's state in the current entry
  setState(state: unknown): void // without a navigation; undefined removes it
  go(delta: number): NavigationResult // back (-1) and forward through the page's history, with the guards
  ask(to: string | URL, options?: { replace?: boolean; info?: unknown }): Promise<boolean> // would the guards let it go?
  settled(): Promise<Route> // once no navigation is in progress or queued
  match(url: string | URL): { name: string; params: Record<string, string | number> } | null // among this app's tables
  readonly base: string
  setBase(base: string): void
  inspect(): HelmInspector
}
```

The page's runtime is at `globalThis[Symbol.for('mariner.helm')]`: `{ protocol: 1, version, forApp, inspect }` (`HelmRuntime`). Every copy of the core uses it; a copy of another protocol warns once and keeps a Helm of its own that follows the page's navigations without handling any.

## MarinerRoutes

```ts
// .mariner/mariner.d.ts, written by sail generate (and sail dev)
interface MarinerRoutes {
  /** /orders/:id */
  'orders:order': { id: string }
  /** /orders */
  'orders:list': {}
  /** /shop/:id */
  'shop:product': { id: number }
}
```

Every app's named routes, `'app:name'` → params (`:name` and `:name+` required, `:name?` and `:name*` optional; `number` or a union where [`defineRoutes`](#defineroutes) gives a type, else `string`), from the tables the build reads. A declared name types `helm(key)` and `useHelm(key)` (the handle's `href`, `navigate` and match), and makes the `href` and `navigate` shortcuts and `HelmLink` require its params, with their types. A name it does not declare (every name, without the generated file in the `tsconfig.json`) takes any params; `sail check` finds links to routes that are not there. A global interface: an app may declare names itself, merged with the generated ones.

## Vue: `mariner-fe/helm/vue`

```ts
function useHelm<K extends keyof MarinerRoutes>(key: K): ComputedRef<HandleMatch<MarinerRoutes[K]> | null>
function useHelm<K extends keyof MarinerRoutes, S>(key: K, select: (match: HandleMatch<…> | null) => S): ComputedRef<S>
function useHelm<T extends RouteTable, L>(routes: Routes<T, L>): ComputedRef<RouteMatch<T, L> | null>
function useHelm<T extends RouteTable, L, S>(routes: Routes<T, L>, select: (match: RouteMatch<T, L> | null) => S): ComputedRef<S>
function useHelm<K extends QueryKeys>(query: Query<K>): ComputedRef<QueryValues<K>> // and with a `select`
// a name MarinerRoutes does not declare: useHelm<P>(key), useHelm<P, S>(key, select)
function useHelmNavigate(): Navigate
function useLeaveGuard(guard: Guard): () => void
const HelmLink: Component<HelmLinkProps>

type HelmLinkProps<T, K> = {
  to: K // a name of `routes`, an 'app:name', or a URL
  routes?: Routes<T> // the link's own table
  params?: … // the route's params: required when its pattern requires some
  replace?: boolean
  state?: unknown
}
```

`useHelm(routes)`: the page's match among the table's routes (`null`: none), the same object until it changes; while the component lives, the app is live, and a navigation's commit waits for the component's render (Vue's next tick). A table defined unattributed becomes the component's app's. `useHelm('app:name')`: the [handle](#helm)'s match, for a route of any app (`null` while the page is elsewhere); it makes no app live, and the commit waits for the render when the match changes. `useHelm(query)`: the values of the app's own [query keys](#definequery) in the page's URL (never `null`); the app is live as with `useHelm(routes)`. With `select`, the computed ref is `select(…)` of it. Read-only computed refs (`.value`), stopped with the component's scope. `useHelmNavigate`: `navigate` as the component's app. `useLeaveGuard`: a guard asked only when `leaving`, removed with the component's scope (or by the returned function). `HelmLink` renders `<a href>` with its default slot: Helm handles the click like any link (a link to an app not on the page is a page load); with `replace` or `state`, the link starts the navigation itself. The app is the one `createVueNavigator` provides (its `name`, else the island's).

## React: `mariner-fe/helm/react`

```ts
function useHelm<K extends keyof MarinerRoutes>(key: K): HandleMatch<MarinerRoutes[K]> | null
function useHelm<K extends keyof MarinerRoutes, S>(key: K, select: (match: HandleMatch<…> | null) => S): S
function useHelm<T extends RouteTable, L>(routes: Routes<T, L>): RouteMatch<T, L> | null
function useHelm<T extends RouteTable, L, S>(routes: Routes<T, L>, select: (match: RouteMatch<T, L> | null) => S): S
function useHelm<K extends QueryKeys>(query: Query<K>): QueryValues<K> // and with a `select`
// a name MarinerRoutes does not declare: useHelm<P>(key), useHelm<P, S>(key, select)
function useHelmNavigate(): Navigate
function useLeaveGuard(guard: Guard): void
function HelmLink<T, K>(props: HelmLinkProps<T, K>): ReactElement

type HelmLinkProps<T, K> = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  to: K
  routes?: Routes<T>
  params?: …
  replace?: boolean
  state?: unknown
}
```

The same, with `useSyncExternalStore`: the component renders again only when the match changes (with `select`, only when the selection changes, compared with `Object.is`), and the commit waits for that render (a layout effect; nothing is waited for when the selection did not change). `useLeaveGuard` always asks the guard of the last render. `HelmLink` takes an anchor's props but `href`; its `onClick` runs first. The app is the one `createReactNavigator` provides (its `name`, else the island's).

## Preact: `mariner-fe/helm/preact`

```ts
function useHelm<K extends keyof MarinerRoutes>(key: K): HandleMatch<MarinerRoutes[K]> | null
function useHelm<K extends keyof MarinerRoutes, S>(key: K, select: (match: HandleMatch<…> | null) => S): S
function useHelm<T extends RouteTable, L>(routes: Routes<T, L>): RouteMatch<T, L> | null
function useHelm<T extends RouteTable, L, S>(routes: Routes<T, L>, select: (match: RouteMatch<T, L> | null) => S): S
function useHelm<K extends QueryKeys>(query: Query<K>): QueryValues<K> // and with a `select`
function useHelmNavigate(): Navigate
function useLeaveGuard(guard: Guard): void
function HelmLink<T, K>(props: HelmLinkProps<T, K>): JSX.Element

type HelmLinkProps<T, K> = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  to: K
  routes?: Routes<T>
  params?: …
  replace?: boolean
  state?: unknown
}
```

React's, for Preact 11: the component renders again only when the match (or the selection) changes, and the commit waits for that render. The subscriptions and `useLeaveGuard`'s guard are added in layout effects (Preact runs `useEffect` only after the next frame), so they hold from the render that committed them. `HelmLink` takes an anchor's props (`class` or `className`) but `href`; its `onClick` runs first. The app is the one `createPreactNavigator` provides (its `name`, else the island's).

## Svelte: `mariner-fe/helm/svelte`

```ts
function useHelm<K extends keyof MarinerRoutes>(key: K): HelmValue<HandleMatch<MarinerRoutes[K]> | null>
function useHelm<K extends keyof MarinerRoutes, S>(key: K, select: (match: HandleMatch<…> | null) => S): HelmValue<S>
function useHelm<T extends RouteTable, L>(routes: Routes<T, L>): HelmValue<RouteMatch<T, L> | null>
function useHelm<T extends RouteTable, L, S>(routes: Routes<T, L>, select: (match: RouteMatch<T, L> | null) => S): HelmValue<S>
function useHelm<K extends QueryKeys>(query: Query<K>): HelmValue<QueryValues<K>> // and with a `select`
function useHelmNavigate(): Navigate
function useLeaveGuard(guard: Guard): void
const HelmLink: Component<HelmLinkProps>

type HelmValue<T> = { readonly current: T }
type HelmLinkProps<T, K> = Omit<HTMLAnchorAttributes, 'href'> & {
  to: K
  routes?: Routes<T>
  params?: …
  replace?: boolean
  state?: unknown
  children?: Snippet
}
```

For Svelte 5, called while a component initialises (its `<script>`). `useHelm` returns an object whose `current` is the match (or the selection): Svelte updates what reads it when it changes, and the commit waits for that update (`tick()`; nothing is waited for when what it shows did not change). It subscribes once the component is mounted (a table's subscription makes the app live). Hydrating another app's route, `current` is its match without data until the component is mounted. `useLeaveGuard` adds its guard while the component is mounted. `HelmLink` is a Svelte component (shipped as source, compiled by the app's Svelte): an anchor's props but `href`, its `onclick` runs first, its children the link's content; not generic, so a template's `to` and `params` are not checked against `MarinerRoutes`, and the build does not read the links of a component's markup (its `<script>`'s calls it reads). The app is the one `createSvelteNavigator` puts in the context (its `name`, else the island's).

## Solid: `mariner-fe/helm/solid`

```ts
function useHelm<K extends keyof MarinerRoutes>(key: K): Accessor<HandleMatch<MarinerRoutes[K]> | null>
function useHelm<K extends keyof MarinerRoutes, S>(key: K, select: (match: HandleMatch<…> | null) => S): Accessor<S>
function useHelm<T extends RouteTable, L>(routes: Routes<T, L>): Accessor<RouteMatch<T, L> | null>
function useHelm<T extends RouteTable, L, S>(routes: Routes<T, L>, select: (match: RouteMatch<T, L> | null) => S): Accessor<S>
function useHelm<K extends QueryKeys>(query: Query<K>): Accessor<QueryValues<K>> // and with a `select`
function useHelmNavigate(): Navigate
function useLeaveGuard(guard: Guard): void
function HelmLink<T, K>(props: HelmLinkProps<T, K>): JSX.Element

type HelmLinkProps<T, K> = Omit<JSX.AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> & {
  to: K
  routes?: Routes<T>
  params?: …
  replace?: boolean
  state?: unknown
}
```

For Solid 2, called while a component runs. `useHelm` returns an accessor of the match (or the selection): what reads it follows it when it changes, applied at once as the commit happens (Solid's `flush`). It subscribes once the component settled (a table's subscription makes the app live) until it is disposed. Hydrating another app's route, it gives its match without data until the component settled. `useLeaveGuard` adds its guard from when the component settled until it is disposed. `HelmLink` renders an `<a>` with an anchor's props but `href`, its `href` following `to` and `params`; its `onClick` (a function, or Solid's `[handler, data]`) runs first. The build reads its links in JSX as it reads React's. The app is the one `createSolidNavigator` provides (its `name`, else the island's).

## Lit: `mariner-fe/helm/lit`

```ts
function useHelm<K extends keyof MarinerRoutes>(host: LitHost, key: K): HelmValue<HandleMatch<MarinerRoutes[K]> | null>
function useHelm<K extends keyof MarinerRoutes, S>(host: LitHost, key: K, select: (match: HandleMatch<…> | null) => S): HelmValue<S>
function useHelm<T extends RouteTable, L>(host: LitHost, routes: Routes<T, L>): HelmValue<RouteMatch<T, L> | null>
function useHelm<T extends RouteTable, L, S>(host: LitHost, routes: Routes<T, L>, select: (match: RouteMatch<T, L> | null) => S): HelmValue<S>
function useHelm<K extends QueryKeys>(host: LitHost, query: Query<K>): HelmValue<QueryValues<K>> // and with a `select`
function useHelmNavigate(host: LitHost): Navigate
function useLeaveGuard(host: LitHost, guard: Guard): void
function helmLink<T, K>(host: LitHost, to: K, options?: HelmLinkOptions<T, K>): HelmLinkAttributes

type LitHost = ReactiveControllerHost & object // a LitElement: `this`
type HelmValue<T> = { readonly value: T }
type HelmLinkOptions<T, K> = { routes?: Routes<T>; params?: …; replace?: boolean; state?: unknown }
type HelmLinkAttributes = { readonly href: string; readonly onClick: (event: MouseEvent) => void }
```

For Lit 3, reactive controllers of the element `host`, made as it is made (`#order = useHelm(this, 'orders:order')`). `useHelm` returns an object whose `value` is the match (or the selection), read in `render`: the element updates when it changes, and the commit waits for that update (`updateComplete`). It subscribes while the element is in the page, from its first update (a table's subscription makes the app live). Hydrating another app's route, `value` is its match without data (what the app's server render saw), then the page's. `useLeaveGuard` adds its guard while the element is in the page. `helmLink` is no element: in `render`, `<a href=${link.href} @click=${link.onClick}>`, the `href` following `to` and `params` (the server writes it). Its click starts the navigation as the element's app, with `replace` and `state`, unless the browser keeps it (a modifier key, another button, a `target`, a `download`, a handler that prevented it). A plain `<a href>` in the element's shadow DOM navigates as the app too. The build reads `helmLink` calls as links. The app is the one `createLitNavigator` mounted (its `name`, else the island's), found from the host through the elements around it.

## vue-router: `mariner-fe/helm/vue-router`

### createHelmHistory (vue-router)

```ts
function createHelmHistory(options?: HelmHistoryOptions): RouterHistory

type HelmHistoryOptions = {
  app?: string | null // filled in by the build
  routes?: RouteTable // filled in by the build: the routes as Helm's table, registered at once
  base?: string // the router's own base, under the page base
}
```

vue-router's `RouterHistory` over Helm: `createRouter({ history: createHelmHistory(), routes })`. Its location is the page's URL under the page base and `base` when one of the app's routes matches it, else `elsewhereRoute()`'s path. `push`/`replace` are page navigations as the app; the listeners hear every commit that moves the router (another app's, back and forward: `type: 'pop'` with the `delta`). The app is live while vue-router listens (its app mounted). The page's commit waits until vue-router rendered what it heard (at most 500 ms). When the page does not commit the router's navigation (a page guard refused, a newer one overtook it), the router is moved back to where the page is. vue-router's runtime is not imported: `^4.0.0 || ^5.0.0`.

### elsewhereRoute

```ts
function elsewhereRoute(): RouteRecordRaw // { path: '/@mariner-elsewhere', name: Symbol.for('mariner:elsewhere'), components: {} }
```

Add it to the routes: the app renders nothing at a URL none of its routes matches, without vue-router's "No match found" warning. Never registered with Helm.

### pageGuardsFirst

```ts
function pageGuardsFirst(router: Router): () => void
```

A `beforeEach` that asks the page's guards before vue-router's own navigation goes on (add it before the app's guards): refused, the navigation is aborted and the page never moves. Without it, the page's guards are asked after vue-router's, and a refusal moves the router back. Returns the function that removes it. Throws for a router not on `createHelmHistory()`.

## React Router: `mariner-fe/helm/react-router`

### createHelmRouter

```ts
function createHelmRouter(routes: RouteObject[], options?: HelmRouterOptions): DataRouter

type HelmRouterOptions = DOMRouterOpts & { app?: string | null }
```

`createBrowserRouter`'s twin on Helm's history, for `<RouterProvider router={…} />`: the same options (`basename`, `patchRoutesOnNavigation`, `dataStrategy`, `hydrationData`, …; React Router's global hydration data is not read: a page has several apps), `elsewhereRoute()` added, initialized. Its routes are registered from the array (nested paths joined, `id`s as names; a route without an `id` is intercepted but not linked to by name), again after `patchRoutes`. The app is live while a `<RouterProvider>` renders the router, and while the router starts (its first loads: a redirect there is a navigation of the page). The page's commit waits until React rendered the router's page (at most 500 ms; not for one that suspends with no fallback around it). It calls React Router's `UNSAFE_createRouter` as `createBrowserRouter` does: `react-router` `~8.5.3`.

With server rendering (experimental), it starts from the loaders' data the server rendered with and the errors its boundaries caught (its `hydrationData`, the errors made again as React Router makes its own) while the page is at the path and search the server rendered; a `hydrationData` option wins. A router that must load before it renders there (a `lazy` route) holds the island's hydration until it did (the React adapter waits for it), the server's data answering its loaders.

### On the server: `mariner-fe/helm/react-router/server`

```ts
import {
  createHelmRouter,
  createHelmHistory,
  elsewhereRoute,
  pageGuardsFirst,
} from 'mariner-fe/helm/react-router/server'
```

The entry a server build (and `sail dev`'s SSR environment) resolves an app's `mariner-fe/helm/react-router` to (experimental): you never import it yourself. `createHelmRouter(routes, options)` makes React Router's static handler once and returns a stable `DataRouter`, the page view's static router (`createStaticRouter`) while a page view renders, whose loaders ran once for the page view (or whose data the call's `context` carried), through the app's `dataStrategy` when it gives one, `lazy` routes loaded and the errors they threw rendered by the nearest error boundary; outside a render, a router that renders nothing. `createHelmHistory` and `elsewhereRoute` are the browser entry's; `pageGuardsFirst` does nothing. See [React Router on the server](../guide/ssr-state-and-routes#react-router-on-the-server).

### createHelmHistory (React Router)

```ts
function createHelmHistory(options?: {
  app?: string | null
  routes?: RouteTable
  basename?: string
}): ReactRouterHistory
```

React Router's `History` over Helm, for declarative mode: `<HistoryRouter history={createHelmHistory()}>` (`unstable_HistoryRouter`). Its listener hears every commit, its own navigations too. Give the routes (the build fills them in from the `<Route>`s next to the call) and add `<Route {...elsewhereRoute()} />` to them. Live while the `<HistoryRouter>` listens.

### elsewhereRoute

```ts
function elsewhereRoute(): { id: 'mariner:elsewhere'; path: '/@mariner-elsewhere'; element: null }
```

The route of a URL that is not the app's: the app renders nothing there (no "No route matches URL" error boundary, no warning). `createHelmRouter` adds it.

### pageGuardsFirst

```ts
function pageGuardsFirst(router: DataRouter): () => void
```

Asks the page's guards before React Router starts a navigation of its own (before its loaders), through the router's blocker: each push or replace is blocked until they answer, then proceeds or is reset. React Router keeps one blocker at a time: with this, use `useLeaveGuard` from `mariner-fe/helm/react`, not `useBlocker`. Returns the function that removes it.

## TanStack Router: `mariner-fe/helm/tanstack-router`

### createHelmRouter (TanStack Router)

```ts
function createHelmRouter(options: HelmRouterOptions): Router

type HelmRouterOptions = Omit<RouterConstructorOptions, 'history'> & { app?: string | null }
```

`createRouter`'s twin on Helm's history, for `<RouterProvider router={…} />` (`@tanstack/react-router`, `~1.171.0`): the same options (`routeTree`, `basepath`, `context`, …) and the same `Router` type, so `Register` types the app's links as usual. It adds a route to the tree for a URL that is not the app's (`/@mariner-elsewhere`, under the `basepath`), where the root route's component renders nothing. Its routes are registered with Helm from the router's routes, each under the name flat-file routing gives its file (`/posts/$postId` → `posts.$postId`, `/posts/` → `posts.index`, `/` → `index`; a pathless route only a prefix). The app is live while a `<RouterProvider>` renders the router.

With server rendering (experimental), it starts from the matches the server rendered (TanStack's own `hydrate`: each match's `beforeLoad` context, loader data or error, no loader run) while the page is at the path and search the server rendered, and holds the island's hydration until it did (the React adapter waits for it).

### On the server: `mariner-fe/helm/tanstack-router/server`

```ts
import { createHelmRouter, createHelmHistory, pageGuardsFirst } from 'mariner-fe/helm/tanstack-router/server'
```

The entry a server build (and `sail dev`'s SSR environment) resolves an app's `mariner-fe/helm/tanstack-router` to (experimental): you never import it yourself. `createHelmRouter(options)` returns a stable `Router` whose members are the page view's own router while a page view renders: made from the same options on a memory history at the page view's location, loaded on TanStack's server path (`beforeLoad`, the loaders once per page view, or the matches the call's `context` carried); outside a render, a router that renders nothing. `createHelmHistory` is the browser entry's; `pageGuardsFirst` does nothing. See [TanStack Router on the server](../guide/ssr-state-and-routes#tanstack-router-on-the-server).

### createHelmHistory (TanStack Router)

```ts
function createHelmHistory(options?: { app?: string | null; routes?: RouteTable; basepath?: string }): RouterHistory
```

TanStack Router's `RouterHistory` over Helm, for a router made with `createRouter({ history })`: its `push`/`replace` are page navigations, its subscribers hear every commit (`PUSH`, `REPLACE`, `BACK`, `FORWARD`, `GO`). Without `createHelmRouter` no elsewhere route is added: the app's not-found component renders at another app's URL. Live while a `<RouterProvider>` subscribes.

### pageGuardsFirst (TanStack Router)

```ts
function pageGuardsFirst(router: AnyRouter): () => void
```

Asks the page's guards before TanStack Router starts a navigation of its own (before `beforeLoad` and the loaders): a blocker on its history, beside the app's own (`useBlocker` keeps working). Returns the function that removes it.

## Events

```ts
document.addEventListener('mariner-helm:navigate', (event: CustomEvent<NavigateDetail>) => {})

type NavigateDetail = {
  from: string
  to: string
  type: 'push' | 'replace' | 'traverse'
  app: string | null
  ms: number
}
```

Dispatched on `document` (it bubbles) after each navigation Helm committed: after the apps and their routers rendered (at most 500 ms), the scroll, the focus and the announcement. `app`: the app that started it (`null`: the page, back and forward, a link outside any app). A plain link is in the app whose mount or `<mariner-island>` is around it, out of any shadow root too. In `GlobalEventHandlersEventMap`.

## Errors

Helm reports on `document` with the adapters' event, [`mariner:error`](./navigator#errors), `phase: 'helm'`:

```ts
type HelmErrorDetail = {
  app: string | null // the app the callback belongs to; null: the page
  phase: 'helm'
  error: unknown
  info: 'guard' | 'loader' | 'subscriber' | 'navigate' | 'inspect'
  route?: string // the route's name
  url?: string
  release?: string // the release the app runs, when the page's import map knows it
}
```

On the console too in development. `NavigatorErrorDetail` (`mariner-fe/navigator`) is `MountErrorDetail | LighthouseErrorDetail | HelmErrorDetail`; `HelmErrorDetail` and `HelmErrorInfo` are exported by `mariner-fe/navigator` and `mariner-fe/helm`.

## The Page

```ts
window.__MARINER__ = {
  helm: {
    base: '/shop', // the page base, set by the page before the first app uses Helm
    // noted by importmap.js
    routes: { orders: { list: '/orders', order: '/orders/:id' }, shop: { product: '/shop/:id' } },
    params: { shop: { product: { id: 'number' } } }, // the types some of their params have: 'number', or the list
  },
}
```

Every `importmap.js` (`sail dev`'s, a build's, `sail serve`'s) maps `mariner-fe/helm` to the page's one core when the dir has it, and notes each app's named routes in `window.__MARINER__.helm.routes` and their params' types in `.params` (merged into what the page set), under the app's router base. See [`MarinerPage`](./navigator#the-release-on-the-page).

## Types

Exported by `mariner-fe/helm` (type-only): `RouteTable`, `RouteDefinition`, `ParamType`, `ParamValue`, `RouteParams`, `AnyParams`, `ParamsOf`, `ParamArgs`, `Query`, `QueryKeys`, `QueryValues`, `QueryInput`, `RouteMatch`, `Routes`, `RoutesOptions`, `Loaders`, `LoaderContext`, `LoaderResults`, `Route`, `Navigate`, `NavigateOptions`, `NavigateTarget`, `NavigationResult`, `NavigationType`, `Href`, `Guard`, `PendingNavigation`, `AskOptions`, `NavigateDetail`, `HelmInspector`, `RouteTableInfo`, `RouteMatchInfo`, `NavigationEntry`, `NavigationStatus`, `LinkParams`, `UndeclaredRoute`, `RouteHandle`, `HandleMatch`, `HandleNavigateArgs`, `Helm`, `HelmRuntime`, `RoutedRouter`, `RouterRoutes`, `RouteIssue`, `Stop`, `HelmErrorDetail`, `HelmErrorInfo`. The bindings export `HelmLinkProps`; the histories `HelmHistoryOptions`, and React Router's `HelmRouterOptions` and `ReactRouterHistory`. The global `MarinerRoutes` interface. The manifest's and `sail check`'s types (`HelmUsage`, `HelmLinks`, `HelmReport`, …) come from `mariner-fe`.
