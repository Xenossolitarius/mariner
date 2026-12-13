# Nuxt

`mariner-fe/nuxt` puts the apps you built with Mariner on your Nuxt pages, with their HTML already in the page. You write `<MarinerIsland>` where an app goes. Nuxt renders the page, and Mariner renders the app inside it, whatever framework the app uses.

<Diagram label="The build gives you the apps’ files. Your Nuxt server renders the page, with Mariner rendering the apps inside it. In the visitor’s browser the apps take over.">
  <WayStrip :way="4" />
</Diagram>

```vue
<!-- app/pages/shop/[category].vue -->
<script setup lang="ts">
const route = useRoute()
</script>

<template>
  <MarinerIsland name="catalog" :props="{ category: route.params.category }" fallback="Loading…" />
</template>
```

When an app fails to render, the page goes out anyway, and that app starts in the browser.

::: warning Experimental
`mariner-fe/nuxt` is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It declares Nuxt 4 and 5 (`^4.0.0 || ^5.0.0-0`, prereleases of 5 included). [Tested Versions](#tested-versions) says what it runs on in the tests.
:::

## What You Need

- Nuxt 4 or 5 on Node 22.19 or later. Nuxt 5 is not released yet: the module follows its nightlies, and a change in them may need a new `mariner-fe`.
- Apps built with [`ssr: true`](./ssr-apps#ssr-true-and-the-server-build).
- The build served to the browser: by `sail serve` or a CDN, or [by Nuxt itself](#serving-the-build-from-nuxt).
- The build's folder where the Nuxt server can read it, or [a Mariner server](#two-ways-to-render) it can call.

## Setting It Up

Add the module and say where the build is:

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

That is all. The module registers `<MarinerIsland>` in every component, with no import, and adds the script that starts the apps to every page.

## Two Ways to Render

Mariner can render the apps in Nuxt's own process, as set up above, or on a Mariner server that Nuxt calls over HTTP. The pages are the same.

For the second, run `sail serve --render` and name no folder. The server's environment names the endpoint when it runs:

::: code-group

```ts [In process]
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['mariner-fe/nuxt'],
  mariner: {
    dist: '../mfe/dist',
    rootBase: 'cdn',
    origin: 'https://cdn.example.com',
  },
})
```

```ts [Over HTTP]
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['mariner-fe/nuxt'],
  mariner: { rootBase: 'cdn', origin: 'https://cdn.example.com' },
})
// MARINER_RENDER_URL=https://mariner.internal/cdn/_mariner/render MARINER_RENDER_SECRET=… node .output/server/index.mjs
```

:::

|                 | In process (`dist`)                                                 | Over HTTP (no `dist`)                                                                                       |
| --------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Pick it when    | One deployment, the fastest page: Nuxt and the build on one machine | The Mariner server scales, deploys and fails apart from Nuxt, or Nuxt runs on the edge or without the build |
| What Nuxt needs | The build's folder on its disk, a Node preset                       | The endpoint's URL and secret. No build, on a Node preset or an [edge preset](#edge-presets)                |
| What it costs   | The apps run in Nuxt's process, with its memory. No network         | One request per app and Vue pass                                                                            |
| Releases        | `sail promote` and `sail rollback` in that folder apply in seconds  | The Mariner server's                                                                                        |

[Choosing by the Options](#choosing-by-the-options) has the fine print.

## `<MarinerIsland>`

A Vue component, there in every template. Its props:

| Prop       |                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `name`     | The app                                                                                                                         |
| `props`    | Its props (typed by `MarinerIslands`, as [`sail generate`](./type-generation) writes it). A new value updates the running app   |
| `fallback` | Text it shows when its render failed, until its app starts in the browser                                                       |
| `id`       | The island's `id` (default `mariner-` and Vue's `useId()`, the same on the server and in the browser): its app's `useId` prefix |
| `loading`  | When the app's code loads: `eager` (default), `visible`, `idle`                                                                 |
| `timeout`  | Gives up on a navigator module that takes longer (ms)                                                                           |
| `ssr`      | `false`: the app starts in the browser only, for an app built without `ssr`                                                     |
| `cargo`    | The app's [cargo for the page view](./ssr-cargo), its data from your code ([below](#giving-an-app-its-data))                    |
| `base`     | The path this app's [routes](./ssr-state-and-routes#helm-on-the-server) start from                                              |

Components inside a Mariner app keep [`MarinerIsland` from `mariner-fe/navigator/vue`](./islands#islands-inside-an-app). It starts the app in the browser only.

### Giving an App Its Data

Your page often has an app's data already. Give it as `cargo`, and the app's `useCargo()` returns it, in the render and in the browser:

```vue
<MarinerIsland name="account" :cargo="{ name: user.name, plan: user.plan }" />
```

The app's own `cargo.ts` then does not run. The app's [cargo mode](./cargo#cargo-modes) must be `page`, `runtime` or `inline`: an app with its data built in refuses it. When a page has several islands of one app, give it on one of them.

## Serving the Build From Nuxt

With `serve: true` the Nuxt server also answers `/{rootBase}/**` with the build's files, so you need no CDN and no `sail serve`:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  modules: ['mariner-fe/nuxt'],
  mariner: { dist: '../mfe/dist', rootBase: 'cdn', serve: true },
})
```

Leave `origin` out: the URLs are then on the page's own origin. It needs the in-process way, a `rootBase` and a Node preset.

It answers as [`sail serve`](./serve-mode) does: the immutable modules, `navigator.js` with each request's release, the runtime and inline cargo per request, the island runtime, `/{rootBase}/_mariner/health`.

## In Development

Start [`sail dev`](./dev-server) where your apps are, and `nuxt dev` on another port:

```bash
sail dev --rootBase cdn   # port 3000
nuxt dev --port 3001
```

`nuxt dev` finds the running `sail dev` by itself and renders the apps from their sources. There is no build to make, and an edit of an app updates it in place.

While no `sail dev` runs, the apps come from `dist` (with `serve: true`, or `origin` at `sail serve`). Without `dist` they start in the browser, with one warning. [How `nuxt dev` Finds `sail dev`](#how-nuxt-dev-finds-sail-dev) has the details.

## When Something Fails

The page never fails for an app. An app that throws, takes too long or is not built with `ssr` shows its `fallback` and starts in the browser. A log line per call names those islands:

```txt
[mariner] nuxt /shop/boots: islands left to the browser: catalog (…)
```

A call that fails as a whole leaves its islands their fallbacks too, with one warning per page view. In process that is the renderer itself failing. Over HTTP it is an endpoint not reached, a timeout, or an answer that is not `200`, not JSON or no render result.

An app that redirected is no failure ([An Island's Redirect](#an-island-s-redirect)).

## Advanced

### All Options

Under `mariner` in `nuxt.config` (or the module's inline options: `modules: [['mariner-fe/nuxt', { … }]]`).

In both ways:

| Option            |                                                                                                                                                                                            |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `rootBase`        | `sail build --rootBase`: the folder is `{dist}/{rootBase}`, its URLs under `/{rootBase}/`. Over HTTP the runtime's path (default: the `url`'s path)                                        |
| `origin`          | The origin the browser loads the build from (`https://cdn.example.com`, no path): the islands' `src`, the stylesheets and the runtime's script. None: root-relative                        |
| `base`            | The pages' Helm base (`/shop`) for [apps with routes](./ssr-state-and-routes#helm-on-the-server), with Nuxt's `app.baseURL` in it when there is one (`/app/shop`); an island's `base` wins |
| `timeout`         | How long a call may take (ms; in process 3000, over HTTP 1500 or `MARINER_RENDER_TIMEOUT` in seconds): past it, the islands keep their fallbacks                                           |
| `islandRedirects` | An island that redirects while it renders makes the page a `302` there ([An Island's Redirect](#an-island-s-redirect)). Off by default                                                     |
| `runtime`         | The island runtime's script on every page (`app.head`): on by default                                                                                                                      |
| `dev`             | In `nuxt dev`, without `url` or `MARINER_RENDER_URL`: render through the `sail dev` running on this machine ([In Development](#in-development)). On by default; `false`: as in production  |

In process:

| Option           |                                                                                                                                                                                                                                                                                                                                                         |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist`           | Where `sail build` wrote, against Nuxt's `rootDir`; `{dist}/{rootBase}` is read at run time. `SAIL_DIST` in the server's environment wins. None: over HTTP                                                                                                                                                                                              |
| `serve`          | Serve the build's files under `/{rootBase}/` from the Nuxt server ([above](#serving-the-build-from-nuxt)). Off by default                                                                                                                                                                                                                               |
| `overrides`      | [Overrides](./releases#overrides) from the forwarded `mariner-release` header and `mariner_release` cookie. Off by default                                                                                                                                                                                                                              |
| `overrideSecret` | With overrides, only signed values: written into the server build, so give `SAIL_OVERRIDE_SECRET` in the server's environment instead (read at run time)                                                                                                                                                                                                |
| `canary`         | Canaries by app, in place of the folder's `canary.json`                                                                                                                                                                                                                                                                                                 |
| `releaseTtl`     | How long what it read of the folder is used before it reads it again (ms, default 1000): a rollback or a canary applies without a restart                                                                                                                                                                                                               |
| `cache`          | The render cache of [apps that keep their renders](./ssr-caching): `false`, or `{ maxSize }` in bytes (64 MiB); `store`: a spec (`redis://host:port`, `fs:<dir>`) of a [store shared between processes](./ssr-caching#a-store-shared-between-processes) (experimental; unstorage installed), never a store object: the options go into the server build |
| `threads`        | [Render threads](./ssr-production#render-threads)                                                                                                                                                                                                                                                                                                       |

Over HTTP, where the variables are read when the server runs:

| Option           | Environment variable           | Default                                                      |                                                                                                                                              |
| ---------------- | ------------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`            | `MARINER_RENDER_URL`           | none                                                         | The render endpoint (`https://mariner.internal/cdn/_mariner/render`). Not with `dist`                                                        |
| `secret`         | `MARINER_RENDER_SECRET`        | none                                                         | Sent as `Authorization: Bearer …` (the Mariner server's `SAIL_RENDER_SECRET`). The option is written into the server build: use the variable |
| `forwardHeaders` |                                | `cookie`, `mariner-release`, `accept-language`, `user-agent` | The request headers the endpoint gets (in process every header goes)                                                                         |
| `socket`         | `MARINER_RENDER_SOCKET`        | none                                                         | A [Unix domain socket](#over-a-unix-socket) every call connects to, in place of the `url`'s host and port                                    |
| `socketBuffer`   | `MARINER_RENDER_SOCKET_BUFFER` | 128 KiB                                                      | With `socket`: each connection's [buffers](#over-a-unix-socket) at least this many bytes; `false` the system's                               |

### Choosing by the Options

The module's options choose when Nuxt builds: `dist` renders in process, else over HTTP (`url`, else `MARINER_RENDER_URL` when the server runs). Both together are refused. A build over HTTP with no endpoint at run time leaves the islands to the browser, with one warning.

**In process**, Mariner's [`createMarinerRenderer`](../api/server/rendering#createmarinerrenderer) runs over the build's folder.

- It needs a preset whose server has a file system: `node-server` (the default), `node-cluster`, `bun` or `deno-server` (the last two run on [Bun and Deno](./runtimes)). The renderer reads the build from disk and imports each app's server module and cargo with `import()`.
- `dist` is resolved against Nuxt's `rootDir` when it builds and written into the server build as an absolute path. A server that runs elsewhere (a container, another machine) reads `SAIL_DIST` from its environment instead, as `sail serve --dist` does. A build over HTTP never reads it.

**Over HTTP**, a Mariner server (`sail serve --render`, or `createMarinerHandler({ render })`) answers `POST /{rootBase}/_mariner/render`, which Nuxt calls with `fetch`.

- The server needs `SAIL_RENDER_SECRET`, and Nuxt the same secret.
- The module needs a `rootBase` (or a `url`) for the runtime's script.
- No renderer is loaded, not even a `node:` module, and Nuxt never sees the build's folder.

Both make one page view per request (each app's calls chained by their `context`), with the seed sent as the call's `seed` and the visitor's cookies forwarded. In both, the head goes through `useHead`, the island's `src` and attributes come from the answer, and the [headers](#headers-the-seed-cache-control) are the same.

### Edge Presets

An edge preset bundles the server whole. Nitro's Cloudflare presets resolve `mariner-fe/nuxt/server` by the export's `workerd` condition, Vercel's and Netlify's edge presets by `edge-light`. Both are an entry that renders over HTTP only (no renderer, no `node:` module). `dist` there renders nothing: the islands mount in the browser, with one warning. `serve` answers 500.

On Workers `process.env` holds the bindings only with Node's compatibility on (`nodejs_compat`, a compatibility date from 2025-04-01). Without it give `url` and `secret` in the options. Nuxt 5 turns it on and writes the `wrangler.json` that says so. Nuxt 4 does both when you ask:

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

Tested with `cloudflare-module` on Nuxt 4 and 5: built, and run in `workerd`, the runtime Workers run on (not deployed to Cloudflare).

### What the Page Gets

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

- **On the server** the island's render is a `useAsyncData`, keyed by its app and `id`. Its attributes go into Nuxt's payload, its HTML only into the server's markup.
- **Its head part** (each app's stylesheet, its cargo and Lighthouse state scripts) goes into `<head>` through `useHead`, once per app and page view.
- **In the browser** Vue hydrates the element and its attributes, never its content: the island runtime and the app own what is inside. They [hydrate](./islands#server-rendered-html-ssr) what they find. `data-allow-mismatch` keeps Vue from reporting what they changed.

### One Page View per Request

The islands of one request are one [page view](./ssr-apps#cargo-one-page-view-one-value): one seed, each app's release chosen once, its cargo run once, its head part written once.

The islands of an app that Vue renders in one pass are one call. An island Vue meets later (below a component that awaited something) is a call of its own carrying the earlier one's context. Each app's calls are its own: apps never wait for each other.

### Headers: the Seed, `Cache-Control`

The module sets the response's headers through h3:

- **The seed cookie** (`mariner_seed`), when a canary draws a new visitor's seed: once per page view, after the page's own cookies.
- **`Cache-Control`**, the strictest of the page's own and the renders' (`no-store` with per-request cargo, a canary on, or an override).
- **`Vary: Cookie`**, unless it is `no-store`. `Mariner-Release` too with overrides, or over HTTP, where the Mariner server decides them.

### An Island's Redirect

An app may redirect while it renders on the server: a loader's `redirect()`, a guard. By default the page goes out with that island left to the browser, where its app navigates.

With `islandRedirects: true` the page is a `302` to where the island went, through Nuxt's `navigateTo`, with `Cache-Control: no-store` and the page's cookies. The first island of the request that redirected decides. A redirect to the page's own URL is none.

On a client-side navigation the island mounts in the browser, and its app navigates there.

### Client-Side Navigations

A link to another page renders it in the browser. Nuxt runs the island's `useAsyncData` there, which renders nothing, and the island mounts in the browser with its fallback.

It takes the `src` the server gave an island of its app on this page (the release it chose, its code already loaded), else the runtime's `navigator.js`. The browser's apps keep the first page view's cargo and Lighthouse state. A `cargo` given on the next page reaches the browser only with a page load.

### Content Security Policy

The islands take the nonce of the request's `Content-Security-Policy`, else `x-nonce`, for the scripts and stylesheets their head parts write. Nuxt adds no nonce to its own scripts: a module such as nuxt-security does.

### Over a Unix Socket

With the Mariner server on the same machine as Nuxt (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket. Start it with `sail serve --render --socket /run/mariner/mariner.sock`, and give the server `MARINER_RENDER_SOCKET` (or the module's `socket`) next to the URL ([Over a Unix socket](./ssr-production#over-a-unix-socket)):

```bash
MARINER_RENDER_URL=http://localhost/cdn/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
```

- Every call connects to that file, through undici's own `fetch` with an `Agent` on the socket. There is one per path in the process, its connections kept.
- The URL keeps its path, and its host is only the `Host` header. An `https` URL is sent as `http` (the socket has no TLS).
- No proxy applies to these calls, not even one Node installs from the environment (`NODE_USE_ENV_PROXY`).
- A socket that is not there or that refuses is a failed call: the islands keep their fallbacks, and the warning names the socket.
- Node's presets only: on an [edge preset](#edge-presets) the calls go to the URL over the network, with one warning on the first.

**Its buffers.** macOS gives a Unix socket 8 KiB each way (TCP 128 KiB), so a large answer would cross it in many small reads. So each new connection gets send and receive buffers of at least 128 KiB, raised as undici's connector hands it over, before the first request is written. A buffer the system makes larger (Linux: about 208 KiB) is never lowered. Set another size with `MARINER_RENDER_SOCKET_BUFFER` or `socketBuffer` (bytes, or `256k`, `1m`). `off`, or `socketBuffer: false`, keeps the system's. A variable that is no size is one warning and 128 KiB; an option that is none throws.

It calls `setsockopt` through Node's built-in `node:ffi` (Node 26, no native addon). On Node 22 or 24 one warning says the calls keep the system's buffers, and they go on.

### How `nuxt dev` Finds `sail dev`

In `nuxt dev`, without `url` or `MARINER_RENDER_URL`, the islands render through the [`sail dev`](./render-service#the-endpoint-in-sail-dev) running on this machine.

Each `sail dev` notes itself in the user's temp dir (`mariner-dev-{uid}/`, removed when it stops). The server takes the one with its `rootBase` when the options name one, else the one whose working directory is nearest Nuxt's, else the newest. It looks again every two seconds, so a `sail dev` started or restarted later is used. Then:

- each island's `src` is its app's dev `navigator.js`, its stylesheets the app's Vite server's (removed once the app ran: Vite's hot updates take over)
- each page's `<head>` starts with `sail dev`'s `importmap.js?island`, in place of the runtime's script: a classic script with the apps' names, React's refresh preamble and Vue's hot updates for every Vue copy on the page (the apps' and Nuxt's own: a copy loaded later no longer takes them from the others), which then loads the island runtime
- an edit of an app updates it in place, as on `sail dev`'s preview pages
- a call may take 6 s (the dev renders' 5 s and a margin; `timeout` wins), and no secret is sent

While none runs, `dist` renders in process and the page gets the runtime's script. `dev: false` keeps the production options in `nuxt dev`. An edge preset does not look.

### Underneath

`nuxt` is an optional peer of `mariner-fe`, and the module imports nothing of Nuxt, Nitro or h3. It:

- adds `<MarinerIsland>`, a file in Nuxt's build dir passing Nuxt's `useAsyncData`, `useHead` and `useRequestEvent` to the component from `mariner-fe`
- tells Vue's compiler that `<mariner-island>` and `<mariner-swap>` are the browser's elements
- adds the runtime's script to `app.head`
- writes a Nitro plugin that puts the request's Mariner server on `event.context`

`mariner-fe/nuxt/server` exports those parts (`createNuxtServer`, `marinerNitroPlugin`, `marinerServeHandler`) for a setup of your own. Its edge entry (`workerd`, `edge-light`) has the same over HTTP only.

**What Nitro bundles.** On a Node preset Nitro leaves `mariner-fe` to Node (an external, traced into `.output/server/node_modules` with what it imports). So the app's server bundle never holds the renderer (over HTTP Node never loads it either), and the component's file goes into the app's own bundle with its Vue.

- Nuxt 4's Nitro 2 is given an `externals` rule for it.
- Nuxt 5's Nitro 3 has no such option and would bundle the package Nuxt adds to `build.transpile`. So the module takes `mariner-fe`'s server entry out of Nitro's `noExternals` and adds `mariner-fe` to `traceDeps`.
- With `threads` the module has Nitro trace the [render threads'](./ssr-production#render-threads) script too, which no import names.

### How It Differs From `<NuxtIsland>`

Nuxt's own islands (`<NuxtIsland>`, `.server.vue` components) are components of the Nuxt app rendered on the server alone. They have no JavaScript in the browser, and a request to the Nuxt server renders them again when their props change.

A Mariner island is another app, built and released on its own (its release, canary and cargo chosen per page view). Its own server module renders it and its own code hydrates it in the browser, where it stays interactive and takes new props without a request. The two go together on a page.

### Tested Versions

- **Nuxt 4.7** (Nitro 2.14, h3 1, Vite 8.4, Vue 3.5): `nuxt build` with the `node-server` preset, and `nuxt dev`; the `bun` and `deno-server` presets in process, and `cloudflare-module` over HTTP, too.
- **A Nuxt 5 nightly** (`5.0.0-2612120828-cd1eca1`: Nitro `3.0.261211-rc`, h3 2): `nuxt build` with the `node-server`, `bun` and `deno-server` presets, in process with `serve: true`.
