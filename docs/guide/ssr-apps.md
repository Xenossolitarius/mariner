# Preparing an App

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

What an app needs to render on a server, whichever [setup](./server-rendering#pick-a-setup) renders it: `ssr: true`, code that does not touch the browser while it renders, and data that is the same on both sides.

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

`ssr` is a boolean, or an object that also says more: `cache` lets the render service keep the app's renders ([Caching per microfrontend](./ssr-caching)), and `prerender` lists what `sail build --prerender` writes as files ([Prerendering](./prerendering)). Vite's own `ssr` options go in `environments.ssr`. With it, `sail build` builds the app twice, in the same task: its server module first, then its browser build as always. An app without it builds exactly as before.

A new app starts this way with `sail create --ssr` (Vue, React, Preact, Svelte, Solid, Lit and plain JavaScript; the guided `sail create` asks): its `mariner.config` says `ssr: true`, and its component renders the same on the server and in the browser (a plain app's navigator has its own `render` and `hydrate`, [below](#plain-javascript-apps)) ([`sail create`](../api/cli#sail-create)). `sail doctor` checks what the server build would refuse before you build (an `ssr` that is neither a boolean nor `{ cache, prerender }`, an import of another app, a Preact app without `preact-render-to-string`, a Svelte app older than 5.20, a Solid app before Solid 2 or without `@solidjs/web`, a Lit app without `@lit-labs/ssr`; a warning for a Solid app whose plugin is made without `{ ssr: true }`) and a build made before `ssr: true` ([`sail doctor`](../api/cli#sail-doctor)).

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

- **One self-contained ES module.** Vue, React, Preact, Svelte, Solid or Lit, mariner-fe (Lighthouse and Helm behind the app's own facades, as in the browser) and every other dependency are bundled, dynamic imports inlined. The dist dir is what you deploy (a static host, the Nitro module's bundle, the edge) and has no `node_modules`, so the module imports nothing: only Node's own modules (`node:fs`) stay imports. A CommonJS package that requires one of them works too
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

Apps without `ssr` get their cargo as before. The backend can also give an app's cargo itself, in the render call, instead of a run: [Cargo from the backend](./ssr-cargo).

## Rendered and client-only islands on one page

`ssr` belongs to an island, not to the page: one page can hold islands the server rendered and client-only ones, of apps built with or without `ssr: true`. Send only the `ssr` islands to the render call. If a call names an island whose app has no server module, only that island fails (`{app} has no server module`) and mounts in the browser; the others render. When one app has both kinds of island on a page:

- **Its CSS comes once.** The rendered island's `link[data-mariner-css]` styles both islands, and the app's code injects no `<style>`.
- **Its cargo comes once.** The client-only island reads the page view's embedded script too and fetches no `cargo-data.js`. An app without `ssr: true` gets its cargo by its mode, as before.
- **Its code loads once, if the page loads the build's `importmap.js`.** The map points the app's `navigator.js` at the module of the release the request runs, which is the module the rendered island's pinned `src` names.

[Lighthouse](./ssr-state-and-routes#lighthouse-on-the-server) and [Helm](./ssr-state-and-routes#helm-on-the-server) work across both kinds. On the server, a rendered island sees a client-only app's beacon at the literal `initial` the manifests note. Its links to that app's routes use the patterns the manifests note. Once hydrated, the island follows the page's value, with no mismatch.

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
- **Lighthouse**: the importing app's render sees the imported app's beacons as it sees any other app's, at their noted `initial`, never written ([each microfrontend renders alone](./ssr-state-and-routes#lighthouse-on-the-server))
- **A static host** serves `navigator.js` live: the browser's import of `navigator:cart` loads the live release, while the render may have chosen another (a canary, an override). `sail serve`, the Nitro module and their import maps answer with the request's choice
- **Two copies in the browser**: the page's import map names an app's `navigator.js`, not the module an island of that app is pinned to. When one app imports another that also has a rendered island on the page, the browser loads that app's module twice, each with its own module state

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

## In the dev preview pages

`sail dev` renders the islands of `ssr` apps on the server in its [preview pages](./preview): the page arrives with each island holding the app's HTML, the island hydrates it, and the panel lists what rendered differently. The quickest loop for finding hydration mismatches: save, reload, read the panel.

```
http://localhost:3000/_preview/catalog               rendered on the server, then hydrated
http://localhost:3000/_preview/catalog?ssr=0         rendered in the browser only
http://localhost:3000/_preview/catalog?instances=2   two islands of the app, one page view
```

- **On by default** for every app with `ssr: true`. `sail dev --no-ssr` (or `SAIL_SSR=0`) turns it off; a page's `?ssr=0` or `?ssr=1` overrides that, and the panel's toggle reloads the page the other way. Apps without `ssr: true` preview as before, and nothing changes for host pages outside the preview pages
- **Through the app's own Vite dev server**, in its SSR environment (Vite's module runner), resolved as the server build resolves it: the adapters' server entries, the app's facades of Lighthouse and Helm, `useCargo()` a call that reads the page view's cargo. Dependencies are Node's own (Vite's default for a server), except `mariner-fe`, vue-router and Pinia, whose imports go through that resolution (the router and the pinia per page view); the build's `react-dom/client` stub is React's own module in dev, which the server never calls. An edit renders anew on the next page load
- **One page view, one render context**: each app's cargo runs once for the page, and every island of the app renders with it (`runRender({ cargo })`). The head embeds each app's cargo once, and the browser reads it: the cargo runs once per page view, not again in the browser. Each app's [Lighthouse state](./ssr-state-and-routes#lighthouse-on-the-server) is in the head too
- **Styled before any JS runs**: the CSS modules the server render imported are linked from the app's Vite server (`<link rel="stylesheet" data-mariner-css="{app}" data-mariner-dev>`, which Vite answers with the CSS). Once the app runs in the browser, the panel (and `importmap.js`) removes those links: the app's styles are then Vite's own `<style>`s, which CSS HMR updates as always
- **Asset URLs** are on the dev server's origin (Vite's `server.origin`), the same in the server's HTML and in the browser
- **A render that fails**, or a page view that takes longer than 5 seconds, leaves the island its fallback: the app mounts in the browser, and the panel lists why. Neither the page nor the dev server goes down
- **Routed apps**: Helm's `defineRoutes` tables, vue-router, React Router and TanStack Router for React render on the server. An app whose server render fails on another router (TanStack Router for Solid or Vue: no `window` on the server) mounts in the browser, and the panel says so
- **Apps that keep their renders** (`ssr: { cache }`): rendered with the request a build's render service gives them, and checked for renders that differ for the same inputs ([Caching per Microfrontend](./ssr-caching))

The [panel](./preview#server-rendering) shows each instance as server-rendered (with the render's time), then hydrated or mounted, with the `hydrate` measure among its times; a server render's failure and every hydration mismatch are in its error list, the mismatches labelled as such. `sail serve --preview` renders a build's previews the same way, with the build's server modules through the render service ([Preview pages](./preview#server-rendering)): each island pinned to its release, the canary seed drawn as for a page.

## Hydration mismatches

When the server's HTML and the app's first render in the browser differ, the app still runs. What you hear of it depends on the framework. Each report is a `mariner:error` event with `phase: 'hydrate'` and `info: 'mismatch'`, and a line in the preview panel:

| Framework | Reports                                                                                         | Corrects without a word                                                              |
| --------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Vue       | Every mismatch, in development builds only                                                      | Every mismatch, in production builds                                                 |
| React     | Each one it recovers from                                                                       |                                                                                      |
| Preact    | An element it has to create                                                                     | Other text                                                                           |
| Svelte    | HTML it throws away to render the app again                                                     | Other text, another `{#if}` branch                                                   |
| Solid     | A server node left unclaimed, or a hydration that threw: the app is rendered again in its place |                                                                                      |
| Lit       | A structure it cannot take (another template or tag): the app is rendered again in its place    | Nothing: a value that differs stays as the server wrote it until the element updates |

Two more things to know:

- **Solid** sends none of its serialized data: what a component awaited on the server, it computes again while hydrating.
- **Lit** renders with `@lit-labs/ssr`, a Lit Labs package that is experimental in its own right. It installs a DOM shim in the whole server process (a global `customElements` among others), so an element's tag is defined once per process ([the Lit guide](./lit#the-element-is-defined-once-per-page)).
