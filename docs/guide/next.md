# Next.js

::: warning Experimental
`mariner-fe/next` is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Next.js 16.5 and React 19.3 (`next build` and `next start`, in process and over HTTP, Node's runtime and the edge runtime), and declares Next.js 16.
:::

`mariner-fe/next` puts server-rendered Mariner islands in a Next.js app's pages. In the App Router an island is an async Server Component, `<MarinerIsland>`; in the Pages Router `getServerSideProps` renders a page's islands with `pageIslands`. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds. Next renders the page; Mariner renders its islands, in one of [two ways](#two-ways-to-render): in Next's own process with [`createMarinerRenderer`](../api/server#createmarinerrenderer) over the build (`dist`), or over HTTP by a Mariner server's [render endpoint](./server-rendering#the-render-service-over-http) (`url`).

```js
// app/mariner.js
import { createMariner } from 'mariner-fe/next'

export const { MarinerIsland, MarinerRuntime } = createMariner({
  dist: process.env.MARINER_DIST, // the build sail build wrote
  rootBase: 'cdn',
  origin: 'https://cdn.example.com', // where the browser loads it from
})
```

```jsx
// app/layout.jsx
import { MarinerRuntime } from './mariner'

export default function Layout({ children }) {
  return (
    <html lang="en">
      <body>
        <MarinerRuntime />
        {children}
      </body>
    </html>
  )
}
```

```jsx
// app/shop/[category]/page.jsx
import { MarinerIsland } from '../../mariner'

export default async function Shop({ params }) {
  const { category } = await params
  return <MarinerIsland name="catalog" props={{ category }} fallback="Loading…" />
}
```

```js
// proxy.js
import { marinerProxy } from 'mariner-fe/next/proxy'

export function proxy(request) {
  return marinerProxy(request)
}

export const config = { matcher: ['/((?!_next/|favicon.ico).*)'] }
```

```js
// next.config.mjs
export default { serverExternalPackages: ['mariner-fe'] }
```

Over HTTP, `app/mariner.js` names no dir: `MARINER_RENDER_URL` and `MARINER_RENDER_SECRET` in the Next server's environment name the endpoint (`sail serve --render`), and nothing else changes.

```js
// app/mariner.js, over HTTP
import { createMariner } from 'mariner-fe/next'

// MARINER_RENDER_URL=https://mariner.internal/cdn/_mariner/render, MARINER_RENDER_SECRET=…
export const { MarinerIsland, MarinerRuntime } = createMariner({ origin: 'https://cdn.example.com' })
```

What the page gets:

```html
<head>
  <link
    rel="stylesheet"
    href="https://cdn.example.com/cdn/catalog/style-Vb2kq0sT.css"
    data-mariner-css="catalog"
    data-precedence="mariner"
  />
  <script type="module" async src="https://cdn.example.com/cdn/mariner-island.js"></script>
</head>
<body>
  <script type="application/json" data-mariner="cargo" data-app="catalog">
    {…}
  </script>
  <mariner-island
    id="mariner-1"
    name="catalog"
    props='{"category":"boots"}'
    src="https://cdn.example.com/cdn/catalog/navigator-Hk3xQ9aB.js"
    ssr
  >
    <ul class="products">
      …
    </ul>
  </mariner-island>
</body>
```

## Two ways to render

|                   | In process (`dist`)                                                                | Over HTTP (`url`)                                                                                                                                         |
| ----------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| What renders      | `createMarinerRenderer` in Next's process, over the build's dist dir               | A Mariner server (`sail serve --render`, `createMarinerHandler({ render })`), its `POST /{rootBase}/_mariner/render` called with `fetch` per app and pass |
| What Next needs   | The dist dir on its disk, `serverExternalPackages: ['mariner-fe']`, Node's runtime | The endpoint's URL and secret; no build, no renderer loaded (not even a `node:` module): Node's runtime or the [edge runtime](#the-edge-runtime)          |
| A page view costs | No network: the apps' server modules run in Next's process (and its memory)        | One request per app and React pass to the Mariner server                                                                                                  |
| Releases          | Next reads the dir: `sail promote`/`rollback` apply within `releaseTtl`            | The Mariner server's: Next never sees the dir                                                                                                             |
| Pick it when      | One deployment, the fastest page: Next and the build on one machine                | The Mariner server scales, deploys and fails apart from Next; Next on the edge or on a host without the build                                             |

Both give the same page: one page view per request (each app's calls chained by their `context`), the seed from `marinerProxy` sent as the call's `seed` and the visitor's cookies forwarded, the head through React's hoisting, the island's `src` and attributes from the answer, Suspense streaming, `pageIslands`. Choose by the options: `dist` (or `files`) renders in process, else `url` (else `MARINER_RENDER_URL`) over HTTP; both together are refused (a `TypeError` naming both). With neither, the islands mount in the browser and one warning says why.

## What you need

- Next.js 16 (React 19: it hoists the stylesheets and the runtime's script into `<head>`), on Node 22.19 or later. `next` is an optional peer of `mariner-fe`. The package imports Next's own `next/headers.js` and `next/server.js`.
- Apps built with [`ssr: true`](./server-rendering#ssr-true-and-the-server-build), and the build served to the browser (`sail serve`, a CDN): `origin` names it.
- In process: the build's dist dir where the Next server can read it, and `serverExternalPackages: ['mariner-fe']` in `next.config`: the renderer loads each app's server module and cargo with `import()` and can run render threads, which a bundler cannot follow, so Next leaves the package to Node. Over HTTP the renderer is never loaded, but leaving the package to Node does no harm.
- With `threads` and `output: 'standalone'`: name the render threads' script for Next to copy, since no import does (without it Next's own thread renders, with one warning):

  ```js
  // next.config.mjs
  export default {
    output: 'standalone',
    serverExternalPackages: ['mariner-fe'],
    outputFileTracingIncludes: { '/**': ['./node_modules/mariner-fe/dist/server/render/thread.mjs'] },
  }
  ```

- Over HTTP: a Mariner server with the render endpoint the Next server can reach (`sail serve --render`, with `SAIL_RENDER_SECRET`), its URL and secret.

## `createMariner(options)`

In a module of its own (`app/mariner.js`), so every page uses the same one. In process it takes [`createMarinerRenderer`'s options](../api/server#createmarinerrenderer) (`dist`, `rootBase`, `origin`, `overrides`, `canary`, `releaseTtl`, `timeout`, `cache`, `threads`, …); `cache: { store: 'redis://…' }` shares the kept renders between the Next server's processes ([a store shared between processes](./server-rendering#a-store-shared-between-processes), experimental; a spec keeps one renderer per process for every `createMariner` with the same options, a store object one each). Over HTTP:

| Option           | Environment variable           | Default                                                      |                                                                                                                                              |
| ---------------- | ------------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `url`            | `MARINER_RENDER_URL`           | none                                                         | The render endpoint: `https://mariner.internal/cdn/_mariner/render` (http or https)                                                          |
| `secret`         | `MARINER_RENDER_SECRET`        | none                                                         | Sent as `Authorization: Bearer …`: the Mariner server's `SAIL_RENDER_SECRET`                                                                 |
| `timeout`        | `MARINER_RENDER_TIMEOUT`       | 1500 ms (the variable in seconds: `1.5`)                     | How long a call may take; past it its islands mount in the browser                                                                           |
| `forwardHeaders` |                                | `cookie`, `mariner-release`, `accept-language`, `user-agent` | The request headers the endpoint gets (the visitor's others stay in Next; in process every header goes)                                      |
| `socket`         | `MARINER_RENDER_SOCKET`        | none                                                         | A Unix domain socket every call connects to, in place of the URL's host and port ([below](#over-a-unix-socket))                              |
| `socketBuffer`   | `MARINER_RENDER_SOCKET_BUFFER` | 128 KiB (`128k`)                                             | With `socket`: each connection's buffers at least this many bytes ([below](#over-a-unix-socket)); `false` (the variable: `off`) the system's |
| `fetch`          |                                | the global `fetch`                                           | How to call it (with a `socket` too, `fetch` makes the calls and the socket is not used)                                                     |
| `rootBase`       |                                | the URL's path before `/_mariner/render`                     | Where the runtime's script is (`{origin}/{rootBase}/mariner-island.js`)                                                                      |

The options win over the variables, read when `createMariner` runs (a bad `MARINER_RENDER_TIMEOUT` is the default). In both ways:

| Option            |                                                                                                                                                                                          |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `origin`          | Where the browser loads the build (the runtime's script; in process the islands' `src` too)                                                                                              |
| `renderer`        | A renderer of your own (`createMarinerRenderer`'s, or anything with its `renderIslands`), in place of one made here                                                                      |
| `base`            | The pages' Helm base (`/shop`) for [apps with routes](./server-rendering#helm-on-the-server); an island's `base` wins                                                                    |
| `islandRedirects` | An island that redirects while it renders redirects the visitor, through Next's `redirect()` ([below](#an-island-s-redirect)). Off by default                                            |
| `dev`             | In development, without `url`, `MARINER_RENDER_URL` or `renderer`: render through the `sail dev` running on this machine ([below](#in-development)); `false`: as in production           |
| `trustedTypes`    | Pages under Trusted Types ([below](#trusted-types)): by default when the request's `Content-Security-Policy` requires them; `true` for a policy only the response carries, `false` never |

It returns `MarinerIsland`, `MarinerRuntime`, `pageIslands`, `renderer` and `close()`. In process the renderer is imported on first use, and a process makes one per options: a module Next evaluates again (development, a route's chunk) uses the same one.

### Over a Unix socket

With the Mariner server on the same machine as Next (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket: start it with `sail serve --render --socket /run/mariner/mariner.sock` and set the path ([Over a Unix socket](./server-rendering#over-a-unix-socket)):

```bash
MARINER_RENDER_URL=http://localhost/cdn/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
```

Every call connects to that file, through undici's own `fetch` with an `Agent` on the socket (one per path in the process, its connections kept, shared by every renderer on that path). The URL keeps its path, and its host is only the `Host` header; an `https` URL is sent as `http` (the socket has no TLS). No proxy applies to these calls, not even one Node installs from the environment (`NODE_USE_ENV_PROXY`). A socket that is not there or that refuses is a failed call: the islands mount in the browser, and the warning names the socket. Node's runtime only: the edge runtime cannot open a socket, so there the calls go to the URL over the network, with one warning on the first.

Each new connection to the socket gets send and receive buffers of at least 128 KiB, raised as undici's connector hands it over, before the first request is written (`MARINER_RENDER_SOCKET_BUFFER`, `socketBuffer`: bytes, or `256k`, `1m`; `off`, or `socketBuffer: false`, keeps the system's). macOS gives a Unix socket 8 KiB each way (TCP 128 KiB), so a large answer would cross it in many small reads; a buffer the system makes larger (Linux: about 208 KiB) is never lowered. It calls `setsockopt` through Node's built-in `node:ffi` (Node 26, no native addon): on Node 22 or 24 one warning says the calls keep the system's buffers, and they go on. A variable that is no size is one warning and 128 KiB; an option that is none throws.

### The edge runtime

A route with `export const runtime = 'edge'` gets the package's `edge-light` entry: the same `createMariner`, rendering over HTTP only. `dist` there renders nothing (the edge runtime has no file system): the islands mount in the browser, with one warning. A layout shared by Node and edge routes may still use an in-process `createMariner` for `MarinerRuntime`, which renders nothing. Next.js 16 marks the edge runtime deprecated (`next build` warns).

## `<MarinerIsland>`

An async Server Component. Its props:

| Prop        |                                                                                                                                                                                                   |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`      | The app                                                                                                                                                                                           |
| `props`     | Its props (typed by `MarinerIslands`, as [`sail generate`](./type-generation) writes it)                                                                                                          |
| `id`        | The island's `id` (default `mariner-1`, `mariner-2`, … in the order the page's islands render): its app's `useId` prefix                                                                          |
| `fallback`  | Text it shows when its render failed, until its app mounts in the browser                                                                                                                         |
| `loading`   | `eager` (default), `visible`, `idle`                                                                                                                                                              |
| `timeout`   | Gives up on a navigator module that takes longer (ms)                                                                                                                                             |
| `className` | The element's `class`                                                                                                                                                                             |
| `ssr`       | `false`: a client-only island (no render; it mounts in the browser): an app built without `ssr`                                                                                                   |
| `cargo`     | The app's [cargo for the page view](./server-rendering#cargo-from-the-backend), from your code (its `useCargo()` in the render and the browser; no run of its `cargo.mjs`). On one of its islands |
| `base`      | The Helm base for this island's app                                                                                                                                                               |

It writes a `<mariner-island>` element holding the app's server HTML, and before it the head part its render gave: each app's stylesheet as a `<link rel="stylesheet" precedence="mariner">`, which React hoists into `<head>` once per page, and the cargo and Lighthouse state scripts, which the app's browser code reads where they are. React never hydrates or changes what is inside the island: the island runtime and the app own it.

**`<MarinerRuntime nonce?>`** writes the island runtime's script (`<script type="module" async>`), which React hoists into `<head>`. Put it in the root layout.

### One page view per request

The islands of one request are one [page view](./server-rendering#cargo-one-page-view-one-value): one seed, each app's release chosen once, its cargo run once, its head part written once. The islands of an app that React renders in one pass are one call; an island React meets later (in a Suspense boundary, below a component that awaited something) is a call of its own carrying the earlier one's context. Each app's calls are its own: apps never wait for each other.

### Streaming

Wrap islands in `<Suspense>`: Next streams the page around them, as it streams any async Server Component. An island in a boundary arrives with the boundary, its stylesheet loaded before React reveals it, and starts at once; the shell's islands start while the rest of the page is still coming.

```jsx
<MarinerIsland name="header" />
<Suspense fallback={<p>Loading the catalog…</p>}>
  <MarinerIsland name="catalog" props={{ category }} />
</Suspense>
```

### Client navigations

A link to another page fetches its Server Components: their islands render on the server again and the new elements hydrate in place. The render's cargo comes with them, and an app's `useCargo()` reads the newest on the page (a script added or changed since it last looked), so an app whose cargo changes between page views (a time, a count) hydrates with what the server rendered. Lighthouse's state stays the page's: one graph per document. A new render of an island is a new element: React never writes new HTML into a running app. Under Trusted Types the new islands mount instead ([below](#trusted-types)).

### The proxy: seed and URL

A Server Component can neither set a cookie nor read the page's path. `marinerProxy` (from `mariner-fe/next/proxy`, in `proxy.ts`) gives a new visitor the canary seed (`mariner_seed`: set on the response, and added to the request so the islands render with the seed the browser keeps) and notes the page's URL in the `mariner-url` request header (the apps' routes and `context.request` need it). Without it, a canary's side holds for one page view only (a warning says so once) and the renders see the host's root as the URL.

With a proxy of your own, compose it with `marinerRequest(request)`, which returns the request's `headers` and the `cookie` to set:

```js
import { NextResponse } from 'next/server'
import { marinerRequest } from 'mariner-fe/next/proxy'

export function proxy(request) {
  const { headers, cookie } = marinerRequest(request)
  headers.set('x-nonce', nonce) // your own changes
  const response = NextResponse.next({ request: { headers } })
  if (cookie) response.headers.append('set-cookie', cookie)
  return response
}
```

### An island's redirect

An app may redirect while it renders on the server: a loader's `redirect()`, a guard. By default the page goes out with that island left to the browser, where its app navigates. With `islandRedirects: true`, `<MarinerIsland>` calls Next's own `redirect()` with where the island went:

- before anything of the page was sent, the response is Next's `307` with a `Location`;
- inside a `<Suspense>` boundary, or once the shell has left, the status is gone: Next navigates in the browser;
- on a client navigation, Next's router goes there.

It needs [`marinerProxy`](#the-proxy-seed-and-url): the apps redirect by the page's URL. Without it nothing redirects and a warning says so once. `marinerRequest` notes the app's `basePath` too, so the redirect has it once. A redirect to the page's own URL is none. The Pages Router has [its own way](#the-pages-router).

### Content Security Policy

The islands take the nonce of the request's `Content-Security-Policy`, else `x-nonce`: [Next's recipe](https://nextjs.org/docs/app/guides/content-security-policy) sets both in the proxy. The runtime's script and the stylesheets carry it (`style-src` applies to stylesheet links); the JSON scripts need none.

### Trusted Types

Under `require-trusted-types-for 'script'` a page's first load works as it is: React hydrates the server's HTML and writes none of it. On a client navigation (a prefetch, a server action) React creates the new elements in the browser, and what an island needs there, `dangerouslySetInnerHTML` and a `<script>`, both go through `innerHTML`, which the policy refuses. So for such a render, which `createMariner` tells by the request's Fetch Metadata (`Sec-Fetch-Mode` other than `navigate`: Next hides its own `RSC` header from `headers()`), the islands come without the server's HTML:

- the island holds its fallback as text, without `ssr`: it mounts in the browser, its `src` still the release the server chose;
- its app's cargo is a `<template data-mariner="cargo" data-app="…" data-json="…">`, which the app's code reads as it reads the script (no `cargo-data.js` request);
- the Lighthouse and Pinia state scripts, there for a hydration, are left out.

It applies when the request's `Content-Security-Policy` requires Trusted Types: Next's recipe sets the policy on the request in the proxy, as on the response. A policy only the response carries (`headers` in `next.config`, a CDN's) needs `trustedTypes: true`; `false` never applies it. Beside Mariner's own policy (`mariner`, see [Content Security Policy](./csp)) the page allows Vue's for Vue apps and Next's:

```js
const policy = `script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'nonce-${nonce}'; require-trusted-types-for 'script'; trusted-types mariner vue nextjs nextjs#bundler 'allow-duplicates'`
```

An island that mounts runs its app's own `mount` under the policy: an app that writes `innerHTML` itself (a plain JavaScript app's string) needs a policy of its own. `router.refresh()` mounts the page's islands again (a new element replaces the hydrated one). `next dev` itself evaluates code Trusted Types refuse: try the policy with `next build` and `next start`.

## The Pages Router

`pageIslands(context, islands)` in `getServerSideProps` renders a page's islands in one call (the seed cookie, when a canary draws one, set on `context.res`) and returns JSON-safe data for the page's props; the components of `mariner-fe/next/pages` (React only: they are in the browser's bundle too) write it.

```jsx
// lib/mariner.js: createMariner(…) as above, exporting pageIslands
import { MarinerIsland, MarinerRuntime } from 'mariner-fe/next/pages'
import { pageIslands } from '../lib/mariner'

export const getServerSideProps = async (context) => ({
  props: { mariner: await pageIslands(context, [{ name: 'catalog', props: { category: 'boots' } }]) },
})

export default function Shop({ mariner }) {
  return (
    <main>
      <MarinerRuntime data={mariner} />
      {mariner.islands.map((island) => (
        <MarinerIsland key={island.id} island={island} />
      ))}
    </main>
  )
}
```

When an island redirected while it rendered, `pageIslands`'s answer has `redirect` (with or without `islandRedirects`), for `getServerSideProps` to answer with; left alone, the island's app navigates in the browser:

```js
export const getServerSideProps = async (context) => {
  const mariner = await pageIslands(context, [{ name: 'orders' }], { base: '/shop' })
  if (mariner.redirect) return { redirect: { destination: mariner.redirect, statusCode: 302 } }
  return { props: { mariner } }
}
```

Each island takes `<MarinerIsland>`'s props. The Pages Router renders the body apart from `<head>`: React writes the stylesheets and the runtime's script at the start of `<body>`.

## Failures

The page never fails for an island. An island whose app throws, times out or is not built with `ssr` holds its fallback without `ssr` and mounts in the browser; a log line per call names those islands (`[mariner] next /shop/boots: islands left to the browser: catalog (…)`). An app that redirected is no failure ([An island's redirect](#an-island-s-redirect)).

A call that fails as a whole (in process the renderer; over HTTP the endpoint not reached, past the timeout, an answer that is not `200`, not JSON or no render result) leaves its islands their fallbacks too, with one warning per page view (`[mariner] next /shop/boots: catalog's islands left to the browser: …`, the endpoint's error with its status).

## In development

In `next dev` (`NODE_ENV` is `development`), without `url`, `MARINER_RENDER_URL` or `renderer`, `createMariner` renders through the [`sail dev`](./server-rendering#the-endpoint-in-sail-dev) running on this machine: the apps from their sources, no build. Start `sail dev` where the microfrontends are, and `next dev` on another port (`next dev -p 3001` beside `sail dev`'s 3000). Each `sail dev` notes itself in the user's temp dir (`mariner-dev-{uid}/`, removed when it stops); `createMariner` takes the one with its `rootBase` when the options name one, else the one whose working directory is nearest Next's, else the newest, and looks again every two seconds, so a `sail dev` started or restarted later is used. Then:

- each island's `src` is its app's dev `navigator.js`, its stylesheets the app's Vite server's (removed once the app ran: Vite's hot updates take over);
- `MarinerRuntime` writes `sail dev`'s `importmap.js?island`, a classic script with the apps' names, React's refresh preamble and Vue's hot updates for every Vue copy on the page, which then loads the island runtime;
- an edit of an app updates it in place, as on `sail dev`'s preview pages;
- a call may take 6 s (the dev renders' 5 s and a margin; `timeout` wins); no secret is sent.

While none runs, `dist` renders in process (point it at `sail build`'s output and `origin` at `sail serve`); without `dist` the islands mount in the browser, with one warning. `dev: false` keeps the production options in development. The edge runtime does not look: there `MARINER_RENDER_URL` may name `sail dev`'s endpoint (`http://localhost:3000/{rootBase}/_mariner/render`).

## How it differs from Next's own

A Mariner island is another app, built and released on its own, rendered by its own server module; Next renders only the element around it. Client components keep [`MarinerIsland` from `mariner-fe/navigator/react`](./islands#islands-inside-an-app): client-only, it mounts in the browser.
