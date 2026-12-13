# Helm API

[Helm](../guide/helm) is the page router every app on a page shares: it knows each app's routes, links them, and tells every app when the URL changes. An app imports it when it has pages of its own, or links to another app's.

```ts
import { defineRoutes, helm } from 'mariner-fe/helm'

// In orders: its routes
export const routes = defineRoutes({ list: '/orders', order: '/orders/:id' })

// In any app: one of them, by name
helm('orders:order').href({ id: '1' }) // '/orders/1'
```

An app that has a router keeps it, and gives it Helm's history: [vue-router](#vue-router), [React Router](#react-router), [TanStack Router](#tanstack-router).

## The Exports

**From `mariner-fe/helm`**, for any app and the host page:

| Export                                                       | What it does                                                  |
| ------------------------------------------------------------ | ------------------------------------------------------------- |
| [`defineRoutes(table, options?)`](#defineroutes)             | Defines the app's routes, when it has no router               |
| [`helm('app:name')`](#helm)                                  | One route of any app: its link, a navigation there, its match |
| [`navigate(to, options?)`](#navigate)                        | Navigates the page                                            |
| [`href('app:name', params?)`](#href)                         | The URL of a route                                            |
| [`defineQuery(keys)`](#definequery)                          | The query keys the app owns (`?page=2`), to read and change   |
| [`addGuard(guard)`](#addguard)                               | Asks before every navigation                                  |
| [`subscribe(fn)`, `currentRoute()`](#subscribe-currentroute) | The page's route, whichever app's                             |
| [`registerRoutes(…)`](#registerroutes)                       | Registers routes at run time                                  |
| [`setHelmBase(base)`](#sethelmbase)                          | The path all routes are under                                 |
| [`forApp(app)`](#forapp)                                     | Helm in an app's name                                         |
| [`inspect()`](#inspect)                                      | What the overlay shows: tables, matches, the last navigations |

**From `mariner-fe/helm/vue`**, `/react`, `/preact`, `/svelte`, `/solid` and `/lit`, [for components](#in-components):

| Export                       | What it does                                       |
| ---------------------------- | -------------------------------------------------- |
| `useHelm(source, select?)`   | Follows a route, the app's table or its query keys |
| `useHelmNavigate()`          | `navigate`, as the component's app                 |
| `useLeaveGuard(guard)`       | Asks before a navigation leaves the app's page     |
| `HelmLink` (Lit: `helmLink`) | A link to a route                                  |

**From `mariner-fe/helm/vue-router`**, `/react-router` and `/tanstack-router`, for an app's own router:

| Export              | From                                | What it does                                                       |
| ------------------- | ----------------------------------- | ------------------------------------------------------------------ |
| `createHelmHistory` | All three                           | The router's history, over the page's                              |
| `createHelmRouter`  | `/react-router`, `/tanstack-router` | The router itself, made on that history                            |
| `elsewhereRoute`    | `/vue-router`, `/react-router`      | The route for a URL that is not the app's: the app renders nothing |
| `pageGuardsFirst`   | All three                           | Asks the page's guards before the router starts                    |

`/react-router` and `/tanstack-router` have a [`/server` twin](#the-routers-on-the-server) for server builds (experimental).

### How the API Is Shaped

It has [Lighthouse](./lighthouse)'s shape, three verbs for one thing:

| Verb                    | Where                    | Helm                                                                        | Lighthouse                    |
| ----------------------- | ------------------------ | --------------------------------------------------------------------------- | ----------------------------- |
| `define…`               | Where the thing is owned | `defineRoutes(table)`, `defineQuery(keys)`                                  | `defineBeacon(key, options)`  |
| `name(key)`             | Any app: a handle        | `helm('app:name')`: `get`, `peek`, `subscribe`, and here `href`, `navigate` | `lighthouse(key)`             |
| `useName(key, select?)` | A component              | `useHelm('app:name', select?)`                                              | `useLighthouse(key, select?)` |

**Calls are the app's.** In an app built by Mariner (`sail dev` and every build), the core's functions are bound to the app's name, as with [`forApp(app)`](#forapp). The histories get the app, and the routes the build read from its source. On the host page, through the import map, the functions are the page's (unattributed, `app: null`).

Nothing happens on import. The page's Helm is installed by the first call.

## defineRoutes

Defines the app's routes where they are owned: registers the table for the app and returns it typed.

```ts
function defineRoutes<const T extends RouteTable, L extends LoaderResults<T> = {}>(
  table: T,
  options?: { load?: Loaders<T, L> },
): Routes<T, L>

type RouteTable = Readonly<Record<string, RouteDefinition>> // route name → its definition
type RouteDefinition = string | { path: string; params?: Record<string, ParamType> } // a pattern, or with types
type ParamType = NumberConstructor | StringConstructor | readonly string[] // Number, String, or a list of values
```

**A pattern** starts with `/` and is made of whole segments:

| Segment  | Matches                   |
| -------- | ------------------------- |
| `shop`   | That text, case-sensitive |
| `:name`  | One segment               |
| `:name?` | One segment, or none      |
| `:name*` | Any number of segments    |
| `:name+` | One segment or more       |

There are no RegExps. The most specific pattern is tried first. A pattern is matched against the path under the [page base](#sethelmbase). A bad pattern throws.

**`params`** gives types to the params of `:name` and `:name?`: `{ path: '/shop/:id', params: { id: Number } }`.

- `Number` is a number as JavaScript writes it: `42`, `-1.5`, not `042` or `1e3`.
- A list has the values allowed: `['list', 'grid']`.
- The others, and one typed `String`, are text.

A URL whose value does not fit does not match the route, and `href` and `navigate` throw for one. A typed param is more specific than a text one at the same place. A type for a param the pattern does not have, or for a `*` or `+` one, throws.

**`load`** has a loader per route name: `({ params, url, signal }) => value | Promise<value>`.

- Before a navigation commits, the loaders of every live table whose route matches run in parallel, with the navigation's `signal` (aborted when a newer one starts). The match's `data` is the result.
- A loader that throws or rejects is reported (`info: 'loader'`), and the navigation commits without its data.
- On the page's first URL, the loader runs when the table becomes live.

### Routes

What `defineRoutes` returns.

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

`subscribe(fn)` calls `fn` with the current match at once, then when it changes: another route, other params, search or data. The match is the same object otherwise, so another app's navigation does not call it.

**While subscribed, the app is live**: Helm handles navigations to its routes. `fn` may return a promise, and the commit waits for it (500 ms at most), as for an app saying it rendered.

`ParamsOf<'/shop/:id/:tab?'>` is `{ id: string; tab?: string }`. With `{ path: '/shop/:id/:tab?', params: { id: Number } }` it is `{ id: number; tab?: string }`.

## helm

One route of any app, by its `'app:name'` key, from any app.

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

| Member                       | What it does                                                                                                                                                                                                         |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `href(params)`               | The URL. Params are encoded, a `*` or `+` param split on `/`. Throws when no table has the route, a required param is missing, or a value does not fit the param's type                                              |
| `navigate(params, options?)` | A navigation there, as [`navigate`](#navigate) with the name, started by the app the handle belongs to (its `forApp`)                                                                                                |
| `get()`, `peek()`            | `{ params, data? }` while the page's URL is the route (the most specific match of its table), else `null`. The same object while the params and data are equal. `data` is what a `defineRoutes` loader resolved with |
| `subscribe(fn)`              | Calls `fn` with the match at once, then after each change, and when the route's table is registered later. `fn` may return a promise the commit waits for, as a table's subscriber                                   |

- **There is one handle per app and key.** The route is looked up by name when the handle is used, so a handle can be taken before the owner loads, or when it never does (a link there is a page load).
- **The lookup** goes through the app's tables, newest first: the ones registered on the page, then the one the import map noted (`window.__MARINER__.helm.routes`, for apps not on the page).
- **A subscription only follows.** It never makes the route's app, or the subscribing one, live. Another app's navigation elsewhere calls nothing. An error in `fn` is reported as the subscribing app's (`info: 'subscriber'`).
- **A name no table on the page has is not an error.** `pattern` is `undefined`, `get()` and `peek()` are `null`, and `subscribe` calls `fn` with `null` and follows the route once its app registers it. `href` and `navigate` throw: `mariner helm: no route "orders:order" on this page`.
- **A key that is not `'app:name'`** throws at once.

## navigate

Navigates the page.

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

**`to`** is one of these:

- A route by name (`'app:name'`, with `options.params`): the shortcut for [`helm(name).navigate(params, options)`](#helm). The URL is built with [`href`](#href) at the call, so an unknown name throws there. A declared name requires its params (`params` is optional when none is required).
- A URL, resolved against the current one.
- A function of the URL current when the navigation starts.

| Option    | What it does                                                                                                                  |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `params`  | The named route's params                                                                                                      |
| `replace` | Replaces the current history entry                                                                                            |
| `state`   | The app's own part of the new entry ([`forApp(app).state()`](#the-helm-object)). Another app's navigation never overwrites it |
| `info`    | For the guards (`PendingNavigation.info`)                                                                                     |

**Calls made in one task are one navigation** and one history entry: functions are applied in order, it is a push unless every call asked to `replace`, and the last `info` wins.

**The promises.** `committed` resolves when the apps got the new route, `finished` after they rendered it (500 ms later at most). Both reject with an `AbortError` when the navigation is refused or overtaken by a newer one. A URL no live app's route matches is a page load: its promises never settle.

## href

The URL of another app's route, under the page base. It is the shortcut for [`helm('orders:order').href({ id: '1' })`](#helm), with the same lookup and the same errors.

```ts
function href<K extends keyof MarinerRoutes>(name: K, ...params: ParamArgs<MarinerRoutes[K]>): string
function href(name: string, params?: AnyParams): string // a string or a number each
```

```ts
href('orders:order', { id: '1' }) // '/orders/1'
```

It throws when no table has the route, or a required param is missing. Params are encoded. A `*` or `+` param is split on `/`.

## In Components

The bindings, one entry per framework. In every one:

- **`useHelm(routes)`** gives the page's match among the app's own table, `null` when there is none. While the component lives, the app is live. A table defined unattributed becomes the component's app's.
- **`useHelm('app:name')`** gives the [handle](#helm)'s match, for a route of any app, `null` while the page is elsewhere. It makes no app live.
- **`useHelm(query)`** gives the values of the app's own [query keys](#definequery) in the page's URL, never `null`. The app is live, as with a table.
- **`select`** picks a part: the component gets `select(match)`, and updates only when that changes.
- **The match is the same object until it changes**, and a navigation's commit waits for the component's render.
- **`useHelmNavigate()`** is [`navigate`](#navigate) as the component's app.
- **`useLeaveGuard(guard)`** is a [guard](#addguard) asked only when the navigation is `leaving`, removed with the component.
- **`HelmLink`** renders `<a href>` with the link's content. Helm handles the click like any link's (a link to an app not on the page is a page load). With `replace` or `state`, the link starts the navigation itself.
- **The app** is the one the [navigator's adapter](./navigator#the-adapters) mounted: its `name`, else the island's.

::: code-group

```ts [Vue]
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

```ts [React]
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

```ts [Preact]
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

```ts [Svelte]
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

```ts [Solid]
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

```ts [Lit]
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

:::

What differs from framework to framework: [The Bindings in Detail](#the-bindings-in-detail).

## MarinerRoutes

Every app's named routes, as types: a global interface that [type generation](../guide/type-generation) fills from the tables the build reads.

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

`:name` and `:name+` are required, `:name?` and `:name*` optional. A param is a `number` or a union where [`defineRoutes`](#defineroutes) gives it a type, else a `string`.

- **A declared name** types `helm(key)` and `useHelm(key)` (the handle's `href`, `navigate` and match), and makes the `href` and `navigate` shortcuts and `HelmLink` require its params, with their types.
- **A name it does not declare** takes any params. That is every name without the generated file in the `tsconfig.json`. `sail check` finds links to routes that are not there.
- **An app may declare names itself**, merged with the generated ones.

## vue-router

`mariner-fe/helm/vue-router`, for vue-router `^4.0.0 || ^5.0.0`. Its runtime is not imported, only its types.

```ts
import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/vue-router'

const router = createRouter({ history: createHelmHistory(), routes: [...routes, elsewhereRoute()] })
```

### createHelmHistory (vue-router)

vue-router's `RouterHistory` over Helm.

```ts
function createHelmHistory(options?: HelmHistoryOptions): RouterHistory

type HelmHistoryOptions = {
  app?: string | null // filled in by the build
  routes?: RouteTable // filled in by the build: the routes as Helm's table, registered at once
  base?: string // the router's own base, under the page base
}
```

- **Its location** is the page's URL under the page base and `base` when one of the app's routes matches it, else `elsewhereRoute()`'s path.
- **`push` and `replace`** are page navigations as the app. The listeners hear every commit that moves the router: another app's, back and forward (`type: 'pop'` with the `delta`).
- **The app is live** while vue-router listens (its app mounted). The page's commit waits until vue-router rendered what it heard (500 ms at most).
- **When the page does not commit** the router's navigation (a page guard refused, a newer one overtook it), the router is moved back to where the page is.

### elsewhereRoute

```ts
function elsewhereRoute(): RouteRecordRaw // { path: '/@mariner-elsewhere', name: Symbol.for('mariner:elsewhere'), components: {} }
```

Add it to the routes: the app renders nothing at a URL none of its routes matches, without vue-router's "No match found" warning. It is never registered with Helm.

### pageGuardsFirst

```ts
function pageGuardsFirst(router: Router): () => void
```

A `beforeEach` that asks the page's guards before vue-router's own navigation goes on. Add it before the app's guards. When they refuse, the navigation is aborted and the page never moves. Without it, the page's guards are asked after vue-router's, and a refusal moves the router back.

It returns the function that removes it, and throws for a router not on `createHelmHistory()`.

## React Router

`mariner-fe/helm/react-router`, for `react-router` `~8.5.3`.

```tsx
import { createHelmRouter } from 'mariner-fe/helm/react-router'

const router = createHelmRouter(routes)
// <RouterProvider router={router} />
```

### createHelmRouter

`createBrowserRouter`'s twin on Helm's history, initialized.

```ts
function createHelmRouter(routes: RouteObject[], options?: HelmRouterOptions): DataRouter

type HelmRouterOptions = DOMRouterOpts & { app?: string | null }
```

- **The options** are the same: `basename`, `patchRoutesOnNavigation`, `dataStrategy`, `hydrationData`, … React Router's global hydration data is not read, since a page has several apps.
- **Its routes** are registered from the array: nested paths joined, `id`s as names, again after `patchRoutes`. A route without an `id` is intercepted, but not linked to by name. `elsewhereRoute()` is added.
- **The app is live** while a `<RouterProvider>` renders the router, and while the router starts (its first loads: a redirect there is a navigation of the page).
- **The page's commit** waits until React rendered the router's page (500 ms at most). It does not wait for one that suspends with no fallback around it.
- **It calls** React Router's `UNSAFE_createRouter`, as `createBrowserRouter` does. That is why the version is pinned.

With server rendering it starts from [what the server loaded](#the-routers-on-the-server).

### createHelmHistory (React Router)

React Router's `History` over Helm, for declarative mode: `<HistoryRouter history={createHelmHistory()}>` (`unstable_HistoryRouter`).

```ts
function createHelmHistory(options?: {
  app?: string | null
  routes?: RouteTable
  basename?: string
}): ReactRouterHistory
```

Its listener hears every commit, its own navigations too. Give the routes (the build fills them in from the `<Route>`s next to the call) and add `<Route {...elsewhereRoute()} />` to them. The app is live while the `<HistoryRouter>` listens.

### elsewhereRoute (React Router)

```ts
function elsewhereRoute(): { id: 'mariner:elsewhere'; path: '/@mariner-elsewhere'; element: null }
```

The route of a URL that is not the app's. The app renders nothing there: no "No route matches URL" error boundary, no warning. `createHelmRouter` adds it.

### pageGuardsFirst (React Router)

```ts
function pageGuardsFirst(router: DataRouter): () => void
```

Asks the page's guards before React Router starts a navigation of its own (before its loaders), through the router's blocker: each push or replace is blocked until they answer, then proceeds or is reset. It returns the function that removes it.

React Router keeps one blocker at a time. With this, use `useLeaveGuard` from `mariner-fe/helm/react`, not `useBlocker`.

## TanStack Router

`mariner-fe/helm/tanstack-router`, for `@tanstack/react-router` `~1.171.0`.

```tsx
import { createHelmRouter } from 'mariner-fe/helm/tanstack-router'

const router = createHelmRouter({ routeTree })
// <RouterProvider router={router} />
```

### createHelmRouter (TanStack Router)

`createRouter`'s twin on Helm's history.

```ts
function createHelmRouter(options: HelmRouterOptions): Router

type HelmRouterOptions = Omit<RouterConstructorOptions, 'history'> & { app?: string | null }
```

- **The options** are the same (`routeTree`, `basepath`, `context`, …) and so is the `Router` type, so `Register` types the app's links as usual.
- **It adds a route** to the tree for a URL that is not the app's (`/@mariner-elsewhere`, under the `basepath`), where the root route's component renders nothing.
- **Its routes** are registered with Helm, each under the name flat-file routing gives its file: `/posts/$postId` → `posts.$postId`, `/posts/` → `posts.index`, `/` → `index`. A pathless route is only a prefix.
- **The app is live** while a `<RouterProvider>` renders the router.

With server rendering it starts from [what the server loaded](#the-routers-on-the-server).

### createHelmHistory (TanStack Router)

TanStack Router's `RouterHistory` over Helm, for a router made with `createRouter({ history })`.

```ts
function createHelmHistory(options?: { app?: string | null; routes?: RouteTable; basepath?: string }): RouterHistory
```

Its `push` and `replace` are page navigations. Its subscribers hear every commit (`PUSH`, `REPLACE`, `BACK`, `FORWARD`, `GO`). The app is live while a `<RouterProvider>` subscribes.

Without `createHelmRouter` no elsewhere route is added: the app's not-found component renders at another app's URL.

### pageGuardsFirst (TanStack Router)

```ts
function pageGuardsFirst(router: AnyRouter): () => void
```

Asks the page's guards before TanStack Router starts a navigation of its own (before `beforeLoad` and the loaders): a blocker on its history, beside the app's own (`useBlocker` keeps working). It returns the function that removes it.

## defineQuery

Declares the query keys the app owns, each with what it holds (a [param's types](#defineroutes)).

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

| Member                  | What it does                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `get()`, `peek()`       | The app's keys in the page's URL, the same object until one of their values changes                                                 |
| `subscribe(fn)`         | Calls `fn` with the values at once, then after each change. `fn` may return a promise the commit waits for, as a table's subscriber |
| `set(values, options?)` | A navigation to the same path with the keys given changed, every other key left as it is. `undefined` and `null` take one out       |
| `href(values)`          | The page's URL with that change, for a link (which scrolls, as any link)                                                            |

- **Every key of `QueryValues<K>` is optional.** A key the URL does not have, or whose value does not fit, is not there. Of a repeated key the first value counts.
- **While subscribed, the app is live.** A navigation that stays on the path and changes only keys live apps declared is Helm's, at any URL.
- **`set` makes a new history entry**, or with `replace` changes the current one. Guards are asked and loaders run. There is no scroll, focus change, announcement or View Transition when every navigation of the task is a `set`. Calls in one task are one navigation. When the URL already says so, it resolves at once.
- **`set` throws** for a key that is not in `keys` and for a value that does not fit.
- **One app per key.** The manifest records the keys (`helm.query`), and `sail check` fails when two apps that may be on one page declare the same one.
- **On the page** (no app), the keys are the page's. `forApp('shop').defineQuery(…)` names their app.

## addGuard

Asks before every navigation Helm handles.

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

- **Guards are asked one after another**, in the order added. `addGuard` returns the function that removes the guard.
- **`false`, or a promise of it, refuses.** A push or replace does not happen. A cancelable traversal is canceled. Another traversal is undone: the page goes back to the entry it left.
- **A guard that throws** is reported (`info: 'guard'`) and lets the navigation go on.
- **A refused navigation** is logged `refused` with `refusedBy`, the guard's app.

## subscribe, currentRoute

The page's route, whichever app's.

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

`subscribe` calls `fn` at once and after each change, and keeps the subscribing app live. `currentRoute()` is a dependency inside a Lighthouse `computed` or `effect`. The route is the beacon `mariner:helm` in [Lighthouse](./lighthouse)'s graph, owned by `mariner`.

## registerRoutes

Registers routes at run time.

```ts
function registerRoutes<const T extends RouteTable, L = {}>(app: string, table: T | Routes<T, L>): Routes<T, L>
function registerRoutes(router: RoutedRouter): RouterRoutes

type RouterRoutes = { table: Record<string, string>; issues: RouteIssue[] }
type RouteIssue = { path: string; name?: string; problem: string; outcome: 'skipped' | 'loosened' }
```

- **With an app's name**: a plain table, or `Routes` defined unattributed (they become the app's).
- **With a router** (a vue-router on [`createHelmHistory()`](#createhelmhistory-vue-router), a data router from [`createHelmRouter()`](#createhelmrouter)): its routes as patterns, the ones the app has not registered yet, such as routes added at run time or a list the build could not read. What a pattern could not say is in `issues`, and warned about in development. A router on another history throws.

Routes registered only here are not in the manifest: `sail check` does not see them.

## setHelmBase

Sets the page base for every app: the path their routes are under (`/shop`). `''` and `/` mean none.

```ts
function setHelmBase(base: string): void
```

It holds at once: matches and `href`s follow. Without a call, the base is `window.__MARINER__.helm.base`, read when Helm starts. A URL outside the base is no app's.

## inspect

What the [overlay](../guide/helm#the-overlay) shows.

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

`fromMap` marks a table the import map noted, for `href` and route handles only: it is never matched by a navigation and never live. A listener that throws is reported (`info: 'inspect'`).

## forApp

Helm attributed to `app`.

```ts
function forApp(app: string | null): Helm
```

It has the same functions, with the app's tables, guards, subscriptions and navigations named after it: in `mariner-helm:navigate`'s `app`, in the errors and in `inspect()`. There is one object per app, and `null` is the page's. The build binds an app's import of `mariner-fe/helm` to `forApp(app)`. The bindings use the app the adapter mounted.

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

The page's runtime is at `globalThis[Symbol.for('mariner.helm')]`: `{ protocol: 1, version, forApp, inspect }` (`HelmRuntime`). Every copy of the core uses it. A copy of another protocol warns once and keeps a Helm of its own, which follows the page's navigations without handling any.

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

Dispatched on `document` after each navigation Helm committed. It bubbles. It comes after the apps and their routers rendered (500 ms at most), the scroll, the focus and the announcement.

`app` is the app that started it, `null` for the page, back and forward, and a link outside any app. A plain link is in the app whose mount or `<mariner-island>` is around it, out of any shadow root too. The event is in `GlobalEventHandlersEventMap`.

## Errors

Helm reports on `document` with the adapters' event, [`mariner:error`](./navigator#mariner-error), `phase: 'helm'`, and on the console too in development:

```ts
type HelmErrorDetail = {
  app: string | null // the app the callback belongs to; null: the page
  phase: 'helm'
  error: unknown
  info: 'guard' | 'loader' | 'subscriber' | 'navigate' | 'inspect' // HelmErrorInfo
  route?: string // the route's name
  url?: string
  release?: string // the release the app runs, when the page's import map knows it
}
```

`NavigatorErrorDetail` (`mariner-fe/navigator`) is `MountErrorDetail | LighthouseErrorDetail | HelmErrorDetail`. `HelmErrorDetail` and `HelmErrorInfo` are exported by `mariner-fe/navigator` and `mariner-fe/helm`.

## Types

Exported by `mariner-fe/helm`, types only:

| About             | Types                                                                                                                                                        |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Route tables      | `RouteTable`, `RouteDefinition`, `ParamType`, `ParamValue`, `ParamsOf`, `ParamArgs`, `RouteParams`, `AnyParams`, `Routes`, `RoutesOptions`, `RouteMatch`     |
| Loaders           | `Loaders`, `LoaderContext`, `LoaderResults`                                                                                                                  |
| Handles and links | `RouteHandle`, `HandleMatch`, `HandleNavigateArgs`, `Href`, `LinkParams`, `UndeclaredRoute`                                                                  |
| Navigations       | `Route`, `Navigate`, `NavigateOptions`, `NavigateTarget`, `NavigationResult`, `NavigationType`, `Guard`, `PendingNavigation`, `AskOptions`, `NavigateDetail` |
| Query keys        | `Query`, `QueryKeys`, `QueryValues`, `QueryInput`                                                                                                            |
| Inspecting        | `HelmInspector`, `RouteTableInfo`, `RouteMatchInfo`, `NavigationEntry`, `NavigationStatus`                                                                   |
| Helm itself       | `Helm`, `HelmRuntime`, `RoutedRouter`, `RouterRoutes`, `RouteIssue`, `Stop`, `HelmErrorDetail`, `HelmErrorInfo`                                              |

The bindings export `HelmLinkProps` (Lit: `HelmLinkOptions`, `HelmLinkAttributes`). The histories export `HelmHistoryOptions`, the React Router and TanStack Router ones `HelmRouterOptions` too, and React Router's `ReactRouterHistory`. `MarinerRoutes` is global. The manifest's and `sail check`'s types (`HelmUsage`, `HelmLinks`, `HelmReport`, …) come from [`mariner-fe`](./#types).

## Advanced

### The Page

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

Every `importmap.js` (`sail dev`'s, a build's, `sail serve`'s) maps `mariner-fe/helm` to the page's one core when the dir has it. It notes each app's named routes in `window.__MARINER__.helm.routes` and their params' types in `.params`, merged into what the page set, under the app's router base. See [`MarinerPage`](./navigator#the-release-on-the-page).

### The Bindings in Detail

**Vue**: `useHelm` returns a read-only computed ref (`.value`), stopped with the component's scope. The commit waits for Vue's next tick, for a route handle only when the match changes. `useLeaveGuard` also returns the function that removes the guard. `HelmLink`'s content is its default slot.

**React**: `useHelm` uses `useSyncExternalStore`. The component renders again only when the match changes (with `select`, when the selection does, compared with `Object.is`), and the commit waits for that render (a layout effect). Nothing is waited for when the selection did not change. `useLeaveGuard` always asks the guard of the last render. `HelmLink` takes an anchor's props but `href`, and its `onClick` runs first.

**Preact** (11): as React. The subscriptions and `useLeaveGuard`'s guard are added in layout effects, since Preact runs `useEffect` only after the next frame. So they hold from the render that committed them. `HelmLink` takes an anchor's props (`class` or `className`) but `href`.

**Svelte** (5):

- Call the functions while a component initialises (its `<script>`). `useHelm` returns an object whose `current` is the match or the selection. Svelte updates what reads it, and the commit waits for that update (`tick()`), but not when what it shows did not change.
- It subscribes once the component is mounted. While hydrating another app's route, `current` is its match without data until then. `useLeaveGuard` adds its guard while the component is mounted.
- `HelmLink` is a Svelte component, shipped as source and compiled by the app's Svelte. It takes an anchor's props but `href`, its `onclick` runs first, and its children are the link's content. It is not generic, so a template's `to` and `params` are not checked against `MarinerRoutes`. The build does not read the links of a component's markup. It reads the calls in its `<script>`.

**Solid** (2):

- Call the functions while a component runs. `useHelm` returns an accessor of the match or the selection. What reads it follows it, applied at once as the commit happens (Solid's `flush`).
- It subscribes once the component settled, until it is disposed. While hydrating another app's route, it gives its match without data until the component settled. `useLeaveGuard`'s guard holds for the same time.
- `HelmLink` takes an anchor's props but `href`, and its `href` follows `to` and `params`. Its `onClick` (a function, or Solid's `[handler, data]`) runs first. The build reads its links in JSX as it reads React's.

**Lit** (3):

- The functions make reactive controllers of the element `host`, as it is made: `#order = useHelm(this, 'orders:order')`. Read the returned object's `value` in `render`. The element updates when it changes, and the commit waits for that update (`updateComplete`).
- It subscribes while the element is in the page, from its first update. While hydrating another app's route, `value` is its match without data (what the app's server render saw), then the page's. `useLeaveGuard` adds its guard while the element is in the page.
- `helmLink` is no element. In `render`, write `<a href=${link.href} @click=${link.onClick}>`: the `href` follows `to` and `params`, and the server writes it. Its click starts the navigation as the element's app, with `replace` and `state`, unless the browser keeps it (a modifier key, another button, a `target`, a `download`, a handler that prevented it). A plain `<a href>` in the element's shadow DOM navigates as the app too. The build reads `helmLink` calls as links.
- The app is found from the host, through the elements around it.

### The Routers on the Server

With [server rendering](../guide/server-rendering) (experimental), a server build, and `sail dev`'s SSR environment, take `mariner-fe/helm/react-router/server` and `mariner-fe/helm/tanstack-router/server` in place of the browser entries. You never import them yourself. They export the same functions: `createHelmHistory` and `elsewhereRoute` are the browser entry's, and `pageGuardsFirst` does nothing.

**React Router**: `createHelmRouter(routes, options)` makes React Router's static handler once and returns a stable `DataRouter`. While a page view renders, it is the page view's static router (`createStaticRouter`):

- its loaders ran once for the page view, or the call's `context` carried their data;
- they ran through the app's `dataStrategy` when it gives one, with `lazy` routes loaded;
- the errors they threw are rendered by the nearest error boundary.

In the browser, `createHelmRouter` then starts from the loaders' data and the errors its boundaries caught (its `hydrationData`, the errors made again as React Router makes its own), while the page is at the path and search the server rendered. A `hydrationData` option wins. A router that must load before it renders there (a `lazy` route) holds the island's hydration until it did, and the server's data answers its loaders. See [React Router on the server](../guide/ssr-state-and-routes#react-router-on-the-server).

**TanStack Router**: `createHelmRouter(options)` returns a stable `Router` whose members are the page view's own router while a page view renders. That one is made from the same options on a memory history at the page view's location, and loaded on TanStack's server path: `beforeLoad`, the loaders once per page view, or the matches the call's `context` carried.

In the browser it starts from the matches the server rendered, through TanStack's own `hydrate` (each match's `beforeLoad` context, loader data or error, no loader run), while the page is at the path and search the server rendered. It holds the island's hydration until it did. See [TanStack Router on the server](../guide/ssr-state-and-routes#tanstack-router-on-the-server).

Outside a render, either one is a router that renders nothing.
