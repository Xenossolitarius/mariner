# Next.js

`mariner-fe/next` puts the apps you built with Mariner on your Next.js pages, with their HTML already in the page. You write `<MarinerIsland>` where an app goes. Next renders the page, and Mariner renders the app inside it, whatever framework the app uses.

<Diagram label="The build gives you the apps’ files. Your Next.js server renders the page, with Mariner rendering the apps inside it. In the visitor’s browser the apps take over.">
  <WayStrip :way="4" />
</Diagram>

```jsx
// app/shop/[category]/page.jsx
import { MarinerIsland } from '../../mariner'

export default async function Shop({ params }) {
  const { category } = await params
  return <MarinerIsland name="catalog" props={{ category }} fallback="Loading…" />
}
```

When an app fails to render, the page goes out anyway, and that app starts in the browser.

::: warning Experimental
`mariner-fe/next` is part of [server rendering](./server-rendering), which is experimental: its API and what it puts in a page may change in a minor release. It is tested with Next.js 16.5 and React 19.3 (`next build` and `next start`, in process and over HTTP, Node's runtime and the edge runtime), and declares Next.js 16.
:::

## What You Need

- Next.js 16 (with React 19) on Node 22.19 or later.
- Apps built with [`ssr: true`](./ssr-apps#ssr-true-and-the-server-build).
- The build served to the browser, by `sail serve` or a CDN.
- The build's folder where the Next server can read it, or [a Mariner server](#two-ways-to-render) it can call.

## Setting It Up

**1. Leave the package to Node.** Next's bundler cannot follow how Mariner loads the apps' code:

```js
// next.config.mjs
export default { serverExternalPackages: ['mariner-fe'] }
```

**2. Say where the build is**, in a module of its own, so every page uses the same one:

```js
// app/mariner.js
import { createMariner } from 'mariner-fe/next'

export const { MarinerIsland, MarinerRuntime } = createMariner({
  dist: process.env.MARINER_DIST, // the build sail build wrote
  rootBase: 'cdn',
  origin: 'https://cdn.example.com', // where the browser loads it from
})
```

**3. Add the script that starts the apps** in the browser, in the root layout:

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

**4. Add Next's proxy.** A Server Component can neither set a cookie nor read the page's path, so this does both for Mariner:

```js
// proxy.js
import { marinerProxy } from 'mariner-fe/next/proxy'

export function proxy(request) {
  return marinerProxy(request)
}

export const config = { matcher: ['/((?!_next/|favicon.ico).*)'] }
```

Apps with routes need it, and so does a [canary](./releases). You can [combine it with a proxy of your own](#the-proxy-seed-and-url).

Now write `<MarinerIsland>` in any page, as above. On the Pages Router, see [below](#the-pages-router).

## Two Ways to Render

Mariner can render the apps in Next's own process, as set up above, or on a Mariner server that Next calls over HTTP. The pages are the same.

For the second, run `sail serve --render` and name no folder:

::: code-group

```js [In process]
// app/mariner.js
import { createMariner } from 'mariner-fe/next'

export const { MarinerIsland, MarinerRuntime } = createMariner({
  dist: process.env.MARINER_DIST,
  rootBase: 'cdn',
  origin: 'https://cdn.example.com',
})
```

```js [Over HTTP]
// app/mariner.js
import { createMariner } from 'mariner-fe/next'

// MARINER_RENDER_URL=https://mariner.internal/cdn/_mariner/render, MARINER_RENDER_SECRET=…
export const { MarinerIsland, MarinerRuntime } = createMariner({ origin: 'https://cdn.example.com' })
```

:::

|                 | In process (`dist`)                                                 | Over HTTP (`url`, or `MARINER_RENDER_URL`)                                                                  |
| --------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| Pick it when    | One deployment, the fastest page: Next and the build on one machine | The Mariner server scales, deploys and fails apart from Next, or Next runs on the edge or without the build |
| What Next needs | The build's folder on its disk, Node's runtime                      | The endpoint's URL and secret. No build, on Node's runtime or the [edge runtime](#the-edge-runtime)         |
| What it costs   | The apps run in Next's process, with its memory. No network         | One request per app and React pass                                                                          |
| Releases        | `sail promote` and `sail rollback` in that folder apply in seconds  | The Mariner server's                                                                                        |

[Choosing by the Options](#choosing-by-the-options) has the fine print.

## `<MarinerIsland>`

An async Server Component. Its props:

| Prop        |                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------ |
| `name`      | The app                                                                                                                  |
| `props`     | Its props (typed by `MarinerIslands`, as [`sail generate`](./type-generation) writes it)                                 |
| `fallback`  | Text it shows when its render failed, until its app starts in the browser                                                |
| `id`        | The island's `id` (default `mariner-1`, `mariner-2`, … in the order the page's islands render): its app's `useId` prefix |
| `loading`   | When the app's code loads: `eager` (default), `visible`, `idle`                                                          |
| `timeout`   | Gives up on a navigator module that takes longer (ms)                                                                    |
| `className` | The element's `class`                                                                                                    |
| `ssr`       | `false`: the app starts in the browser only, for an app built without `ssr`                                              |
| `cargo`     | The app's [cargo for the page view](./ssr-cargo), its data from your code ([below](#giving-an-app-its-data))             |
| `base`      | The path this app's [routes](./ssr-state-and-routes#helm-on-the-server) start from                                       |

Put `<MarinerRuntime>`, the script that starts the apps, in the root layout once. It takes a `nonce`.

In a Client Component use [`MarinerIsland` from `mariner-fe/navigator/react`](./islands#islands-inside-an-app) instead. It starts the app in the browser.

### Giving an App Its Data

Your page often has an app's data already. Give it as `cargo`, and the app's `useCargo()` returns it, in the render and in the browser:

```jsx
<MarinerIsland name="account" cargo={{ name: user.name, plan: user.plan }} />
```

The app's own `cargo.ts` then does not run. The app's [cargo mode](./cargo#cargo-modes) must be `page`, `runtime` or `inline`: an app with its data built in refuses it. When a page has several islands of one app, give it on one of them.

## Streaming

Wrap islands in `<Suspense>`: Next streams the page around them, as it streams any async Server Component.

```jsx
<MarinerIsland name="header" />
<Suspense fallback={<p>Loading the catalog…</p>}>
  <MarinerIsland name="catalog" props={{ category }} />
</Suspense>
```

An island in a boundary arrives with the boundary, its stylesheet loaded before React reveals it, and starts at once. The islands outside it start while the rest of the page is still coming.

## In Development

Start [`sail dev`](./dev-server) where your apps are, and `next dev` on another port:

```bash
sail dev --rootBase cdn   # port 3000
next dev -p 3001
```

`next dev` finds the running `sail dev` by itself and renders the apps from their sources. There is no build to make, and an edit of an app updates it in place.

While no `sail dev` runs, the apps come from `dist` (point it at `sail build`'s output and `origin` at `sail serve`). Without `dist` they start in the browser, with one warning. [How `next dev` Finds `sail dev`](#how-next-dev-finds-sail-dev) has the details.

## When Something Fails

The page never fails for an app. An app that throws, takes too long or is not built with `ssr` shows its `fallback` and starts in the browser. A log line per call names those islands:

```txt
[mariner] next /shop/boots: islands left to the browser: catalog (…)
```

A call that fails as a whole leaves its islands their fallbacks too, with one warning per page view (`[mariner] next /shop/boots: catalog's islands left to the browser: …`). In process that is the renderer itself failing. Over HTTP it is an endpoint not reached, a timeout, or an answer that is not `200`, not JSON or no render result. The warning has the endpoint's error with its status.

An app that redirected is no failure ([An Island's Redirect](#an-island-s-redirect)).

## The Pages Router

There, `getServerSideProps` renders the page's islands, and two components write them. In `lib/mariner.js`, call `createMariner(…)` as above and export `pageIslands`:

```jsx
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

Each island in the list takes `<MarinerIsland>`'s props. `pageIslands` renders them in one call and returns data that is safe as the page's props. When a canary draws a seed cookie, it sets it on `context.res`.

The components of `mariner-fe/next/pages` import only React, since they are in the browser's bundle too. The Pages Router renders the body apart from `<head>`, so React writes the stylesheets and the runtime's script at the start of `<body>`.

## Advanced

### `createMariner(options)`

It returns `MarinerIsland`, `MarinerRuntime`, `pageIslands`, `renderer` and `close()`.

In both ways:

| Option            |                                                                                                                                                                                         |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `origin`          | Where the browser loads the build (the runtime's script; in process the islands' `src` too)                                                                                             |
| `renderer`        | A renderer of your own (`createMarinerRenderer`'s, or anything with its `renderIslands`), in place of one made here                                                                     |
| `base`            | The pages' Helm base (`/shop`) for [apps with routes](./ssr-state-and-routes#helm-on-the-server); an island's `base` wins                                                               |
| `islandRedirects` | An island that redirects while it renders redirects the visitor, through Next's `redirect()` ([An Island's Redirect](#an-island-s-redirect)). Off by default                            |
| `dev`             | In development, without `url`, `MARINER_RENDER_URL` or `renderer`: render through the `sail dev` running on this machine ([In Development](#in-development)); `false`: as in production |
| `trustedTypes`    | Pages under [Trusted Types](#trusted-types): by default when the request's `Content-Security-Policy` requires them; `true` for a policy only the response carries, `false` never        |

#### In Process

It takes [`createMarinerRenderer`'s options](../api/server/rendering#createmarinerrenderer): `dist`, `rootBase`, `origin`, `overrides`, `canary`, `releaseTtl`, `timeout`, `cache`, `threads`, …

The renderer is imported on first use, and a process makes one per options: a module Next evaluates again (development, a route's chunk) uses the same one.

`cache: { store: 'redis://…' }` shares the kept renders between the Next server's processes ([a store shared between processes](./ssr-caching#a-store-shared-between-processes), experimental). A spec such as this one keeps one renderer per process for every `createMariner` with the same options. A store object makes one each.

#### Over HTTP

The options win over the variables, which are read when `createMariner` runs (a bad `MARINER_RENDER_TIMEOUT` is the default).

| Option           | Environment variable           | Default                                                      |                                                                                                                                      |
| ---------------- | ------------------------------ | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| `url`            | `MARINER_RENDER_URL`           | none                                                         | The render endpoint: `https://mariner.internal/cdn/_mariner/render` (http or https)                                                  |
| `secret`         | `MARINER_RENDER_SECRET`        | none                                                         | Sent as `Authorization: Bearer …`: the Mariner server's `SAIL_RENDER_SECRET`                                                         |
| `timeout`        | `MARINER_RENDER_TIMEOUT`       | 1500 ms (the variable in seconds: `1.5`)                     | How long a call may take; past it its islands mount in the browser                                                                   |
| `forwardHeaders` |                                | `cookie`, `mariner-release`, `accept-language`, `user-agent` | The request headers the endpoint gets (the visitor's others stay in Next; in process every header goes)                              |
| `socket`         | `MARINER_RENDER_SOCKET`        | none                                                         | A [Unix domain socket](#over-a-unix-socket) every call connects to, in place of the URL's host and port                              |
| `socketBuffer`   | `MARINER_RENDER_SOCKET_BUFFER` | 128 KiB (`128k`)                                             | With `socket`: each connection's [buffers](#over-a-unix-socket) at least this many bytes; `false` (the variable: `off`) the system's |
| `fetch`          |                                | the global `fetch`                                           | How to call it (with a `socket` too, `fetch` makes the calls and the socket is not used)                                             |
| `rootBase`       |                                | the URL's path before `/_mariner/render`                     | Where the runtime's script is (`{origin}/{rootBase}/mariner-island.js`)                                                              |

### Choosing by the Options

- `dist` (or `files`) renders in process. Else `url`, else `MARINER_RENDER_URL`, renders over HTTP.
- `dist` and `url` together are refused (a `TypeError` naming both).
- With neither, the islands mount in the browser and one warning says why.

**In process**, Mariner's [`createMarinerRenderer`](../api/server/rendering#createmarinerrenderer) runs over the build's folder. It loads each app's server module and cargo with `import()` and can run render threads, which a bundler cannot follow: that is why Next leaves the package to Node. Next reads the folder again within `releaseTtl`, so `sail promote` and `sail rollback` apply without a restart.

**Over HTTP**, a Mariner server (`sail serve --render`, or `createMarinerHandler({ render })`) answers `POST /{rootBase}/_mariner/render`, which Next calls with `fetch`. The renderer is never loaded, not even a `node:` module, but leaving the package to Node does no harm. The server needs `SAIL_RENDER_SECRET`, and Next the same secret.

Both make one page view per request (each app's calls chained by their `context`), with the seed from `marinerProxy` sent as the call's `seed` and the visitor's cookies forwarded. In both, the head goes through React's hoisting, the island's `src` and attributes come from the answer, and `<Suspense>` and `pageIslands` work alike.

`next` is an optional peer of `mariner-fe`. The package imports Next's own `next/headers.js` and `next/server.js`.

### What the Page Gets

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

- **`<MarinerIsland>`** writes a `<mariner-island>` element holding the app's server HTML. The browser [hydrates](./islands#server-rendered-html-ssr) what it finds.
- **Before it** comes the head part its render gave. Each app's stylesheet is a `<link rel="stylesheet" precedence="mariner">`, which React 19 hoists into `<head>` once per page. The cargo and Lighthouse state scripts stay where they are, and the app's browser code reads them there.
- **React never hydrates or changes** what is inside the island: the island runtime and the app own it.
- **`<MarinerRuntime nonce?>`** writes the island runtime's script (`<script type="module" async>`), which React hoists into `<head>` too.

### One Page View per Request

The islands of one request are one [page view](./ssr-apps#cargo-one-page-view-one-value): one seed, each app's release chosen once, its cargo run once, its head part written once.

The islands of an app that React renders in one pass are one call. An island React meets later (in a Suspense boundary, below a component that awaited something) is a call of its own carrying the earlier one's context. Each app's calls are its own: apps never wait for each other.

### Client Navigations

A link to another page fetches its Server Components: their islands render on the server again and the new elements hydrate in place.

- **Cargo:** the render's cargo comes with them, and an app's `useCargo()` reads the newest on the page (a script added or changed since it last looked). So an app whose cargo changes between page views (a time, a count) hydrates with what the server rendered.
- **Lighthouse's state** stays the page's: one graph per document.
- **A new render of an island is a new element.** React never writes new HTML into a running app.
- **Under Trusted Types** the new islands mount instead ([Trusted Types](#trusted-types)).

### The Proxy: Seed and URL

`marinerProxy` (from `mariner-fe/next/proxy`, in `proxy.js` or `proxy.ts`) does two things:

- It gives a new visitor the canary seed (`mariner_seed`). The cookie is set on the response, and added to the request so the islands render with the seed the browser keeps.
- It notes the page's URL in the `mariner-url` request header. The apps' routes and `context.request` need it.

Without it, a canary's side holds for one page view only (a warning says so once) and the renders see the host's root as the URL.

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

### An Island's Redirect

An app may redirect while it renders on the server: a loader's `redirect()`, a guard. By default the page goes out with that island left to the browser, where its app navigates. With `islandRedirects: true`, `<MarinerIsland>` calls Next's own `redirect()` with where the island went:

- before anything of the page was sent, the response is Next's `307` with a `Location`
- inside a `<Suspense>` boundary, or once the shell has left, the status is gone: Next navigates in the browser
- on a client navigation, Next's router goes there

It needs [`marinerProxy`](#the-proxy-seed-and-url): the apps redirect by the page's URL. Without it nothing redirects and a warning says so once. `marinerRequest` notes the app's `basePath` too, so the redirect has it once. A redirect to the page's own URL is none.

**In the Pages Router**, `pageIslands`'s answer has `redirect` when an island redirected (with or without `islandRedirects`), for `getServerSideProps` to answer with. Left alone, the island's app navigates in the browser:

```js
export const getServerSideProps = async (context) => {
  const mariner = await pageIslands(context, [{ name: 'orders' }], { base: '/shop' })
  if (mariner.redirect) return { redirect: { destination: mariner.redirect, statusCode: 302 } }
  return { props: { mariner } }
}
```

### Content Security Policy

The islands take the nonce of the request's `Content-Security-Policy`, else `x-nonce`: [Next's recipe](https://nextjs.org/docs/app/guides/content-security-policy) sets both in the proxy. The runtime's script and the stylesheets carry it (`style-src` applies to stylesheet links). The JSON scripts need none.

### Trusted Types

Under `require-trusted-types-for 'script'` a page's first load works as it is: React hydrates the server's HTML and writes none of it. On a client navigation (a prefetch, a server action) React creates the new elements in the browser. What an island needs there, `dangerouslySetInnerHTML` and a `<script>`, both go through `innerHTML`, which the policy refuses.

So for such a render the islands come without the server's HTML:

- the island holds its fallback as text, without `ssr`: it mounts in the browser, its `src` still the release the server chose
- its app's cargo is a `<template data-mariner="cargo" data-app="…" data-json="…">`, which the app's code reads as it reads the script (no `cargo-data.js` request)
- the Lighthouse and Pinia state scripts, there for a hydration, are left out

`createMariner` tells such a render by the request's Fetch Metadata (`Sec-Fetch-Mode` other than `navigate`: Next hides its own `RSC` header from `headers()`).

It applies when the request's `Content-Security-Policy` requires Trusted Types: Next's recipe sets the policy on the request in the proxy, as on the response. A policy only the response carries (`headers` in `next.config`, a CDN's) needs `trustedTypes: true`. `false` never applies it. Beside Mariner's own policy (`mariner`, see [Content Security Policy](./csp)) the page allows Vue's for Vue apps and Next's:

```js
const policy = `script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'nonce-${nonce}'; require-trusted-types-for 'script'; trusted-types mariner vue nextjs nextjs#bundler 'allow-duplicates'`
```

- An island that mounts runs its app's own `mount` under the policy: an app that writes `innerHTML` itself (a plain JavaScript app's string) needs a policy of its own.
- `router.refresh()` mounts the page's islands again (a new element replaces the hydrated one).
- `next dev` itself evaluates code Trusted Types refuse: try the policy with `next build` and `next start`.

### Over a Unix Socket

With the Mariner server on the same machine as Next (the same VM, or one Kubernetes pod with the socket in a volume both containers mount), the calls can go over a Unix domain socket. Start it with `sail serve --render --socket /run/mariner/mariner.sock` and set the path ([Over a Unix socket](./ssr-production#over-a-unix-socket)):

```bash
MARINER_RENDER_URL=http://localhost/cdn/_mariner/render
MARINER_RENDER_SOCKET=/run/mariner/mariner.sock
```

- Every call connects to that file, through undici's own `fetch` with an `Agent` on the socket. There is one per path in the process, its connections kept, shared by every renderer on that path.
- The URL keeps its path, and its host is only the `Host` header. An `https` URL is sent as `http` (the socket has no TLS).
- No proxy applies to these calls, not even one Node installs from the environment (`NODE_USE_ENV_PROXY`).
- A socket that is not there or that refuses is a failed call: the islands mount in the browser, and the warning names the socket.
- Node's runtime only: the edge runtime cannot open a socket, so there the calls go to the URL over the network, with one warning on the first.

**Its buffers.** macOS gives a Unix socket 8 KiB each way (TCP 128 KiB), so a large answer would cross it in many small reads. So each new connection gets send and receive buffers of at least 128 KiB, raised as undici's connector hands it over, before the first request is written. A buffer the system makes larger (Linux: about 208 KiB) is never lowered. Set another size with `MARINER_RENDER_SOCKET_BUFFER` or `socketBuffer` (bytes, or `256k`, `1m`). `off`, or `socketBuffer: false`, keeps the system's. A variable that is no size is one warning and 128 KiB; an option that is none throws.

It calls `setsockopt` through Node's built-in `node:ffi` (Node 26, no native addon). On Node 22 or 24 one warning says the calls keep the system's buffers, and they go on.

### The Edge Runtime

A route with `export const runtime = 'edge'` gets the package's `edge-light` entry: the same `createMariner`, rendering over HTTP only. `dist` there renders nothing (the edge runtime has no file system): the islands mount in the browser, with one warning. A layout shared by Node and edge routes may still use an in-process `createMariner` for `MarinerRuntime`, which renders nothing. Next.js 16 marks the edge runtime deprecated (`next build` warns).

### Render Threads in a Standalone Build

With `threads` and `output: 'standalone'`, name the [render threads'](./ssr-production#render-threads) script for Next to copy, since no import does. Without it Next's own thread renders, with one warning:

```js
// next.config.mjs
export default {
  output: 'standalone',
  serverExternalPackages: ['mariner-fe'],
  outputFileTracingIncludes: { '/**': ['./node_modules/mariner-fe/dist/server/render/thread.mjs'] },
}
```

### How `next dev` Finds `sail dev`

In `next dev` (`NODE_ENV` is `development`), without `url`, `MARINER_RENDER_URL` or `renderer`, `createMariner` renders through the [`sail dev`](./render-service#the-endpoint-in-sail-dev) running on this machine.

Each `sail dev` notes itself in the user's temp dir (`mariner-dev-{uid}/`, removed when it stops). `createMariner` takes the one with its `rootBase` when the options name one, else the one whose working directory is nearest Next's, else the newest. It looks again every two seconds, so a `sail dev` started or restarted later is used. Then:

- each island's `src` is its app's dev `navigator.js`, its stylesheets the app's Vite server's (removed once the app ran: Vite's hot updates take over)
- `MarinerRuntime` writes `sail dev`'s `importmap.js?island`, a classic script with the apps' names, React's refresh preamble and Vue's hot updates for every Vue copy on the page, which then loads the island runtime
- an edit of an app updates it in place, as on `sail dev`'s preview pages
- a call may take 6 s (the dev renders' 5 s and a margin; `timeout` wins), and no secret is sent

`dev: false` keeps the production options in development. The edge runtime does not look: there `MARINER_RENDER_URL` may name `sail dev`'s endpoint (`http://localhost:3000/{rootBase}/_mariner/render`).

### How It Differs From Next's Own

A Mariner island is another app, built and released on its own, rendered by its own server module. Next renders only the element around it. Client components keep [`MarinerIsland` from `mariner-fe/navigator/react`](./islands#islands-inside-an-app): client-only, it mounts in the browser.
