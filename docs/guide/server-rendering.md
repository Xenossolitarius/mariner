# Server Rendering

::: warning Experimental
Server rendering is being built, one step at a time, and what is here may change in a minor release. Done: the navigator contract's `render` and `hydrate` (the Vue, React, Preact, Svelte, Solid and Lit adapters', and [plain JavaScript](#plain-javascript-apps) navigators' own), `<mariner-island ssr>`, `ssr: true`, whose build writes a server module and a CSS file per app, server rendering in `sail dev`'s [preview pages](#in-the-dev-preview-pages), the render service in your server's process ([`createMarinerRenderer`](#rendering-a-page-in-your-server-createmarinerrenderer)) and over HTTP ([`sail serve --render`](#the-render-service-over-http), and [`sail dev`](#the-endpoint-in-sail-dev) while you develop), `sail serve --preview` rendering a build's previews, and apps with routes ([Helm](#helm-on-the-server), [vue-router and Pinia](#vue-router-and-pinia-on-the-server), [React Router](#react-router-on-the-server)) with a [Lighthouse](#lighthouse-on-the-server) graph per app and page view, [one call per microfrontend](#one-call-per-microfrontend), [streamed pages](#streamed-pages), Mariner in front of the site ([`sail serve --proxy`](./proxy), [`sail dev --proxy`](./proxy#in-development-sail-dev-proxy): buffered, in order and in any order), and [caching per microfrontend](#caching-per-microfrontend) in each process and [between processes](#a-store-shared-between-processes). Not yet: helpers for the other backends (Laravel's is [Laravel](./laravel)).
:::

A server-rendered app is on the page before its code loads: the page sends the app's HTML inside its island, the visitor sees it at once, and the island hydrates it in the browser (the framework adopts the nodes it finds instead of rendering them again). The host keeps the page: Mariner renders islands in it, never the whole document.

## The pieces

| Piece                   | Where                                                                                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `render` and `hydrate`  | The navigator contract's optional members; the Vue, React, Preact, Svelte, Solid and Lit adapters have both ([Navigators](./navigators#server-rendering-experimental)), a plain navigator writes its own ([below](#plain-javascript-apps)) |
| `<mariner-island ssr>`  | Holds the app's server HTML and hydrates it ([Islands](./islands#server-rendered-html-ssr))                                                                                                                                                |
| `ssr: true`             | In the app's `mariner.config`: `sail build` also writes its server module and its CSS file (below)                                                                                                                                         |
| `createMarinerRenderer` | From `mariner-fe/server`: renders a page view's islands, each app's release and cargo chosen once ([below](#rendering-a-page-in-your-server-createmarinerrenderer))                                                                        |
| `sail serve --render`   | The render service over HTTP, `POST /{rootBase}/_mariner/render`, for a backend in any language ([below](#the-render-service-over-http)); `sail dev` answers it too ([below](#the-endpoint-in-sail-dev))                                   |
| `sail serve --proxy`    | Mariner in front of the site: every other path goes to it, and its pages' `ssr` islands are rendered as they pass ([Mariner in Front of the Site](./proxy))                                                                                |
| Streamed pages          | the endpoint's NDJSON (its start line: the early head), `streamedMarkup` and `<mariner-island stream>` (any order), `inOrderMarkup` (in order): each microfrontend's HTML as its render finishes ([below](#streamed-pages))                |
| `runRender`             | From `mariner-fe/server`: runs a render with a page view's cargo (below)                                                                                                                                                                   |
| Preview pages           | `sail dev` and `sail serve --preview` render the islands of `ssr` apps on the server ([below](#in-the-dev-preview-pages))                                                                                                                  |

## `ssr: true` and the server build

```ts
// catalog/mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: true,
  plugins: [vue()],
})
```

`ssr` is a boolean, or `{ cache }` to let the render service keep the app's renders ([Caching per microfrontend](#caching-per-microfrontend)); Vite's own `ssr` options go in `environments.ssr`. With it, `sail build` builds the app twice, in the same task: its server module first, then its browser build as always. An app without it builds exactly as before.

A new app starts this way with `sail create --ssr` (Vue, React, Preact, Svelte, Solid, Lit and plain JavaScript; the guided `sail create` asks): its `mariner.config` says `ssr: true`, and its component renders the same on the server and in the browser (a plain app's navigator has its own `render` and `hydrate`, [below](#plain-javascript-apps)) ([`sail create`](../api/cli#sail-create)). `sail doctor` checks what the server build would refuse before you build (an `ssr` that is neither a boolean nor `{ cache }`, an import of another app, a Preact app without `preact-render-to-string`, a Svelte app older than 5.20, a Solid app before Solid 2 or without `@solidjs/web`, a Lit app without `@lit-labs/ssr`; a warning for a Solid app whose plugin is made without `{ ssr: true }`) and a build made before `ssr: true` ([`sail doctor`](../api/cli#sail-doctor)).

```bash
sail create catalog --framework vue --ssr --yes
```

The server module is `{app}/server-[hash].mjs` in the dist dir (and its sourcemap when the app's build makes maps), named by the manifest and on the app's build line (`built   catalog  71.4 kB  gz  28.0 kB   193 ms  ssr server-Bzonz9WV.mjs 208 kB`; the report's `server`):

```json
// catalog/mariner-manifest.json
{
  "ssr": { "server": "server-Bx3kQ9aP.mjs", "css": ["style-Dq1Lm0Za.css"] }
}
```

- **One self-contained ES module.** Vue, React, Preact, Svelte, Solid or Lit, mariner-fe (Lighthouse and Helm behind the app's own facades, as in the browser) and every other dependency are bundled, dynamic imports inlined. The dist dir is what you deploy (a static host, the Nitro module's bundle, the edge) and has no `node_modules`, so the module imports nothing: only a `node:` built-in would stay an import
- **`.mjs`**: an ES module by its name, so Node loads it as one whatever `package.json` is above the dist dir (none, or one without `"type": "module"`), with no warning
- **Runs on Node 22+, Bun, Deno and Workers**: it is built for a web worker target, with your dependencies' edge or browser builds (`edge-light`, then `browser` conditions; React's `server.edge.js`). Mariner adds no Node API to it; your app's code may, at its own risk
- **The same `navigator.ts`**: the server build resolves `mariner-fe/navigator/vue`, `/react`, `/preact`, `/svelte`, `/solid` and `/lit` to their server entries (`/vue/server`, `/react/server`, `/preact/server`, `/svelte/server`, `/solid/server`, `/lit/server`: the same `createVueNavigator`, `createReactNavigator`, `createPreactNavigator`, `createSvelteNavigator`, `createSolidNavigator` and `createLitNavigator` with `render`; Preact's renders with `preact-render-to-string`, which a Preact app installs; Svelte's with `svelte/server`, and `svelte` itself resolves to its server build, its components compiled for the server; Solid's with `renderToStream`, `solid-js` and `@solidjs/web` their server builds, the components compiled for the server by Solid's plugin made with `{ ssr: true }`; Lit's with `@lit-labs/ssr` (Lit Labs', experimental), which a Lit app installs, and `lit-html` and `@lit/reactive-element` take their `node/` builds). `react-dom/client` is replaced by a stub whose functions throw: the browser's renderer, half of a React module, never runs on a server
- **`process.env` as in the browser build**: the server module is the app's code, built for both sides alike, so `process.env.X` in it is what the browser build makes of it (`undefined`; `process.env.NODE_ENV` the build's), never the server's environment, which would render HTML the browser cannot match (and Workers have no `process` without `nodejs_compat`). Read the server's environment in the app's [cargo](./cargo#environment-variables), which the page carries to the browser
- **What the browser build has**: Vue's and Svelte's scoped style ids, React's and Preact's `useId`, Svelte's `$props.id()` and Solid's hydration keys are the browser build's, so hydration matches. An app in a [shared fleet](./fleets) gets its own server module, built from the fleet's root with the fleet's plugins, as the fleet's browser build is
- **Assets**: the server build writes none. An asset's URL in the HTML must be the one the browser build computes (`new URL(file, import.meta.url)`, absolute), or the attribute differs: the module puts the file's path (`/{rootBase}/{app}/logo-[hash].svg`) after the origin the renderer sets with `setRenderOrigin` (the origin the browser loads the apps from), else the build's `--public-url`, else nothing (root-relative: a possible attribute mismatch). The origin is read when the module is first imported, so set it before
- **Imports of other apps**: the server module holds none of another app's code. Each use of a `navigator:*` import reads that app's server module of the release the page view chose for it, which the render service loads with it ([An app importing another](#an-app-importing-another)); an app of its [shared fleet](./fleets) is bundled, as the fleet's browser build bundles it. The manifest's `ssr.imports` and `ssr.bundles` name them

Releases keep the server module and the CSS file (they are in the manifest's `files`), `sail rollback` and `sail promote` put them back, `sail link --prune` deletes them with their release, and the link step leaves the server module as it is (it imports no shared package).

::: tip Who may fetch a server module
`sail serve`, `createMarinerHandler` and the [Nitro module](./nitro) answer 404 for a server module and its map; the Nitro module leaves them out of its bundle, unless it renders (`render` or `proxy`: then they are code of its server build, still never served). A static host serves them like any file: they hold the app's code, as `navigator.js` does, and never the cargo function (`cargo.mjs` is built apart, and only servers run it).
:::

## The CSS file

Built apps inject their CSS from their JavaScript, so a server's HTML would show unstyled until the code ran. An `ssr` app's build also writes its CSS as `{app}/style-[hash].css` (the manifest's `ssr.css`; none without CSS). The page links it once, however many islands the app has:

```html
<link rel="stylesheet" href="https://cdn.example.com/cdn/catalog/style-Dq1Lm0Za.css" data-mariner-css="catalog" />
```

The app's code still injects the CSS, so a client-only island of the app stays styled, but not on a page that has a `link[data-mariner-css="{app}"]`: the CSS is never there twice. The injected `<style>` keeps the page's [CSP nonce](./csp). In a [shared fleet](./fleets#shared-mode), an `ssr` app's CSS file holds the CSS of all the code the app loads: its own, that of the chunks it shares with the fleet's other apps, and that of its lazy parts. On a page that links the file, only those chunks add nothing.

## Cargo: one page view, one value

The server must render with the same [cargo](./cargo) the browser hydrates with, or the HTML does not match. So the data of a page view is decided once, on the server, and the page carries it:

- **On the server**, `useCargo()` in `build` mode is the data the build ran, as in the browser. In `runtime` and `inline` mode it reads, when called, the cargo of the render it runs in: `runRender({ cargo }, render)` from `mariner-fe/server` runs `render` with a page view's cargo, per app (an `AsyncLocalStorage`; outside a render `useCargo()` is `null`). Call `useCargo()` in a component (a `setup`, a render), not at a module's top level: a server evaluates a module once per process, so `sail build` warns (`ssr-cargo`) about a top-level call in an `ssr` app with per-request cargo
- **In the page**, each app's cargo once, in the head, before the islands: `<script type="application/json" data-mariner="cargo" data-app="catalog">…</script>`
- **In the browser**, an `ssr` app's `useCargo()` reads that script first. Only on a page without it does it take its mode's delivery: `runtime` loads `cargo-data.js` (with a dynamic import, so a server-rendered page never fetches it), `inline` reads `navigator.js`'s constant. The island preloads no `cargo-data.js` for an app whose cargo the page embeds

Apps without `ssr` get their cargo as before. The backend can also give an app's cargo itself, in the render call, instead of a run: [Cargo from the backend](#cargo-from-the-backend).

## Rendered and client-only islands on one page

`ssr` belongs to an island, not to the page: one page can hold islands the server rendered and client-only ones, of apps built with or without `ssr: true`. Send only the `ssr` islands to the render call. If a call names an island whose app has no server module, only that island fails (`{app} has no server module`) and mounts in the browser; the others render. When one app has both kinds of island on a page:

- **Its CSS comes once.** The rendered island's `link[data-mariner-css]` styles both islands, and the app's code injects no `<style>`.
- **Its cargo comes once.** The client-only island reads the page view's embedded script too and fetches no `cargo-data.js`. An app without `ssr: true` gets its cargo by its mode, as before.
- **Its code loads once, if the page loads the build's `importmap.js`.** The map points the app's `navigator.js` at the module of the release the request runs, which is the module the rendered island's pinned `src` names.

[Lighthouse](#lighthouse-on-the-server) and [Helm](#helm-on-the-server) work across both kinds. On the server, a rendered island sees a client-only app's beacon at the literal `initial` the manifests note. Its links to that app's routes use the patterns the manifests note. Once hydrated, the island follows the page's value, with no mismatch.

### Islands inside an app are client-only

An app may render an island of another app among its own elements ([Islands Inside an App](./islands#islands-inside-an-app): `MarinerIsland` for Vue, React, Preact, Svelte, Solid and Lit, `islandHtml` for plain JavaScript). The server renders that island with its fallback and nothing else: the app inside is never rendered on the server, even when it is built with `ssr: true`, and a render call never names it. In the browser it starts as a client-only island while the app around it hydrates, and keeps running through the outer app's renders. It is how an app shows another app's island; to call another app's exports while rendering, import them ([below](#an-app-importing-another)).

## An app importing another

An `ssr` app imports another app (`navigator:cart`) as it does in the browser: named, default, namespace and dynamic imports. Its server module holds none of that app's code: every use reads the other app's server module, of the release the page view chose for that app.

```ts
// cart/navigator.ts (ssr: true, runtime cargo)
export const itemCount = () => useCargo()?.items.length ?? 0

// header/src/Badge.vue (ssr: true)
<script setup lang="ts">
import { itemCount } from 'navigator:cart'
</script>
<template><span class="badge">{{ itemCount() }}</span></template>
```

The header's render calls cart's `itemCount`, which reads cart's cargo for the page view; in the browser the same import loads cart's `navigator.js`, which reads the cargo the page embedded.

- **The imported app is part of the page view**, as if one of its islands were on the page: its release chosen once (the same canary side and override), its cargo run once when it is per request and embedded in the head (its code in the browser reads it), its stylesheet linked in the head (the importing app's HTML may hold its markup), and the `context` carries all three to the page view's next call. When the page has islands of both, the imported app's own part gives them, once
- **It renders on the server too** (`ssr: true`): the render service loads its server module before the importing app's. An app without one leaves the importing app's islands to the browser (their `error`: `header imports navigator:cart, which the server cannot load for this page view: cart has no server module: build it with ssr: true`); [`sail doctor`](../api/cli#sail-doctor) says so before. An import of an app of the same [shared fleet](./fleets) is bundled instead, its cargo still the page view's
- **Promoting the imported app** (`sail promote cart v2`, a canary, an override) changes what the importing app renders, with no new build of it
- **At module scope**, outside every function, the code runs once per process, outside every page view: there it reads the other app's module the process loaded last (the render service loads the imported apps' modules first, unless they import the importing app back)
- **In `sail dev`**, the imported app's navigator comes from its own Vite server (its SSR environment) and its cargo runs once per page view; its CSS links in the head are named after the importing app, so they go once that app mounts, as its own do

Limits:

- **Framework objects** come from the other app's own copy of its framework: a Vue component, a React element or a pinia it exports was made by the Vue or React its server module bundles, not the importing app's. Import data and functions; render another app's markup with its own `render`, or with an [island](#islands-inside-an-app-are-client-only)
- **A dynamic import's `default`** is the module's namespace (Rolldown's interop: the server build makes the import a CommonJS module that reads the page view's module): `(await import('navigator:cart')).itemCount` works, `.default` is not cart's default export. A static import's `default` is
- **`export * from 'navigator:cart'`** fails the server build, naming the file: re-export the names one by one (`export { itemCount } from 'navigator:cart'`)
- **Lighthouse**: the importing app's render sees the imported app's beacons as it sees any other app's, at their noted `initial`, never written ([each microfrontend renders alone](#lighthouse-on-the-server))
- **A static host** serves `navigator.js` live: the browser's import of `navigator:cart` loads the live release, while the render may have chosen another (a canary, an override). `sail serve`, the Nitro module and their import maps answer with the request's choice

## Plain JavaScript apps

An app with no framework renders on the server too. Its navigator writes the two members the adapters give the others: `render` returns the app's HTML as a string, and `hydrate` starts the app on that HTML in the browser. `ssr: true` in its `mariner.config` builds its server module from the same `navigator.ts`: no adapter, no server entry.

```ts
// buoy/navigator.ts
import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'

type Props = { station?: string }

/** The HTML for these props, as a string: no DOM on the server */
const html = (props: Props) => {
  const cargo = useCargo<{ wind: string }>() // in the function: one value per page view
  return [
    '<article class="buoy">',
    `<h2>${escapeHtml(props.station ?? 'Ouessant')}</h2>`,
    `<p>Wind ${escapeHtml(cargo.wind)}</p>`,
    '<button type="button">Ring the bell</button>',
    '</article>',
  ].join('')
}

/** Starts the app on its nodes, as they are: the server's when hydrating */
const attach = (element: Element) => {
  const title = element.querySelector('h2')!
  const bell = element.querySelector('button')!
  let rung = 0
  bell.addEventListener('click', () => {
    bell.textContent = `Rung ${++rung}`
  })
  return {
    update: (next: Props) => {
      title.textContent = next.station ?? 'Ouessant'
    },
    unmount: () => element.replaceChildren(),
  }
}

export const navigator = defineNavigator<Props>({
  render: async (props = {}) => ({ html: html(props) }),
  hydrate: (target) => attach(resolveTarget(target)),
  // A page that is not server-rendered: the same HTML, then the same start
  mount(target, props = {}) {
    const element = resolveTarget(target)
    element.innerHTML = html(props)
    return attach(element)
  },
})
```

- **`render(props, context)`** resolves to `{ html, head? }`: the HTML goes into the island, `head` (optional) into the page's head with the app's CSS link and cargo. It runs in the app's server module, once per island of a page view, with the island's `id` (`context.id`), the call's `signal` (a render that waits on something should stop when it aborts: the render service's timeout) and the page's `request`
- **Escape every value.** A template string escapes nothing: a prop, a cargo field or anything a visitor wrote goes through `escapeHtml(value)` from `mariner-fe/navigator` before it is part of the HTML. It replaces `&`, `<`, `>`, `"` and `'` with `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;`, takes any value (`String(value)`; `null` and `undefined` give `''`), and is safe in an element's content and in a quoted attribute value. Not elsewhere: an unquoted attribute, inside `<script>` or `<style>`, a tag or attribute name, an event handler attribute; and an escaped URL is still a URL (`href="javascript:…"`: check the scheme yourself). It is the only helper: Mariner adds no template tag or virtual DOM
- **No DOM on the server.** The server module runs in Node, Bun, Deno or a worker: no `window`, `document`, `HTMLElement` or `localStorage`. `render` and what it calls build strings; the DOM is for `hydrate`, `mount` and what they call. A module's top level runs on the server too (once per process, where a render is once per page view), so it must not touch the DOM either, and it must not read the cargo (`sail build` warns `ssr-cargo`): `useCargo()` inside the function that renders
- **`hydrate(target, props)`** gets the island's element holding `render`'s HTML for those props. It finds the nodes it needs, wires them up (listeners, state) and returns the handle `mount` returns (`{ update, unmount }`). It renders nothing: the nodes the server sent stay on the page (a focused field, a selection, what a visitor typed before the code loaded). The browser reads the same cargo the server rendered with (the page embeds it), so the nodes are what the app expects. When it throws, the island reports `mariner-island:error` with `phase: 'hydrate'` and puts the server's HTML back as it came. A hand-written navigator measures nothing itself (the adapters' `mariner:{app}:hydrate`)
- **Without `hydrate`** the island mounts over the server's HTML: `mount` runs as on any page, with that HTML as its fallback. The visitor sees the server's HTML until the code has loaded, then what `mount` renders in its place: new nodes (a focus or a selection in them is lost), and `mariner-island:mount` without `hydrated`. Fine for an app that only displays; give it `hydrate` when it is interactive
- **`mount`** is for a page the server did not render: a client-only island, `navigator.mount()` from a script. Putting `render`'s HTML in with `innerHTML` is the shortest way. Under [Trusted Types](./csp#trusted-types) (`require-trusted-types-for 'script'`) it needs a policy: `sail create --framework vanilla --ssr` builds the same nodes with `createElement` instead (`src/app.ts`), its HTML string in `src/html.ts`

`sail create my-app --framework vanilla --ssr` writes such an app, TypeScript or JavaScript, with a button counting its clicks to see hydration work ([`sail create`](../api/cli#sail-create)). The playground's `buoy` is one in plain JavaScript, in the `ssr` fleet with tides and logbook (`pnpm client:ssr`).

## Lighthouse on the server

[Lighthouse](./lighthouse) runs on the server too, with one rule: **each microfrontend renders as if it were alone on the page.** Its server HTML depends only on itself and the URL; what it shows from another app's state appears just after hydration. So rendering a page in one call or in one call per microfrontend gives the same HTML.

- **A graph per app, per page view.** The renderers (`createMarinerRenderer`, `sail serve --render`, `sail dev`) install a server runtime first (`installServerRuntimes()` from `mariner-fe/server`, for a renderer of your own). Each app of each page view gets a graph of its own: two visitors never see each other's beacons, and a module-scope `defineBeacon`, a handle and a `computed` work as in the browser, on the graph of the render they are called in
- **An app's render sees its own state**: its cargo, the beacons it owns (its owner list names it, or it defines one without owners) as an earlier call of the page view left them, and what its own island writes
- **Another app's beacon reads as the build says**: the literal `initial` the import map notes for it, else `undefined` (`undefined` too when it has `persist`, which its app's manifest records in `lighthouse.defines`). Never what that app wrote, carried or prepared, even when its module is loaded in the same process. A `set`, `update` or action call on another app's beacon during a render is dropped, with a development warning: change another app's state in the browser
- **No [task](./lighthouse#tasks-actions-that-wait) runs during a render**, the app's own neither: the call resolves to `false`, with a development warning once per task, and `pending` is `false`. Data a render needs comes from the app's cargo or a route's loader
- **Each island renders against a snapshot** of its app's state before the renders: it sees its own writes, never another island's, so the HTML never depends on which island rendered first. Afterwards the islands' writes are merged in their order, a later island winning. Development warns when two islands wrote different values to one beacon, or when one read a beacon another wrote: write the state an app's other islands read in its cargo, never while rendering
- **Persisted beacons are `undefined` on the server.** A beacon defined with `persist` holds the visitor's own state, which only the browser has: during a render its `get`, `peek` and the bindings give `undefined` (not its `initial`), a write to it is ignored (a development warning), and it is never in the page's state. `sync` does nothing on the server either
- **Two releases in one process** (a canary, an override) keep their definitions apart: each server module's own are replayed for the page views that render the app with it

The page carries what the renders did, one script per app in the head, after the cargo:

```html
<script type="application/json" data-mariner="lighthouse" data-app="catalog">
  { "state": { "catalog:viewed": ["compass"] }, "seen": [["orders:cart", []], ["catalog:theme"]] }
</script>
```

- **`state`**: the beacons the app's islands wrote (a value JSON cannot keep, such as a `Map` or a `Date`, is left out with a warning). When the browser's Lighthouse starts, every beacon begins at the scripts' values (in document order, a later script winning; logged as the `server`'s writes), so a definition keeps the server's value instead of its `initial`; a stored `persist` value still wins at the definition
- **`seen`**: what the islands read that the page may hold at another value: other apps' beacons (with the value they rendered) and persisted ones (`[key]`: `undefined`). `serverValue(app, key)` from `mariner-fe/lighthouse` returns it (`{ value }`, else `undefined`)
- **The `context`** carries each app's state to the next call of the page view, whose script has only what changed. It comes back in the next call's body (2 MiB at most, and the token is about a third longer than its JSON), so keep beacons small: ids and choices, not catalogs

**Hydration uses what the render read.** While an island hydrates, `useLighthouse` (Vue, React, Preact, Svelte, Solid and Lit) gives it its app's values from that script (`serverValue`): another app's beacon at the value it rendered, a persisted one `undefined`, its own one nothing wrote at its `initial` (the page may have changed it by then). Right after, the island shows the page's value (Vue and Svelte once the component mounted, Solid once it settled, React in the render that follows hydration): no mismatch, and the visitor's stored value appears at once. A component that mounts with no server HTML gets the page's value directly.

## Helm on the server

[Helm](./helm)'s route is the page's URL, the same for every app; the loaders' data is each app's own.

- **The route**: give the call the page's URL (`request.url`) and its Helm base (`base`, as the page sets `window.__MARINER__.helm.base`; `''` or none: no base). Each app's `useHelm(routes)`, `current()`, route handles and `href` see the path under the base. Without a URL, or outside the base, there is no route. `sail dev`'s preview pages give their own path and base, so `/_preview/help/topic/returns` renders that route
- **Loaders**: before an app's islands render, the app's `defineRoutes` loaders whose route matches run (in parallel, with the call's signal; a failure is reported and the island renders without that data). Only the app's own: **another app's route handle gives its match, with `data` undefined on the server**, and `useHelm('other:route')` (Vue, React, Preact and Svelte) hydrates with that match, then shows the data the page has. Define the table at module scope: a table defined while rendering runs no loader
- **The browser gets the data** in the app's state script (`seen`, the key `mariner:helm:data`: the path, search, base and each route's data). While the page is at that path and search, the browser's Helm uses it and runs no loader again; a page without a base takes the server's (in development, `importmap.js` warns when the two differ). A loader's data JSON cannot keep is left out (a warning): the island renders without it and the browser runs the loader. The `context` carries the data: the page view's next call at the same URL runs no loader. A call where a loader ran answers `cacheControl: 'no-store'`
- **Redirects**: a `navigate` to another URL while rendering leaves that island to the browser: no HTML, `error` says it was redirected, and `redirect` names the URL. The page itself can redirect there instead, when you ask for it ([An island's redirect](#an-island-s-redirect)). The same URL is no navigation
- **No history on the server**: guards (`addGuard`, `useLeaveGuard`) and history state do nothing, `setHelmBase` warns in development. vue-router, React Router and TanStack Router render there ([below](#vue-router-and-pinia-on-the-server), [React Router](#react-router-on-the-server), [TanStack Router](#tanstack-router-on-the-server))
- **Two releases in one process** keep their tables apart, as Lighthouse's definitions

## vue-router and Pinia on the server

A Vue app keeps its router and its pinia at module scope, as it does for the browser, and changes nothing for the server:

```ts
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

- **A router and a pinia per page view**: in a server build (and in `sail dev`'s SSR environment), the app's own `createRouter` (from `vue-router`) and `createPinia` (from `pinia`) return a stable object. While a page view renders, each of its members is the page view's own router (pinia) for the app, made from the same options with what the module registered on it replayed (`beforeEach`, `beforeResolve`, `afterEach`, `onError`, `addRoute`, `removeRoute`, `clearRoutes`; `pinia.use(plugin)`). The app's islands in one page view share them; page views rendering at once never do. A router or pinia made in `setup` is the render's own. Code in `node_modules` gets the packages as they are
- **The route**: a router on Helm's history starts at the page view's location (the call's `request.url` under its `base`), and the render waits for its first navigation (`isReady()`: guards, lazy routes). At another app's URL it is at `elsewhereRoute()`'s and renders nothing. A guard's redirect is the island's redirect ([above](#helm-on-the-server)): no HTML, `redirect` names the URL. A router on another history (`createMemoryHistory()` on the server) gets a memory history of its own at the same base, and no first navigation
- **The stores** the app's islands rendered with go in the head, once per app: `<script type="application/json" data-mariner="pinia" data-app="shop">` (store id → state), and into the `context`: the page view's next call starts the app's pinia from them, and embeds them again only when they changed. A store JSON cannot keep is left out (a warning, once per store): the browser starts it from its own state
- **In the browser**, the Vue adapter's `hydrate` gives the app's pinia the stores of that script it does not hold yet, then waits for the app's router (`isReady()`) before it hydrates, so it finds the route the server rendered: `ready` settles then, the `hydrate` measure comes after it, and an `unmount` meanwhile means it never mounts
- **Limits**: something taken from the router or pinia at module scope and kept outside a render (`const start = router.currentRoute.value`, a store made with `useCart(pinia)` while the module loads) is the inert one's, outside every page view. An app's islands share its page view's pinia, so two islands changing one store render in the order they run (unlike Lighthouse, whose islands each render against a snapshot). No router follows its history on the server (`listening` is false): one page view, one route

## React Router on the server

A React app keeps its router at module scope, as it does for the browser, and changes nothing for the server:

```tsx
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

- **The server's `createHelmRouter`**: in a server build (and in `sail dev`'s SSR environment), the app's `mariner-fe/helm/react-router` is its server entry, `mariner-fe/helm/react-router/server`: `createHelmRouter` on React Router's static handler (`createStaticHandler`, made once per router), with the same routes and `basename`. The router it returns is a stable object: while a page view renders, its members are the page view's router (`createStaticRouter`) at the page view's location (the call's `request.url` under its `base`); outside a render, a router at `elsewhereRoute()`'s location, which renders nothing. Its `createHref` adds the page base, so a `<Link>` renders the `href` the browser renders. `createHelmHistory` and `elsewhereRoute` are the browser's; `pageGuardsFirst` does nothing on the server (no navigation there)
- **Loaders once per page view**: before the app's islands render, the loaders of the routes the location matches run once (`query`, with the call's forwarded headers and signal, the page's URL as the request's), however many islands the app has, through the app's own `dataStrategy` when it gives one. At another app's URL none runs and the app renders nothing. The `context` carries their data: the page view's next call at the same URL runs none. A call where a loader ran answers `cacheControl: 'no-store'`
- **`lazy` routes** load on the server as in the browser (a server build bundles the module an `import()` names), then their loader runs. In the browser the router has to load the route's module before it can render, so the island's hydration waits for it (the server's HTML stays on the page meanwhile), and the route's loader is answered with the server's data: it does not run again
- **Error boundaries**: what a loader throws renders the nearest route's `ErrorBoundary` (or `errorElement`) above or at it, as in the browser: a thrown response (`throw data('no order', { status: 404 })`) is the app's answer; an `Error` is also logged in the server's console, naming the route. The caught errors go to the browser with the data (React Router's own serialization: a response's status and data, an Error's message and type) and the router hydrates the boundary without running the loader. In production builds an `Error`'s message is not sent, as React Router does: the boundary renders `Unexpected Server Error` on both sides. A response's data JSON cannot keep is sent as `null` (a warning). With no boundary above the route the render fails (`error` names the route): the islands keep their fallback, and in the browser the loader runs again and React Router's default boundary renders there. A render whose boundary caught an error is never [kept](#caching-per-microfrontend). The page's status stays the site's: a 404 the boundary renders is a `200` unless the backend says otherwise
- **Redirects**: a loader's `redirect()` leaves the app's islands to the browser: no HTML, `error` says it was redirected, and `redirect` names the URL (a root-relative one on the page's origin under the page base). In the browser the island's router runs the loader again; the app is live in Helm while its router starts, so the redirect is a navigation of the page (no page load), the other apps following it
- **The browser gets the data**: the loaders' data and the caught errors (`{ loaderData, errors? }`, React Router's hydration data) are in the app's state script (`seen`, `mariner:helm:data`'s `router`). The browser's `createHelmRouter` starts from it while the page is at the path and search the server rendered: no loader runs again, no `HydrateFallback` renders, and `<RouterProvider>` hydrates the server's HTML. The app's own `hydrationData` option wins. A route's data JSON cannot keep is left out (a warning): the browser runs that route's loader, rendering its `HydrateFallback` meanwhile (a hydration mismatch)
- **Declarative mode** (`<HistoryRouter history={createHelmHistory()}>`) renders at the page view's location too (it has no loaders)
- **Actions** run for a form sent before the app runs in the browser, when you ask for it ([below](#forms-and-actions))
- **Not on the server**: middleware (it does not run, and a loader's `context` is an empty `RouterContextProvider`: the `getContext` option is the browser's), and `patchRoutesOnNavigation` (a route it would add is not matched there: the app renders nothing at that URL until the browser adds it)

### Forms and actions

Once the app runs, React Router takes a `<Form method="post">` in the browser: the route's `action` runs there and no page loads. A form sent earlier (the page has not hydrated yet, or the browser runs no JavaScript) is a `POST` of the page's URL. The route's action can run on the server for it, so the form works either way with the same code:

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

1. **The site answers first.** It gets the `POST` as the browser sent it, and has to answer it with its page (a `200`), as it answers a `GET` of that URL. Its own checks come before any action: a CSRF check that refuses the form (a `419`, a `403`) ends it there, so a form an app renders needs the site's token, or its route an exception.
2. **The action of the route the URL matches runs**, once per page view, before the islands render; then the loaders, as for a `GET`. A URL of another app, or a route with no `action`, renders as for a `GET`.
3. **The page comes back** with the action's data: `useActionData()` reads it on the server and while hydrating, and the browser does not run the action again. The action's `Set-Cookie` headers are the page's. What an action throws renders the route's `ErrorBoundary`, as a loader's error does.
4. **A `redirect()` is the page's answer**: a `303` to where the action sent the visitor, with its cookies, whether [an island's redirect](#an-island-s-redirect) is turned on or not. It may name the page's own URL (post, redirect, get).

Good to know:

- **Only the page's own forms**: an action never runs for a form another site sent (the browser's `Origin` and `Sec-Fetch-Site` say so). The log says so once per form, and the page renders as for a `GET`. This does not replace a session or permission check in the action: anyone may send the form themselves
- **Form bodies only**: `application/x-www-form-urlencoded`, `multipart/form-data` (files too) and `text/plain`, up to `maxBody` (4 MiB). A larger one goes to the site alone. Any other `POST` passes through as before
- **Always buffered, never kept**: the cookies and the redirect are headers, so a form's page is not streamed whatever its mode, and neither the [render cache](#caching-per-microfrontend) nor the [page cache](./proxy#whole-pages-kept) keeps or answers it
- **The status is the site's** `200`, whatever status the action's `data()` gives
- **Under a page base, use `basename`**: React Router writes a `<Form>`'s `action` from the router's own `basename` and knows nothing of a [page base](#helm-on-the-server) (`Mariner-Base`, `--proxy-base`), so a form sent before the app runs would go to a URL without it. Give the app's router `basename: '/shop'` instead
- **Not there**: the Laravel, Go, Python, Ruby, Java, .NET, Elixir and Rust packages (put Mariner in front, or send the form in your own call), `mariner-fe/next` and `mariner-fe/nuxt`, the page endpoint's pipe, TanStack Router (it has no actions)

## TanStack Router on the server

A React app on TanStack Router keeps its router at module scope, as it does for the browser ([Helm's TanStack Router](./helm#tanstack-router)), and changes nothing for the server:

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

- **The server's `createHelmRouter`**: in a server build (and in `sail dev`'s SSR environment), the app's `mariner-fe/helm/tanstack-router` is its server entry, `mariner-fe/helm/tanstack-router/server`. Per page view it makes a router of its own from the app's options, on a memory history at the page view's location (the call's `request.url` under its `base`), and loads it on TanStack's own server path. The router it returns is a stable object: while a page view renders, every member is the page view's router; outside a render, a router that renders nothing. Its links carry the page base. A server build bundles TanStack's server build of its `isServer` switch; `sail dev` leaves TanStack Router to Node, which takes it itself
- **`beforeLoad` and the loaders** of the matched routes run before the app's islands render, the loaders once per page view however many islands the app has. The `context` carries their results: the page view's next call at the same URL runs no loader (`beforeLoad` runs in each call: its context is sent to the browser, not kept for the next call). A call where a loader ran answers `cacheControl: 'no-store'`; a page whose matched routes have no loader keeps `no-cache`. At another app's URL the router is at the route `createHelmRouter` adds and renders nothing; the root route's `beforeLoad` and loader still run there, as they do for every location
- **The browser gets the matches**: each one as TanStack's own server rendering sends it (its id, status, `beforeLoad` context, loader data, error) in the app's state script (`seen`, `mariner:helm:data`'s `router.matches`). The browser's `createHelmRouter` hydrates from them with TanStack's own `hydrate` while the page is at the path and search the server rendered: no loader runs again, and the island's hydration waits for it (the React adapter holds it). A loader's data JSON cannot keep is left out (a warning): the browser runs that route's loader (a hydration mismatch)
- **Errors**: what a loader throws renders the route's `errorComponent` (TanStack's default without one), as in the browser, and is logged in the server's console naming the route (`notFound()` is TanStack's: its not-found component, not logged). The error goes to the browser by its name and message (no stack, in production builds too, as TanStack's own server rendering sends it: keep secrets out of a loader's error messages), and the router hydrates the error component without running the loader. TanStack throws the error again to the route's boundary in the browser: React renders that route's part again in place (the same HTML; the layout's nodes kept) and logs the error it caught once, with no `mariner:error`. A render where a route failed is never [kept](#caching-per-microfrontend)
- **Redirects**: a `redirect()` thrown by `beforeLoad` or a loader leaves the app's islands to the browser: no HTML, `error` says it was redirected, and `redirect` names the URL (under the page base). In the browser the island mounts, its router's first load redirects again, and that is a navigation of the page (no page load)
- **Matching**: the server decides the app's location with TanStack's own matcher, which matches static segments case-insensitively unless a route says `caseSensitive`. A URL in another case renders the app's route on the server, while the browser's Helm (case-sensitive patterns) does not intercept a link to it
- **Not on the server**: TanStack Start (server functions, `head()` written into the page's head: `<HeadContent>` renders where the app puts it), deferred data (a loader's unawaited promise: JSON cannot keep it), TanStack Router for Solid or Vue. A route's `ssr` option (selective server rendering) is untested

## An island's redirect

An app may go elsewhere while it renders on the server: a loader's `redirect()`, a vue-router guard that sends a visitor without a session to `/login`, Helm's `navigate`. Its island then has no HTML, and its result says where the app went (`redirect`).

**By default the browser follows it.** The page goes out with that island left to the browser: its app mounts, redirects again, and the page navigates. The visitor sees the page for a moment, and a crawler gets a `200`.

**The page itself can be the redirect**: a `302` to where the island went, in place of the page. Off by default, as one app then decides for the whole page:

| Where the page is rendered                                                                            | To turn it on                                                                                           |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| [Mariner in front of the site](./proxy) (`sail serve --proxy`, `sail dev --proxy`)                    | `--island-redirects`                                                                                    |
| `createMarinerHandler({ proxy })`, the [Nitro module](./nitro#mariner-in-front-of-the-page)'s `proxy` | `proxy: { islandRedirects: true }`                                                                      |
| One page of a site behind the proxy, or of an Express app                                             | The response header `Mariner-Island-Redirects: 1` (`0`: not this page), over the setting                |
| [Express](./express), [Nuxt](./nuxt)                                                                  | `islandRedirects: true`                                                                                 |
| [Next](./next)                                                                                        | `islandRedirects: true`: Next's own `redirect()`, a `307`. The Pages Router: `pageIslands`'s `redirect` |
| The packages: [Laravel](./laravel), Go, Python, Ruby, Java, .NET, Elixir, Rust                        | `MARINER_ISLAND_REDIRECTS=true`                                                                         |
| Your own code over the [render endpoint](#the-render-service-over-http) or `createMarinerRenderer`    | Answer with the island's `redirect`, an absolute URL                                                    |
| Your own code over the [page endpoint](/api/server#the-page-endpoint)                                 | Answer with the JSON form's `redirect`, or the buffered pipe's `Mariner-Island-Redirect` header         |

Everywhere but in your own code:

- the first island in page order that redirected decides, and the other islands' HTML is dropped;
- `Location` is a path on the page's own origin (what stands in front may have another scheme or host than the server sees), or the whole URL of another site;
- a redirect to the page's own URL (its hash aside) is none, as the visitor would come back for ever; nor is one to anything but `http` or `https`;
- the answer is `Cache-Control: no-store` with no body, and keeps the page's cookies and the render's (a canary's seed);
- **buffered pages only**: a [streamed page](#streamed-pages) has sent its `200` before its islands render, so its island is left to the browser.

The apps redirect by the page's URL and [base](#helm-on-the-server), so the call needs both. A redirect is decided per visitor in a guard that reads the request (`context.request`, a loader's `request`): check the session there as your server would, and keep the server's own check on what the page protects.

## Rendering a page in your server: `createMarinerRenderer`

The render service, in your server's process (Node, Bun, Deno), over a built dist dir. Your backend renders its page as it always does, then asks for its islands' HTML in one call per page view and puts it in:

```ts
import { createMarinerRenderer } from 'mariner-fe/server'

const renderer = createMarinerRenderer({
  dist: './dist', // where sail build wrote: it reads dist/cdn
  rootBase: 'cdn',
  origin: 'https://cdn.example.com', // where the browser loads the apps from (no path)
})

// Per page view: every island of the page in one call, with the request it answers
const { islands, head, cacheControl, cookies } = await renderer.renderIslands({
  islands: [
    { app: 'catalog', id: 'catalog-1', props: { category: 'compasses' } },
    { app: 'cart', id: 'cart-1' },
  ],
  request: { url: request.url, headers: { cookie: request.headers.get('cookie') ?? undefined } },
  nonce, // the page's CSP nonce, if it has one
})
```

Each island comes back with its `html` (absent when it could not render: the island keeps its fallback and mounts in the browser, `error` says why) and its `attributes` for the island tag: `src`, the module of the release that rendered it, and `ssr` with the HTML:

```html
<mariner-island
  id="catalog-1"
  name="catalog"
  src="https://cdn.example.com/cdn/catalog/navigator-Hk3xQ9aB.js"
  ssr
  props='{"category":"compasses"}'
>
  …the island's html…
</mariner-island>
```

`head` goes before the page's `</head>`: each app's CSS file, its cargo (`runtime` and `inline`), its [Lighthouse state](#lighthouse-on-the-server), and what the renders gave for the head. Send the page with `cacheControl` as its `Cache-Control` (`no-store` when an app's cargo or release is the request's, else `no-cache`) and each of `cookies` as a `Set-Cookie`. The page loads `importmap.js` and `mariner-island.js` as any island page does.

What it does for a page view:

- **One release per app**, chosen as `sail serve` chooses it from the headers you forward: an override (`mariner-release`, the `mariner_release` cookie; only with `overrides`, signed only with `overrideSecret`), a canary by the `mariner_seed` cookie (none: it draws one and returns its cookie, `Path=/`), else the live release. The HTML, the code (the island's `src`, pinned to that release's `navigator-[hash].js`) and the cargo are that release's, so a canary's two sides each stay consistent. Without release records (`sail build --no-release`) it renders the live build, and `src` is its `navigator.js`
- **Each app's cargo once**, from the chosen release's `cargo.mjs`, every island of the app rendered with it in one `runRender`; the head embeds it, the browser reads it. An `inline` app's `src` carries `?mariner_cargo=page`, so `sail serve` (or `createMarinerHandler`) answers its module without running the cargo again
- **Several calls for one page view** (a page rendered in parts, a streamed response): give each call the `context` the previous one returned. Its releases, cargo and each app's Lighthouse state are reused (no second run, no other side of a canary), and its head part has only the apps new to the page view (and the state that changed). Calls made in parallel each return a token: give the next call all of them, as an array ([one call per microfrontend](#one-call-per-microfrontend))
- **A failure stays an island's**: an app it cannot render (not in the dir, no `ssr`, its server module missing) gets an `error` and no attributes; a render that throws, or the page view past its `timeout` (3000 ms by default), leaves the island its fallback, with `src` still pinned and the cargo embedded. Only a bad input rejects the call

The options and types are in the [Server API](/api/server#createmarinerrenderer). For a renderer of your own, `installServerRuntimes`, `runRender`, `renderIsland`, `renderScope` and `setRenderOrigin` are exported too: `runRender({ cargo: { catalog: data } }, () => renderIsland(scope, { index: 0, app: 'catalog', id }, () => navigator.render(props, { id })))` renders an island of an app's server module with a page view's cargo, the step the render service runs once it has chosen the releases and run the cargo (call `installServerRuntimes()` before importing the server modules).

The repository's playground renders its page this way: `pnpm client:ssr` builds its three `ssr` apps, a Vue one with `runtime` cargo, a React one with `inline` cargo and a plain JavaScript one with `runtime` cargo, and serves their page through `createMarinerRenderer`, with a table of what each island did, the module it loads included (`playground/client/ssr/server.mjs`; with `pnpm dev`, the same apps are at `/_preview/tides,logbook,buoy`).

## The render service over HTTP

`sail serve --render` answers `POST /{rootBase}/_mariner/render`: the same service as `createMarinerRenderer`, for a backend in any language (PHP, Python, Ruby, .NET, Java), one HTTP call per page view. It runs in the server that serves the build, so the release it picks for an app, the cargo it runs and the module the island loads are the ones that server answers the browser with.

```bash
SAIL_RENDER_SECRET=… sail serve --render --rootBase cdn --render-origin https://cdn.example.com
```

```bash
curl -X POST http://mariner.internal:3000/cdn/_mariner/render \
  -H "Authorization: Bearer $SAIL_RENDER_SECRET" -H 'Content-Type: application/json' \
  -d '{
    "islands": [{ "app": "catalog", "id": "catalog-1", "props": { "category": "compasses" } }],
    "request": { "url": "https://www.example.com/shop", "headers": { "cookie": "mariner_seed=…", "accept-language": "de" } },
    "nonce": "r4nd0m"
  }'
```

```json
{
  "islands": [
    {
      "app": "catalog",
      "id": "catalog-1",
      "html": "<ul class=\"products\">…</ul>",
      "attributes": { "src": "https://cdn.example.com/cdn/catalog/navigator-Hk3xQ9aB.js", "ssr": "" },
      "release": "v14",
      "ms": 12
    }
  ],
  "head": "<link rel=\"stylesheet\" href=\"…/catalog/style-Vb2kq0sT.css\" data-mariner-css=\"catalog\" nonce=\"r4nd0m\"><script type=\"application/json\" data-mariner=\"cargo\" data-app=\"catalog\" nonce=\"r4nd0m\">…</script>",
  "context": "eyJ2Ijox…",
  "cacheControl": "no-store",
  "cookies": []
}
```

The JSON is `renderIslands`' input and result ([the endpoint in the Server API](/api/server#the-render-endpoint), with its status codes). What the backend does with it:

- **Forward the visitor's request**: its absolute `url` and the headers the choice and the renders read: `cookie` (the canary seed, an override's cookie), `mariner-release` (an override, with `--overrides`), and what the apps render by (`accept-language`, `user-agent`), plus `x-forwarded-proto: https` when the URL is not https but the visitor's connection was. Leave out what the apps have no business reading (`authorization`)
- **Put `head` before the page's `</head>`**, once: each app's CSS file and its cargo (the browser reads it instead of running the cargo again), its Lighthouse state, then the renders' own head tags. The tags carry the `nonce` you sent: the page's CSP nonce
- **Write each island** as `<mariner-island id name props>` with its `attributes` (`src`, and `ssr` with the HTML) and its `html` inside. An island without `html` keeps the fallback you would have written anyway, and mounts in the browser (`error` says why)
- **Send `cacheControl`** as the page's `Cache-Control` and each of `cookies` as a `Set-Cookie`: a visitor's first page view under a canary draws their seed there, and the next one must send it back

The endpoint is for your servers, not the browser: it sends no CORS headers. Set `SAIL_RENDER_SECRET` (read from the environment only, never a flag) and send it as `Authorization: Bearer …`; without it whoever reaches the server can call the endpoint, and `sail serve` warns at start. `--render-origin` is the origin the browser loads the build from (the islands' `src`, the CSS links and the apps' asset URLs); without it the URLs are root-relative, for a page on the same origin as `sail serve`.

### One call per island: the context

A backend that renders its template top to bottom may ask for each island where it meets it, rather than collecting them first. Send each call's `context` with the next one of the same page view: the releases, the cargo values and each app's Lighthouse state of the calls before are kept (no second cargo run, no other side of a canary), and `head` has only the apps new to the page view (and the Lighthouse state that changed), so collect the heads and put them all before `</head>` (or [stream the page](#streamed-pages)). The token is opaque and belongs to one page view: never reuse it for another visitor's page. One it cannot read is ignored (the call chooses afresh).

### One call per microfrontend

Each microfrontend renders as if it were alone on the page, so a page view's islands may go in one call per app, in parallel, to any instance of the service: the page is the same as with one call for the page. One call per page stays the simpler default.

- **The same seed in every call.** For a visitor without a `mariner_seed` cookie, draw one per page view (up to 64 of `A-Z a-z 0-9 _ -`; Mariner draws 12 random bytes as base64url) and send it as `seed` in each call. A canary uses it in place of a seed of its own, so every app is split with one seed, and a call whose canary used it returns its `Set-Cookie`: identical in each such call, set it once. A call with no canary on returns no cookie. A request with a seed (its cookie) ignores the field
- **The heads in the page's app order.** Each call's `head` is its app's part: the CSS link, the cargo, the Lighthouse and Pinia state, then the renders' head tags. Joined in the order the apps' first islands have on the page (skipping empty ones, with a newline), they are byte for byte the `head` one call gives
- **The strictest `cacheControl`**: `no-store` when any call says so. The cookies once by name
- **The next call** sends every call's `context` as an array: `"context": ["eyJ2Ijox…", "eyJ2Ijox…"]`. The service merges them (their releases, cargo and state; the apps they list; the first seed) and returns one token for all

### A whole page: the page endpoint

A backend that has its page in hand once the template ran (a middleware) may post the whole page instead: `POST /{rootBase}/_mariner/page`, answered wherever the render endpoint is (`sail serve --render`, the handler's `render`, the Nitro module's `render`, `sail dev`), with the same secret. Mariner renders it exactly as [the proxy](./proxy) renders a buffered page: the islands written with `ssr` in one call, each answer in place, the head part before `</head>`, the page's cargo scripts taken as the call's cargo, its CSP nonce on what it adds. The backend writes only the island tags (and any cargo scripts) and sends what comes back.

```bash
curl -X POST http://mariner.internal:3000/cdn/_mariner/page \
  -H "Authorization: Bearer $SAIL_RENDER_SECRET" -H 'Content-Type: application/json' \
  -d '{
    "html": "<!doctype html><html><head><title>Shop</title></head><body><mariner-island ssr name=\"catalog\" props=\"{}\">Loading…</mariner-island></body></html>",
    "request": { "url": "https://www.example.com/shop", "headers": { "cookie": "mariner_seed=…" } },
    "headers": { "cache-control": "private, max-age=60" }
  }'
```

```json
{
  "html": "<!doctype html><html><head><title>Shop</title><link rel=\"stylesheet\" …></head><body><mariner-island ssr name=\"catalog\" props=\"{}\" src=\"…/navigator-Hk3xQ9aB.js\"><ul class=\"products\">…</ul></mariner-island></body></html>",
  "headers": { "cache-control": "no-store, private" },
  "cookies": [],
  "islands": [{ "app": "catalog" }],
  "rendered": true
}
```

Send `html`, set `headers['cache-control']` as the page's `Cache-Control`, add `headers.vary`'s names to its `Vary`, append each of `cookies` as a `Set-Cookie`, and log the `islands` that have an `error` (they mount in the browser). When the call fails, send the page as it was without `ssr` on its islands. One call per page view, buffered.

Or pipe the page: post its bytes as they are (`Content-Type: text/html`), the visitor's URL and the page's headers as the call's headers, and copy what comes back to the visitor as it arrives. The answer is the page itself with its `Cache-Control`, `Vary` and `Set-Cookie` as the answer's headers, so neither side builds or reads JSON, and with `Mariner-Stream: in-order` or `any-order` it comes streamed, as the [proxy](./proxy) streams a page:

```bash
curl -N -X POST http://mariner.internal:3000/cdn/_mariner/page \
  -H "Authorization: Bearer $SAIL_RENDER_SECRET" -H 'Content-Type: text/html; charset=utf-8' \
  -H 'Mariner-Url: https://www.example.com/shop' -H 'Mariner-Page-Cache-Control: private, max-age=60' \
  -H 'Mariner-Stream: in-order' -H 'Cookie: mariner_seed=…' \
  --data-binary '<!doctype html><html><head><title>Shop</title></head><body><mariner-island ssr name="catalog" props="{}">Loading…</mariner-island></body></html>'
```

Until the answer's first byte, a failure leaves the page as it was without `ssr`; after it, the answer is the page. The headers and what the answer carries are in [the pipe in the Server API](/api/server#the-pipe). The packages in `integrations/` (Go, Python, Ruby, Java, .NET, Elixir, Rust) do all of it in a middleware ([the page endpoint in the Server API](/api/server#the-page-endpoint), with its fields and status codes), through the pipe by default or, with `MARINER_PAGE_FORM=json`, in the JSON form (buffered only: for each island's result as data, or calls passing an intermediary that refuses HTML request bodies; [the packages' side](/api/server#the-packages-side)). The [Laravel package](./laravel#the-pipe-form) pipes the page with `MARINER_PAGE_FORM=pipe`; by default it places the islands itself through the render endpoint.

A Node backend renders in its own process instead, with no call over HTTP: [`mariner-fe/express`](./express) is a middleware doing the same over `createMarinerRenderer` (and streams the page in order or in any order), and the page's code is the same as the proxy's. A Next.js app renders its islands in its Server Components: [`mariner-fe/next`](./next), `<MarinerIsland>` over `createMarinerRenderer`, streamed through Suspense. A Nuxt app renders them in its Vue components: [`mariner-fe/nuxt`](./nuxt), a module whose `<MarinerIsland>` renders through `useAsyncData` and writes its head part with `useHead`. Both render over HTTP too, with this endpoint in place of the renderer (`url`, `MARINER_RENDER_URL`): the same components, Next's edge runtime and Nuxt's edge presets included.

### Streamed pages

A backend may send the page before its islands have rendered and add each microfrontend's HTML as its render finishes: the first byte waits for no island, and a slow or failed microfrontend delays nothing it does not have to (a buffered page waits for its slowest island, up to the render timeout). Two ways, from the same call:

- **In any order**: the whole page at once, each `ssr` island as `<mariner-island id stream>` with its fallback, then each microfrontend's result before `</body>` as it arrives. The browser swaps each into its island and hydrates it
- **In order**: the page written top to bottom, each island in its place once its microfrontend's result came (the page held meanwhile), its HTML as the parser meets it

|                         | In any order                                                                     | In order                                                                                        |
| ----------------------- | -------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| A slow microfrontend    | holds only its own islands                                                       | holds everything after its island (the islands before it hydrate meanwhile)                     |
| No JavaScript, crawlers | the fallbacks (the HTML is in `<template>`s until the runtime swaps it in)       | the HTML, in place                                                                              |
| CSS                     | the [early head](#the-early-head); the swap also waits for a late stylesheet     | the early head: the HTML shows as it arrives, styled once the stylesheet in the head has loaded |
| The page's structure    | fixed up front: the layout shifts as each result replaces its fallback           | as the template is; no fallback shows for a rendered island                                     |
| Best for                | dashboards and pages of independent widgets, a slow microfrontend below the fold | content pages, the islands near the top fast, SEO                                               |

Both:

- **Headers before any render**: `Cache-Control: no-store, private` (whether a loader, a canary or per-request cargo makes the page the visitor's is known only after rendering), and for a visitor without a `mariner_seed` cookie a seed the backend draws: its cookie set with the page, the seed sent as every call's `seed`. Every new visitor gets the cookie, whether a canary runs or not: a functional cookie (random, 30 days)
- **Load the island runtime with `async`**: a module script without it runs only once the whole document has arrived, so nothing would start before the last result
- **Status 200 always**: a redirect while rendering leaves the island to the browser, whatever a buffered page would do ([An island's redirect](#an-island-s-redirect)): the status has left before the islands render
- **No inline script**: a result is `<template>`s and the `<mariner-swap>` marker, so a strict CSP with Trusted Types needs nothing more (the tags carry the page's nonce)
- **The first byte before any render**: Mariner sends a streamed call's first part (the NDJSON start line, the page up to its first island) a turn of its event loop before the islands render. On the bench's heavy page (an island of about 30 ms of CPU) it leaves after 0.7–0.9 ms instead of about 30 ms, and on the light page 31–38% sooner. Mariner's CPU and the page's total time are unchanged
- **The cost**: no cache between Mariner and the browser may keep a streamed page (behind [`sail serve --proxy`](./proxy#whole-pages-kept) Mariner can keep the finished page itself, for the next visitor), and it costs the backend more CPU. The first part arrives on its own, so the backend reads, writes and flushes it apart from the rest: the Go package measured +0.13–0.16 ms per streamed light page (+40–48%) and +6–7% on the heavy page. A buffered page costs the backend least; a streamed one trades backend CPU for an early first byte

#### The early head

A streamed call's [first line](#one-call-streamed-ndjson) (`{ "type": "start", "head": "…" }`, before any island renders) has, per app in first-island order, its stylesheet (`<link rel="stylesheet" data-mariner-css>`, the chosen release's CSS file) and its islands' module (`<link rel="modulepreload">` of exactly the island's pinned `src`), with the call's nonce; nothing for an app that cannot render (unknown, no `ssr`, no server module) or that an earlier call of the page view gave. It needs only each app's release and a look at its files: no cargo run, no render (a millisecond warm, about 20 ms for the first call of a process). Flush the top of your `<head>`, wait a little for it (bounded, say 1 s), write it before `</head>`, then go on; one that comes later goes where the stream is. The app lines then leave their stylesheets out. So the browser loads each microfrontend's CSS and code while the server renders, and a stylesheet in `<head>` is render-blocking: no unstyled HTML. With one call per microfrontend, write each call's start line. `sail dev`'s endpoint gives one too, once the apps' navigators are imported: their CSS modules (marked dev) and `navigator.js`.

#### In any order

- **The page first.** Each `ssr` island goes out as `<mariner-island stream>` with an `id` (the call's island `id`) and its fallback
- **Then each result, before `</body>`, as it arrives**: the `markup` of each line of one call streamed as [NDJSON](#one-call-streamed-ndjson), or `streamedMarkup({ app, islands, head })` (from `mariner-fe/server`) of each call per microfrontend. A result is a `<template data-mariner-result="{app}">` (the app's head part and its islands' HTML) followed by `<mariner-swap>`
- **What the browser does** with each result as the parser reaches it ([Islands](./islands#streamed-results-stream)): it moves the head part (the cargo, the Lighthouse and Pinia state, a stylesheet a buffered call gave) into `<head>`, hands the Lighthouse state to the page's runtime (`restore`: state arriving after other apps started still reaches the bindings, Helm and React Router), waits for a stylesheet it moved, then puts each island's HTML in and hydrates it at once. An island whose result never comes (its call failed or timed out) mounts over its fallback when the document ends

#### In order

At each island of the template, wait for its microfrontend's line, then write `inOrderMarkup(part, { id, props, fallback, head })` (from `mariner-fe/server`; `part` the app line):

```html
<!-- the app's head part, before its first island only (head: false for the others) -->
<template data-mariner-result="catalog">…cargo, Lighthouse state…</template><mariner-swap hidden></mariner-swap>
<!-- the island in its place: the result's attributes and its server HTML -->
<mariner-island
  id="catalog-1"
  name="catalog"
  props='{"id":"compass"}'
  src="https://cdn.example.com/catalog/navigator-3fa94c1e.js"
  ssr
  >…HTML…</mariner-island
>
<!-- a bare marker: the island is complete, it begins (hydrates) before the document ends -->
<mariner-swap hidden></mariner-swap>
```

An island whose render failed or timed out gets its fallback and no `ssr`, and mounts at its marker; one the call never answered (the call failed) the same with no attributes. The island runtime is the same: it moves the head part into `<head>` and hands the state to `restore`, and the marker after an island begins it as soon as its HTML is complete, then leaves the page. The markers are `hidden`: in a grid or flex container of islands they take no cell, before the runtime runs, after it, or without JavaScript.

##### React's HTML in parts

On a page written in order, a React island needs no longer wait for its slowest Suspense boundary. Send the call with `inOrder: true`: a React app (`mariner-fe/navigator/react/server`) then renders with `renderToReadableStream` and answers its shell at once, each Suspense boundary still loading as its fallback. The island (with the shell) and its marker go out, so it hydrates; then each boundary's HTML follows as it resolves, as React streams it: a hidden `<div>` with the content and a `<script>` (with the call's `nonce`) that moves it into the island. What follows the island waits for its last part.

- **Where:** pages in order only: [`sail serve --proxy`](./proxy#pages-streamed-in-order) and `sail dev --proxy` in order, the [Laravel package](./laravel#streamed-mode)'s in-order mode, and any backend that streams a call ([NDJSON](#one-call-streamed-ndjson)) and writes the `rest` lines. A buffered page, a page in any order and a call without `inOrder` get the whole HTML, Suspense resolved, as before
- **What comes:** the app's island has `rest: true`, then `{ "type": "rest", "app", "id", "html" }` lines in order, and a last one with `"last": true` (and `error` when a part failed after the shell: what came stays, React's own client rendering finishes the boundary). The end line comes after the last
- **The timeout** is the call's: a part still loading then is aborted, and React's script asks the browser to render that boundary itself
- **Not for** an app that keeps its renders (`ssr: { cache }`): it renders whole, so its kept HTML is whole. Vue and plain navigators render whole too
- **CSP:** React's scripts carry the nonce the call gives (the proxy takes it from the page's `Content-Security-Policy`); they are inline scripts in the HTML, which Trusted Types leaves alone

The [Laravel](./laravel#streamed-mode) package's streamed mode does both orders, with the early head, from Blade (`mariner:stream` or `mariner:in-order`).

#### One call, streamed: NDJSON

The endpoint streams one call: ask with `Accept: application/x-ndjson` and it answers the start line, a line of JSON per microfrontend of the call as each one finishes, then an end line. The page needs no call per microfrontend and no merging. Every island needs its `id` (else `400`).

```bash
curl -N -X POST http://mariner.internal:3000/cdn/_mariner/render \
  -H "Authorization: Bearer $SAIL_RENDER_SECRET" -H 'Content-Type: application/json' -H 'Accept: application/x-ndjson' \
  -d '{ "islands": [{ "app": "catalog", "id": "catalog-1" }, { "app": "orders", "id": "orders-1" }], "seed": "k2Vx…", "request": { … } }'
```

```json
{"type":"start","head":"<link rel=\"stylesheet\" href=\"…/catalog/style-9b1c.css\" data-mariner-css=\"catalog\">\n<link rel=\"modulepreload\" href=\"…/catalog/navigator-3fa94c1e.js\">\n…"}
{"type":"app","app":"orders","islands":[…],"head":"…","markup":"<template data-mariner-result=\"orders\">…</template><mariner-swap hidden></mariner-swap>"}
{"type":"app","app":"catalog","islands":[…],"head":"…","markup":"…"}
{"type":"end","context":"eyJ2Ijox…","cacheControl":"no-store","cookies":[]}
```

- **The start line** is always first, its `head` possibly empty ([the early head](#the-early-head))
- **With `inOrder: true`** (a page written in order), an island whose HTML comes in parts has `rest: true`, and its `rest` lines follow its app's line ([React's HTML in parts](#react-s-html-in-parts)); the end line comes after them
- **An app line** (`application/x-ndjson; charset=utf-8`, `Cache-Control: no-store`, `X-Accel-Buffering: no` so a proxy passes each line on) is the app's `islands` and `head` (without the stylesheets: the start line has them), as a call for that app alone gives them, and `markup`, their `streamedMarkup`. Every app of the call has one, in the order they finish: an app that fails or that the dir does not have comes with its islands' `error` and no HTML, and the island keeps its fallback
- **The timeout** ends the renders still running: their apps' lines come then, the islands without `ssr` or HTML, and the end line follows
- **The end line** is the call's `context` (for a later call of the page view), `cacheControl` and `cookies`. The headers went with the first byte, so send the seed as the call's `seed` and the page `no-store, private` as above
- **Before the first line**, a problem is the endpoint's usual JSON answer with its status (`400`, `401`, `413`). A failure after it ends the body with no end line: treat a stream without one as failed, and leave the islands it did not answer to the browser
- **A backend that goes away** (the connection closed) aborts the call's renders

In process, `renderIslandsStream(input, { signal? })` on `createMarinerRenderer` gives the same parts as an async iterator ([Server API](/api/server#renderislandsstream)); leaving the loop early ends the renders. `sail dev`'s endpoint streams as well, each app starting as soon as its own cargo and navigator are ready.

### Timeouts and fallbacks

A call takes at most `--render-timeout` (3000 ms by default): the islands not rendered by then come back without `html` and keep their fallbacks, with `src` still pinned and the cargo still embedded, so they mount in the browser with the release and data the page view chose. An app that throws, one without `ssr`, or one the dir does not have fails its own island alone; the call answers `200` with the others. Give your HTTP client a timeout a little above the render timeout, and on any failure of the call itself (the server down, a `4xx`, a `5xx`) send the page with the fallbacks: every island still mounts in the browser, only later.

The timeout stops the waiting, not the render: JavaScript cannot be interrupted, so a render that never ends (a loop that does not stop, a regular expression that backtracks for ever) holds its thread. In the process's own thread that is the whole server; with [render threads](#render-threads) it is one thread, which is stopped and replaced.

### Every core: `--workers`

A render runs on the process's one JavaScript thread: while an app renders, that process answers nothing else, so one process renders as fast as one core allows, and a slow render holds up the requests behind it. `sail serve --render --workers <n>` (or `auto`, one per core) runs `n` processes on the port with `node:cluster`, each with its own render service, cargo and server module caches ([Workers](/api/cli#workers)). The calls of one page view may reach different workers: the `context` carries the release choice, the cargo and the state, so they render as one call would. In a server of your own, run `createMarinerRenderer` in each process of a `node:cluster` (or your framework's cluster mode); with Nitro, its `node-cluster` preset ([Presets](./nitro#presets)). The bench (`packages/mariner/bench/`, its README) measures how many pages per second each worker count renders within 100 ms.

### Render threads

Experimental. `sail serve --render-threads <n>` (`SAIL_RENDER_THREADS`; with `--render`, `--proxy` or `--preview`), `createMarinerRenderer({ threads })` and `createMarinerHandler({ renderThreads })` render in `n` [worker threads](https://nodejs.org/api/worker_threads.html) of the process, while its own thread answers everything else: files, cargo modules, the probes, the proxy's pages (whose renders go to the threads).

- **A render that never ends is stopped.** A thread that has not answered a second after the call's timeout is terminated and another starts in its place (`[mariner] Render thread 1 did not answer in time: stopped and replaced`). The call's islands on it come back without HTML (`render timed out`: their fallbacks mount in the browser), and so do the other calls that thread was rendering (`the render thread was replaced`); the next calls go to the new thread. A thread that exits is replaced the same way. Threads that cannot start (three tries) leave the rendering to the process's thread, with a warning
- **A call is split by app.** Apps that import nothing from each other (an app stays with the apps it imports, [`ssr.imports`](#an-app-importing-another)) go to threads apart and render in parallel; an app goes back to the thread it last rendered on (its modules imported there) unless that thread is busier than another. The answers are merged as one call's: the islands in order, the head parts in first-island order (byte for byte what one thread gives), one `context`, the strictest `Cache-Control`, the cookies once, and one canary seed drawn for a visitor without one, so every app of the page view is on the same side. Streamed calls too: the early head once every group gave its own, then each app's line as it finishes
- **Each thread is a whole render service** over the dir on disk: its own release state, cargo and server module caches, and its part of the render cache (`--render-cache`'s size divided among the threads; `cacheStats()` sums them). `onCargoRun` and the preview panel's cargo runs come from every thread. `--warm` warms every thread
- **What it costs**: a thread's memory (a V8 isolate, its own copy of each server module and cache: tens of MB), and the messages between threads. For the playground's `ssr` fleet (three small apps, about 115 µs of CPU per call in one thread), each call took about 45 µs of the process's own thread with threads (the renders moved off it), 20 to 65 µs longer, and more CPU in all (about 255 µs per call with one thread, 395 with three). Threads pay off when an app may hang, or when a page's apps are slow enough to gain from rendering in parallel; with `--workers`, each worker has its threads. A streamed page's first byte is early with or without threads (0.6–0.8 ms on the bench's heavy page with one thread, the same as without)
- **Where**: `sail serve`, `createMarinerRenderer` and `createMarinerHandler`, with the dir on disk (`dist`: each thread reads it and imports its modules itself; `files` and `origin` are refused with threads). Not the Nitro module (serverless and edge runtimes have no threads of their own) and not `sail dev`

For a Laravel backend, the [Laravel](./laravel) package does all of this from Blade. Helpers for the other template engines come next; until then the endpoint is plain JSON over HTTP.

### Health and readiness

`sail serve` answers two URLs for a load balancer or an orchestrator (experimental), `GET` or `HEAD`, with `Cache-Control: no-store`, no CORS and no secret:

- **`/{rootBase}/_mariner/health`**: `200` `{"status":"ok"}` whenever the process answers. Use it for liveness.
- **`/{rootBase}/_mariner/ready`**: `200` `{"status":"ready"}` once the server has warmed and is not stopping. Before that it answers `503` with `{"status":"warming"}`, and while stopping `503` with `{"status":"stopping"}`, both with `Retry-After: 1`. Use it for readiness.

A probe does no work: it renders nothing, runs no cargo and imports nothing.

**Warming.** A render's first request for an app imports its server module and its `cargo.mjs` (their top-level code runs then), so the first page views after a start are slower. Before `/ready` says ready the server imports every server module and every `cargo.mjs` the live and canary releases name, through the caches the requests use (`--warm modules`, the default). `--warm render` also renders each `ssr` app once with empty props, which runs each app's cargo once: use it when the first render of an app does work of its own (a cache it fills, a large module graph to evaluate lazily), and make sure the app renders with no props. `--warm none` is ready at once. A module that fails to import is logged and left cold: `/ready` still says ready once warming finished, since the other apps render and that app's islands fall back as they would anyway. The ready output names the failure and gives the time (`warm: modules in 34 ms: 3 cargo modules, 6 server modules`). With [`--workers`](/api/cli#workers) no worker listens before it warmed (a replacement neither), so no connection reaches a cold process.

**Stopping.** On `SIGTERM` (or `SIGINT`) `/ready` answers `stopping` at once, then the requests being answered finish (10 s at most) and the process exits with code 0.

**Liveness must not depend on anything else.** `/health` does not check the dist directory, a backend or the site behind [`--proxy`](./proxy). An orchestrator restarts a process whose liveness check fails: if that check followed the site, a site outage would restart every Mariner process at once. Each would come back cold, and nothing would serve the build's files or the fallbacks meanwhile, and the restarts would not fix the site. Liveness answers one question: whether this process is stuck. Readiness answers whether to send it traffic now. Keep a failing dependency out of both: the render service already answers with fallbacks, and the proxy with a `502`.

In Kubernetes:

```yaml
spec:
  terminationGracePeriodSeconds: 30
  containers:
    - name: mariner
      image: registry.example.com/mariner:1.4.2
      command: ['npx', 'sail', 'serve', '--rootBase', 'mfe', '--render', '--workers', 'auto', '--hostname', '0.0.0.0']
      env:
        - name: SAIL_RENDER_SECRET
          valueFrom: { secretKeyRef: { name: mariner, key: render-secret } }
      ports:
        - containerPort: 3000
      # The start: with --workers the port refuses connections until a worker has warmed
      startupProbe:
        httpGet: { path: /mfe/_mariner/health, port: 3000 }
        periodSeconds: 1
        failureThreshold: 60
      livenessProbe:
        httpGet: { path: /mfe/_mariner/health, port: 3000 }
        periodSeconds: 10
        failureThreshold: 3
      readinessProbe:
        httpGet: { path: /mfe/_mariner/ready, port: 3000 }
        periodSeconds: 2
        failureThreshold: 1
      lifecycle:
        # Kubernetes removes the pod from the Service as it sends SIGTERM, not before: the pause lets the
        # load balancers stop sending new connections first (exec: { command: ['sleep', '5'] } before 1.30)
        preStop:
          sleep: { seconds: 5 }
```

The `preStop` pause matters more than the `stopping` state. Kubernetes takes a terminating pod out of the Service's endpoints at the same time as it runs the pod's stop, and the load balancers learn it a moment later. Without the pause a new connection can still reach a process that has stopped accepting them. `terminationGracePeriodSeconds` must cover the pause and the 10 s the requests in flight may take. The [Nitro module](./nitro#health-and-readiness) answers the same URLs.

### Over a Unix socket

Experimental. When the backend runs on the same machine as Mariner (the same VM, or the same Kubernetes pod), it can call the render and page endpoints over a Unix domain socket instead of a TCP port: `sail serve --render --socket <path>` listens there ([Unix socket](/api/cli#unix-socket): its mode, a stale file, the path's length), and the backend's package connects there when `MARINER_RENDER_SOCKET` names it.

```bash
SAIL_RENDER_SECRET=… sail serve --render --rootBase mfe --socket /run/mariner/mariner.sock --port 3000
```

```ini
# the backend's environment
MARINER_RENDER_URL=http://localhost/mfe/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
MARINER_RENDER_SECRET=…
```

Every call then connects to the socket, in every form (the render calls, the page endpoint's pipe and its JSON form, streamed or buffered). The URL still gives the path, and its host is only the `Host` header (no lookup); an `https` URL is sent as plain `http`, since the socket has no TLS (the Rust crate, which has no TLS at all, refuses one either way). No HTTP proxy from the environment (`HTTP_PROXY`, the JVM's or the system's) applies to a socket call. Each package keeps its connections to the socket open between calls, as over TCP, apart from its TCP ones. A socket that is not there, or that refuses, is a failed call like a closed port: the islands mount in the browser, with one warning naming the socket.

| Backend                                 | Setting                                                                                  |
| --------------------------------------- | ---------------------------------------------------------------------------------------- |
| [Laravel](./laravel#over-a-unix-socket) | `MARINER_RENDER_SOCKET` (`mariner.socket`): curl's `CURLOPT_UNIX_SOCKET_PATH`            |
| [Python](./python#over-a-unix-socket)   | `MARINER_RENDER_SOCKET` (`socket`), the WSGI and the ASGI client                         |
| [Go](./go#over-a-unix-socket)           | `MARINER_RENDER_SOCKET` (`Socket`)                                                       |
| [Java](./java#over-a-unix-socket)       | `MARINER_RENDER_SOCKET` (`mariner.render.socket`), with Jetty's client on the class path |
| [.NET](./dotnet#over-a-unix-socket)     | `MARINER_RENDER_SOCKET` (`Socket`)                                                       |
| [Ruby](./ruby#over-a-unix-socket)       | `MARINER_RENDER_SOCKET` (`socket`)                                                       |
| [Elixir](./elixir#over-a-unix-socket)   | `MARINER_RENDER_SOCKET` (`socket:`)                                                      |
| [Rust](./rust#over-a-unix-socket)       | `MARINER_RENDER_SOCKET` (`socket`), on Unix only                                         |
| [Next.js](./next#over-a-unix-socket)    | `MARINER_RENDER_SOCKET` (`socket`), Node's runtime only                                  |
| [Nuxt](./nuxt#over-a-unix-socket)       | `MARINER_RENDER_SOCKET` (`socket`), Node's presets only                                  |

**Why a socket.** No port to choose, publish or collide with: with `--socket` alone nothing outside the machine reaches the server at all, so no network policy has to keep the endpoint private. Who may call is the file's owner, group and mode, on top of the secret. A socket has no ports, so a backend that opens a connection per call (PHP before 8.5) cannot run out of them (`TIME_WAIT`). There is no name to look up, and no proxy setting of the environment can send the calls astray.

**The socket's buffers.** macOS gives a Unix socket 8 KiB buffers each way, against TCP's 128 KiB, so a large page or answer would cross it in many small writes and reads, at a cost in CPU that TCP does not have. So both ends raise them to at least 128 KiB where the system's are lower, and never lower them: Mariner (`sail serve --socket-buffer`, `SAIL_SOCKET_BUFFER`; [Unix socket](/api/cli#unix-socket)) and each package's connections (`MARINER_RENDER_SOCKET_BUFFER`; Laravel's PHP cannot, its curl has no way to set them). `off` keeps the system's. Linux's defaults (about 208 KiB) are larger, and kept. Mariner and the Node packages (Next, Nuxt) set them through Node 26's built-in `node:ffi`; on Node 22 or 24 they warn once and keep the system's.

**Not for speed.** Measured on macOS (an Apple M5, Node 26; `pnpm bench:pairs`, alternating windows, a light page and a heavy one, buffered and in order, behind Laravel and behind the Go package; 95% intervals), with the buffers raised (the defaults) the socket costs what TCP costs: Mariner's CPU per page view, the first byte's time and the page's did not change beyond the noise, and the backend's CPU was the same on the light page, lower on the heavy one for the Go process (8.5% buffered, 7.8% in order) and the same for Laravel's PHP. With the system's buffers it costs more: raising them took 19% off the Go process's CPU per view on the light page buffered (in order no clear change) and 24 to 34% on the heavy one, and on the heavy page 3% (buffered) and 6% (in order) off PHP's, with Mariner's end alone. Linux not measured. Choose a socket for the reasons above, not for time.

**Keep the secret.** The file's mode keeps out the machine's other users; `SAIL_RENDER_SECRET` keeps out the other processes of those allowed in (a sidecar of the same group, a shell in the container), and the TCP port when there is one.

**Keep the port when the browser needs it.** The browser loads the islands' `src`, the CSS and the cargo from the server the islands' URLs name: with no `--render-origin`, this one. Give it `--port` as well as `--socket`, so it answers the browser (and Kubernetes' `httpGet` probes, which cannot reach a socket) on TCP and the backend on the socket. With `--render-origin` pointing at a host that serves the same dist dir (a CDN in front of another `sail serve`, a static host for a build without per-request cargo), the socket alone does, and the probes become `exec` probes with `curl --unix-socket` (when the image has curl).

In Kubernetes, the two containers of one pod share the socket through an `emptyDir` volume:

```yaml
spec:
  securityContext:
    # Every container's processes get this group, the volume is owned by it and setgid: the socket file Mariner
    # makes there is in this group, and its default mode 660 lets the backend connect and nobody else
    fsGroup: 2000
  volumes:
    - name: mariner-socket
      emptyDir: {}
  containers:
    - name: mariner
      image: registry.example.com/mariner:1.4.2
      command: ['npx', 'sail', 'serve']
      args:
        - --rootBase=mfe
        - --render
        - --socket=/run/mariner/mariner.sock
        - --port=3000
        - --hostname=0.0.0.0
      securityContext: { runAsUser: 1000 }
      env:
        - name: SAIL_RENDER_SECRET
          valueFrom: { secretKeyRef: { name: mariner, key: render-secret } }
      volumeMounts:
        - { name: mariner-socket, mountPath: /run/mariner }
      ports:
        - containerPort: 3000 # the browser's: the apps' modules, CSS and cargo
      readinessProbe:
        httpGet: { path: /mfe/_mariner/ready, port: 3000 }
        periodSeconds: 2
    - name: backend
      image: registry.example.com/shop:2.0.0
      securityContext: { runAsUser: 1001 }
      env:
        - name: MARINER_RENDER_URL
          value: http://localhost/mfe/_mariner/render
        - name: MARINER_RENDER_SOCKET
          value: /run/mariner/mariner.sock
        - name: MARINER_RENDER_SECRET
          valueFrom: { secretKeyRef: { name: mariner, key: render-secret } }
      volumeMounts:
        - { name: mariner-socket, mountPath: /run/mariner }
```

The mode and the owner:

- **Two users, one group** (above): keep the default `660`, and give both containers the group (`fsGroup`, or `runAsGroup`/`supplementalGroups`). Never `666`: any process in the pod could then call.
- **One user** for both containers (the same `runAsUser`): `--socket-mode 600`.
- **A directory of its own.** The socket's directory decides who may reach the file at all: a volume mounted only into the two containers, or on a VM a directory such as `/run/mariner` owned by Mariner's user and the backend's group (`750`). Not `/tmp`, where any user may create a socket of that name first and answer the backend's calls.
- **One server per path.** A second server on a path where one answers refuses to start, and a file that is not a socket is never removed; a socket a killed server left behind is replaced, with a line saying so. On exit the server removes its file, so a restarted container starts clean.

The backend waits for the socket as for a port: until Mariner listens, its calls fail and the islands mount in the browser. To start Mariner first, make it a native sidecar (Kubernetes 1.29 and later): an `initContainers` entry with `restartPolicy: Always` and a `startupProbe` on `/mfe/_mariner/health`, which the backend's container waits for. Otherwise the first page views fall back.

## Cargo from the backend

The backend often has an app's data already: the signed-in visitor, their cart, the product the page is about. Instead of a `cargo.ts` that fetches it again, give it in the render call: `cargo`, one JSON value per app for the page view (experimental, as all of server rendering).

```json
{
  "islands": [
    { "app": "account", "id": "account-1" },
    { "app": "catalog", "id": "catalog-1", "props": { "category": "compasses" } }
  ],
  "cargo": { "account": { "name": "Ada", "plan": "pro" } },
  "request": { "url": "https://www.example.com/shop" }
}
```

In process it is the same input: `renderer.renderIslands({ islands, cargo: { account: user } })`.

**Which value an app renders with**: the call's, else the one the `context` carries (an earlier call of the page view gave it, or ran it), else a run of its cargo. An app given a value runs no cargo (`onCargoRun` is not called for it), and the value is what its `useCargo()` returns on the server and, from the embedded script, in the browser.

**By the app's [cargo mode](./cargo#cargo-modes)**:

| Mode                 | Given a value                                                                                  | Given none                                         |
| -------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `runtime`, `inline`  | Rendered with it in place of a run; embedded in the head, carried in the `context`; `no-store` | Its cargo runs, as before                          |
| `page`               | Rendered with it; embedded, carried; `no-store`                                                | The context's value, else `null`; nothing embedded |
| `build`, or no cargo | Refused: its islands fail (below), the other apps render                                       | Its built data (`build`), or `null`                |

A refused app's islands come back with `error` (`{app} cannot take the call's cargo: its cargo is built into its code (cargo mode build); a call's cargo needs cargo mode page, runtime or inline`, or `… it has no cargo; …`), no `html`, `src` still pinned and nothing embedded for it: they mount in the browser with the data the app was built with. A key for an app the call has no island of, or one the service cannot render (unknown, no `ssr`), is ignored: neither carried nor embedded.

**The input is checked** (a `TypeError` in process, `400` over HTTP): `cargo` is a plain object, its keys apps' names (no space, `/`, `?` or `#`), its values JSON that comes back as it was: a function, a symbol, `NaN` or `Infinity`, a `Date`, a `Map` or another class's instance, a cycle are refused (`cargo.account: JSON only (plan.since is not)`). `undefined` is no value (the app falls back to the context or a run); `null` is a value.

### Cargo mode `page`

An app whose data always comes from the page sets `cargo: { mode: 'page' }` in its `mariner.config` (or is built with `--cargo page`) and needs no `cargo.ts`. The build bakes no data and writes no `cargo.mjs` (`cargo-data.js` is a `404`; the manifest says `cargo: 'page'`); its `useCargo()` is, on the server, the page view's value (the call's, else the context's, else `null`), and in the browser the page's embedded script, else `null`, never an import. `sail build` lists those apps (`cargo from the page: account (…)`), and `sail serve --preview` gives them `null` (its panel says the cargo comes from the page).

A `cargo.ts` next to a `page` app is **sample data for `sail dev`**: dev runs it for a page that embeds no cargo (the preview pages, a host page without the script), so the app shows something while you work on it. Builds ignore it. `sail doctor` lists the `page` apps of a build and notes the samples.

### In the page, in the clear

The value is embedded in the page's head as JSON (`<script type="application/json" data-mariner="cargo" data-app="account">`): anyone who loads the page can read it, and so can every script on the page. Give an app what its browser code may see, never a secret, a token or another visitor's data.

The browser reads the first such script for the app, once, when the app's code loads: one script per app, in the head, before the islands. Give an app the same value in every call of a page view: its head part (and its cargo script) comes once, with the first call that has it, so a later call's other value would render HTML the browser hydrates with the first value.

### Client-only islands and the embedded script

A `page` app reads the script whether or not it is server-rendered: an island the service does not render (no `ssr`, a page whose backend calls no render service, a failed call) gets its cargo from the same script, which the backend writes itself when no answer's head brought it: `embeddedCargo(app, data, nonce?)` from [`mariner-fe/server`](/api/server#embeddedcargo) writes it as the service does (the JSON's `<`, U+2028 and U+2029 escaped, so it never ends the script; the app's name escaped; the CSP nonce). An `ssr` app with `runtime` or `inline` cargo reads it first too, before its mode's delivery; an app without `ssr` in those modes never reads it.

A page that has the script already (the backend wrote it before calling) sends the app in the call's `embedded` (`"embedded": ["account"]`, with its value in `cargo`): the head part then leaves the app's cargo script out, so the page keeps one. [Mariner in front of the site](./proxy) does this with the scripts it finds in the page.

### Cache

A call that gives an app a value answers `no-store`, as per-request cargo does: the page is the visitor's. A `page` app given nothing makes the page no less cacheable. If your backend caches pages it gives cargo to, the cache key must hold what the cargo depends on, as for any page that embeds a visitor's data.

`sail dev`'s endpoint and the streamed calls (NDJSON) follow the same rules; the early head (the start line) is unchanged, as it runs no cargo. The [Laravel package](./laravel#cargo-from-the-backend) sends it with `Mariner::cargo()` and writes the scripts no answer brought.

## Caching per microfrontend

An app's islands can have their renders kept by the render service (experimental): the next page view that gives an island the same inputs gets the kept HTML instead of a new render. Most of a server-rendered page's CPU is the apps' own renders, so a kept island costs a lookup instead. Mariner cannot see everything a render reads, so each app opts in with its policy:

```ts
// catalog/mariner.config.ts
export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: { cache: { maxAge: 300, vary: { headers: ['accept-language'], cookies: ['region'] } } },
  plugins: [vue()],
})
```

- **`maxAge`**: how long a render is kept, in seconds (default 60). **`vary`**: the request headers and cookies the render reads (default none). `ssr: { cache: true }` takes both defaults; `ssr: true` and `ssr: {}` keep nothing
- **The release's policy**: the build writes it into the manifest (`"ssr": { …, "cache": { "maxAge": 300, "vary": { "headers": ["accept-language"], "cookies": ["region"] } } }`: header names lower case, names sorted), so a rollback brings its own back. `sail doctor` lists the apps that keep their renders, and warns when a build has another policy than the config (rebuild it)

**The key** is everything Mariner gives the render: the server module (so the release: a deploy, a rollback, a canary's side or an override never share a render), the island's props and `id`, the page's origin, the app's cargo value in the page view (`runtime` and `inline` cargo still runs per page view; only the render is skipped when its value repeats), the app's Lighthouse state and the beacons the import map notes, the Pinia state the context carried, for an app with routes (its manifest has `helm`) the page's path and query, the base and the app's Helm data (its loaders still run per page view), and the headers and cookies `vary` names. In each process the key is that JSON text itself, never a hash of it: two inputs never share a render. In a [store shared between processes](#a-store-shared-between-processes) it is the SHA-256 of the same text, so no cookie's or header's value is written there.

**What the render sees** is only what the key holds: its `context.request` has the page's origin as its URL (with the path and query for an app with routes) and only the headers and cookies `vary` names, so a read of anything else finds nothing instead of keeping one visitor's HTML for the next. What Mariner cannot narrow is the app's to keep out of its render: module-scope state, a `fetch` inside the render, `Date.now()`, `Math.random()`. `maxAge` bounds what slips through, and `sail dev` checks for it (below). The renders see the narrowed request whether or not the server keeps them, so an app renders alike with the cache on or off.

**A kept render is replayed**: its HTML, its head tags, what it wrote and read in Lighthouse and its Pinia state go into the page view as if the island had rendered there, so the HTML, the head part (the state and Pinia scripts), `context` and `Cache-Control` are what a render would have given. The island's answer says `"cached": true` (in the JSON, the NDJSON lines and the preview panel's `server-rendered in 1 ms (kept)`). Page views asking for the same render at once wait for one render. **Never kept**: a render that failed, timed out or redirected; props or state that are not JSON; an island of an app whose pinia is made at module scope and shared by its renders; an app that read a route while its manifest has no `helm` (a route handle of another app: its render depends on the URL its key does not hold).

**A call opts out** with `"cache": false` in its input (`renderIslands({ islands, cache: false })`): nothing looked up or kept, and its renders see the whole request. For a page behind a login, or to compare.

**The cache** is the render service's own, in each process: 64 MiB of records by default (`RENDER_CACHE_SIZE`; each `--workers` process its own), the least recently used dropped past it. Size it, or turn it off (the narrowed request stays):

| Where                                         | Option                                                                                                              |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `sail serve --render`, `--proxy`, `--preview` | `--render-cache <size>` (`SAIL_RENDER_CACHE`): `64m`, `512k`, `1g`, a number of bytes, or `off`                     |
| `createMarinerHandler`                        | `renderCache: false \| { maxSize }`                                                                                 |
| `createMarinerRenderer`                       | `cache: false \| { maxSize }`                                                                                       |
| [The Nitro module](./nitro#server-rendering)  | `renderCache: false \| { maxSize }` (8 MiB on the presets whose server does not listen itself: serverless and edge) |

`renderer.cacheStats()` and `handler.renderCacheStats()` give `{ hits, misses, entries, size, maxSize }` (undefined with the cache off; with a store, its counts as `store`).

### A store shared between processes

Each process keeps its own renders, so with several (`--workers`, several servers behind a load balancer, render threads) an island is rendered once per process before every process has it. A store shared between them (experimental) fills that gap: a process asks it when it has no render of its own for an island, replays a record another process wrote as its own kept render (the same HTML, byte for byte, the same head part, Lighthouse and Pinia state) and keeps it in the process too; a render is written to both. The store is [unstorage](https://unstorage.unjs.io)'s (an optional peer of mariner-fe, 1.17 or 2; Redis through `ioredis`):

```bash
npm install unstorage ioredis
sail serve --render --workers 4 --cache-store redis://cache.internal:6379
```

| Where                                         | Option                                                                                                                                                                                                                                                          |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sail serve --render`, `--proxy`, `--preview` | `--cache-store <spec>` (`SAIL_CACHE_STORE`): `redis://host:port` (`rediss://`; a user, password and database as ioredis takes them) or `fs:<dir>` (one machine); each worker its own connection; with `--proxy` the [whole pages](./proxy#whole-pages-kept) too |
| `createMarinerHandler`                        | `renderCache: { store }`: an unstorage storage (`createStorage({ driver })`), or a spec                                                                                                                                                                         |
| `createMarinerRenderer`                       | `cache: { store }`: the same; with `threads` a spec only (each thread makes its own store from it)                                                                                                                                                              |
| [The Nitro module](./nitro#server-rendering)  | `renderCache: { store: 'renders' }`: the name of a storage mount of the Nitro config (`storage: { renders: { driver: 'redis', url } }`)                                                                                                                         |
| [Next](./next), [Nuxt](./nuxt)                | `createMariner({ dist, cache: { store } })`; the Nuxt module's `cache: { store: 'redis://…' }` (a spec: its options go into the server build)                                                                                                                   |

- **Asked only on a miss**: the process's own records answer first, with no I/O; the store only when the process has none, then the render. A miss costs one round trip more than without a store
- **Keys and records**: `mariner:render:v1:{2 hex digits}:{62 more}`, the SHA-256 of the part's inputs (with the service's root base and origin), the island's `id` and its props: the same in every process. A record is JSON with its version and expiry, written with the app's `maxAge` as its time to live (Redis's `EX`); a record past its expiry, broken or of another version is a miss, in a store whose driver keeps no expiry too
- **Bounded**: a read waits 50 ms at most (`storeTimeout`, `STORE_TIMEOUT`), then the island renders; a write is not waited for (1 s at most, 64 in flight at most, more dropped); five failures in a row leave the store alone for 10 s at a time, one read then trying it again. One warning per problem. With Redis gone, the pages render as without a store
- **Its counts**: `cacheStats().store` and `renderCacheStats().store`: `{ hits, misses, failures, skipped, writes, dropped }`
- `sail doctor` checks `SAIL_CACHE_STORE`: the spec, unstorage (and ioredis) installed next to mariner-fe, the version, Redis answering, an app keeping its renders

**When it pays**: when an island's render costs more than a round trip to the store. On the bench's heavy page (two islands of about 25 ms of CPU each; 4 workers, 300 values of the props, `maxAge` 20 s), Redis cut Mariner's CPU per view by 38% (17.3 to 10.8 ms), the renders per view by 54% and the median view from 25 ms to 1.6 ms. On the light page (renders of about 0.1 ms) it gained nothing: the renders per view fell by 72%, but a store hit costs about what the render does, so Mariner's CPU did not change clearly (+3%, −0.2 to +6.5%), and with Redis's own the stack's grew by 5% and the median view from 0.74 to 0.82 ms. Give a store to a server whose apps render slowly; for apps whose renders are cheap, each process's own cache is enough.

**The trade-off: a slower tail**. On the same heavy page the 95th percentile grew by 16% (30 to 36 ms). A view that misses in its process asks the store first and renders only after the answer, and that answer waits behind the renders the worker is already running. Mariner keeps this on purpose. Asking the store and rendering at once would remove the wait, but every store hit would then render too, and saving those renders is the point of the store. A lower `storeTimeout` does not shorten this wait: the answer comes in time, and the worker is busy when it comes. Measure your own pages' tail before and after you turn the store on.

**In `sail dev`** nothing is kept (the sources change), but an app with `ssr: { cache }` renders with the narrowed request, as in production, and each island's render is compared with the last one for the same inputs: other HTML, head or state warns once per version of the app's code (`catalog: an island rendered other HTML or state than an earlier page view with the same inputs …`) and lists the app in the preview panel's errors as `catalog · server cache`. Render the same page twice to check an app before turning its cache on.

## The endpoint in `sail dev`

`sail dev` answers `POST /{rootBase}/_mariner/render` too, with the same JSON in and out, so the backend's helper works against it while you develop: point it at the dev server, and the pages your backend renders run the apps from their sources, with HMR. Its ready lines mark the `ssr` apps and name the endpoint (`_render   POST /cdn/_mariner/render`).

```bash
sail dev --rootBase cdn
curl -X POST http://localhost:3000/cdn/_mariner/render -H 'Content-Type: application/json' \
  -d '{ "islands": [{ "app": "catalog", "id": "catalog-1" }], "request": { "url": "http://localhost:8000/shop" } }'
```

```json
{
  "islands": [
    {
      "app": "catalog",
      "id": "catalog-1",
      "html": "<ul class=\"products\">…</ul>",
      "attributes": { "src": "http://localhost:3000/cdn/catalog/navigator.js", "ssr": "" },
      "ms": 9
    }
  ],
  "head": "<link rel=\"stylesheet\" href=\"http://localhost:3000/cdn/catalog/src/App.vue?vue&amp;type=style&amp;index=0&amp;lang.css\" data-mariner-css=\"catalog\" data-mariner-dev>\n<script type=\"application/json\" data-mariner=\"cargo\" data-app=\"catalog\">…</script>",
  "context": "eyJ2Ijox…",
  "cacheControl": "no-store",
  "cookies": []
}
```

What differs from `sail serve --render`:

- **The apps' sources**, each through its own Vite dev server's SSR environment, as [the preview pages](#in-the-dev-preview-pages) render them: an edit renders anew on the next call
- **No releases**: each island's `src` is the app's dev `navigator.js` (no pinning, no `?mariner_cargo=page`), and no island has a `release`
- **The head part** links the CSS modules the render imported, from the app's Vite server, marked `data-mariner-dev`; then each app's cargo once, then the renders' head tags. The page loads `sail dev`'s `importmap.js` first, as any page running dev apps does ([the dev import map](./dev-server#the-dev-import-map)), and that script removes an app's `data-mariner-dev` links once the app's first island mounted: its styles are then Vite's own `<style>`s, which CSS HMR updates. A build's CSS file link (no `data-mariner-dev`) is never removed
- **`context` carries the cargo values** and each app's Lighthouse state: a call with it runs no cargo for the apps it lists and leaves their head part out, as in production. A call's `cargo` ([from the backend](#cargo-from-the-backend)) wins over both; an app's mode is its `mariner.config`'s `cargo.mode` (else `build`, as `sail build` without `--cargo`), so set it there for an app the command line makes `runtime` or `inline`, or dev refuses its value. A `page` app given none gets the context's, else a run of its sample `cargo.ts`, else `null`. Lighthouse works as on a server: each app's graph per page view, its state script in the head, the beacons the running apps' sources define with a literal `initial` read as the import map notes them
- **`no-store` and no cookies**, always: no canary, no override
- **No secret**: `sail dev` reads no `SAIL_RENDER_SECRET` and ignores an `Authorization` header, so the helper's production settings work as they are. Keep the dev server off networks you do not trust
- **It always renders**: `sail dev --no-ssr` and a page's `?ssr=0` are the preview pages' switches, not the endpoint's. An app that is not running, one without `ssr: true` in its `mariner.config` and one whose render fails get `error` and keep their fallback (with `src` when the app runs: it mounts in the browser); a call takes at most 5 seconds

The checks and answers are `sail serve --render`'s: `405` with `Allow: POST` for another method, `413` past 2 MiB, `400` for a body that is not JSON, more than 64 islands or input it cannot take, and no CORS headers.

[The page endpoint](#a-whole-page-the-page-endpoint) is answered alike, at `POST /{rootBase}/_mariner/page`: a page posted whole (as JSON or piped, streamed too), its islands rendered from the sources with the dev URLs and links above, no secret, at most 5 seconds, no seed cookie.

`next dev` and `nuxt dev` find it by themselves: each `sail dev` notes its origin, root base and working directory in a file of the user's temp dir (`mariner-dev-{uid}/{pid}.json`, removed when it stops), and [`mariner-fe/next`](./next#in-development) and [`mariner-fe/nuxt`](./nuxt#in-development) in development render through the one nearest their own directory, with `importmap.js?island` as the page's runtime: the map, the preambles, then the island runtime.

## In the dev preview pages

`sail dev` renders the islands of `ssr` apps on the server in its [preview pages](./preview): the page arrives with each island holding the app's HTML, the island hydrates it, and the panel lists what rendered differently. The quickest loop for finding hydration mismatches: save, reload, read the panel.

```
http://localhost:3000/_preview/catalog               rendered on the server, then hydrated
http://localhost:3000/_preview/catalog?ssr=0         rendered in the browser only
http://localhost:3000/_preview/catalog?instances=2   two islands of the app, one page view
```

- **On by default** for every app with `ssr: true`. `sail dev --no-ssr` (or `SAIL_SSR=0`) turns it off; a page's `?ssr=0` or `?ssr=1` overrides that, and the panel's toggle reloads the page the other way. Apps without `ssr: true` preview as before, and nothing changes for host pages outside the preview pages
- **Through the app's own Vite dev server**, in its SSR environment (Vite's module runner), resolved as the server build resolves it: the adapters' server entries, the app's facades of Lighthouse and Helm, `useCargo()` a call that reads the page view's cargo. Dependencies are Node's own (Vite's default for a server), except `mariner-fe`, vue-router and Pinia, whose imports go through that resolution (the router and the pinia per page view); the build's `react-dom/client` stub is React's own module in dev, which the server never calls. An edit renders anew on the next page load
- **One page view, one render context**: each app's cargo runs once for the page, and every island of the app renders with it (`runRender({ cargo })`). The head embeds each app's cargo once, and the browser reads it: the cargo runs once per page view, not again in the browser. Each app's [Lighthouse state](#lighthouse-on-the-server) is in the head too
- **Styled before any JS runs**: the CSS modules the server render imported are linked from the app's Vite server (`<link rel="stylesheet" data-mariner-css="{app}" data-mariner-dev>`, which Vite answers with the CSS). Once the app runs in the browser, the panel (and `importmap.js`) removes those links: the app's styles are then Vite's own `<style>`s, which CSS HMR updates as always
- **Asset URLs** are on the dev server's origin (Vite's `server.origin`), the same in the server's HTML and in the browser
- **A render that fails**, or a page view that takes longer than 5 seconds, leaves the island its fallback: the app mounts in the browser, and the panel lists why. Neither the page nor the dev server goes down
- **Routed apps**: Helm's `defineRoutes` tables, vue-router, React Router and TanStack Router for React render on the server. An app whose server render fails on another router (TanStack Router for Solid or Vue: no `window` on the server) mounts in the browser, and the panel says so
- **Apps that keep their renders** (`ssr: { cache }`): rendered with the request a build's render service gives them, and checked for renders that differ for the same inputs ([above](#caching-per-microfrontend))

The [panel](./preview#server-rendering) shows each instance as server-rendered (with the render's time), then hydrated or mounted, with the `hydrate` measure among its times; a server render's failure and every hydration mismatch are in its error list, the mismatches labelled as such. `sail serve --preview` renders a build's previews the same way, with the build's server modules through the render service ([Preview pages](./preview#server-rendering)): each island pinned to its release, the canary seed drawn as for a page.

## What is left

Left: a helper for each of the Islands guide's other template engines over the endpoint (Twig, Razor, Django, Jinja/Flask, Rails; Laravel's is done: [Laravel](./laravel)). React's HTML streams into its island on pages written in order ([React's HTML in parts](#react-s-html-in-parts)); other pages get it whole. Mariner in front of the site ([`sail serve --proxy`](./proxy), [`sail dev --proxy`](./proxy#in-development-sail-dev-proxy) and the [Nitro module](./nitro#mariner-in-front-of-the-page)'s `proxy`: buffered, in order and in any order) keeps pages [whole](./proxy#whole-pages-kept) in each process and, with a store, between processes, a streamed one once it has gone out. See the [roadmap](https://github.com/xenossolitarius/mariner/blob/main/ROADMAP.md) (step 7).

Limits today:

- An `ssr` app importing another gets that app's exports from the other app's own server module: framework objects come from its framework copy, a dynamic import's `default` is the namespace, `export *` from it is refused ([above](#an-app-importing-another)). And when another app imports an `ssr` app in the browser, the page's import map names `navigator.js`, not the island's pinned module: that app gets a second instance of the module
- Helm renders `defineRoutes` tables, vue-router, React Router and TanStack Router for React on the server ([above](#helm-on-the-server)); React Router's middleware and `patchRoutesOnNavigation` do not run there ([React Router](#react-router-on-the-server)), and its actions only for a form, where you turn them on ([Forms and actions](#forms-and-actions)), nor TanStack Start's server functions or deferred data ([TanStack Router](#tanstack-router-on-the-server)). A redirect while rendering redirects a buffered page only when you ask for it ([An island's redirect](#an-island-s-redirect)), and never a streamed one. Lighthouse has a graph per app and page view ([above](#lighthouse-on-the-server)), and an `emit` during a render reaches only that render's listeners (it is not replayed in the browser); a module-scope `effect` runs once in the process, outside every page view: effects are browser work
- A page that adds state scripts itself after the Lighthouse core started is not read (a [streamed result](#streamed-pages)'s are handed to it)
- The render origin is per process: one renderer, one origin for the apps' assets
- `createMarinerRenderer` reads a dist dir on disk (or `files` with loaders you give it); the [Nitro module](./nitro#server-rendering) bundles the server modules into its server build (with `render` or `proxy`): a new release of an `ssr` app needs a new server build
- An `inline` app's cargo runs twice for a page you render yourself with `runRender` (once for the page, once more in `navigator.js`, whose value the browser then ignores) unless the island's `src` carries `?mariner_cargo=page`, as the render service's does
- Vue reports hydration mismatches only in development builds; React reports each one it recovers from (`mariner:error` with `phase: 'hydrate'`, `info: 'mismatch'`); Preact an element it has to create, Svelte HTML it throws away to render the app again, both correcting other text quietly (Svelte another `{#if}` branch too); Solid a server node it did not claim once its hydration ended, or a hydration that threw, the app rendered again in its place, and its renders write none of Solid's serialized data: what a component awaited on the server it computes again while hydrating; Lit a structure it cannot take (another template or tag, an update that throws while hydrating), the app rendered again in its place, while a value that differs it keeps as the server wrote it, without a word, until the element updates. Lit's server rendering is `@lit-labs/ssr`, a Lit Labs package, experimental in its own right; its DOM shim (a global `customElements` among others) is installed in the whole server process, so an element's tag is defined once per process ([the Lit guide](./lit#the-element-is-defined-once-per-page))
