# State, Routes and Forms on the Server

An app often keeps its router and its stores at the top of a file, one for the whole app. In a browser that is fine: one page, one visitor. A server renders for many visitors at once from the same file, so Mariner gives each page view a router and stores of its own. You write the app as you do for the browser, and two visitors never see each other's state.

<Diagram label="The catalog’s router.ts is one file on the server. Two visitors open the catalog at different URLs, and each gets a page view with its own route and its own stores.">
  <Flow>
    <Box kind="catalog" title="router.ts" note="one file, one router" />
    <Arrow label="on the server" />
    <div class="m-column">
      <Box kind="mariner" title="Visitor A" note="/catalog/compass, own stores" />
      <Box kind="mariner" title="Visitor B" note="/catalog/lantern, own stores" />
    </div>
  </Flow>
</Diagram>

This is a Vue app and a React app with a router, ready for the server. Nothing in them is there for it:

::: code-group

```ts [Vue]
// router.ts
import { createRouter } from 'vue-router'
import { createPinia } from 'pinia'
import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/vue-router'

export const router = createRouter({ history: createHelmHistory(), routes: [...routes, elsewhereRoute()] })
router.beforeEach((to) => (to.name === 'admin' && !signedIn() ? '/login' : true))
export const pinia = createPinia()

// navigator.ts
export const navigator = createVueNavigator(App, { setup: (app) => app.use(router).use(pinia) })
```

```tsx [React]
// router.tsx
import { createHelmRouter } from 'mariner-fe/helm/react-router'

export const router = createHelmRouter(
  [
    {
      id: 'order',
      path: '/orders/:id',
      loader: ({ params }) => fetchOrder(params.id),
      Component: Order,
      ErrorBoundary: OrderError,
      HydrateFallback: Loading,
    },
    { id: 'invoice', path: '/invoices/:id', lazy: () => import('./invoice') },
  ],
  { basename: '/shop' },
)

// navigator.tsx
export const navigator = createReactNavigator(() => <RouterProvider router={router} />)
```

:::

What works on the server:

| You use                                                            | On the server                                                                                             |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| [Lighthouse](#lighthouse-on-the-server), state shared between apps | Each app sees its own beacons. Another app's show their first value until the app runs in the browser     |
| [Helm](#helm-on-the-server), the page's URL shared between apps    | The route is the page's URL. The app's loaders run before it renders                                      |
| [vue-router and Pinia](#vue-router-and-pinia-on-the-server)        | Guards and lazy routes run. The stores go to the browser with the page                                    |
| [React Router](#react-router-on-the-server)                        | Loaders, lazy routes, error boundaries and redirects. Actions [when you turn them on](#forms-and-actions) |
| [TanStack Router for React](#tanstack-router-on-the-server)        | `beforeLoad`, loaders, error components and redirects                                                     |

An app on another router starts in the browser.

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

## Lighthouse on the Server

[Lighthouse](./lighthouse) is the state your apps share, kept in values called **beacons**. On the server it has one rule: **each app renders as if it were alone on the page.** Its HTML depends on itself and the URL. What it shows from another app's state appears right after it starts in the browser.

For your code that means:

- **An app's own beacons work as usual.** What it writes while it renders goes to the browser with the page.
- **Another app's beacon has its first value**, the `initial` its definition has in the code (`undefined` when that is computed). A header that shows the cart's count renders `0`, then the real number. Writing to another app's beacon while rendering does nothing.
- **A beacon with `persist` is `undefined`.** It holds what the visitor's own browser has stored, which the server cannot know.
- **No [task](./lighthouse#tasks-actions-that-wait) runs while rendering.** Fetch what a render needs in the app's [cargo](./cargo) or a route's loader.

There is no hydration mismatch from any of this: an app first renders in the browser with the values the server used, then with the page's. More: [Lighthouse in Detail](#lighthouse-in-detail).

## Helm on the Server

[Helm](./helm) shares the page's URL between the apps. On the server the route is the URL of the page the visitor asked for, the same for every app.

- **Tell Mariner where the apps' routes start** when they are below a path, such as `/shop`. That is the page's base, and every setup has a setting for it: `MARINER_BASE` in the [packages](./backends#apps-with-routes), `--proxy-base` with [Mariner in front](./proxy), `base` in a call of your own. Give the browser the same one in `window.__MARINER__.helm.base`.
- **Loaders run first.** Before an app renders, the loaders of its routes that match the URL run. The page carries what they gave, and the browser does not load it again.
- **Another app's data is not there.** `useHelm('other:route')` gives that app's match, with `data` undefined until the browser.

An app that navigates while it renders has [redirected](#an-island-s-redirect). More: [Helm in Detail](#helm-in-detail).

## vue-router and Pinia on the Server

Keep the router and the pinia at the top of the module, as in the example above. While a page view renders, each is that page view's own:

- The router is at the page's URL, and the render waits for its guards and lazy routes. A guard that sends the visitor elsewhere is [the island's redirect](#an-island-s-redirect).
- The stores the app rendered with go into the page. The browser's pinia starts from them.

One thing to avoid: do not read from the router or a store at the top of a file (`const start = router.currentRoute.value`). That code runs once for the whole server, before any visitor. More: [vue-router and Pinia in Detail](#vue-router-and-pinia-in-detail).

## React Router on the Server

Make the router with `createHelmRouter` from `mariner-fe/helm/react-router`, as in the example above.

- **Loaders** of the matched routes run once per page view, however many islands the app has. The browser starts with their data, so no loader runs again and no `HydrateFallback` shows.
- **An error** a loader throws renders the nearest `ErrorBoundary`, on both sides. Give a route one: without it the app's render fails, and its islands start in the browser.
- **A `redirect()`** is [the island's redirect](#an-island-s-redirect).
- **Middleware does not run** on the server, nor does `patchRoutesOnNavigation`.

The page's status stays your server's: an order that is not found renders the boundary in a `200` page, unless your backend says otherwise. More: [React Router in Detail](#react-router-in-detail).

## TanStack Router on the Server

A React app on TanStack Router keeps its router at the top of a module too ([Helm's TanStack Router](./helm#tanstack-router)):

```tsx
// router.tsx
import { createRootRoute, createRoute, redirect } from '@tanstack/react-router'
import { createHelmRouter } from 'mariner-fe/helm/tanstack-router'

const root = createRootRoute({ component: Layout })
const task = createRoute({
  getParentRoute: () => root,
  path: '/tasks/$id',
  loader: ({ params }) => fetchTask(params.id),
  component: Task,
  errorComponent: TaskError,
})
const gone = createRoute({
  getParentRoute: () => root,
  path: '/gone',
  beforeLoad: () => {
    throw redirect({ to: '/tasks/$id', params: { id: '1' } })
  },
})
export const router = createHelmRouter({ routeTree: root.addChildren([task, gone]) })

// navigator.tsx
export const navigator = createReactNavigator(() => <RouterProvider router={router} />)
```

`beforeLoad` and the loaders of the matched routes run before the app renders, and the browser starts with their results. An error renders the route's `errorComponent`, and a `redirect()` is [the island's redirect](#an-island-s-redirect). TanStack Router for Solid or Vue does not render on the server. More: [TanStack Router in Detail](#tanstack-router-in-detail).

## An Island's Redirect

An app may go elsewhere while it renders on the server: a loader's `redirect()`, a vue-router guard that sends a visitor without a session to `/login`, Helm's `navigate`. Its island then has no HTML, and its result says where the app went (`redirect`).

**By default the browser follows it.** The page goes out with that island left to the browser: its app mounts, redirects again, and the page navigates. The visitor sees the page for a moment, and a crawler gets a `200`.

**The page itself can be the redirect**: a `302` to where the island went, in place of the page. It is off by default, as one app then decides for the whole page. To turn it on:

| Where the page is rendered                                                                            | Setting                                                                                                 |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [Mariner in front of the site](./proxy) (`sail serve --proxy`, `sail dev --proxy`)                    | `--island-redirects`                                                                                    |
| `createMarinerHandler({ proxy })`, the [Nitro module](./nitro#mariner-in-front-of-the-page)'s `proxy` | `proxy: { islandRedirects: true }`                                                                      |
| One page of a site behind the proxy, or of an Express app                                             | The response header `Mariner-Island-Redirects: 1` (`0`: not this page), over the setting                |
| [Express](./express), [Nuxt](./nuxt)                                                                  | `islandRedirects: true`                                                                                 |
| [Next](./next)                                                                                        | `islandRedirects: true`: Next's own `redirect()`, a `307`. The Pages Router: `pageIslands`'s `redirect` |
| The packages: [Laravel](./laravel), Go, Python, Ruby, Java, .NET, Elixir, Rust                        | `MARINER_ISLAND_REDIRECTS=true`                                                                         |
| Your own code over the [render endpoint](./render-service) or `createMarinerRenderer`                 | Answer with the island's `redirect`, an absolute URL                                                    |
| Your own code over the [page endpoint](/api/server/endpoints#the-page-endpoint)                       | Answer with the JSON form's `redirect`, or the buffered pipe's `Mariner-Island-Redirect` header         |

It works for pages sent whole. A [streamed page](./ssr-streaming) has sent its `200` before its islands render, so there the browser always follows. The fine print: [Redirects in Detail](#redirects-in-detail).

## Forms and Actions

Once the app runs, React Router takes a `<Form method="post">` in the browser: the route's `action` runs there and no page loads. A form sent earlier, or from a browser that runs no JavaScript, is a `POST` of the page's URL. The route's action can run on the server for it, so the form works either way with the same code:

```tsx
const contact = {
  id: 'contact',
  path: '/contact',
  action: async ({ request }) => {
    const fields = await request.formData()
    const error = await send(fields.get('message'))
    if (error) return data({ error }, { status: 422 })
    return redirect('/thanks', { headers: { 'Set-Cookie': 'sent=1; Path=/' } })
  },
  Component: () => {
    const answer = useActionData()
    return (
      <Form method="post">
        <textarea name="message" />
        {answer?.error && <p role="alert">{answer.error}</p>}
        <button>Send</button>
      </Form>
    )
  },
}
```

It is off by default, as a form's `POST` is the site's own business until you say otherwise:

| Where the page is rendered                                                                            | To turn it on                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [Mariner in front of the site](./proxy) (`sail serve --proxy`, `sail dev --proxy`)                    | `--island-actions`                                                                                                                                                     |
| `createMarinerHandler({ proxy })`, the [Nitro module](./nitro#mariner-in-front-of-the-page)'s `proxy` | `proxy: { islandActions: true }`                                                                                                                                       |
| [Express](./express)                                                                                  | `islandActions: true`                                                                                                                                                  |
| One page of a site behind the proxy, or of an Express app                                             | The response header `Mariner-Island-Actions: 0`: the form is the site's, no action runs. (`1` in Express: this page only; behind the proxy it needs the option on too) |
| Your own code over `renderIslands`, the render endpoint or the page endpoint's JSON form              | Send the form as `request.method` (`'POST'`) and `request.body`                                                                                                        |

What happens to a form:

1. **The site answers first.** It gets the `POST` as the browser sent it, and has to answer it with its page (a `200`), as it answers a `GET` of that URL. Its own checks come before any action: a CSRF check that refuses the form (a `419`, a `403`) ends it there. So a form an app renders needs the site's token, or its route an exception.
2. **The action of the route the URL matches runs**, once per page view, before the islands render. Then the loaders run, as for a `GET`. A URL of another app, or a route with no `action`, renders as for a `GET`.
3. **The page comes back** with the action's data. `useActionData()` reads it on the server and while hydrating, and the browser does not run the action again. The action's `Set-Cookie` headers are the page's. What an action throws renders the route's `ErrorBoundary`, as a loader's error does.
4. **A `redirect()` is the page's answer**: a `303` to where the action sent the visitor, with its cookies, whether [an island's redirect](#an-island-s-redirect) is turned on or not. It may name the page's own URL (post, redirect, get).

An action never runs for a form another site sent. That does not replace a session or permission check in the action: anyone may send the form themselves. What a form may be, and where this does not work: [Forms in Detail](#forms-in-detail).

## Advanced

### Lighthouse in Detail

Because each app renders alone, rendering a page in one call or in one call per app gives the same HTML.

**A graph per app, per page view.** The renderers (`createMarinerRenderer`, `sail serve --render`, `sail dev`) install a server runtime first. For a renderer of your own, that is `installServerRuntimes()` from `mariner-fe/server`. Each app of each page view gets a graph of its own. A module-scope `defineBeacon`, a handle and a `computed` work as in the browser, on the graph of the render they are called in.

**An app's render sees its own state:** its cargo, what its own island writes, and the beacons it owns as an earlier call of the page view left them. It owns a beacon when the owner list names it, or when it defines one without owners.

**Another app's beacon reads as the build says:** the literal `initial` the import map notes for it, else `undefined`. It is `undefined` too when the beacon has `persist`, which its app's manifest records in `lighthouse.defines`. It is never what that app wrote, carried or prepared, even when its module is loaded in the same process. A `set`, `update` or action call on another app's beacon during a render is dropped, with a development warning: change another app's state in the browser.

**A [task](./lighthouse#tasks-actions-that-wait)** called during a render, the app's own too, resolves to `false`, with a development warning once per task. `pending` is `false`.

**Each island renders against a snapshot** of its app's state before the renders. It sees its own writes and never another island's, so the HTML does not depend on which island rendered first. Afterwards the islands' writes are merged in their order, a later island winning. Development warns when two islands wrote different values to one beacon, or when one read a beacon another wrote. Put the state an app's other islands read in its cargo, and do not write it while rendering.

**Persisted beacons are `undefined`**, not their `initial`, in `get`, `peek` and the bindings. A write to one is ignored (a development warning), and it is never in the page's state. `sync` does nothing on the server either.

**Events and effects are browser work.** An `emit` during a render reaches only that render's listeners and is not repeated in the browser. An `effect` at module scope runs once in the process, outside every page view.

**Two releases in one process** (a canary, an override) keep their definitions apart. Each server module's own are replayed for the page views that render the app with it.

#### What the Page Carries

One script per app in the head, after the cargo:

```html
<script type="application/json" data-mariner="lighthouse" data-app="catalog">
  { "state": { "catalog:viewed": ["compass"] }, "seen": [["orders:cart", []], ["catalog:theme"]] }
</script>
```

- **`state`** has the beacons the app's islands wrote. A value JSON cannot keep, such as a `Map` or a `Date`, is left out with a warning. When the browser's Lighthouse starts, every beacon begins at the scripts' values (in document order, a later script winning; logged as the `server`'s writes). So a definition keeps the server's value instead of its `initial`. A stored `persist` value still wins at the definition.
- **`seen`** has what the islands read that the page may hold at another value: other apps' beacons, with the value they rendered, and persisted ones (`[key]`: `undefined`). `serverValue(app, key)` from `mariner-fe/lighthouse` returns it (`{ value }`, else `undefined`).
- **The `context`**, the token one render call hands to the next of the same page view, carries each app's state, and the next call's script has only what changed. It comes back in that call's body (2 MiB at most, and the token is about a third longer than its JSON). So keep beacons small: ids and choices, not catalogs.
- **Your own state scripts** are read only if they are in the page before Lighthouse starts. A [streamed result](./ssr-streaming)'s are handed to it as they arrive.

#### Hydrating With What the Render Read

While an island hydrates, `useLighthouse` (Vue, React, Preact, Svelte, Solid and Lit) gives it its app's values from that script (`serverValue`):

- another app's beacon at the value it rendered
- a persisted one as `undefined`
- its own one nothing wrote at its `initial`, since the page may have changed it by then

Right after, the island shows the page's value: in Vue and Svelte once the component mounted, in Solid once it settled, in React in the render that follows hydration. So there is no mismatch, and the visitor's stored value appears at once. A component that mounts with no server HTML gets the page's value directly.

### Helm in Detail

**The route.** Give the call the page's URL (`request.url`) and its Helm base (`base`, as the page sets `window.__MARINER__.helm.base`; `''` or none: no base). Each app's `useHelm(routes)`, `current()`, route handles and `href` see the path under the base. Without a URL, or outside the base, there is no route. `sail dev`'s preview pages give their own path and base, so `/_preview/help/topic/returns` renders that route.

**Loaders.** Before an app's islands render, the app's `defineRoutes` loaders whose route matches run, in parallel, with the call's signal. A failure is reported, and the island renders without that data. Only the app's own loaders run: another app's route handle gives its match, with `data` undefined on the server. `useHelm('other:route')` (Vue, React, Preact and Svelte) hydrates with that match, then shows the data the page has. Define the table at module scope: a table defined while rendering runs no loader.

**The browser gets the data** in the app's state script (`seen`, the key `mariner:helm:data`: the path, search, base and each route's data). While the page is at that path and search, the browser's Helm uses it and runs no loader again. A page without a base takes the server's (in development, `importmap.js` warns when the two differ). A loader's data JSON cannot keep is left out, with a warning: the island renders without it and the browser runs the loader.

**Between calls.** The `context` carries the data, so the page view's next call at the same URL runs no loader. A call where a loader ran answers `cacheControl: 'no-store'`.

**Redirects.** A `navigate` to another URL while rendering leaves that island to the browser: no HTML, `error` says it was redirected, and `redirect` names the URL. The same URL is no navigation.

**No history on the server.** Guards (`addGuard`, `useLeaveGuard`) and history state do nothing, and `setHelmBase` warns in development.

**Two releases in one process** keep their tables apart, as Lighthouse's definitions.

### vue-router and Pinia in Detail

**A router and a pinia per page view.** In a server build, and in `sail dev`'s SSR environment, the app's own `createRouter` (from `vue-router`) and `createPinia` (from `pinia`) return a stable object. While a page view renders, each of its members is the page view's own router (or pinia) for the app. It is made from the same options, and what the module registered on it is replayed: `beforeEach`, `beforeResolve`, `afterEach`, `onError`, `addRoute`, `removeRoute`, `clearRoutes`, and `pinia.use(plugin)`. The app's islands in one page view share them. Page views rendering at once never do. A router or pinia made in `setup` is the render's own. Code in `node_modules` gets the packages as they are.

**The route.** A router on Helm's history starts at the page view's location (the call's `request.url` under its `base`), and the render waits for its first navigation (`isReady()`: guards, lazy routes). At another app's URL it is at `elsewhereRoute()`'s and renders nothing. A router on another history (`createMemoryHistory()` on the server) gets a memory history of its own at the same base, and no first navigation.

**The stores** the app's islands rendered with go in the head, once per app: `<script type="application/json" data-mariner="pinia" data-app="shop">` (store id → state). They go into the `context` too: the page view's next call starts the app's pinia from them, and embeds them again only when they changed. A store JSON cannot keep is left out (a warning, once per store), and the browser starts it from its own state.

**In the browser**, the Vue adapter's `hydrate` gives the app's pinia the stores of that script it does not hold yet. It then waits for the app's router (`isReady()`) before it hydrates, so it finds the route the server rendered. `ready` settles then, and the `hydrate` measure comes after it. An `unmount` meanwhile means the app never mounts.

**Limits:**

- Something taken from the router or pinia at module scope and kept outside a render (`const start = router.currentRoute.value`, a store made with `useCart(pinia)` while the module loads) is the inert one's, outside every page view.
- An app's islands share its page view's pinia, so two islands changing one store render in the order they run. Lighthouse differs: there each island renders against a snapshot.
- No router follows its history on the server (`listening` is false): one page view, one route.

### React Router in Detail

**The server's `createHelmRouter`.** In a server build, and in `sail dev`'s SSR environment, the app's `mariner-fe/helm/react-router` is its server entry, `mariner-fe/helm/react-router/server`. There `createHelmRouter` uses React Router's static handler (`createStaticHandler`, made once per router), with the same routes and `basename`.

The router it returns is a stable object. While a page view renders, its members are the page view's router (`createStaticRouter`) at the page view's location: the call's `request.url` under its `base`. Outside a render, it is a router at `elsewhereRoute()`'s location, which renders nothing. Its `createHref` adds the page base, so a `<Link>` renders the `href` the browser renders. `createHelmHistory` and `elsewhereRoute` are the browser's. `pageGuardsFirst` does nothing on the server, where there is no navigation.

**Loaders once per page view.** Before the app's islands render, the loaders of the routes the location matches run once (`query`, with the call's forwarded headers and signal, the page's URL as the request's). They run through the app's own `dataStrategy` when it gives one. At another app's URL none runs and the app renders nothing. The `context` carries their data, so the page view's next call at the same URL runs none. A call where a loader ran answers `cacheControl: 'no-store'`.

**`lazy` routes** load on the server as in the browser (a server build bundles the module an `import()` names), then their loader runs. In the browser the router has to load the route's module before it can render, so the island's hydration waits for it. The server's HTML stays on the page meanwhile, and the route's loader is answered with the server's data: it does not run again.

**Error boundaries.** What a loader throws renders the nearest route's `ErrorBoundary` (or `errorElement`) above or at it, as in the browser:

- A thrown response (`throw data('no order', { status: 404 })`) is the app's answer. An `Error` is also logged in the server's console, naming the route.
- The caught errors go to the browser with the data, in React Router's own serialization: a response's status and data, an Error's message and type. The router hydrates the boundary without running the loader.
- In production builds an `Error`'s message is not sent, as React Router does: the boundary renders `Unexpected Server Error` on both sides.
- A response's data JSON cannot keep is sent as `null`, with a warning.
- With no boundary above the route the render fails, and `error` names the route. The islands keep their fallback. In the browser the loader runs again and React Router's default boundary renders there.
- A render whose boundary caught an error is never [kept](./ssr-caching).

**Redirects.** A loader's `redirect()` leaves the app's islands to the browser: no HTML, `error` says it was redirected, and `redirect` names the URL (a root-relative one on the page's origin under the page base). In the browser the island's router runs the loader again. The app is live in Helm while its router starts, so the redirect is a navigation of the page with no page load, and the other apps follow it.

**The browser gets the data.** The loaders' data and the caught errors (`{ loaderData, errors? }`, React Router's hydration data) are in the app's state script (`seen`, `mariner:helm:data`'s `router`). The browser's `createHelmRouter` starts from it while the page is at the path and search the server rendered, and `<RouterProvider>` hydrates the server's HTML. The app's own `hydrationData` option wins. A route's data JSON cannot keep is left out, with a warning: the browser runs that route's loader and renders its `HydrateFallback` meanwhile (a hydration mismatch).

**Declarative mode** (`<HistoryRouter history={createHelmHistory()}>`) renders at the page view's location too. It has no loaders.

**Not on the server:**

- Middleware: it does not run, and a loader's `context` is an empty `RouterContextProvider`. The `getContext` option is the browser's.
- `patchRoutesOnNavigation`: a route it would add is not matched there, so the app renders nothing at that URL until the browser adds it.

### TanStack Router in Detail

**The server's `createHelmRouter`.** In a server build, and in `sail dev`'s SSR environment, the app's `mariner-fe/helm/tanstack-router` is its server entry, `mariner-fe/helm/tanstack-router/server`. Per page view it makes a router of its own from the app's options, on a memory history at the page view's location (the call's `request.url` under its `base`), and loads it on TanStack's own server path. The router it returns is a stable object: while a page view renders, every member is the page view's router, and outside a render it is a router that renders nothing. Its links carry the page base. A server build bundles TanStack's server build of its `isServer` switch. `sail dev` leaves TanStack Router to Node, which takes it itself.

**`beforeLoad` and the loaders.** The loaders run once per page view, however many islands the app has. The `context` carries their results, so the page view's next call at the same URL runs no loader. `beforeLoad` runs in each call: its context is sent to the browser, not kept for the next call. A call where a loader ran answers `cacheControl: 'no-store'`, and a page whose matched routes have no loader keeps `no-cache`. At another app's URL the router is at the route `createHelmRouter` adds and renders nothing. The root route's `beforeLoad` and loader still run there, as they do for every location.

**The browser gets the matches**, each one as TanStack's own server rendering sends it (its id, status, `beforeLoad` context, loader data, error), in the app's state script (`seen`, `mariner:helm:data`'s `router.matches`). The browser's `createHelmRouter` hydrates from them with TanStack's own `hydrate` while the page is at the path and search the server rendered. No loader runs again, and the island's hydration waits for it (the React adapter holds it). A loader's data JSON cannot keep is left out, with a warning: the browser runs that route's loader (a hydration mismatch).

**Errors.** What a loader throws renders the route's `errorComponent` (TanStack's default without one), as in the browser, and is logged in the server's console naming the route. `notFound()` is TanStack's: its not-found component, not logged.

- The error goes to the browser by its name and message, with no stack. That is so in production builds too, as TanStack's own server rendering sends it: keep secrets out of a loader's error messages.
- The router hydrates the error component without running the loader. TanStack throws the error again to the route's boundary in the browser. React renders that route's part again in place (the same HTML; the layout's nodes kept) and logs the error it caught once, with no `mariner:error`.
- A render where a route failed is never [kept](./ssr-caching).

**Redirects.** A `redirect()` thrown by `beforeLoad` or a loader leaves the app's islands to the browser: no HTML, `error` says it was redirected, and `redirect` names the URL (under the page base). In the browser the island mounts, its router's first load redirects again, and that is a navigation of the page with no page load.

**Matching.** The server decides the app's location with TanStack's own matcher, which matches static segments case-insensitively unless a route says `caseSensitive`. A URL in another case renders the app's route on the server, while the browser's Helm (case-sensitive patterns) does not intercept a link to it.

**Not on the server:**

- TanStack Start: server functions, and `head()` written into the page's head (`<HeadContent>` renders where the app puts it)
- deferred data: a loader's unawaited promise, which JSON cannot keep
- TanStack Router for Solid or Vue

A route's `ssr` option (selective server rendering) is untested.

### Redirects in Detail

When the page itself becomes the redirect, everywhere but in your own code:

- The first island in page order that redirected decides, and the other islands' HTML is dropped.
- `Location` is a path on the page's own origin, since what stands in front may have another scheme or host than the server sees. For another site it is the whole URL.
- A redirect to the page's own URL (its hash aside) is none, as the visitor would come back for ever. Nor is one to anything but `http` or `https`.
- The answer is `Cache-Control: no-store` with no body, and keeps the page's cookies and the render's (a canary's seed).

The apps redirect by the page's URL and [base](#helm-on-the-server), so the call needs both. A guard that reads the request (`context.request`, a loader's `request`) decides per visitor. Check the session there as your server would, and keep the server's own check on what the page protects.

### Forms in Detail

- **Only the page's own forms.** The browser's `Origin` and `Sec-Fetch-Site` say where a form came from. For one another site sent, the page renders as for a `GET`, and the log says so once per form.
- **Form bodies only**: `application/x-www-form-urlencoded`, `multipart/form-data` (files too) and `text/plain`, up to `maxBody` (4 MiB). A larger one goes to the site alone. Any other `POST` passes through as before.
- **Always buffered, never kept.** The cookies and the redirect are headers, so a form's page is not streamed whatever its mode. Neither the [render cache](./ssr-caching) nor the [page cache](./proxy#whole-pages-kept) keeps or answers it.
- **The status is the site's** `200`, whatever status the action's `data()` gives.
- **Under a page base, use `basename`.** React Router writes a `<Form>`'s `action` from the router's own `basename` and knows nothing of a [page base](#helm-on-the-server) (`Mariner-Base`, `--proxy-base`), so a form sent before the app runs would go to a URL without it. Give the app's router `basename: '/shop'` instead.
- **Not there:**
  - the Laravel, Go, Python, Ruby, Java, .NET, Elixir and Rust packages (put Mariner in front, or send the form in your own call)
  - `mariner-fe/next` and `mariner-fe/nuxt`
  - the page endpoint's pipe
  - TanStack Router, which has no actions
