# Nuxt

::: warning Experimental
`mariner-fe/nuxt` is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Nuxt 4.7 (Nitro 2.14, h3 1, Vite 8.4, Vue 3.5; `nuxt build` with the `node-server` preset, and `nuxt dev`; the `bun` and `deno-server` presets in process, and `cloudflare-module` over HTTP, too) and with a Nuxt 5 nightly (`5.0.0-2612120828-cd1eca1`: Nitro `3.0.261211-rc`, h3 2; `nuxt build` with the `node-server`, `bun` and `deno-server` presets, in process with `serve: true`), and declares Nuxt 4 and 5 (`^4.0.0 || ^5.0.0-0`, prereleases of 5 included).
:::

`mariner-fe/nuxt` is a Nuxt module that puts server-rendered Mariner islands in a Nuxt app's pages. `<MarinerIsland>` is a Vue component: on the server it renders its app through `useAsyncData`, and the browser [hydrates](./islands#server-rendered-html-ssr) what it finds. Nuxt renders the page; Mariner renders its islands, in one of [two ways](#two-ways-to-render): in Nuxt's own process with [`createMarinerRenderer`](../api/server#createmarinerrenderer) over the build (`dist`), or over HTTP by a Mariner server's [render endpoint](./server-rendering#the-render-service-over-http) (`url`).

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['mariner-fe/nuxt'],
  mariner: {
    dist: '../mfe/dist', // the build sail build wrote
    rootBase: 'cdn',
    origin: 'https://cdn.example.com', // where the browser loads it from
  },
})
```

Over HTTP the module names no dir: `MARINER_RENDER_URL` and `MARINER_RENDER_SECRET` in the server's environment name the endpoint (`sail serve --render`) when it runs.

```ts
// nuxt.config.ts, over HTTP
export default defineNuxtConfig({
  modules: ['mariner-fe/nuxt'],
  mariner: { rootBase: 'cdn', origin: 'https://cdn.example.com' },
})
// MARINER_RENDER_URL=https://mariner.internal/cdn/_mariner/render MARINER_RENDER_SECRET=… node .output/server/index.mjs
```

```vue
<!-- app/pages/shop/[category].vue -->
<script setup lang="ts">
const route = useRoute()
</script>

<template>
  <MarinerIsland name="catalog" :props="{ category: route.params.category }" fallback="Loading…" />
</template>
```

What the page gets:

```html
<head>
  <script type="module" async src="https://cdn.example.com/cdn/mariner-island.js"></script>
  <link rel="stylesheet" href="https://cdn.example.com/cdn/catalog/style-Vb2kq0sT.css" data-mariner-css="catalog" />
  <script type="application/json" data-mariner="cargo" data-app="catalog">
    {…}
  </script>
</head>
<body>
  <div id="__nuxt">
    <mariner-island
      id="mariner-v-0"
      name="catalog"
      src="https://cdn.example.com/cdn/catalog/navigator-Hk3xQ9aB.js"
      ssr
      props='{"category":"boots"}'
      data-allow-mismatch
    >
      <ul class="products">
        …
      </ul>
    </mariner-island>
  </div>
</body>
```

## Two ways to render

|                   | In process (`dist`)                                                             | Over HTTP (no `dist`)                                                                                                                                     |
| ----------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What renders      | `createMarinerRenderer` in the Nuxt server's process, over the build's dist dir | A Mariner server (`sail serve --render`, `createMarinerHandler({ render })`), its `POST /{rootBase}/_mariner/render` called with `fetch` per app and pass |
| What Nuxt needs   | The dist dir on its disk, a Node preset                                         | The endpoint's URL and secret; no build, no renderer loaded (not even a `node:` module): a Node preset or an [edge preset](#edge-presets)                 |
| A page view costs | No network: the apps' server modules run in Nuxt's process (and its memory)     | One request per app and Vue pass to the Mariner server                                                                                                    |
| Releases          | Nuxt reads the dir: `sail promote`/`rollback` apply within `releaseTtl`         | The Mariner server's: Nuxt never sees the dir                                                                                                             |
| Pick it when      | One deployment, the fastest page: Nuxt and the build on one machine             | The Mariner server scales, deploys and fails apart from Nuxt; Nuxt on the edge or on a host without the build                                             |

Both give the same page: one page view per request (each app's calls chained by their `context`), the seed sent as the call's `seed` and the visitor's cookies forwarded, the head through `useHead`, the island's `src` and attributes from the answer, the headers below. The module's options choose when Nuxt builds: `dist` renders in process, else over HTTP (`url`, else `MARINER_RENDER_URL` when the server runs); both together are refused. A build over HTTP with no endpoint at run time leaves the islands to the browser, with one warning.

## What you need

- Nuxt 4 or 5 on Node 22.19 or later. `nuxt` is an optional peer of `mariner-fe`. Nuxt 5 is not released yet: the module follows its nightlies, and a change in them may need a new `mariner-fe`.
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), and the build served to the browser: by `sail serve` or a CDN (`origin` names it), or by Nuxt itself with `serve: true` (in process only).
- In process: a preset whose server has a file system (`node-server`, the default, `node-cluster`, `bun` or `deno-server`, the last two run on [Bun and Deno](./runtimes)): the renderer reads the build from disk and imports each app's server module and cargo with `import()`. The build's dist dir where the Nuxt server can read it: `dist` is resolved against Nuxt's `rootDir` when it builds and written into the server build as an absolute path. A server that runs elsewhere (a container, another machine) reads `SAIL_DIST` from its environment instead, as `sail serve --dist` does (a build over HTTP never reads it).
- Over HTTP: a Mariner server with the render endpoint the Nuxt server can reach (`sail serve --render`, with `SAIL_RENDER_SECRET`), its URL and secret, and a `rootBase` (or a `url`) for the runtime's script.

On a Node preset Nitro leaves `mariner-fe` to Node (an external, traced into `.output/server/node_modules` with what it imports), so the app's server bundle never holds the renderer (over HTTP Node never loads it either), and the component's file goes into the app's own bundle with its Vue. Nuxt 4's Nitro 2 is given an `externals` rule for it; Nuxt 5's Nitro 3 has no such option and would bundle the package Nuxt adds to `build.transpile`, so the module takes `mariner-fe`'s server entry out of Nitro's `noExternals` and adds `mariner-fe` to `traceDeps`. With `threads` the module has Nitro trace the [render threads'](./server-rendering#render-threads) script too, which no import names.

### Edge presets

An edge preset bundles the server whole: Nitro's Cloudflare presets resolve `mariner-fe/nuxt/server` by the export's `workerd` condition, Vercel's and Netlify's edge presets by `edge-light`, both an entry that renders over HTTP only (no renderer, no `node:` module). `dist` there renders nothing: the islands mount in the browser, with one warning; `serve` answers 500. Tested with `cloudflare-module` on Nuxt 4 and 5: built, and run in `workerd`, the runtime Workers run on (not deployed to Cloudflare).

On Workers `process.env` holds the bindings only with Node's compatibility on (`nodejs_compat`, a compatibility date from 2025-04-01); without it give `url` and `secret` in the options. Nuxt 5 turns it on and writes the `wrangler.json` that says so. Nuxt 4 does both when you ask:

```ts
// nuxt.config.ts (Nuxt 4)
export default defineNuxtConfig({
  modules: ['mariner-fe/nuxt'],
  compatibilityDate: '2026-12-01',
  nitro: {
    preset: 'cloudflare_module',
    cloudflare: { nodeCompat: true, deployConfig: true },
  },
})
```

`MARINER_RENDER_URL` is the endpoint's whole URL (`https://mariner.example.com/mfe/_mariner/render`), as everywhere.

## Options

Under `mariner` in `nuxt.config` (or the module's inline options: `modules: [['mariner-fe/nuxt', { … }]]`):

| Option            |                                                                                                                                                                                                                                                                                                                                                                                             |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist`            | In process: where `sail build` wrote, against Nuxt's `rootDir`; `{dist}/{rootBase}` is read at run time. `SAIL_DIST` in the server's environment wins. None: over HTTP                                                                                                                                                                                                                      |
| `rootBase`        | `sail build --rootBase`: the dir is `{dist}/{rootBase}`, its URLs under `/{rootBase}/`. Over HTTP the runtime's path (default: the `url`'s path)                                                                                                                                                                                                                                            |
| `origin`          | The origin the browser loads the build from (`https://cdn.example.com`, no path): the islands' `src`, the stylesheets and the runtime's script. None: root-relative                                                                                                                                                                                                                         |
| `serve`           | Serve the build's files under `/{rootBase}/` from the Nuxt server, as `sail serve` does (needs a `rootBase`). Off by default                                                                                                                                                                                                                                                                |
| `base`            | The pages' Helm base (`/shop`) for [apps with routes](./server-rendering#helm-on-the-server), with Nuxt's `app.baseURL` in it when there is one (`/app/shop`); an island's `base` wins                                                                                                                                                                                                      |
| `islandRedirects` | An island that redirects while it renders makes the page a `302` there ([below](#an-island-s-redirect)). Off by default                                                                                                                                                                                                                                                                     |
| `dev`             | In `nuxt dev`, without `url` or `MARINER_RENDER_URL`: render through the `sail dev` running on this machine ([below](#in-development)). On by default; `false`: as in production                                                                                                                                                                                                            |
| `runtime`         | The island runtime's script on every page (`app.head`): on by default                                                                                                                                                                                                                                                                                                                       |
| `overrides`       | [Overrides](./releases#overrides) from the forwarded `mariner-release` header and `mariner_release` cookie. Off by default                                                                                                                                                                                                                                                                  |
| `overrideSecret`  | With overrides, only signed values: written into the server build, so give `SAIL_OVERRIDE_SECRET` in the server's environment instead (read at run time)                                                                                                                                                                                                                                    |
| `canary`          | Canaries by app, in place of the dir's `canary.json`                                                                                                                                                                                                                                                                                                                                        |
| `releaseTtl`      | How long what it read of the dir is used before it reads it again (ms, default 1000): a rollback or a canary applies without a restart                                                                                                                                                                                                                                                      |
| `timeout`         | How long a call may take (ms; in process 3000, over HTTP 1500 or `MARINER_RENDER_TIMEOUT` in seconds): past it, the islands keep their fallbacks                                                                                                                                                                                                                                            |
| `url`             | Over HTTP: the render endpoint (`https://mariner.internal/cdn/_mariner/render`); default `MARINER_RENDER_URL` when the server runs. Not with `dist`                                                                                                                                                                                                                                         |
| `secret`          | Over HTTP: sent as `Authorization: Bearer …` (the Mariner server's `SAIL_RENDER_SECRET`); written into the server build, so give `MARINER_RENDER_SECRET` instead                                                                                                                                                                                                                            |
| `forwardHeaders`  | Over HTTP: the request headers the endpoint gets (default `cookie`, `mariner-release`, `accept-language`, `user-agent`; in process every header goes)                                                                                                                                                                                                                                       |
| `socket`          | Over HTTP: a Unix domain socket every call connects to, in place of the `url`'s host and port ([below](#over-a-unix-socket)); default `MARINER_RENDER_SOCKET` when the server runs                                                                                                                                                                                                          |
| `socketBuffer`    | With `socket`: each connection's buffers at least this many bytes ([below](#over-a-unix-socket)), `false` the system's; default `MARINER_RENDER_SOCKET_BUFFER` when the server runs, else 128 KiB                                                                                                                                                                                           |
| `cache`           | The render cache of [apps that keep their renders](./server-rendering#caching-per-microfrontend): `false`, or `{ maxSize }` in bytes (64 MiB); `store`: a spec (`redis://host:port`, `fs:<dir>`) of a [store shared between processes](./server-rendering#a-store-shared-between-processes) (experimental; unstorage installed), never a store object: the options go into the server build |
| `threads`         | [Render threads](./server-rendering#render-threads)                                                                                                                                                                                                                                                                                                                                         |

### Over a Unix socket

With the Mariner server on the same machine as Nuxt (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket: start it with `sail serve --render --socket /run/mariner/mariner.sock`, and give the server `MARINER_RENDER_SOCKET` (or the module's `socket`) next to the URL ([Over a Unix socket](./server-rendering#over-a-unix-socket)):

```bash
MARINER_RENDER_URL=http://localhost/cdn/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
```

Every call connects to that file, through undici's own `fetch` with an `Agent` on the socket (one per path in the process, its connections kept). The URL keeps its path, and its host is only the `Host` header; an `https` URL is sent as `http` (the socket has no TLS). No proxy applies to these calls, not even one Node installs from the environment (`NODE_USE_ENV_PROXY`). A socket that is not there or that refuses is a failed call: the islands keep their fallbacks, and the warning names the socket. Node's presets only: on an [edge preset](#edge-presets) the calls go to the URL over the network, with one warning on the first.

Each new connection to the socket gets send and receive buffers of at least 128 KiB, raised as undici's connector hands it over, before the first request is written (`MARINER_RENDER_SOCKET_BUFFER`, `socketBuffer`: bytes, or `256k`, `1m`; `off`, or `socketBuffer: false`, keeps the system's). macOS gives a Unix socket 8 KiB each way (TCP 128 KiB), so a large answer would cross it in many small reads; a buffer the system makes larger (Linux: about 208 KiB) is never lowered. It calls `setsockopt` through Node's built-in `node:ffi` (Node 26, no native addon): on Node 22 or 24 one warning says the calls keep the system's buffers, and they go on. A variable that is no size is one warning and 128 KiB; an option that is none throws.

## `<MarinerIsland>`

Registered by the module in every component (no import). Its props:

| Prop       |                                                                                                                                                                                                   |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | The app                                                                                                                                                                                           |
| `props`    | Its props (typed by `MarinerIslands`, as [`sail generate`](./type-generation) writes it)                                                                                                          |
| `id`       | The island's `id` (default `mariner-` and Vue's `useId()`, the same on the server and in the browser): its app's `useId` prefix                                                                   |
| `fallback` | Text it shows when its render failed, until its app mounts in the browser                                                                                                                         |
| `loading`  | `eager` (default), `visible`, `idle`                                                                                                                                                              |
| `timeout`  | Gives up on a navigator module that takes longer (ms)                                                                                                                                             |
| `ssr`      | `false`: a client-only island (no render; it mounts in the browser): an app built without `ssr`                                                                                                   |
| `cargo`    | The app's [cargo for the page view](./server-rendering#cargo-from-the-backend), from your code (its `useCargo()` in the render and the browser; no run of its `cargo.mjs`). On one of its islands |
| `base`     | The Helm base for this island's app                                                                                                                                                               |

On the server the island's render is a `useAsyncData` (keyed by its app and `id`): its attributes go into Nuxt's payload, its HTML only into the server's markup, and its head part (each app's stylesheet, its cargo and Lighthouse state scripts) into `<head>` through `useHead`, once per app and page view. In the browser Vue hydrates the element and its attributes and never its content: the island runtime and the app own what is inside (`data-allow-mismatch` keeps Vue from reporting what they changed). A new value of `props` updates the running app.

### One page view per request

The islands of one request are one [page view](./server-rendering#cargo-one-page-view-one-value): one seed, each app's release chosen once, its cargo run once, its head part written once. The islands of an app that Vue renders in one pass are one call; an island Vue meets later (below a component that awaited something) is a call of its own carrying the earlier one's context. Each app's calls are its own: apps never wait for each other.

### Headers: the seed, `Cache-Control`

The module sets the response's headers through h3: when a canary draws a new visitor's seed, its `mariner_seed` cookie (once per page view, after the page's own cookies); `Cache-Control` the strictest of the page's own and the renders' (`no-store` with per-request cargo, a canary on, or an override); `Vary: Cookie` (and `Mariner-Release` with overrides, or over HTTP, where the Mariner server decides them) unless it is `no-store`.

### An island's redirect

An app may redirect while it renders on the server: a loader's `redirect()`, a guard. By default the page goes out with that island left to the browser, where its app navigates. With `islandRedirects: true` the page is a `302` to where the island went, through Nuxt's `navigateTo`, with `Cache-Control: no-store` and the page's cookies. The first island of the request that redirected decides; a redirect to the page's own URL is none. On a client-side navigation the island mounts in the browser, and its app navigates there.

### Client-side navigations

A link to another page renders it in the browser: Nuxt runs the island's `useAsyncData` there, which renders nothing, and the island mounts in the browser with its fallback. It takes the `src` the server gave an island of its app on this page (the release it chose, its code already loaded), else the runtime's `navigator.js`. The browser's apps keep the first page view's cargo and Lighthouse state; a `cargo` given on the next page reaches the browser only with a page load.

### Content Security Policy

The islands take the nonce of the request's `Content-Security-Policy`, else `x-nonce`, for the scripts and stylesheets their head parts write. Nuxt adds no nonce to its own scripts: a module such as nuxt-security does.

## `serve`

With `serve: true` the Nuxt server answers `/{rootBase}/**` with the build's files as [`sail serve`](./serve-mode) does: the immutable modules, `navigator.js` with each request's release, the runtime and inline cargo per request, the island runtime, `/{rootBase}/_mariner/health`. No `origin` then: the URLs are root-relative, on the page's own origin. It needs a Node preset.

## Failures

The page never fails for an island. An island whose app throws, times out or is not built with `ssr` holds its fallback without `ssr` and mounts in the browser; a log line per call names those islands (`[mariner] nuxt /shop/boots: islands left to the browser: catalog (…)`). An app that redirected is no failure ([An island's redirect](#an-island-s-redirect)).

A call that fails as a whole (in process the renderer; over HTTP the endpoint not reached, past the timeout, an answer that is not `200`, not JSON or no render result) leaves its islands their fallbacks too, with one warning per page view.

## In development

In `nuxt dev`, without `url` or `MARINER_RENDER_URL`, the islands render through the [`sail dev`](./server-rendering#the-endpoint-in-sail-dev) running on this machine: the apps from their sources, no build. Start `sail dev` where the microfrontends are, and `nuxt dev` on another port (`nuxt dev --port 3001` beside `sail dev`'s 3000). Each `sail dev` notes itself in the user's temp dir (`mariner-dev-{uid}/`, removed when it stops); the server takes the one with its `rootBase` when the options name one, else the one whose working directory is nearest Nuxt's, else the newest, and looks again every two seconds, so a `sail dev` started or restarted later is used. Then:

- each island's `src` is its app's dev `navigator.js`, its stylesheets the app's Vite server's (removed once the app ran: Vite's hot updates take over);
- each page's `<head>` starts with `sail dev`'s `importmap.js?island` (in place of the runtime's script), a classic script with the apps' names, React's refresh preamble and Vue's hot updates for every Vue copy on the page (the apps' and Nuxt's own: a copy loaded later no longer takes them from the others), which then loads the island runtime;
- an edit of an app updates it in place, as on `sail dev`'s preview pages;
- a call may take 6 s (the dev renders' 5 s and a margin; `timeout` wins); no secret is sent.

While none runs, `dist` renders in process (with `serve: true`, or `origin` at `sail serve`) and the page gets the runtime's script; without `dist` the islands mount in the browser, with one warning. `dev: false` keeps the production options in `nuxt dev`. An edge preset does not look.

## Underneath

The module imports nothing of Nuxt, Nitro or h3. It adds `<MarinerIsland>` (a file in Nuxt's build dir passing Nuxt's `useAsyncData`, `useHead` and `useRequestEvent` to the component from `mariner-fe`), tells Vue's compiler that `<mariner-island>` and `<mariner-swap>` are the browser's elements, adds the runtime's script to `app.head`, and writes a Nitro plugin that puts the request's Mariner server on `event.context`. `mariner-fe/nuxt/server` exports those parts (`createNuxtServer`, `marinerNitroPlugin`, `marinerServeHandler`) for a setup of your own; its edge entry (`workerd`, `edge-light`) the same over HTTP only.

Components inside a Mariner app keep [`MarinerIsland` from `mariner-fe/navigator/vue`](./islands#islands-inside-an-app): client-only, it mounts in the browser.

## How it differs from `<NuxtIsland>`

Nuxt's own islands (`<NuxtIsland>`, `.server.vue` components) are components of the Nuxt app rendered on the server alone: no JavaScript for them in the browser, and rendered again by a request to the Nuxt server when their props change. A Mariner island is another app, built and released on its own (its release, canary and cargo chosen per page view), rendered by its own server module and hydrated by its own code in the browser, where it stays interactive and takes new props without a request. The two go together on a page.
