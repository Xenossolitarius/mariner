# Helm: Navigation Across Apps

Several apps on one page share one address bar and one back button. **Helm** is the router they share. Each app keeps its own router, or a small table of routes, and says which addresses are its own. Helm decides which app shows something at the current address, and a click from one app to another needs no page load.

<HelmSketch />

You change one line of the router you have:

::: code-group

```ts [vue-router]
import { createRouter } from 'vue-router'
import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/vue-router'

export const router = createRouter({
  history: createHelmHistory(), // in place of createWebHistory()
  routes: [
    { path: '/catalog', name: 'list', component: CatalogList },
    { path: '/catalog/:id', name: 'item', component: CatalogItem },
    elsewhereRoute(), // at another app's address: show nothing
  ],
})
```

```tsx [React Router]
import { createHelmRouter } from 'mariner-fe/helm/react-router'

// in place of createBrowserRouter()
export const router = createHelmRouter([
  { path: '/orders', id: 'list', Component: OrderList },
  { path: '/orders/:id', id: 'order', loader: ({ params }) => loadOrder(params.id), Component: OrderPage },
])
```

```tsx [TanStack Router]
import { createHelmRouter } from 'mariner-fe/helm/tanstack-router'
import { routeTree } from './routeTree.gen'

export const router = createHelmRouter({ routeTree }) // in place of createRouter()
```

```ts [No router]
import { defineRoutes } from 'mariner-fe/helm'

export const routes = defineRoutes({
  index: '/help',
  contact: '/help/contact',
  topic: '/help/:topic',
})
```

:::

Then any app links to another app's page by its name:

```ts
import { helm } from 'mariner-fe/helm'

helm('orders:order').href({ id: '1' }) // '/orders/1'
```

When orders moves that page to another address, the link follows. When orders removes it, [`sail check`](#sail-check-and-the-build) tells you before a deploy.

<LiveDemo path="catalog/compass" title="Three routers, one address bar">

Catalog runs vue-router, orders runs React Router and help has no router at all. Click through all three and use the back button: the page never loads again.

</LiveDemo>

## Setting Up an App

Mariner's build fills in the app's name and reads its routes from the code. You register nothing.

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

- `RouterLink`, `router.push`, `useRoute` and the router's guards work as they always do. Each `push` is a navigation of the page.
- `elsewhereRoute()` is the route vue-router gets at an address that is not the app's. It renders nothing, and vue-router does not warn of a missing match. Its name is `Symbol.for('mariner:elsewhere')`: a `beforeEach` of yours should let it through.
- `createHelmHistory({ base: '/shop' })` gives the router a base of its own, as `createWebHistory(base)` does, under the [page base](#the-page-base).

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

- `createHelmRouter(routes, options)` is `createBrowserRouter`'s twin, with the same options (`basename`, `patchRoutesOnNavigation`, …).
- `<Link>`, `useNavigate`, loaders, `useLoaderData` and `useParams` work as they always do.
- Give a route an `id`: it is the name other apps link to.
- With `<Routes>` in JSX, use `createHelmHistory()` with `unstable_HistoryRouter`, and add `<Route {...elsewhereRoute()} />` to the routes. The build reads the `<Route>`s of the module that makes the history.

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

- For React only (`@tanstack/react-router` `~1.171.0`).
- `createHelmRouter(options)` is `createRouter`'s twin, with the same options (`routeTree`, `basepath`, `context`, …). The tree may be made in code, or be the `routeTree.gen.ts` of TanStack's file-based routing.
- `<Link>`, `useNavigate`, `router.navigate`, `beforeLoad`, loaders and search params work as they always do.
- Leave TanStack's `scrollRestoration` off (its default): Helm scrolls and focuses after a navigation, for every app.
- Other apps link to its routes by the names flat files would have: `/tasks/$id` is `tasks.$id` ([TanStack Router's Names](#tanstack-router-s-names)).

### Without a Router: `defineRoutes`

An app with a few pages needs no router. Declare a table of routes, and show a component for the one that matches:

```ts
// src/routes.ts
import { defineRoutes } from 'mariner-fe/helm'

export const routes = defineRoutes(
  { index: '/help', contact: '/help/contact', topic: '/help/:topic' },
  { load: { topic: ({ params, signal }) => loadArticle(params.topic, signal) } },
)
```

::: code-group

```vue [Vue]
<!-- src/App.vue -->
<script setup lang="ts">
import { useHelm } from 'mariner-fe/helm/vue'
import { routes } from './routes'

const match = useHelm(routes) // null at another app's address: show nothing
</script>

<template>
  <HelpIndex v-if="match?.name === 'index'" />
  <ContactForm v-else-if="match?.name === 'contact'" />
  <HelpTopic v-else-if="match?.name === 'topic'" :article="match.data" />
</template>
```

```tsx [React]
// src/App.tsx
import { useHelm } from 'mariner-fe/helm/react'
import { routes } from './routes'

export function App() {
  const match = useHelm(routes) // null at another app's address: show nothing
  if (match?.name === 'index') return <HelpIndex />
  if (match?.name === 'contact') return <ContactForm />
  if (match?.name === 'topic') return <HelpTopic article={match.data} />
  return null
}
```

```ts [Plain JavaScript]
// navigator.ts
import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'
import { routes } from './src/routes'

export const navigator = defineNavigator({
  mount(target) {
    const element = resolveTarget(target)
    const stop = routes.subscribe((match) => render(element, match)) // now, and after each change
    return { update() {}, unmount: stop }
  },
})
```

:::

The match is `{ name, params, search, data }`. `data` is what the route's loader gave. Once you checked the `name`, TypeScript knows the `params`.

`useHelm` exists for every framework ([The Bindings](#the-bindings)), and a route's path has [a few more forms](#patterns).

## Links Between Apps

A route's name is `'app:name'`: the app's name, then the route's name in its router (vue-router's `name`, React Router's `id`, a key of `defineRoutes`).

::: code-group

```vue [Vue]
<script setup lang="ts">
import { HelmLink } from 'mariner-fe/helm/vue'
</script>

<template>
  <HelmLink to="orders:order" :params="{ id: '1' }">Order 1</HelmLink>
</template>
```

```tsx [React]
import { HelmLink } from 'mariner-fe/helm/react'

export const OrderLink = () => (
  <HelmLink to="orders:order" params={{ id: '1' }}>
    Order 1
  </HelmLink>
)
```

```ts [Plain JavaScript]
import { helm } from 'mariner-fe/helm'

const order = helm('orders:order')

order.href({ id: '1' }) // '/orders/1'
order.navigate({ id: '1' }) // go there
order.get() // { params: { id: '1' }, data } while the page is at an order, else null
```

:::

It also works for an app that is not on the page. Then the link is an ordinary one: the page loads at that address, and the app is there.

With the [generated types](#typed-names-marinerroutes) your editor completes the names and checks the params. A route without a name still works, but nothing can link to it by name.

A plain `<a href="/orders/1">` is handled too, when orders is on the page. Nothing checks it, though.

## Navigating From Code

```ts
import { navigate } from 'mariner-fe/helm'

const { committed, finished } = navigate('help:contact')
await finished // the apps show the new page

navigate('orders:order', { params: { id: '1' } })
navigate('/orders/1', { replace: true, state: { from: 'cart' } })
navigate((url) => {
  url.searchParams.set('sort', 'price')
  return url
}) // against the address at the moment the navigation starts
```

In a component, `useHelmNavigate()` gives you the same function.

- `committed` resolves when the apps got the new route, `finished` after they rendered it. Both reject when the navigation is refused, or a newer one took over.
- `state` is the app's own part of the history entry (`forApp(app).state()`): another app's navigation never overwrites it.
- An address no app on the page has is a page load. Its promises never settle, because the document goes away.

## Guards, Loaders and Leaving

To keep a visitor from losing what they typed, ask before they leave:

```ts
// help's contact form
import { useHelmNavigate, useLeaveGuard } from 'mariner-fe/helm/vue'

const message = ref('')
const navigate = useHelmNavigate()

useLeaveGuard(() => !message.value.trim() || confirm('Leave without sending your message?'))

const send = () => {
  message.value = '' // sent: nothing to ask about
  navigate('help:index')
}
```

The guard is asked when a navigation leaves the app's current page, whichever app started it, back and forward too. `false` refuses it. Closing the tab, a reload or another site is the browser's `beforeunload`, which Helm does not touch.

### Loaders

A loader's data is there when the page changes. In a router, loaders are the router's own. In a table, give `defineRoutes` a `load`:

```ts
export const routes = defineRoutes(
  { topic: '/help/:topic' },
  { load: { topic: ({ params, url, signal }) => loadArticle(params.topic, signal) } },
)
```

The match's `data` is what the loader resolved with. `signal` aborts when a newer navigation starts: pass it to `fetch`. When a loader fails, the error is [reported](#errors) and the page changes without the data (`data` is `undefined`).

## Query Keys

The `?page=2` part of an address is shared as well. An app says which keys are its own, and what they hold:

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

In a component, `useHelm` follows them:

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

`set` changes only the keys you give it and leaves everyone else's. The back button undoes it, and the reader stays where they are: no scroll to the top, no lost focus. [More on Query Keys](#more-on-query-keys) has the details.

## A URL That Is Not the App's

When a visitor reloads at `/orders/1`, or opens a link to it, your server gets the request. So your server must answer **every address of your apps with the same host page**. Helm then shows the right app. In development a static server's fallback does it (`sirv --single`).

- At another app's address, an app shows nothing: `elsewhereRoute()` sees to it in a router, and `useHelm` gives `null`.
- A link to an address no app on the page has is an ordinary page load.

Your server can also ask Mariner [which app has an address](#asking-which-app-has-a-url), to answer an unknown one with a real `404`.

## The Page Base

When the apps live under a path (`/shop/catalog/…`), give the page a base: their patterns then match the path under it, and `href` builds URLs under it.

```html
<script>
  window.__MARINER__ = { helm: { base: '/shop' } }
</script>
<script src="https://mfe.example.com/importmap.js"></script>
```

The base is read when the first app uses Helm. `setHelmBase('/shop')` changes it at once, for every app. A URL outside the base is no app's.

## Advanced

### How It Works

- **One Helm per page.** The first app to use it installs it on the page (`globalThis[Symbol.for('mariner.helm')]`), and every other copy uses that one. The current route is one value in [Lighthouse](./lighthouse): one write per navigation, read by every app.
- **Only live apps count.** An app is **live** while its router or a component with `useHelm` is on the page. Helm handles a navigation only when it goes to a route of a live app. Everything else stays the browser's: a page load, a hash link on the same page, a download, a form that posts, another origin, a URL no live app has.
- **One navigation, in steps.** The guards are asked first. Then the loaders run, in parallel. Then one commit sets the route, and every app renders its part. The commit runs inside a View Transition where the browser has one, and waits at most half a second for the apps' renders. Then come the scroll, the focus, an announcement for screen readers and the `mariner-helm:navigate` event.
- **The newest wins.** A navigation that starts aborts the one in progress, and its loaders' signals abort. `navigate` calls made in one task are one navigation and one history entry, at the last URL.
- **The browser's Navigation API** does the work, with the History API (`popstate` and link clicks) where a browser has none.

The functions have [Lighthouse](./lighthouse)'s shape: `defineRoutes(table)` where the routes are owned (as `defineBeacon`), `helm('app:name')` for one route from any app (as `lighthouse(key)`), `useHelm('app:name', select?)` in a component (as `useLighthouse(key, select?)`).

### Patterns

A route's path is a pattern of whole segments:

| Pattern        | Matches                | Params                   |
| -------------- | ---------------------- | ------------------------ |
| `/help`        | `/help` (and `/help/`) | none                     |
| `/help/:topic` | `/help/shipping`       | `topic`, required        |
| `/shop/:id?`   | `/shop`, `/shop/42`    | `id`, optional           |
| `/docs/:path*` | `/docs`, `/docs/a/b`   | `path`, optional (`a/b`) |
| `/docs/:path+` | `/docs/a`, `/docs/a/b` | `path`, required         |

- Params are decoded strings, unless the route gives them a [type](#typed-params).
- Matching is case-sensitive.
- When two routes match, the more specific one wins: a static segment over a param, a typed param over a text one, a required param over an optional one.

Mariner translates the routers' own paths to these patterns, in the build and at run time:

- vue-router's `:id`, `:id?`, `:id+`, `:id*` and `:rest(.*)*`
- React Router's `:id`, `:id?`, optional static segments and a trailing `*` (as `:splat*`)
- TanStack Router's `$id` (as `:id`), `{-$id}` (as `:id?`) and a splat `$` (as `:_splat*`, TanStack's `params._splat`)

A path a pattern cannot say (a param sharing its segment, `file-:id.json`) is left out and reported. Its URLs are page loads (see [Limitations](#limitations)).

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

### Following a Route

A component can follow another app's route by its name. Here help shows a line while the page is at one of orders' orders:

```vue
<script setup lang="ts">
import { useHelm } from 'mariner-fe/helm/vue'

const order = useHelm('orders:order', (match) => match?.params.id)
</script>

<template>
  <aside v-if="order">Waiting for order {{ order }}? …</aside>
</template>
```

`useHelm('app:name')` gives `{ params, data? }` while the page is there (`data` is what the route's loader gave, when it has one), else `null`. It only follows: it makes neither app live, as `useHelm(routes)` does. A navigation's commit waits for the component's render when the match changes. In plain JavaScript, `helm('orders:order').subscribe((match) => …)` calls you at once and after each change.

`helm('app:name')` is the route's **handle**. There is one per app and name:

| Member                             | What it is                   |
| ---------------------------------- | ---------------------------- |
| `key`, `app`, `name`, `pattern`    | What it points to            |
| `href(params)`                     | The route's URL              |
| `navigate(params, options?)`       | Go there, as the calling app |
| `get()`, `peek()`, `subscribe(fn)` | Its match                    |

You can take it before the app that has the route loads, or when the app never comes to the page. Every `importmap.js` notes each app's routes in `window.__MARINER__.helm.routes`.

A name no table on the page has: `pattern` is `undefined`, `get()` is `null`, `href` and `navigate` throw (`no route "orders:order" on this page`), and the handle follows the route once the app registers it. A malformed key (no `app:`) throws at once.

`href` and `navigate` take the name too, as shortcuts: `href('orders:order', { id: '1' })` is `helm('orders:order').href({ id: '1' })`. A URL works as well (`navigate('/orders/1')`, `<HelmLink to="/orders/1">`), unchecked.

### The Bindings

The bindings are in `mariner-fe/helm/vue`, `/react`, `/preact`, `/svelte`, `/solid` and `/lit`:

| Binding                        | Does                                                                                                                    |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `useHelm(routes, select?)`     | The table's match, or `select(match)`. The app is live, and the commit waits for the component's render                 |
| `useHelm('app:name', select?)` | Another app's route: `{ params, data? }` while the page is at it, else `null` ([Following a Route](#following-a-route)) |
| `useHelm(query, select?)`      | The app's [query keys](#query-keys) in the URL. The app is live                                                         |
| `<HelmLink to params>`         | An `<a href>`: a name of `routes`, another app's `'app:name'`, or a URL                                                 |
| `useHelmNavigate()`            | `navigate`, as the component's app                                                                                      |
| `useLeaveGuard(guard)`         | A guard asked only when a navigation leaves the app's current page, removed with the component                          |

What `useHelm` returns is each framework's own kind of value, and it changes only when the match (or the selection) does, not when another app navigates:

| Framework | `useHelm` returns                      | Good to know                                                                                                 |
| --------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Vue       | A read-only computed ref               |                                                                                                              |
| React     | The match itself                       |                                                                                                              |
| Preact    | The match itself                       | Preact 11. Subscriptions and guards start in layout effects, as Preact runs `useEffect` after the next frame |
| Svelte    | An object: read `current`              | Svelte 5, called in the component's `<script>`. `HelmLink` is a Svelte component your app compiles           |
| Solid     | An accessor                            | Solid 2, called while the component runs. Subscriptions and guards start once it settled                     |
| Lit       | A controller: read `value` in `render` | Lit 3. The element comes first: `useHelm(this, …)`, made as the element is made                              |

In Lit, a link is `helmLink(this, to, options)`, in place of `HelmLink`. It gives the attributes of an anchor: `<a href=${link.href} @click=${link.onClick}>`. Its click starts the navigation as the app, with `replace` and `state` when given. A plain `<a href>` in the element's shadow DOM works too. See the [Lit guide](./lit#lighthouse-and-helm).

The names never clash with vue-router's or React Router's, so an app on a router may use the bindings too: `HelmLink` to another app, `useLeaveGuard` in React Router.

A plain JavaScript app subscribes to its table: `routes.subscribe((match) => render(match))`. It is called at once and after each change, and keeps the app live until you call the function it returned.

### Guards for Every Navigation

```ts
import { addGuard } from 'mariner-fe/helm'

const stop = addGuard(async ({ from, to, type, app, leaving, signal }) => {
  if (leaving && hasUnsavedChanges()) return confirm('Leave without saving?')
})
```

Every guard on the page is asked about each navigation Helm handles, in the order they were added. `false` (or a promise of it) refuses it, anything else lets it go on. A guard that throws is reported and lets the navigation go on.

A guard gets `from` and `to` (URLs), `type` (`push`, `replace`, `traverse`), the `app` that started it, `info`, the navigation's `signal` and `cancelable`. `leaving` says whether the navigation changes the page of the guard's own app: another route of it, other params, or none of its routes.

A refused push stays where it is. A refused back or forward is canceled where the browser allows it. Where it does not (Chromium lets a page cancel one traversal per user activation), the page goes back to the entry it left, and the apps never see the URL in between.

### More on Loaders

A table's loaders run before the commit, in parallel for every live table whose route matches. So the page changes with the data in place, in the same frame as the URL. A deep link (the page loading at a route) runs the loader when the app becomes live, and the match gets the data when it resolves.

React Router's and TanStack Router's loaders run in the router's own navigation ([The Routers' Own Guards and Loaders](#the-routers-own-guards-and-loaders)).

### More on Query Keys

- **Reading.** `get()` gives the app's keys alone, each as its [type](#typed-params) says. A key the URL does not have, or whose value does not fit (`?page=two`), is not there. Of a repeated key only the first value counts. The object stays the same until one of the app's values changes, so another app's key renders nothing again. `useHelm(query, select?)` follows it in a component, `query.subscribe(fn)` in plain JavaScript. Either makes the app live.
- **Writing.** `undefined` and `null` take a key out. Setting what the URL already says navigates nowhere. A key the app did not declare, or a value that does not fit, throws. The query is written again as a form would: `?flag` becomes `?flag=`.
- **It is a navigation of the page.** Guards are asked (a `useLeaveGuard` is not: the page is not left), loaders run, and calls in one task are one history entry. There is no scroll, no change of focus, no announcement and no View Transition.
- **A link** to `query.href(…)` is an ordinary link, which scrolls to the top as any other. Use `set` in a click handler to stay in place.
- **One owner per key.** `sail check` fails when two apps that may be on one page declare the same key. A value two apps need belongs to one of them as a [Lighthouse](./lighthouse) beacon.
- **Any router.** vue-router and React Router hear of the new URL as of any other navigation.
- **Other navigations drop the keys.** A navigation to another URL has the query that URL names and nothing more: a plain link to `/orders/1` leaves every app's keys behind.
- **On a host page**, where the import is not bound to an app, `forApp('shop').defineQuery(…)` says whose keys they are. Unattributed they are the page's.

### More on Routers

#### TanStack Router's Names

Its routes are registered with Helm as the router is made, each under the name flat-file routing gives its file:

| Path                        | Name                                                                                  |
| --------------------------- | ------------------------------------------------------------------------------------- |
| `/tasks/$id`                | `tasks.$id`: another app links to it with `helm('tasks:tasks.$id').href({ id: '7' })` |
| `/tasks/` (an index route)  | `tasks.index`                                                                         |
| `/`                         | `index`                                                                               |
| a pathless layout (`_auth`) | only a prefix of its children's names                                                 |

The build does not read a TanStack route tree. So `sail build` warns `helm-table`, `sail check` warns about links to its routes instead of checking them, and `MarinerRoutes` has none of them.

At an address that is not the app's, the router is at a route `createHelmRouter` adds to the tree. There the root route renders nothing, its layout included, and no not-found component shows.

#### The Routers' Own Guards and Loaders

vue-router's guards and React Router's and TanStack Router's loaders run first, as the router's own navigation, and the page's guards are asked when the router hands the navigation to the page. When a page guard refuses (or a newer navigation overtakes it), the router is rolled back to where the page is. To ask the page's guards before the router starts (no loader runs for a refused navigation), add `pageGuardsFirst(router)` once:

```ts
import { pageGuardsFirst } from 'mariner-fe/helm/vue-router' // or '/react-router', '/tanstack-router'

pageGuardsFirst(router)
```

For vue-router it is a `beforeEach`, added before the app's own. For React Router it is the router's blocker: React Router keeps one blocker at a time, so with it the app's leave guards are `useLeaveGuard` from `mariner-fe/helm/react`, not `useBlocker`. For TanStack Router it is a blocker on its history too, beside the app's own (`useBlocker` keeps working).

### After a Navigation

Helm does what a page load would do for the visitor:

- **Scroll and focus**: a new page scrolls to the top (or to the URL's hash target), back and forward restore the scroll, and the focus moves to an `[autofocus]` element if the page has one, else it is reset to the document (the next <kbd>Tab</kbd> starts from the top).
- **An announcement**: one polite, visually hidden live region per page (`[data-mariner-announcer]`) says where the page went: the new `document.title` when it changed, else the page's first `<h1>`, else the path.
- **`mariner-helm:navigate`** on `document` (it bubbles): `{ from, to, type, app, ms }`, the URLs, how it moved, the app that started it (`null`: the page, back and forward, a link outside any app) and how long it took. It comes once the apps and their routers rendered the new page.

A change made with [`query.set`](#query-keys) alone moves neither the scroll nor the focus, and announces nothing.

```ts
document.addEventListener('mariner-helm:navigate', ({ detail }) => {
  analytics.page(detail.to, { app: detail.app, ms: detail.ms })
})
```

### Asking Which App Has a URL

A server that answers every path with the host page also answers `/nowhere` with a `200`. Mariner knows every app's routes, so your backend can ask which app has a page at a URL. Then it can send a real `404`, and let the browser load the matching app's code early.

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

Forward the visitor's `Cookie` and `Mariner-Release` headers, since they choose the [release](./releases) of each app. `sail serve`, [`createMarinerHandler`](../api/server/), the [Nitro module](./nitro) and `sail dev` all answer the URL; the [API page](../api/server/endpoints#the-route-lookup) has its options (`base`, `seed`, `nonce`, `origin`). On a static host there is no server to ask.

A Node server asks in its own process, any other backend over HTTP:

::: code-group

```ts [Express]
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

```php [Laravel]
// over HTTP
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

```tsx [Next.js]
// app/[...path]/page.tsx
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

:::

Two things to know:

- **A catch-all matches every URL.** An app with vue-router's `/:pathMatch(.*)*` or React Router's `*` is in `matches` for `/nowhere` too. If that route is its "not found" page, look at the match's `name` or `pattern` before answering `200`.
- **An app that does not use Helm is not in the answer**, neither in `matches` nor in `unread`: Mariner does not know its URLs.

Islands rendered [on the server](./server-rendering) bring their own stylesheets and preloads in the render's head part: use `matches` for the `404` there, and leave `head` out.

### On the Host Page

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

### Preview Pages

Each [preview page](./preview) is a page base: `/_preview/catalog`, `/_preview/catalog,orders,help` and `/_preview/@all`. A path below it is a route of the apps, so a preview can open at a deep URL and a reload keeps it:

```
http://localhost:3000/_preview/catalog,orders,help/catalog/compass
```

A link in the catalog to `orders:order` goes to `/_preview/catalog,orders,help/orders/1`, where the orders island renders the order. The old forms (`/_preview`, `/_preview?apps=app1,app3`) move to these with `history.replaceState`.

### `sail check` and the Build

Every build writes into the app's manifest which routes it has, which query keys it owns and which links it makes by name. [`sail check`](./check#helm) compares them for every pair of versions a page may run together.

**Problems** (exit code 1):

- two apps' routes match the same URLs (`/shop/:id` and `/shop/:pid` too)
- a link to a route the target's version does not have, or to an app that is not there
- a link without a param the route requires
- a link whose param the target's version no longer takes: text where it is now a number, a value its list lost. Or a match that is read where it changed between text and a number
- two apps that own the same query key, when a page may show both

**Warnings**:

- routes that overlap on some URLs: `/shop/:id` and `/shop/new`, or a number and any text at the same place
- one query key in two apps, where the build could not read all the routes of one
- a link to a route the build could not read in the target (it may register it at run time)
- a param the route does not have (it is left out of the URL)

```text
✓ Every import is exported: …; Helm: 7 routes of 3 apps and 2 query keys, no URL two apps claim, 9 links by name to routes there with their params
```

`sail build` warns about the same on the apps it built (`helm-conflict`, `helm-query`, `helm-link`), and about what it could not read:

- `helm-table`: a computed route list, `addRoute`, routes in a module the navigator does not reach
- `helm-pattern`: a path a pattern cannot say, skipped or loosened

#### What the Build Reads

- **Routes**: `createRouter({ history: createHelmHistory(), routes })`, `createHelmRouter(routes)` (`createRoutesFromElements` too), the `<Route>`s next to a declarative `createHelmHistory()`, `defineRoutes` and `defineQuery`. It follows the route list, the table or the keys to their literal, in the module or one it imports.
- **Links**: `helm(key)`'s `href` and `navigate` with their params, the `href` and `navigate` shortcuts, `useHelmNavigate()`'s function and `HelmLink` in JSX and Vue templates. Of a Svelte component it reads the `<script>`, not the `HelmLink` tags in its markup. A handle used otherwise, and `useHelm(key)`, count as a link without params: the route must be there.
- **Not read**: a link whose target is computed is counted, not checked. Routes registered at run time with `registerRoutes(router)` are not checked either.

In the manifest they are under `helm`: `tables` (with the types of their params), `query`, and `links` (the target, the params given or `null`, and what the target's params held when the link was built).

### The App's Name

Helm notes which app does what: its tables, its guards and the navigations it starts (`mariner-helm:navigate`'s `app`, the overlay, the errors). The build binds the app's imports to its name, so you write nothing ([The App's Name](./navigators#the-app-s-name)).

A plain link's click belongs to the app it is in: the mount around it, an island's or one made with `navigator.mount()`, from inside a shadow root too. A link of the host page is the page's (`app: null`).

### The Overlay

The [dev overlay](./dev-server#the-dev-overlay) (<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>) has a Helm section:

- the version and the page base
- each app's routes: `live` when the app is on the page, `map` when they are known from the import map only
- each live app's match
- the last navigations: from → to, the app that started it, `committed`, `aborted`, `refused by …` or `failed`, and how long it took

A build has it with [`sail build --overlay`](./building#the-overlay-on-a-build).

### Errors

A guard, loader, subscriber, `navigate` function or inspector listener that throws is a `mariner:error` on `document` with `phase: 'helm'`, the event the [adapters](./navigators#errors-and-fallbacks) use. It is on the console too in development. It never reaches the app that started the navigation:

```ts
document.addEventListener('mariner:error', ({ detail }) => {
  if (detail.phase === 'helm') report(detail.app, detail.info, detail.route, detail.url, detail.error)
})
```

`info` says what failed (`guard`, `loader`, `subscriber`, `navigate`, `inspect`), `route` and `url` where it did, `release` the app's release when the map knows it. `<mariner-island>` does not relay these (they belong to no island).

### How It Loads

- **One core per page.** An app whose code imports `mariner-fe/helm` (its own, a history's or a binding's) loads the core from `/{rootBase}/_shared/mariner-fe@{major}/helm.js`, built once for the dir with Lighthouse's core, which it imports: one graph, loaded once, without a `shared` entry (as [Lighthouse](./lighthouse#how-it-loads)). An app that never imports it loads nothing: the adapters, the island runtime and Lighthouse never import Helm.
- **The histories and the bindings** are bundled into each app, with the app's router: vue-router, React Router or TanStack Router stay the app's own dependency.
- **Sizes** (minified, gzipped): the core about 19.0 kB and 7.9 kB, plus Lighthouse's about 11.8 kB and 5.0 kB; vue-router's history about 7.3 kB and 3.3 kB, React Router's about 10.3 kB and 4.6 kB, TanStack Router's about 8.5 kB and 3.9 kB.
- **A copy of another protocol** (a much newer or older mariner-fe bundled by an app) warns once and follows the page's navigations without handling any.

### Limitations

- **React Router**: route masking (`mask`), `future.unstable_routePatternMatching` and absolute same-origin redirects under a page base are not supported. React Router matches case-insensitively by default, Helm's patterns are case-sensitive: a URL in another case renders the app's route but is not intercepted (a page load). `createHelmRouter` uses React Router's `UNSAFE_createRouter` as `createBrowserRouter` does, so the supported range is narrow: `react-router` `~8.5.3`.
- **TanStack Router**: React only. The build does not read its route tree (the router registers its routes as it is made): links to them are warned about, not checked, and `MarinerRoutes` has none of them. TanStack matches static segments case-insensitively unless a route says `caseSensitive`, Helm's patterns are case-sensitive: a URL in another case renders the app's route but is not intercepted (a page load). A param with text around it in its segment (`{$id}.json`, `file-{$id}`) cannot be said as a pattern: the route is left out (a warning in development), its URLs page loads. The supported range is narrow (`@tanstack/react-router` `~1.171.0`): the history and the server's hydration follow TanStack's own internals of that minor.
- **vue-router**: a param's custom RegExp (`:id(\\d+)`) is dropped: the pattern matches more than the route (`helm-pattern`, loosened), and vue-router decides on its own whether the route matches. Any vue-router `^4.0.0 || ^5.0.0` works (only its public `RouterHistory` interface is used).
- **Patterns**: a param must be a whole segment, and `*` only at the end; other paths are left out (their URLs are page loads).
- **Slow renders**: a commit waits half a second for the apps to render, no longer. A page that takes more (or React's, when it suspends with no fallback around it) is missing from the View Transition and the announcement (which is then the path), and appears when it is ready. A vue-router guard that throws holds the commit for that half second.
- **Params' types** are `defineRoutes`' alone, and a param that shares its path with more segments (`:name*`, `:name+`) is text.
- **Attribution in browsers without the Navigation API**: a plain link inside a **closed** shadow root is a page load there (the page cannot see the link that was clicked). Open ones work everywhere.
- **On the server** (experimental): `defineRoutes` tables render at the page's URL with their loaders' data ([Helm on the server](./ssr-state-and-routes#helm-on-the-server)), and so do vue-router, React Router and TanStack Router apps, with no change to them ([vue-router](./ssr-state-and-routes#vue-router-and-pinia-on-the-server), [React Router](./ssr-state-and-routes#react-router-on-the-server), [TanStack Router](./ssr-state-and-routes#tanstack-router-on-the-server)). A backend asks [which app has a URL](#asking-which-app-has-a-url) for its `404`s and preloads.
