# Helm: Navigation Across Apps

**Helm, the page router** (`mariner-fe/helm`), is one router for the whole page, shared by every microfrontend on it, whatever its framework and whichever bundle it came in. Each app keeps its own router (vue-router, React Router, TanStack Router) or a small table of routes (`defineRoutes`), and declares its routes there once. Helm owns the URL and the history, and decides which app renders a page. Links cross apps by name with typed params. [`sail check`](./check#helm) checks those links and the URLs each app claims before a deploy.

```ts
// catalog (Vue): vue-router on Helm's history
import { createRouter } from 'vue-router'
import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/vue-router'

export const router = createRouter({
  history: createHelmHistory(),
  routes: [
    { path: '/catalog', name: 'list', component: CatalogList },
    { path: '/catalog/:id', name: 'item', component: CatalogItem },
    elsewhereRoute(),
  ],
})
```

```tsx
// orders (React): a React Router data router on Helm's history
import { createHelmRouter } from 'mariner-fe/helm/react-router'

export const router = createHelmRouter([
  { path: '/orders', id: 'list', Component: OrderList },
  { path: '/orders/:id', id: 'order', loader: ({ params }) => loadOrder(params.id), Component: OrderPage },
])
```

```ts
// help (Vue, no router): a table of routes, with the bindings
import { defineRoutes } from 'mariner-fe/helm'

export const routes = defineRoutes(
  { index: '/help', contact: '/help/contact', topic: '/help/:topic' },
  { load: { topic: ({ params, signal }) => loadArticle(params.topic, signal) } },
)
```

```ts
// Any of them reaches the others' routes by name
import { helm } from 'mariner-fe/helm'
import { useHelm } from 'mariner-fe/helm/vue'

const shipping = helm('help:topic').href({ topic: 'shipping' }) // '/help/shipping'
// In a component: another app's route followed, undefined unless the page is at an order
const order = useHelm('orders:order', (match) => match?.params.id)
```

```vue
<!-- In a template, a link by name -->
<HelmLink to="orders:order" :params="{ id: '1' }">Order 1</HelmLink>
```

The API has [Lighthouse](./lighthouse)'s shape: **`defineRoutes(table)` where the routes are owned** (as `defineBeacon`), **`helm('app:name')` for one route from any app** (as `lighthouse(key)`: its URL, a navigation to it, whether the page is there), and **`useHelm('app:name', select?)` in a component** (as `useLighthouse(key, select?)`).

The three apps above are the playground's `catalog`, `orders` and `help` (`playground/catalog`, `playground/orders`, `playground/help`), part of Harbor, the playground's demo shop: a host page (`playground/client/harbor/index.html`) with those three in its `<main>` and three more around them (a `header` in plain TypeScript that highlights the current section by following Helm's route, a `promo` banner, and `chaos`, a React card that breaks on purpose). Run `pnpm dev`, then `pnpm client:harbor`, and open `http://localhost:8081/catalog`. Each app renders its own pages and nothing at the others' URLs.

## Why

Apps on one page share one URL, with no coordination. Each may bring its own router. They fight over `history` and the back button. They link to each other with hand-written URLs that break when an app moves a page, and nothing knows which app owns which URL.

With Helm:

- **One history.** Every app's navigation is one navigation of the page: a link, `navigate()`, a vue-router `push` or a React Router `<Link>`. The browser's back and forward work across apps.
- **Each app keeps its router.** vue-router and React Router keep their components, guards, loaders and types. Only their history is the page's. At a URL that is not the app's, the app renders nothing, without a warning or an error boundary.
- **Links by name.** `helm('orders:order')` is another app's route, from that app's own table: `href({ id })` builds its URL, `navigate({ id })` goes there, `get()` says whether the page is there, all typed by the generated `MarinerRoutes`. A link to an app that is not on the page loads the page there.
- **Checked.** Every build records the routes each app declares, the query keys it owns and the links it makes. `sail check` fails when two apps claim the same URLs or the same query key, or a link goes to a route that is not there, lacks a param or gives one the route no longer takes.

## How It Works

- **One Helm per page.** The first app to use it installs it on the page (`globalThis[Symbol.for('mariner.helm')]`), and every other copy uses that one. The current route is one value in [Lighthouse](./lighthouse)'s graph: one write per navigation, read by every app.
- **The live-app rule.** Helm handles a navigation only when it goes to a route of an app that is on the page now: a **live** app, one whose router or binding is subscribed. Everything else stays the browser's: a page load, a hash link on the same page, a download, a form that posts, another origin, a URL no live app has. A link to an app that is not mounted is therefore an ordinary page load, and the page that loads mounts that app.
- **One navigation.** The guards are asked first: any live app may refuse, and a guard may be async. Then the loaders run, in parallel. Then one commit sets the route once, and every app renders its part. The commit runs inside a View Transition where the browser has one, and waits for the apps' renders, their routers' pages included (at most half a second). Then come the scroll, the focus and an announcement for screen readers, and a `mariner-helm:navigate` event.
- **The newest wins.** A navigation that starts aborts the one in progress: its loaders' signals abort. `navigate` calls made in one task are one navigation and one history entry, at the last URL.
- **The Navigation API**, with a History API fallback (`popstate` and link clicks) where a browser has none.

## Setting Up an App

The build fills in the app's name and its routes: no registration call in the app's code. In `sail dev` and in every build, an app's import of `mariner-fe/helm` (or of a history) is bound to the app (see [How It Loads](#how-it-loads)).

### vue-router

```ts
// src/router.ts
import { createRouter } from 'vue-router'
import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/vue-router'

export const router = createRouter({
  history: createHelmHistory(),
  routes: [
    { path: '/catalog', name: 'list', component: CatalogList },
    { path: '/catalog/:id', name: 'item', component: CatalogItem },
    elsewhereRoute(),
  ],
})
```

```ts
// navigator.ts
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue' // <RouterView />
import { router } from './src/router'

export const navigator = createVueNavigator(App, { setup: (app) => app.use(router) })
```

`createHelmHistory()` takes the place of `createWebHistory()`. `RouterLink`, `router.push`, `useRoute` and the router's guards work as they always do, and each `push` is a navigation of the page. Add `elsewhereRoute()` to the routes: at a URL that is not the app's, the history gives vue-router that route's path, so the app renders nothing there and vue-router does not warn of a missing match. Its name is `Symbol.for('mariner:elsewhere')`: a `beforeEach` of the app should let it through.

`createHelmHistory({ base: '/shop' })` gives the router a base of its own (as `createWebHistory(base)` does), under the [page base](#the-page-base).

### React Router

```tsx
// src/router.tsx
import { createHelmRouter } from 'mariner-fe/helm/react-router'

export const router = createHelmRouter([
  { path: '/orders', id: 'list', Component: OrderList },
  {
    path: '/orders/:id',
    id: 'order',
    loader: ({ params }) => loadOrder(params.id),
    Component: OrderPage,
    HydrateFallback: () => <p>Loading the order…</p>,
  },
])
```

```tsx
// src/App.tsx
import { RouterProvider } from 'react-router'
import { router } from './router'

export const App = () => <RouterProvider router={router} />
```

`createHelmRouter(routes, options)` is `createBrowserRouter`'s twin, with the same options (`basename`, `patchRoutesOnNavigation`, …) and Helm's history. It adds `elsewhereRoute()` itself. `<Link>`, `useNavigate`, loaders, `useLoaderData` and `useParams` work as they always do. The app is live while a `<RouterProvider>` renders the router.

Declarative mode (`<Routes>` in JSX) uses `createHelmHistory()` with `unstable_HistoryRouter`, and adds `<Route {...elsewhereRoute()} />` to its routes. The build reads the `<Route>`s of the module that makes the history.

### TanStack Router

```tsx
// src/router.tsx
import { createRootRoute, createRoute, Outlet } from '@tanstack/react-router'
import { createHelmRouter } from 'mariner-fe/helm/tanstack-router'

const root = createRootRoute({ component: () => <Outlet /> })
const tasks = createRoute({ getParentRoute: () => root, path: '/tasks', component: TaskList })
const task = createRoute({
  getParentRoute: () => root,
  path: '/tasks/$id',
  loader: ({ params }) => loadTask(params.id),
  component: TaskPage,
})

export const router = createHelmRouter({ routeTree: root.addChildren([tasks, task]) })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
```

```tsx
// src/App.tsx
import { RouterProvider } from '@tanstack/react-router'
import { router } from './router'

export const App = () => <RouterProvider router={router} />
```

`createHelmRouter(options)` is `createRouter`'s twin, with the same options (`routeTree`, `basepath`, `context`, …) and Helm's history: a tree made in code or the `routeTree.gen.ts` of TanStack's file-based routing. `<Link>`, `useNavigate`, `router.navigate`, `beforeLoad`, loaders and search params work as they always do, and each navigation of the router is a navigation of the page. The app is live while a `<RouterProvider>` renders the router. At a URL that is not the app's, the router is at a route `createHelmRouter` adds to the tree, where the root route renders nothing (its component, the app's layout, included): no not-found component. TanStack Router for React only (`@tanstack/react-router` `~1.171.0`, an optional peer).

Its routes are registered with Helm as the router is made, each under the name flat-file routing gives its file: `/tasks/$id` is `tasks.$id` (another app links to it with `helm('tasks:tasks.$id').href({ id: '7' })`), an index route `/tasks/` is `tasks.index`, `/` is `index`, and a pathless layout (`_auth`) is only a prefix of its children's names. `$id` is `:id`, `{-$id}` an optional `:id?`, a splat `$` is `:_splat*` (TanStack's `params._splat`). The build does not read a TanStack route tree, so `sail build` warns `helm-table`, `sail check` warns about links to its routes instead of checking them, and `MarinerRoutes` has none of them. Helm scrolls and focuses after a navigation, as for every app: leave TanStack's `scrollRestoration` off (its default).

### Without a Router: `defineRoutes`

An app with a few pages needs no router: `defineRoutes(table, { load })` declares them where they are owned, and the bindings render by the match.

```ts
// src/routes.ts
import { defineRoutes } from 'mariner-fe/helm'

export const routes = defineRoutes(
  { index: '/help', contact: '/help/contact', topic: '/help/:topic' },
  { load: { topic: ({ params, signal }) => loadArticle(params.topic, signal) } },
)
```

```vue
<!-- src/App.vue -->
<script setup lang="ts">
import { useHelm } from 'mariner-fe/helm/vue'
import { routes } from './routes'

const match = useHelm(routes) // null at a URL none of its routes matches: render nothing
</script>

<template>
  <HelpIndex v-if="match?.name === 'index'" />
  <ContactForm v-else-if="match?.name === 'contact'" />
  <HelpTopic v-else-if="match?.name === 'topic'" :article="match.data" />
</template>
```

`useHelm(routes)` is the page's match among the table's routes: `{ name, params, search, data }`, a union by `name`, so `match.params` is typed once the name is narrowed. `data` is what the route's loader resolved with. In Vue it is a read-only computed ref; in React and Preact, `useHelm(routes)` returns the match, and the component renders again only when it changes, not when another app navigates; in Svelte, an object whose `current` is the match, which Svelte tracks where it is read; in Solid, an accessor of the match, which what reads it follows; in Lit, a controller whose `value` the element reads in `render`, updating when it changes. `useHelm(routes, select)` gives `select(match)` instead, and changes (React: renders again) only when the selection does. While a component using it is mounted, the app is live.

The bindings, in `mariner-fe/helm/vue`, `mariner-fe/helm/react`, `mariner-fe/helm/preact` (Preact 11: its subscriptions and guards added in layout effects, as Preact runs `useEffect` only after the next frame) `mariner-fe/helm/svelte` (Svelte 5: called in the component's `<script>`, `HelmLink` a Svelte component the app compiles) `mariner-fe/helm/solid` (Solid 2: called while the component runs, its subscriptions and guards from when it settled) and `mariner-fe/helm/lit` (Lit 3: reactive controllers of the element, `useHelm(this, …)`, made as it is made; `helmLink(this, to, options)` in place of `HelmLink`):

| Binding                        | Does                                                                                                                          |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `useHelm(routes, select?)`     | The table's match, or `select(match)` (Vue: a computed ref); the app is live, and the commit waits for the component's render |
| `useHelm('app:name', select?)` | Another app's route: `{ params, data? }` while the page is at it, else `null` (see [Following a Route](#following-a-route))   |
| `useHelm(query, select?)`      | The app's query keys in the URL (see [Query Keys](#query-keys)); the app is live                                              |
| `<HelmLink to params>`         | An `<a href>`: a name of `routes`, another app's `'app:name'`, or a URL                                                       |
| `useHelmNavigate()`            | `navigate`, as the component's app                                                                                            |
| `useLeaveGuard(guard)`         | A guard asked only when a navigation leaves the app's current page, removed with the component                                |

Their names never clash with vue-router's or React Router's, so an app on a router may use them too (`HelmLink` to another app, `useLeaveGuard` in React Router).

In Lit, a link is `helmLink(this, to, options)`'s attributes on an anchor, `<a href=${link.href} @click=${link.onClick}>`, and its click starts the navigation as the app, with `replace` and `state` when given. A plain `<a href>` in the element's shadow DOM works too. See the [Lit guide](./lit#lighthouse-and-helm).

A plain JavaScript app subscribes to the table itself: `routes.subscribe((match) => render(match))` calls it at once and after each change, and keeps the app live until the returned function is called.

### Patterns

A route's path is a pattern of whole segments:

| Pattern        | Matches                | Params                   |
| -------------- | ---------------------- | ------------------------ |
| `/help`        | `/help` (and `/help/`) | none                     |
| `/help/:topic` | `/help/shipping`       | `topic`, required        |
| `/shop/:id?`   | `/shop`, `/shop/42`    | `id`, optional           |
| `/docs/:path*` | `/docs`, `/docs/a/b`   | `path`, optional (`a/b`) |
| `/docs/:path+` | `/docs/a`, `/docs/a/b` | `path`, required         |

Params are decoded strings, unless the route gives them a [type](#typed-params). Matching is case-sensitive. When two routes match, the more specific one wins: a static segment over a param, a typed param over a text one, a required param over an optional one. vue-router's and React Router's paths are translated to these patterns by the build and at run time: vue-router's `:id`, `:id?`, `:id+`, `:id*` and `:rest(.*)*`, React Router's `:id`, `:id?`, optional static segments and a trailing `*` (as `:splat*`). A path a pattern cannot say (a param sharing its segment, `file-:id.json`) is left out and reported: its URLs are page loads (see [Limitations](#limitations)).

### Typed Params

A route of `defineRoutes` is a pattern, or an object with the pattern as `path` and the types of its `params`:

```ts
export const routes = defineRoutes({
  shop: '/shop',
  product: { path: '/shop/:id', params: { id: Number } },
  section: { path: '/shop/in/:view', params: { view: ['list', 'grid'] } },
})

routes.href('product', { id: 42 }) // '/shop/42'
```

| Type               | Holds                                                            | In TypeScript      |
| ------------------ | ---------------------------------------------------------------- | ------------------ |
| `Number`           | a number as JavaScript writes it: `42`, `-1.5`; not `042`, `1e3` | `number`           |
| `['list', 'grid']` | one of the values                                                | `'list' \| 'grid'` |
| none, or `String`  | any text                                                         | `string`           |

- **A URL whose value does not fit is not the route's.** `/shop/abc` does not match `product`: another route may have it, else it is a page load. `href` and `navigate` throw for a value that does not fit.
- **Every app gets the types.** `helm('shop:product').href({ id: 42 })` takes a number and `useHelm('shop:product')?.params.id` is one, in an app on any router ([`MarinerRoutes`](#typed-names-marinerroutes) has them, and so does the page's import map for an app that is not on the page).
- **Checked between versions.** When a deploy changes what a param holds, [`sail check`](#sail-check-and-the-build) names the apps that still link with the old one.

Only `:name` and `:name?` params take a type. vue-router's, React Router's and TanStack Router's params stay as their router gives them, so to the other apps they are text.

::: warning Apps built with different versions
The first app on the page to use Helm brings the core for all of them, and an app deployed on its own stays on the core it was built with. A core from before this version throws on a table with an object in it, and has no `defineQuery`. Rebuild every app that uses Helm with this version before the first one uses either.
:::

## Query Keys

A query string is shared by every app on the page, as the path is. An app declares the keys it owns, and what they hold:

```ts
// src/query.ts
import { defineQuery } from 'mariner-fe/helm'

export const query = defineQuery({ color: ['red', 'blue'], page: Number, q: String })
```

```ts
query.get() // { color: 'red', page: 2 } at /shop?color=red&page=2&utm_source=mail
query.set({ page: 3 }) // /shop?color=red&page=3&utm_source=mail
query.set({ color: null }, { replace: true }) // takes the key out, in the same history entry
query.href({ page: 1 }) // the URL with the change, for a link
```

```vue
<script setup lang="ts">
import { useHelm } from 'mariner-fe/helm/vue'
import { query } from './query'

const page = useHelm(query, (values) => values.page ?? 1)
</script>

<template>
  <button @click="query.set({ page: page + 1 })">Page {{ page + 1 }}</button>
</template>
```

- **Reading.** `get()` gives the app's keys alone, each as its [type](#typed-params) says. A key the URL does not have, or whose value does not fit (`?page=two`), is not there; of a repeated key only the first value counts. The object is the same until one of the app's values changes, so another app's key renders nothing again. `useHelm(query, select?)` follows it in a component, `query.subscribe(fn)` in plain JavaScript; either makes the app live.
- **Writing.** `set(values)` changes the keys it is given and leaves every other key of the URL as it is, the app's and the other apps' (the query is written again as a form would: `?flag` becomes `?flag=`). `undefined` and `null` take a key out. It is a navigation of the page: guards are asked (a `useLeaveGuard` is not: the page is not left), loaders run, back undoes it, and calls in one task are one history entry. The reader stays where they are, though: no scroll, no change of focus, no announcement and no View Transition. Setting what the URL already says navigates nowhere. A key the app did not declare, or a value that does not fit, throws.
- **A link** to `query.href(…)` is an ordinary link, which scrolls to the top as any other. Use `set` in a click handler to stay in place.
- **One owner per key.** `sail check` fails when two apps that may be on one page declare the same key. A value two apps need belongs to one of them as a [Lighthouse](./lighthouse) beacon, not in both.

The keys work in an app on any router: vue-router and React Router hear of the new URL as of any other navigation. A navigation to another URL has the query that URL names and nothing more: a plain link to `/orders/1` leaves every app's keys behind. On a host page, where the import is not bound to an app, `forApp('shop').defineQuery(…)` says whose keys they are; unattributed they are the page's.

### The App's Name

Helm attributes what an app does to the app: its tables, its guards and the navigations it starts (`mariner-helm:navigate`'s `app`, the overlay, the errors). The build binds the app's `mariner-fe/helm`, its history and its adapter to the app's name, and the bindings take it from the adapter: there is nothing to write ([The App's Name](./navigators#the-app-s-name)). A plain link's click is the navigation of the app it is in: of the mount around it (an island's or one made with `navigator.mount()`), from inside a shadow root too. A link of the host page is the page's (`app: null`).

## Links Between Apps

```ts
import { helm } from 'mariner-fe/helm'

const order = helm('orders:order')
order.href({ id: '1' }) // '/orders/1'
order.navigate({ id: '1' }, { state: { from: 'cart' } })
order.get() // { params: { id: '1' }, data } while the page is at an order, else null
```

```vue
<HelmLink to="orders:order" :params="{ id: '1' }">Order 1</HelmLink>
```

```tsx
<HelmLink to="catalog:item" params={{ id: item.id }}>
  {item.name}
</HelmLink>
```

A route's name is `'app:name'`: the app's name, and the route's name in its router (vue-router's `name`, React Router's `id`, a key of `defineRoutes`). A route without a name is still the app's (Helm handles its URLs), but nothing links to it by name.

`helm('app:name')` is the route's handle, from any app: `key`, `app`, `name`, `pattern`, `href(params)`, `navigate(params, options?)` (as the calling app), and its match (`get()`, `peek()`, `subscribe(fn)`). One handle per app and name. It can be taken before the app that has the route loads, as `lighthouse(key)` can before the beacon's definition: every `importmap.js` (`sail dev`'s, a build's names-only or full map, `sail serve`'s) notes each app's routes in `window.__MARINER__.helm.routes`, so the handle knows the routes of apps that are not on the page, before any app loaded, and a link there is a page load that mounts the app. A name no table on the page has: `pattern` is `undefined`, `get()` is `null`, `href` and `navigate` throw (`no route "orders:order" on this page`), and the handle follows the route once the app registers it. A malformed key (no `app:`) throws at once.

`href` and `navigate` take the name too, as shortcuts: `href('orders:order', { id: '1' })` is `helm('orders:order').href({ id: '1' })`, and `navigate('orders:order', { params: { id: '1' } })` is `helm('orders:order').navigate({ id: '1' })`. A URL works too (`navigate('/orders/1')`, `<HelmLink to="/orders/1">`), unchecked.

### Following a Route

A component follows another app's route by its name: help shows a line while the page is at one of orders' orders.

```vue
<script setup lang="ts">
import { useHelm } from 'mariner-fe/helm/vue'

const order = useHelm('orders:order', (match) => match?.params.id)
</script>

<template>
  <aside v-if="order">Waiting for order {{ order }}? …</aside>
</template>
```

`useHelm('app:name')` is the handle's match (`{ params, data? }`, `data` what the route's loader gave when it has one; `null` when the page is elsewhere), the same object until it changes; with `select`, the selection, changing (React: rendering again) only when it does. Unlike `useHelm(routes)`, it does not make the component's app live, nor the route's app: it only follows. A navigation's commit waits for the component's render when the match changes. In plain JavaScript, `helm('orders:order').subscribe((match) => …)` calls `fn` at once and after each change.

### Typed Names: `MarinerRoutes`

[Type generation](./type-generation) (`sail generate`, and `sail dev` as the apps change) writes every app's named routes into `.mariner/mariner.d.ts`:

```ts
interface MarinerRoutes {
  /** /orders/:id */
  'orders:order': { id: string }
  /** /help/:topic */
  'help:topic': { topic: string }
  /** /shop/:id */
  'shop:product': { id: number } // params: { id: Number }
  // …
}
```

With the file in an app's `tsconfig.json` (`"include": [..., "../.mariner/mariner.d.ts"]`), `helm(key)` (its `href`, `navigate` and match), `useHelm(key)`, the `href` and `navigate` shortcuts and `HelmLink` check a declared name's params: `helm('orders:order').href()` is an error (`id` is required), and so is a param of another type. JavaScript apps' routes are in it as well. A name the file does not declare (or every name, without the file) takes any params: [`sail check`](#sail-check-and-the-build) is what finds a link to a route that is not there.

## Guards, Loaders and Leaving

### Guards

```ts
import { addGuard } from 'mariner-fe/helm'

const stop = addGuard(async ({ from, to, type, app, leaving, signal }) => {
  if (leaving && hasUnsavedChanges()) return confirm('Leave without saving?')
})
```

Every guard on the page is asked about a navigation Helm handles, in the order they were added. `false` (or a promise of it) refuses it; anything else lets it go on. A guard gets the navigation: `from` and `to` (URLs), `type` (`push`, `replace`, `traverse`), the `app` that started it, `info`, the navigation's `signal`, `cancelable`, and `leaving`: whether the navigation changes the guard's own app's page (another route of it, other params, or none of its routes).

A refused push stays where it is. A back or forward the browser lets the page cancel is canceled. One it does not (Chromium lets a page cancel one traversal per user activation) is undone: the page goes back to the entry it left, and the apps never see the URL in between. A guard that throws is reported and lets the navigation go on.

`useLeaveGuard(guard)` is the bindings' way: asked only when the navigation leaves the component's app page, and removed with the component. The playground's contact form keeps an unsent message:

```ts
const message = ref('')
const navigate = useHelmNavigate()

useLeaveGuard(() => !message.value.trim() || confirm('Leave without sending your message?'))

const send = () => {
  message.value = '' // sent: nothing to ask about
  navigate('help:index')
}
```

Leaving the document (another site, closing the tab, a reload) is the browser's `beforeunload`, which Helm does not touch.

### The Routers' Own Guards and Loaders

vue-router's guards and React Router's and TanStack Router's loaders run first, as the router's own navigation, and the page's guards are asked when the router hands the navigation to the page. When a page guard refuses (or a newer navigation overtakes it), the router is rolled back to where the page is. To ask the page's guards before the router starts (no loader runs for a refused navigation), add `pageGuardsFirst(router)` once:

```ts
import { pageGuardsFirst } from 'mariner-fe/helm/vue-router' // or '/react-router', '/tanstack-router'

pageGuardsFirst(router)
```

For vue-router it is a `beforeEach`, added before the app's own. For React Router it is the router's blocker: React Router keeps one blocker at a time, so with it the app's leave guards are `useLeaveGuard` from `mariner-fe/helm/react`, not `useBlocker`. For TanStack Router it is a blocker on its history too, beside the app's own (`useBlocker` keeps working).

### Loaders

`defineRoutes`' loaders (`load: { topic: ({ params, url, signal }) => … }`) run before the commit, in parallel for every live table whose route matches, with the navigation's signal (aborted when a newer one starts). The match's `data` is what the loader resolved with, so the page commits with the data in place: the playground's help topic shows its article in the same frame as the URL changes. A loader that fails is reported, and the navigation commits without its data (`data` is `undefined`). A deep link (the page loading at a route) runs the loader when the app becomes live, and the match gets the data when it resolves.

React Router's loaders are the router's own and run in its navigation, as above.

## After a Navigation

- **Scroll and focus**: a new page scrolls to the top (or to the URL's hash target), back and forward restore the scroll, and the focus moves to an `[autofocus]` element if the page has one, else it is reset to the document (the next <kbd>Tab</kbd> starts from the top).
- **An announcement**: one polite, visually hidden live region per page (`[data-mariner-announcer]`) says where the page went: the new `document.title` when it changed, else the page's first `<h1>`, else the path.
- **`mariner-helm:navigate`** on `document` (it bubbles): `{ from, to, type, app, ms }`, the URLs, how it moved, the app that started it (`null`: the page, back and forward, a link outside any app) and how long it took. It comes once the apps and their routers rendered the new page.

A change made with [`query.set`](#query-keys) alone moves neither the scroll nor the focus, and announces nothing.

```ts
document.addEventListener('mariner-helm:navigate', ({ detail }) => {
  analytics.page(detail.to, { app: detail.app, ms: detail.ms })
})
```

## Navigating From Code

```ts
const { committed, finished } = navigate('help:contact')
await finished // the apps rendered the new page

navigate('/orders/1', { replace: true, state: { from: 'cart' } })
navigate((url) => {
  url.searchParams.set('sort', 'price')
  return url
}) // against the URL current when the navigation starts
```

`committed` resolves when the apps got the new route, `finished` after they rendered it. Both reject when the navigation is refused or overtaken. `state` is the app's own part of the history entry (`forApp(app).state()`): another app's navigation never overwrites it. A URL no live app has is a page load, and its promises never settle (the document goes away).

## A URL That Is Not the App's

An app renders nothing at another app's URL: `elsewhereRoute()` for the histories, `null` for `useHelm`. A URL that is no app's at all is a page load: the server answers it, as it answers a reload or a deep link at any of the apps' URLs. So the host page must be served for every URL of the apps (a fallback page). The playground's demo page uses `sirv --single`.

## Asking Which App Has a URL

A server that answers every path with the host page also answers `/nowhere` with a `200`. Mariner knows every app's routes from the manifests, so the backend can ask which app has a page at a URL: to send a real `404`, and to have the browser load the matching app's code before the island runtime runs.

```bash
curl -s 'http://localhost:8080/harbor/_mariner/route?url=/catalog/compass'
```

```json
{
  "matches": [
    {
      "app": "catalog",
      "name": "item",
      "pattern": "/catalog/:id",
      "params": { "id": "compass" },
      "release": "v12",
      "src": "/harbor/catalog/navigator-f8auDsvS.js"
    }
  ],
  "unread": [],
  "head": "<link rel=\"stylesheet\" href=\"/harbor/catalog/style-vkFeYNmh.css\" data-mariner-css=\"catalog\">\n<link rel=\"modulepreload\" href=\"/harbor/catalog/navigator-f8auDsvS.js\">",
  "cookies": []
}
```

- **`matches`**: one entry per app with a route there, the most specific first. `name` is `null` for a route without one.
- **`unread`**: the apps part of whose routes the build could not read (`addRoute`, a computed list, a TanStack route tree). **No app has the URL only when `matches` and `unread` are both empty.**
- **`head`**: for the page's `<head>`, the matching apps' modules preloaded, with the stylesheets of those built with `ssr`.
- **`src`**: the module of the release this visitor runs. Write it as the island's `src`, so that the module preloaded is the one the island loads.
- **`cookies`**: `Set-Cookie` values for the page's response: the canary's seed, when one was drawn for a new visitor.

Forward the visitor's `Cookie` and `Mariner-Release` headers, since they choose the [release](./releases) of each app. `sail serve`, [`createMarinerHandler`](../api/server), the [Nitro module](./nitro) and `sail dev` all answer the URL; the [API page](../api/server#the-route-lookup) has its options (`base`, `seed`, `nonce`, `origin`). On a static host there is no server to ask.

In a Node backend, the renderer answers in process:

```ts
// Express
import { createMarinerRenderer } from 'mariner-fe/server'

const mariner = createMarinerRenderer({ dist: 'dist', rootBase: 'harbor' })

app.get('/{*path}', async (req, res) => {
  const { matches, unread, head, cookies } = await mariner.matchRoutes(req.originalUrl, {
    request: { headers: req.headers },
  })
  const known = matches.length > 0 || unread.length > 0
  if (cookies.length > 0) res.append('Set-Cookie', cookies)
  res.status(known ? 200 : 404).render(known ? 'host' : 'not-found', { matches, head })
})
```

```php
// Laravel: over HTTP
Route::fallback(function (Request $request) {
    // Without an answer (Mariner is down), the page goes out as it did before
    $answer = rescue(fn () => Http::timeout(1)
        ->withHeaders(array_filter([
            'Cookie' => $request->header('Cookie'),
            'Mariner-Release' => $request->header('Mariner-Release'),
        ]))
        ->get('http://localhost:8080/harbor/_mariner/route', ['url' => $request->getRequestUri()])
        ->throw()
        ->json());

    abort_if($answer && ! $answer['matches'] && ! $answer['unread'], 404);

    $response = response()->view('host', ['head' => $answer['head'] ?? '']);
    foreach ($answer['cookies'] ?? [] as $cookie) {
        // (the mariner-fe/laravel package leaves Mariner's cookies unencrypted)
        $response->headers->set('Set-Cookie', $cookie, false);
    }

    return $response;
});
```

```tsx
// Next.js: app/[...path]/page.tsx
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { mariner } from '@/lib/mariner' // a createMarinerRenderer(); marinerProxy sets the seed cookie

export default async function Page({ params }: { params: Promise<{ path: string[] }> }) {
  const url = `/${(await params).path.join('/')}`
  const request = { headers: Object.fromEntries(await headers()) }
  const { matches, unread } = await mariner.matchRoutes(url, { request })
  if (matches.length === 0 && unread.length === 0) notFound()
  // … the page with its islands
}
```

Two things to know:

- **A catch-all matches every URL.** An app with vue-router's `/:pathMatch(.*)*` or React Router's `*` is in `matches` for `/nowhere` too. If that route is its "not found" page, look at the match's `name` or `pattern` before answering `200`.
- **An app that does not use Helm is not in the answer**, neither in `matches` nor in `unread`: Mariner does not know its URLs.

Islands rendered [on the server](./server-rendering) bring their own stylesheets and preloads in the render's head part: use `matches` for the `404` there, and leave `head` out.

## The Page Base

When the apps live under a path (`/shop/catalog/…`), give the page a base: their patterns then match the path under it, and `href` builds URLs under it.

```html
<script>
  window.__MARINER__ = { helm: { base: '/shop' } }
</script>
<script src="https://mfe.example.com/importmap.js"></script>
```

The base is read when the first app uses Helm. `setHelmBase('/shop')` changes it at once, for every app. A URL outside the base is no app's.

## Preview Pages

Each [preview page](./preview) is a page base: `/_preview/catalog`, `/_preview/catalog,orders,help` and `/_preview/@all`. A path below it is a route of the apps, so a preview can open at a deep URL and a reload keeps it:

```
http://localhost:3000/_preview/catalog,orders,help/catalog/compass
```

A link in the catalog to `orders:order` goes to `/_preview/catalog,orders,help/orders/1`, where the orders island renders the order. The old forms (`/_preview`, `/_preview?apps=app1,app3`) move to these with `history.replaceState`.

## On the Host Page

Every `importmap.js` maps `mariner-fe/helm` to the page's one core whenever an app of the dir uses it, so the host page imports it by name, unattributed (`app: null`):

```html
<script src="https://mfe.example.com/importmap.js"></script>
<script type="module">
  import { addGuard, href } from 'mariner-fe/helm'

  document.querySelector('#spyglass').href = href('catalog:item', { id: 'spyglass' })
  addGuard(({ from }) => from.pathname !== '/checkout' || confirm('Leave the checkout?'))
</script>
```

The host page's own `<a href>` links are handled like the apps' once the app of the URL is on the page.

## `sail check` and the Build

Every build records the routes each app declares, the query keys it owns and the links it makes by name in its manifest's `helm` (`tables`, as the build read them from the app's source, with the types of their params; `query`; `links`: the target, the params given, `null` for a route followed or named without params, and what the target's params held when the link was built). [`sail check`](./check#helm) compares them for every pair of versions a page may run together:

- **Exit 1**: two apps' routes match the same URLs (`/shop/:id` and `/shop/:pid` too); a link to a route the target's version does not have; a link without a param the pattern requires; a link whose param the target's version no longer takes (text where it is now a number, a value its list lost), or whose match is read where it changed between text and a number; a link to an app that is not there; two apps that own the same query key, when a page may show both
- **Warnings**: routes that overlap on some URLs (`/shop/:id` and `/shop/new`, a number and any text at the same place); one query key in two apps where the build could not read all the routes of one; a link to a route the build could not read in the target (it may register it at run time); a param the pattern does not have (left out of the URL)

```text
✓ Every import is exported: …; Helm: 7 routes of 3 apps and 2 query keys, no URL two apps claim, 9 links by name to routes there with their params
```

`sail build` warns about the same on the apps it built (`helm-conflict`, `helm-query`, `helm-link`), and about what it could not read: `helm-table` (a computed route list, `addRoute`, routes in a module the navigator does not reach) and `helm-pattern` (a path a pattern cannot say: skipped, or loosened). A link whose target the build cannot read (a computed name) is counted, not checked.

The build reads `createRouter({ history: createHelmHistory(), routes })`, `createHelmRouter(routes)` (`createRoutesFromElements` too), the `<Route>`s next to a declarative `createHelmHistory()`, `defineRoutes` and `defineQuery`, following the route list (or the table, or the keys) to its literal in the module or one it imports. Links: `helm(key)` (its `href` and `navigate` with their params; a handle used otherwise, and `useHelm(key)`, as a link without params: the route must be there), the `href` and `navigate` shortcuts, `useHelmNavigate()`'s function and `HelmLink` (in JSX and in Vue templates; a Svelte component's `<script>` is read, its markup's `HelmLink` tags are not). Routes the build could not read can be registered at run time with `registerRoutes(router)`: unchecked.

## The Overlay

The [dev overlay](./dev-server#the-dev-overlay) (<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>) has a Helm section: the version and the page base, each app's routes (`live`: the app is on the page; `map`: known from the import map only), each live app's match, and the last navigations (from → to, the app that started it, `committed`, `aborted`, `refused by …` or `failed`, and how long it took). A build has it with [`sail build --overlay`](./building#the-overlay-on-a-build).

## Errors

A guard, loader, subscriber, `navigate` function or inspector listener that throws is a `mariner:error` on `document` with `phase: 'helm'`, the event the [adapters](./navigators#errors-and-fallbacks) use. It is on the console too in development. It never reaches the app that started the navigation:

```ts
document.addEventListener('mariner:error', ({ detail }) => {
  if (detail.phase === 'helm') report(detail.app, detail.info, detail.route, detail.url, detail.error)
})
```

`info` says what failed (`guard`, `loader`, `subscriber`, `navigate`, `inspect`), `route` and `url` where it did, `release` the app's release when the map knows it. `<mariner-island>` does not relay these (they belong to no island).

## How It Loads

- **One core per page.** An app whose code imports `mariner-fe/helm` (its own, a history's or a binding's) loads the core from `/{rootBase}/_shared/mariner-fe@{major}/helm.js`, built once for the dir with Lighthouse's core, which it imports: one graph, loaded once, without a `shared` entry (as [Lighthouse](./lighthouse#how-it-loads)). An app that never imports it loads nothing: the adapters, the island runtime and Lighthouse never import Helm.
- **The histories and the bindings** are bundled into each app, with the app's router: vue-router, React Router or TanStack Router stay the app's own dependency.
- **Sizes** (minified, gzipped): the core about 19.0 kB and 7.9 kB, plus Lighthouse's about 11.8 kB and 5.0 kB; vue-router's history about 7.3 kB and 3.3 kB, React Router's about 10.3 kB and 4.6 kB, TanStack Router's about 8.5 kB and 3.9 kB.
- **A copy of another protocol** (a much newer or older mariner-fe bundled by an app) warns once and follows the page's navigations without handling any.

## Limitations

- **React Router**: route masking (`mask`), `future.unstable_routePatternMatching` and absolute same-origin redirects under a page base are not supported. React Router matches case-insensitively by default, Helm's patterns are case-sensitive: a URL in another case renders the app's route but is not intercepted (a page load). `createHelmRouter` uses React Router's `UNSAFE_createRouter` as `createBrowserRouter` does, so the supported range is narrow: `react-router` `~8.5.3`.
- **TanStack Router**: React only. The build does not read its route tree (the router registers its routes as it is made): links to them are warned about, not checked, and `MarinerRoutes` has none of them. TanStack matches static segments case-insensitively unless a route says `caseSensitive`, Helm's patterns are case-sensitive: a URL in another case renders the app's route but is not intercepted (a page load). A param with text around it in its segment (`{$id}.json`, `file-{$id}`) cannot be said as a pattern: the route is left out (a warning in development), its URLs page loads. The supported range is narrow (`@tanstack/react-router` `~1.171.0`): the history and the server's hydration follow TanStack's own internals of that minor.
- **vue-router**: a param's custom RegExp (`:id(\\d+)`) is dropped: the pattern matches more than the route (`helm-pattern`, loosened), and vue-router decides on its own whether the route matches. Any vue-router `^4.0.0 || ^5.0.0` works (only its public `RouterHistory` interface is used).
- **Patterns**: a param must be a whole segment, and `*` only at the end; other paths are left out (their URLs are page loads).
- **Slow renders**: a commit waits half a second for the apps to render, no longer. A page that takes more (or React's, when it suspends with no fallback around it) is missing from the View Transition and the announcement (which is then the path), and appears when it is ready. A vue-router guard that throws holds the commit for that half second.
- **Params' types** are `defineRoutes`' alone, and a param that shares its path with more segments (`:name*`, `:name+`) is text.
- **Attribution in browsers without the Navigation API**: a plain link inside a **closed** shadow root is a page load there (the page cannot see the link that was clicked). Open ones work everywhere.
- **On the server** (experimental): `defineRoutes` tables render at the page's URL with their loaders' data ([Helm on the server](./ssr-state-and-routes#helm-on-the-server)), and so do vue-router, React Router and TanStack Router apps, with no change to them ([vue-router](./ssr-state-and-routes#vue-router-and-pinia-on-the-server), [React Router](./ssr-state-and-routes#react-router-on-the-server), [TanStack Router](./ssr-state-and-routes#tanstack-router-on-the-server)). A backend asks [which app has a URL](#asking-which-app-has-a-url) for its `404`s and preloads.
