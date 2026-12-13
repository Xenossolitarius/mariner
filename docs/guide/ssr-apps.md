# Preparing an App

To render an app on a server, its build makes a second version of it: one that writes HTML where there is no browser. You ask for it with `ssr: true` in the app's config. Your `navigator.ts`, the small file that starts the app, stays as it is.

<Diagram label="sail build makes two modules from the catalog: one for the server, which writes the app’s HTML, and one for the browser, which takes that HTML over.">
  <Flow>
    <Box kind="catalog" title="catalog" note="your code, once" />
    <Arrow label="sail build" />
    <div class="m-column">
      <Box kind="mariner" title="Server module" note="writes the HTML" />
      <Box kind="mariner" title="Browser module" note="takes it over" />
    </div>
    <Arrow />
    <PageSketch header="none" catalog="html" orders="none" />
  </Flow>
</Diagram>

::: code-group

```ts [Vue]
// catalog/mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import vue from '@vitejs/plugin-vue'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: true,
  plugins: [vue()],
})
```

```ts [React]
// catalog/mariner.config.ts
import { defineMarinerConfig } from 'mariner-fe'
import react from '@vitejs/plugin-react'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: true,
  plugins: [react()],
})
```

```ts [Preact]
// catalog/mariner.config.ts (install preact-render-to-string too)
import { defineMarinerConfig } from 'mariner-fe'
import preact from '@preact/preset-vite'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: true,
  plugins: [preact()],
})
```

```ts [Svelte]
// catalog/mariner.config.ts (Svelte 5.20 or later)
import { defineMarinerConfig } from 'mariner-fe'
import { svelte } from '@sveltejs/vite-plugin-svelte'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: true,
  plugins: [svelte()],
})
```

```ts [Solid]
// catalog/mariner.config.ts (Solid 2, with @solidjs/web)
import { defineMarinerConfig } from 'mariner-fe'
import solid from '@solidjs/vite-plugin'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: true,
  plugins: [solid({ ssr: true })], // Solid's plugin asks for it too
})
```

```ts [Lit]
// catalog/mariner.config.ts (install @lit-labs/ssr too)
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: true,
})
```

```ts [Plain JavaScript]
// catalog/mariner.config.ts (the navigator needs a render of its own: see below)
import { defineMarinerConfig } from 'mariner-fe'

export default defineMarinerConfig({
  mariner: 'catalog',
  ssr: true,
})
```

:::

That is all most apps need. Which server then renders the app is up to [your setup](./server-rendering#pick-a-setup).

::: warning Experimental
Server rendering is experimental: what is here may change in a minor release.
:::

## `ssr: true` and the Server Build

With `ssr: true`, `sail build` builds the app twice, in the same task: first its server module, then its browser build as always. An app without it builds exactly as before.

A new app can start this way. Its component renders the same on the server and in the browser:

```bash
sail create catalog --framework vue --ssr --yes
```

It works for Vue, React, Preact, Svelte, Solid, Lit and [plain JavaScript](#plain-javascript-apps), and the guided `sail create` asks for it ([`sail create`](../api/cli/create)).

Before you build, let `sail doctor` look at the app. It finds what the server build would refuse, such as a missing package, and a build made before you set `ssr: true` ([what it checks](#what-sail-doctor-checks)).

`ssr` can also be an object that says more:

- `cache` lets Mariner keep the app's renders and use them again ([Caching per Microfrontend](./ssr-caching)).
- `prerender` lists what `sail build --prerender` writes as files ([Prerendering](./prerendering)).

Vite's own `ssr` options go in `environments.ssr`.

## Code That Runs Without a Browser

On the server there is no `window`, `document` or `localStorage`. Code that needs them waits until the app is in the browser. Every framework has a place for that:

::: code-group

```vue [Vue]
<script setup lang="ts">
import { onMounted, ref } from 'vue'

const width = ref<number>()
// Runs in the browser only
onMounted(() => {
  width.value = window.innerWidth
})
</script>
```

```tsx [React]
import { useEffect, useState } from 'react'

export const App = () => {
  const [width, setWidth] = useState<number>()
  // Runs in the browser only
  useEffect(() => setWidth(window.innerWidth), [])
  return <p>{width}</p>
}
```

:::

Two rules follow:

- **The first render must come out the same on both sides.** The browser starts from the server's HTML, so the current time, a random number or the window's size in it make the two differ. Put them in after the app has started, as above.
- **Code at the top of a file runs on the server too**, once for the whole process and not once per visitor. Do not touch the browser there, and keep nothing about one visitor in it.

## Cargo: One Page View, One Value

[Cargo](./cargo) is the data an app fetches on the server. For a server-rendered app it is decided once per page view. The server renders with it, the page carries it, and the browser starts with the same value, so the two always match:

```html
<script type="application/json" data-mariner="cargo" data-app="catalog">
  { "products": ["Compass"] }
</script>
```

Mariner writes this script into the page's head. You do one thing: call `useCargo()` inside a component, where the app renders, and not at the top of a file. A server runs the top of a file once for all visitors. `sail build` warns about such a call (`ssr-cargo`).

Your backend can also [give an app its cargo](./ssr-cargo). How each cargo mode behaves here: [How the Cargo Travels](#how-the-cargo-travels).

## In the Dev Preview Pages

The quickest way to see an app render on a server needs no backend. `sail dev` does it in the app's [preview page](./preview): the page arrives with the app's HTML, the browser takes it over, and the panel lists what the two did differently. Save, reload, read the panel.

```
http://localhost:3000/_preview/catalog               rendered on the server, then hydrated
http://localhost:3000/_preview/catalog?ssr=0         rendered in the browser only
http://localhost:3000/_preview/catalog?instances=2   two islands of the app, one page view
```

This is on for every app with `ssr: true`. `sail dev --no-ssr` (or `SAIL_SSR=0`) turns it off. The panel has a switch that reloads the page the other way, and `?ssr=0` or `?ssr=1` in the URL wins over both.

A render that fails does not break the page: the app starts in the browser and the panel says why. More: [Preview Pages in Detail](#preview-pages-in-detail).

## Hydration Mismatches

A **mismatch** is when the server's HTML and the app's first render in the browser differ. The app still runs. What you hear of it depends on the framework. Each report is a `mariner:error` event with `phase: 'hydrate'` and `info: 'mismatch'`, and a line in the preview panel:

| Framework | Reports                                                                                         | Corrects without a word                                                              |
| --------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Vue       | Every mismatch, in development builds only                                                      | Every mismatch, in production builds                                                 |
| React     | Each one it recovers from                                                                       |                                                                                      |
| Preact    | An element it has to create                                                                     | Other text                                                                           |
| Svelte    | HTML it throws away to render the app again                                                     | Other text, another `{#if}` branch                                                   |
| Solid     | A server node left unclaimed, or a hydration that threw: the app is rendered again in its place |                                                                                      |
| Lit       | A structure it cannot take (another template or tag): the app is rendered again in its place    | Nothing: a value that differs stays as the server wrote it until the element updates |

Solid and Lit have [one more thing each](#solid-and-lit-on-the-server) to know.

## Rendered and Client-Only Islands on One Page

`ssr` belongs to an island, not to the page. One page can hold islands a server rendered and islands that start in the browser, of apps built with or without `ssr: true`. So you can move one app at a time.

If you call Mariner yourself, send only the `ssr` islands in the call. When a call names an app that has no server module, only that island fails (`{app} has no server module`) and mounts in the browser. The others render.

An app may have both kinds of island on one page too: [Both Kinds of Island of One App](#both-kinds-of-island-of-one-app).

## Plain JavaScript Apps

An app with no framework renders on the server too. Its navigator writes the two functions the adapters give the others: `render` returns the app's HTML as a string, and `hydrate` starts the app on that HTML in the browser.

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

`ssr: true` builds the server module from this same file. `render` builds strings and never touches the DOM. `hydrate`, `mount` and what they call may.

::: warning Escape every value
A template string escapes nothing. Put every prop, every cargo field and anything a visitor wrote through `escapeHtml(value)` before it becomes part of the HTML.
:::

`sail create my-app --framework vanilla --ssr` writes such an app, in TypeScript or JavaScript, with a button that counts its clicks so you can see hydration work. What each function gets and returns, and what `escapeHtml` covers: [Plain JavaScript in Detail](#plain-javascript-in-detail).

## Advanced

### What the Server Build Writes

The server module is one file in the dist dir, `{app}/server-[hash].mjs`. When the app's build makes maps, it has a sourcemap too. The app's build line names it (`built   catalog  71.4 kB  gz  28.0 kB   193 ms  ssr server-Bzonz9WV.mjs 208 kB`, the report's `server`), and so does the app's manifest:

```json
// catalog/mariner-manifest.json
{
  "ssr": { "server": "server-Bx3kQ9aP.mjs", "css": ["style-Dq1Lm0Za.css"] }
}
```

**One self-contained ES module.** The framework, mariner-fe and every other dependency are bundled into it, and dynamic imports are inlined. Lighthouse and Helm are in it behind the app's own facades, as in the browser. The dist dir is what you deploy (to a static host, the Nitro module's bundle or the edge) and it has no `node_modules`, so the module imports nothing except Node's own modules (`node:fs`). A CommonJS package that requires one of those works too.

**`.mjs`** makes it an ES module by its name. Node loads it as one whatever `package.json` is above the dist dir (none, or one without `"type": "module"`), with no warning.

**It runs on Node 22+, Bun, Deno and Workers.** It is built for a web worker target, with your dependencies' edge or browser builds (the `edge-light` condition, then `browser`; React's `server.edge.js`). Mariner adds no Node API to it. Your app's code may use one, at its own risk.

**`process.env` is as in the browser build.** The server module is the app's code, built for both sides alike. So `process.env.X` in it is what the browser build makes of it: `undefined`, or the build's value for `process.env.NODE_ENV`. It is never the server's environment, which would render HTML the browser cannot match (and Workers have no `process` without `nodejs_compat`). Read the server's environment in the app's [cargo](./cargo#environment-variables), which the page carries to the browser.

**Ids match.** Vue's and Svelte's scoped style ids, React's and Preact's `useId`, Svelte's `$props.id()` and Solid's hydration keys are the browser build's. An app in a [shared fleet](./fleets) gets its own server module, built from the fleet's root with the fleet's plugins, as the fleet's browser build is.

**Assets** are not written twice: the server build writes none. An asset's URL in the HTML must be the one the browser build computes (`new URL(file, import.meta.url)`, absolute), or the attribute differs. So the module puts the file's path (`/{rootBase}/{app}/logo-[hash].svg`) after an origin, the first of these that is set:

1. the one the renderer sets with `setRenderOrigin`: the origin the browser loads the apps from
2. the build's `--public-url`
3. nothing: the URL is root-relative, which may be an attribute mismatch

The origin is read when the module is first imported, so set it before.

**Imports of other apps** stay out of it. The module holds none of another app's code: see [An App Importing Another](#an-app-importing-another). The manifest's `ssr.imports` and `ssr.bundles` name those apps.

**Releases** keep the server module and the CSS file, which are in the manifest's `files`. `sail rollback` and `sail promote` put them back, and `sail link --prune` deletes them with their release. The link step leaves the server module as it is, since it imports no shared package.

::: tip Who may fetch a server module
`sail serve`, `createMarinerHandler` and the [Nitro module](./nitro) answer 404 for a server module and its map. The Nitro module leaves them out of its bundle, unless it renders (`render` or `proxy`): then they are code of its server build, and still never served. A static host serves them like any file. They hold the app's code, as `navigator.js` does, and never the cargo function: `cargo.mjs` is built apart, and only servers run it.
:::

#### The Adapter on the Server

Your `navigator.ts` is the same for both builds. The server build resolves the adapter it imports to the adapter's server entry: the same `create…Navigator` function, with `render`.

| Import                        | Server entry     | Renders with                                                                                              |
| ----------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------- |
| `mariner-fe/navigator/vue`    | `/vue/server`    | Vue's server renderer                                                                                     |
| `mariner-fe/navigator/react`  | `/react/server`  | React's `renderToReadableStream`                                                                          |
| `mariner-fe/navigator/preact` | `/preact/server` | `preact-render-to-string`, which the app installs                                                         |
| `mariner-fe/navigator/svelte` | `/svelte/server` | `svelte/server`. `svelte` itself resolves to its server build, and its components compile for the server  |
| `mariner-fe/navigator/solid`  | `/solid/server`  | `renderToStream`. `solid-js` and `@solidjs/web` are their server builds, the components compiled for them |
| `mariner-fe/navigator/lit`    | `/lit/server`    | `@lit-labs/ssr`, which the app installs. `lit-html` and `@lit/reactive-element` take their `node/` builds |

`react-dom/client` is replaced by a stub whose functions throw: the browser's renderer, half of a React module, never runs on a server.

#### What `sail doctor` Checks

[`sail doctor`](../api/cli/check#sail-doctor) fails an app for what the server build would refuse:

- an `ssr` that is neither a boolean nor `{ cache, prerender }`
- an import of an app without `ssr: true`, or an `export *` from another app ([why](#an-app-importing-another))
- a Preact app without `preact-render-to-string`
- a Svelte app older than 5.20
- a Solid app before Solid 2 or without `@solidjs/web`
- a Lit app without `@lit-labs/ssr`

It warns about a Solid app whose plugin is made without `{ ssr: true }`, and about a build made before `ssr: true`, or with another [cache policy](./ssr-caching).

### The CSS File

Built apps inject their CSS from their JavaScript, so a server's HTML would show unstyled until the code ran. An `ssr` app's build also writes its CSS as `{app}/style-[hash].css` (the manifest's `ssr.css`; none without CSS). The page links it once, however many islands the app has:

```html
<link rel="stylesheet" href="https://cdn.example.com/cdn/catalog/style-Dq1Lm0Za.css" data-mariner-css="catalog" />
```

The app's code still injects the CSS, so a client-only island of the app stays styled. On a page that has a `link[data-mariner-css="{app}"]` it does not, so the CSS is never there twice. The injected `<style>` keeps the page's [CSP nonce](./csp).

In a [shared fleet](./fleets#shared-mode), an `ssr` app's CSS file holds the CSS of all the code the app loads: its own, that of the chunks it shares with the fleet's other apps, and that of its lazy parts. On a page that links the file, only those chunks add nothing.

### How the Cargo Travels

**On the server**, `useCargo()` depends on the app's [cargo mode](./cargo#cargo-modes):

- `build`: the data the build ran, as in the browser.
- `runtime` and `inline`: the cargo of the render it runs in, read when it is called. `runRender({ cargo }, render)` from `mariner-fe/server` runs `render` with a page view's cargo, per app (an `AsyncLocalStorage`). Outside a render `useCargo()` is `null`.
- `page`: the value your backend gave ([Cargo From the Backend](./ssr-cargo#cargo-mode-page)).

A server evaluates a module once per process, which is why a call at a module's top level is wrong: `sail build` warns (`ssr-cargo`) about one in an `ssr` app with per-request cargo.

**In the page**, each app's cargo is there once, in the head, before the islands.

**In the browser**, an `ssr` app's `useCargo()` reads that script first. Only on a page without it does it take its mode's delivery: `runtime` loads `cargo-data.js` (with a dynamic import, so a server-rendered page never fetches it), and `inline` reads `navigator.js`'s constant. The island preloads no `cargo-data.js` for an app whose cargo the page embeds.

Apps without `ssr` get their cargo as before.

### Both Kinds of Island of One App

When one app has a server-rendered island and a client-only one on the same page:

- **Its CSS comes once.** The rendered island's `link[data-mariner-css]` styles both, and the app's code injects no `<style>`.
- **Its cargo comes once.** The client-only island reads the page view's embedded script too and fetches no `cargo-data.js`. An app without `ssr: true` gets its cargo by its mode, as before.
- **Its code loads once, if the page loads the build's `importmap.js`.** The map points the app's `navigator.js` at the module of the release the request runs, which is the module the rendered island's pinned `src` names.

[Lighthouse](./ssr-state-and-routes#lighthouse-on-the-server) and [Helm](./ssr-state-and-routes#helm-on-the-server) work across both kinds. On the server, a rendered island sees a client-only app's beacon at the literal `initial` the manifests note, and its links to that app's routes use the patterns the manifests note. Once hydrated, the island follows the page's value, with no mismatch.

### Islands Inside an App Are Client-Only

An app may render an island of another app among its own elements ([Islands Inside an App](./islands#islands-inside-an-app): `MarinerIsland` for the frameworks, `islandHtml` for plain JavaScript). The server renders that island with its fallback and nothing else. The app inside is never rendered on the server, even when it is built with `ssr: true`, and a render call never names it.

In the browser it starts as a client-only island while the app around it hydrates, and it keeps running through the outer app's renders. This is how an app shows another app. To call another app's exports while rendering, import them, as follows.

### An App Importing Another

An `ssr` app imports another app (`navigator:cart`) as it does in the browser, with named, default, namespace and dynamic imports. Its server module holds none of that app's code. Every use reads the other app's server module, of the release the page view chose for that app.

```ts
// cart/navigator.ts (ssr: true, runtime cargo)
export const itemCount = () => useCargo()?.items.length ?? 0

// header/src/Badge.vue (ssr: true)
<script setup lang="ts">
import { itemCount } from 'navigator:cart'
</script>
<template><span class="badge">{{ itemCount() }}</span></template>
```

The header's render calls cart's `itemCount`, which reads cart's cargo for the page view. In the browser the same import loads cart's `navigator.js`, which reads the cargo the page embedded.

**The imported app is part of the page view**, as if one of its islands were on the page:

- its release is chosen once, with the same canary side and override
- its cargo, when it is per request, runs once and is embedded in the head, where its code in the browser reads it
- its stylesheet is linked in the head, since the importing app's HTML may hold its markup
- the `context` carries all three to the page view's next call

When the page has islands of both, the imported app's own part gives them, once.

**It must render on the server too** (`ssr: true`). The render service loads its server module before the importing app's. Without one, the importing app's islands are left to the browser, with this `error`: `header imports navigator:cart, which the server cannot load for this page view: cart has no server module: build it with ssr: true`. [`sail doctor`](../api/cli/check#sail-doctor) says so before.

**An app of the same [shared fleet](./fleets)** is bundled instead, as the fleet's browser build bundles it. Its cargo is still the page view's.

**Promoting the imported app** (`sail promote cart v2`, a canary, an override) changes what the importing app renders, with no new build of it.

**At module scope**, outside every function, the code runs once per process, outside every page view. There it reads the other app's module the process loaded last. The render service loads the imported apps' modules first, unless they import the importing app back.

**In `sail dev`**, the imported app's navigator comes from its own Vite server (its SSR environment), and its cargo runs once per page view. Its CSS links in the head are named after the importing app, so they go once that app mounts, as its own do.

#### Limits of Such an Import

- **Framework objects** come from the other app's own copy of its framework. A Vue component, a React element or a pinia it exports was made by the Vue or React its server module bundles, not the importing app's. Import data and functions. Render another app's markup with its own `render`, or with an [island](#islands-inside-an-app-are-client-only).
- **A dynamic import's `default`** is the module's namespace (Rolldown's interop: the server build makes the import a CommonJS module that reads the page view's module). So `(await import('navigator:cart')).itemCount` works, and `.default` is not cart's default export. A static import's `default` is.
- **`export * from 'navigator:cart'`** fails the server build, naming the file. Re-export the names one by one (`export { itemCount } from 'navigator:cart'`).
- **Lighthouse**: the importing app's render sees the imported app's beacons as it sees any other app's, at their noted `initial`, never written ([each microfrontend renders alone](./ssr-state-and-routes#lighthouse-on-the-server)).
- **A static host** serves `navigator.js` live: the browser's import of `navigator:cart` loads the live release, while the render may have chosen another (a canary, an override). `sail serve`, the Nitro module and their import maps answer with the request's choice.
- **Two copies in the browser**: the page's import map names an app's `navigator.js`, not the module an island of that app is pinned to. When one app imports another that also has a rendered island on the page, the browser loads that app's module twice, each with its own module state.

### Plain JavaScript in Detail

**`render(props, context)`** resolves to `{ html, head? }`. The HTML goes into the island, and `head` (optional) into the page's head with the app's CSS link and cargo. It runs in the app's server module, once per island of a page view. Its `context` has the island's `id`, the page's `request` and the call's `signal`: a render that waits on something should stop when the signal aborts, which is the render service's timeout.

**`escapeHtml(value)`** from `mariner-fe/navigator` replaces `&`, `<`, `>`, `"` and `'` with `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;`. It takes any value (`String(value)`; `null` and `undefined` give `''`). The result is safe in an element's content and in a quoted attribute value, and nowhere else:

- not in an unquoted attribute, a tag or attribute name, or an event handler attribute
- not inside `<script>` or `<style>`
- an escaped URL is still a URL (`href="javascript:…"`): check the scheme yourself

It is the only helper. Mariner adds no template tag or virtual DOM.

**No DOM on the server.** The server module runs in Node, Bun, Deno or a worker: no `window`, `document`, `HTMLElement` or `localStorage`. A module's top level runs there too, once per process, so it must not touch the DOM either. It must not read the cargo (`sail build` warns `ssr-cargo`): call `useCargo()` inside the function that renders.

**`hydrate(target, props)`** gets the island's element holding `render`'s HTML for those props. It finds the nodes it needs, wires them up (listeners, state) and returns the handle `mount` returns (`{ update, unmount }`). It renders nothing: the nodes the server sent stay on the page, with a focused field, a selection and what a visitor typed before the code loaded. The browser reads the same cargo the server rendered with, so the nodes are what the app expects. When `hydrate` throws, the island reports `mariner-island:error` with `phase: 'hydrate'` and puts the server's HTML back as it came. A hand-written navigator measures nothing itself (the adapters' `mariner:{app}:hydrate`).

**Without `hydrate`** the island mounts over the server's HTML: `mount` runs as on any page, with that HTML as its fallback. The visitor sees the server's HTML until the code has loaded, then what `mount` renders in its place. Those are new nodes, so a focus or a selection in them is lost, and `mariner-island:mount` comes without `hydrated`. That is fine for an app that only displays. Give it `hydrate` when it is interactive.

**`mount`** is for a page the server did not render: a client-only island, or `navigator.mount()` from a script. Putting `render`'s HTML in with `innerHTML` is the shortest way. Under [Trusted Types](./csp#trusted-types) (`require-trusted-types-for 'script'`) it needs a policy. `sail create --framework vanilla --ssr` builds the same nodes with `createElement` instead (`src/app.ts`), with its HTML string in `src/html.ts`.

The playground's `buoy` is such an app in plain JavaScript, in the `ssr` fleet with tides and logbook (`pnpm client:ssr`).

### Preview Pages in Detail

- **Only the preview pages change.** Apps without `ssr: true` preview as before, and nothing changes for host pages outside the preview pages.
- **The app's own Vite dev server renders it**, in its SSR environment (Vite's module runner), resolved as the server build resolves it: the adapters' server entries, the app's facades of Lighthouse and Helm, and a `useCargo()` that reads the page view's cargo. An edit renders anew on the next page load.
- **Dependencies are Node's own** (Vite's default for a server), except `mariner-fe`, vue-router and Pinia, whose imports go through that resolution, since the router and the pinia are per page view. The build's `react-dom/client` stub is React's own module in dev, which the server never calls.
- **One page view, one render context.** Each app's cargo runs once for the page, and every island of the app renders with it (`runRender({ cargo })`). The head embeds it once and the browser reads it, so the cargo does not run again in the browser. Each app's [Lighthouse state](./ssr-state-and-routes#lighthouse-on-the-server) is in the head too.
- **Styled before any JavaScript runs.** The CSS modules the server render imported are linked from the app's Vite server (`<link rel="stylesheet" data-mariner-css="{app}" data-mariner-dev>`, which Vite answers with the CSS). Once the app runs in the browser, the panel (and `importmap.js`) removes those links. The app's styles are then Vite's own `<style>`s, which CSS HMR updates as always.
- **Asset URLs** are on the dev server's origin (Vite's `server.origin`), the same in the server's HTML and in the browser.
- **A render that fails**, or a page view that takes longer than 5 seconds, leaves the island its fallback. The app mounts in the browser, and the panel lists why. Neither the page nor the dev server goes down.
- **Routed apps**: Helm's `defineRoutes` tables, vue-router, React Router and TanStack Router for React render on the server. An app whose server render fails on another router (TanStack Router for Solid or Vue: no `window` on the server) mounts in the browser, and the panel says so.
- **Apps that keep their renders** (`ssr: { cache }`) are rendered with the request a build's render service gives them, and checked for renders that differ for the same inputs ([Caching per Microfrontend](./ssr-caching#in-sail-dev)).

The [panel](./preview#server-rendering) shows each instance as server-rendered, with the render's time, then hydrated or mounted, with the `hydrate` measure among its times. A server render's failure and every hydration mismatch are in its error list, the mismatches labelled as such.

`sail serve --preview` renders a build's previews the same way, with the build's server modules through the render service ([Preview Pages](./preview#server-rendering)). Each island is pinned to its release, and the canary seed is drawn as for a page.

### Solid and Lit on the Server

- **Solid** sends none of its serialized data: what a component awaited on the server, it computes again while hydrating.
- **Lit** renders with `@lit-labs/ssr`, a Lit Labs package that is experimental in its own right. It installs a DOM shim in the whole server process (a global `customElements` among others), so an element's tag is defined once per process ([the Lit guide](./lit#the-element-is-defined-once-per-page)).
