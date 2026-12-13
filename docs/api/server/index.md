# Server API

`mariner-fe/server` is what [`sail serve`](../../guide/serve-mode) runs, as functions for a server of your own. Use it when the apps' files should come from a server you already have, or when your server should put the apps' HTML into its pages.

<Diagram label="A request reaches your server. Your server hands it to Mariner's handler, which reads the build in dist and gives back the response.">
  <Flow>
    <Box title="Your server" note="Node, Bun, Deno, Workers" />
    <Arrow label="Request" />
    <Box kind="mariner" title="Mariner’s handler" note="what sail serve runs" />
    <Arrow label="reads" />
    <Box kind="file" title="dist/" note="sail build wrote it" />
  </Flow>
</Diagram>

The smallest server:

```ts
import http from 'node:http'
import { createMarinerHandler, toNodeListener } from 'mariner-fe/server'

const handler = createMarinerHandler({ dist: './dist', rootBase: 'cdn' })
http.createServer(toNodeListener(handler)).listen(4000)
```

The handler is a fetch handler, `(Request) => Promise<Response>`, so it runs wherever fetch's `Request` and `Response` are. [Bun and Deno](#bun-and-deno) take it as it is.

## What to Import

| You want to                                                  | Import                                                                                                                    |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| Serve a build from your own server                           | [`createMarinerHandler`](#createmarinerhandler), [`toNodeListener`](#tonodelistener)                                      |
| Read the build from a CDN, a bucket or a bundle              | [`remoteFiles`](#remotefiles), [`bundledFiles`](#bundledfiles)                                                            |
| Put the apps' HTML into the pages your Node server makes     | [`createMarinerRenderer`](./rendering#createmarinerrenderer)                                                              |
| Send such a page in parts                                    | [`renderIslandsStream`](./rendering#renderislandsstream), [`streamedMarkup`, `inOrderMarkup`](./rendering#streamedmarkup) |
| Write an app's cargo into a page yourself                    | [`embeddedCargo`](./rendering#embeddedcargo)                                                                              |
| Know which app has a page at a URL, to send a real `404`     | [`matchRoutes`](./rendering#matchroutes)                                                                                  |
| Let a backend in another language ask for the HTML over HTTP | the handler's `render` option: [the endpoints](./endpoints#the-render-endpoint)                                           |
| Put Mariner in front of a whole site                         | the handler's `proxy` option: [the proxy](./proxy), and [`toNodeUpgrade`](#tonodeupgrade) for its WebSockets              |
| Write a renderer of your own over the apps' server modules   | `runRender`, `renderIsland` and the rest of [the render scope](./rendering#a-renderer-of-your-own)                        |

Everything about rendering on the server is **experimental**: it may change in a minor release. That is the renderer, the render and page endpoints, the proxy and the probes.

The entry has no CLI code. It imports nothing of Node until it reads a dist dir on disk, answers a preview page or renders.

## createMarinerHandler

```ts
function createMarinerHandler(options: MarinerHandlerOptions): MarinerHandler
```

It answers what `sail serve` answers, from the same code:

| Request                                  | Answer                                                                                                                                                                |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The apps' files                          | Content-hashed ones `immutable`, the rest `no-cache` with an `ETag` (and a `304`)                                                                                     |
| `{app}/navigator.js` and the import maps | Those of the release this request runs: an override, its side of a canary, or the live one                                                                            |
| `{app}/cargo-data.js`                    | An app's `runtime` cargo, run for this request                                                                                                                        |
| An `inline` app's `navigator.js`         | The code with its cargo, run for this request. The same in each inline release's copy, `navigator-[hash].js`                                                          |
| `_mariner/…`                             | [The endpoints](./endpoints): the release choice, the route lookup, the probes, and with their options the override, the release index, the render and page endpoints |
| `_preview/…`                             | With `preview`: the [preview pages](../../guide/preview)                                                                                                              |
| Every path outside `/{rootBase}/`        | With `proxy`: the site behind Mariner, its pages' `ssr` islands rendered ([the proxy](./proxy))                                                                       |

It answers `GET`, `HEAD` and `OPTIONS`, and `405` to anything else. The render and page endpoints take `POST` only. `_releases/`, the apps' server modules and each app's `cargo.mjs` (server code, and the `cargo.js` of a dir an earlier mariner-fe built) are never served.

### Options

Every option is optional. Without any, the handler serves `./dist`.

**The build**

| Option       | `sail serve` | Default    | What it does                                                                                                                                                       |
| ------------ | ------------ | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dist`       | `--dist`     | `dist`     | Where `sail build` wrote, on disk. It reads `{dist}/{rootBase}` with `node:fs` and imports each cargo with `import()`                                              |
| `rootBase`   | `--rootBase` | none       | The URL path the dir is served under: `cdn` for `/cdn/…`                                                                                                           |
| `origin`     | none         | none       | The dir on another server, read over fetch: its URL (what `sail build` wrote to `{dist}/{rootBase}`), or [`{ url, …options }`](#remotefiles). Give `cargo` with it |
| `files`      | none         | none       | The dir from anywhere else (a bundle, a store), as [`MarinerFiles`](#the-files). Give `cargo` with it                                                              |
| `cargo`      | none         | `import()` | With `files` or `origin`: [how a `cargo.mjs` is imported](#the-cargo). Without it, `runtime` and `inline` cargo is `null` (said once per app)                      |
| `releaseTtl` | none         | `1000`     | How long what it read of the dir (manifests, releases, canaries) is used before it reads it again, in ms. With `origin`, the files' own `ttl` comes on top         |

**What it answers**

| Option           | `sail serve`      | Default   | What it does                                                                                                                                                              |
| ---------------- | ----------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `overrides`      | `--overrides`     | `false`   | Lets a request pick a release: the `Mariner-Release` header, the `mariner_release` cookie, the override endpoint, and the releases the import map carries for `?mariner=` |
| `overrideSecret` | a variable        | none      | With `overrides`: takes only [signed values](../../guide/releases#signed-overrides). Pass `SAIL_OVERRIDE_SECRET` from the environment yourself: the handler reads none    |
| `canary`         | none              | the dir's | Canaries by app, in place of `_releases/{app}/canary.json`: `{ release, share }`, or `null` for none. An app not named keeps its file's                                   |
| `preview`        | `--preview`       | `false`   | The [preview pages](../../guide/preview), with `mariner.host.html` from the working directory, or `{ template }`                                                          |
| `releaseIndex`   | `--release-index` | `false`   | [The release index](./endpoints#the-release-index), for `sail check --against <url>`                                                                                      |
| `cors`           | always on         | `true`    | Mariner's CORS: an `Origin` echoed with credentials allowed (else `*`), `Vary: Origin`, preflights answered. `false`: no CORS headers, for something in front to answer   |

**Server rendering** (experimental)

| Option          | `sail serve`       | Default     | What it does                                                                                                                                                                                 |
| --------------- | ------------------ | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `render`        | `--render`         | `false`     | [The render and page endpoints](./endpoints#the-render-endpoint): `true`, or `{ origin, timeout, secret }`                                                                                   |
| `proxy`         | `--proxy`          | none        | [Mariner in front of the site](./proxy): its origin, or `MarinerProxyOptions`. Needs a `rootBase`                                                                                            |
| `serverModules` | none               | `import()`  | With `files` or `origin`: how an `ssr` app's server module is imported (`ServerModuleLoader`). `render` and `proxy` need it, and the preview pages render with it                            |
| `renderCache`   | `--render-cache`   | 64 MiB      | The apps' kept renders in this process: `{ maxSize, store, storeTimeout }`, or `false` ([below](#the-render-cache))                                                                          |
| `renderThreads` | `--render-threads` | none        | Renders in this many worker threads ([render threads](../../guide/ssr-production#render-threads)): one that outlives the timeout is stopped with its thread, which is replaced. Needs `dist` |
| `warm`          | `--warm`           | `'modules'` | What it imports before it says ready: `'none'`, `'modules'` or `'render'` ([health and readiness](./endpoints#health-and-readiness))                                                         |

```ts
type MarinerHandlerOptions = {
  dist?: string
  files?: MarinerFiles
  origin?: MarinerOrigin
  cargo?: CargoLoader
  rootBase?: string
  overrides?: boolean
  overrideSecret?: string
  canary?: Record<string, CanaryConfig | null>
  releaseTtl?: number
  preview?: boolean | MarinerPreviewOptions // { template?: string }
  cors?: boolean
  releaseIndex?: boolean
  render?: boolean | MarinerRenderOptions
  serverModules?: ServerModuleLoader
  proxy?: string | MarinerProxyOptions
  warm?: WarmLevel // 'none' | 'modules' | 'render'
  renderCache?: false | { maxSize?: number; store?: CacheStore | string; storeTimeout?: number }
  renderThreads?: number
}
```

### The Handler

```ts
type MarinerHandler = {
  (request: Request, context?: MarinerHandlerContext): Promise<Response>
  close: () => void
  warmed: Promise<WarmReport>
  stopping: () => void
  renderCacheStats: () => RenderCacheStats | undefined
  pageCacheStats: () => PageCacheStats | undefined
}
```

| Member               | What it does                                                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `handler(request)`   | Answers a request. Its second argument says what stands in front of it ([behind a cache](#the-context))                                  |
| `close()`            | Stops what it watches (the preview's host template)                                                                                      |
| `warmed`             | Resolves once [warming](./endpoints#warming) finished, with a report. It never rejects: failures are in the report                       |
| `stopping()`         | Says that a graceful stop began: [`/_mariner/ready`](./endpoints#health-and-readiness) answers `503` from then on                        |
| `renderCacheStats()` | The [render cache](#the-render-cache)'s counts (experimental). `undefined` before the first render, or with the cache off                |
| `pageCacheStats()`   | The [proxy's page cache](./proxy#whole-pages-kept)'s counts (experimental). `undefined` before the proxy answered, or with the cache off |

A server that starts warm and stops gracefully:

```ts
const handler = createMarinerHandler({ dist: './dist', rootBase: 'cdn', render: true })
const server = http.createServer(toNodeListener(handler))
await handler.warmed
server.listen(4000)
process.once('SIGTERM', () => {
  handler.stopping()
  server.close(() => process.exit(0))
  server.closeIdleConnections()
})
```

## toNodeListener

```ts
function toNodeListener(handler: FetchHandler): http.RequestListener

type FetchHandler = (request: Request) => Promise<Response>
```

`node:http` in front of a fetch handler, written by hand with no dependency. `sail serve` is `http.createServer(toNodeListener(createMarinerHandler(…)))`.

It streams bodies both ways, aborts the request's `signal` when the client goes away, and answers `500` (logged) when the handler throws. How it builds the `Request` and writes the `Response`: [toNodeListener in Detail](#tonodelistener-in-detail).

## Bun and Deno

Both take a fetch handler as it is:

```ts
// Bun
import { createMarinerHandler } from 'mariner-fe/server'
Bun.serve({ port: 4000, fetch: createMarinerHandler({ dist: './dist', rootBase: 'cdn' }) })
```

```ts
// Deno (deno run -A)
import { createMarinerHandler } from 'npm:mariner-fe/server'
Deno.serve({ port: 4000 }, createMarinerHandler({ dist: './dist', rootBase: 'cdn' }))
```

`dist` reads the dir through their Node APIs (`node:fs`, `import()` of a file URL). Both are in Mariner's tests, `render` and `proxy` too: see [Bun and Deno](../../guide/runtimes).

## The Files

The handler reads the build from one of three places. Give one of the options, not two:

| The build is                                      | Option   | With                                                                                  |
| ------------------------------------------------- | -------- | ------------------------------------------------------------------------------------- |
| On disk                                           | `dist`   | nothing else                                                                          |
| On another server: a static host, a bucket, a CDN | `origin` | `cargo`, for apps with `runtime` or `inline` cargo. See [`remoteFiles`](#remotefiles) |
| Anywhere else: in the server's bundle, in a store | `files`  | `cargo`, the same. See [`bundledFiles`](#bundledfiles)                                |

With `origin` the handler can run at the edge, in front of the host the build was uploaded to: [Releases at the edge](../../guide/releases#at-the-edge).

`files` is three functions over the dir:

```ts
type MarinerFiles = {
  read: (file: string) => Promise<Uint8Array | null>
  stat: (file: string) => Promise<MarinerFileInfo | null>
  list: (dir: string) => Promise<string[]>
}

type MarinerFileInfo = {
  size: number
  etag: string // changes when the content does
}
```

- **Paths** are relative to `{dist}/{rootBase}`, separated by `/`, with no leading `/` and no `.` or `..` segments: `app1/navigator.js`, `_releases/app1/v1/release.json`. `''` is the dir itself.
- **`read` and `stat`** return `null` for a directory or a missing file.
- **`list`** returns the names a directory holds, files and directories, or `[]`.
- **The `etag`** is sent as the file's `ETag`, and a `cargo.mjs` is imported again when its tag changes. Mariner's own is the first 8 characters of the bytes' SHA-256 in base64url.

### remoteFiles

```ts
function remoteFiles(origin: string | URL, options?: RemoteFilesOptions): MarinerFiles

type MarinerOrigin = string | ({ url: string } & RemoteFilesOptions) // the handler's origin option

type RemoteFilesOptions = {
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>)
  fetch?: (input: URL, init: RequestInit) => Promise<Response>
  ttl?: number
  maxBytes?: number
  apps?: string[]
}
```

The files of a dist dir on another server, read over fetch. It is what `origin` uses.

| Option     | Default | What it does                                                                                                         |
| ---------- | ------- | -------------------------------------------------------------------------------------------------------------------- |
| `headers`  | none    | Sent with every request, such as an `Authorization`. A function is called for each request, for a token that rotates |
| `fetch`    | `fetch` | How a file is fetched                                                                                                |
| `ttl`      | `1000`  | How long a file whose name has no hash is used before it is asked for again, in ms                                   |
| `maxBytes` | 32 MiB  | How much of the content-hashed files it keeps. The least recently used go first                                      |
| `apps`     | none    | The apps of the dir, when it does not say so itself: one built with `--no-release` and without a map                 |

On Workers, Deno and Bun nothing else is needed. Here with a token from the environment, and the apps' cargo bundled with the Worker:

```ts
import { createMarinerHandler, type CargoModule } from 'mariner-fe/server'

// The runtime and inline cargo of the apps, bundled with the Worker (from the build, not from the bucket)
const cargoModules: Record<string, () => Promise<CargoModule>> = {
  'app1/cargo.mjs': () => import('./dist/mfe/app1/cargo.mjs'),
}

const handler = createMarinerHandler({
  origin: { url: 'https://bucket.example.com/mfe/', headers: () => ({ Authorization: `Bearer ${env.ORIGIN_TOKEN}` }) },
  rootBase: 'mfe',
  cargo: async (file) => {
    const load = cargoModules[file]
    if (!load) throw new Error(`${file} is not bundled`) // the release has no cargo here: its data is null
    return load()
  },
})
```

**It never imports code from the origin.** `origin` is `remoteFiles` with the `cargo.mjs` files and the server modules left out: give `cargo` and `serverModules` for those. A release's cargo (`_releases/app1/v1/cargo.mjs`, for an override or a canary) runs only if it is bundled too. The [Nitro module](../../guide/nitro#an-origin-instead-of-the-files)'s `origin` bundles every `cargo.mjs` of a local copy of the dir this way.

How files are kept, and what happens when the origin is down: [Reading From an Origin](#reading-from-an-origin).

### bundledFiles

```ts
function bundledFiles(table: Record<string, BundledFile>): MarinerFiles

type BundledFile = {
  size: number
  etag: string
  load?: () => Promise<Uint8Array | string | { default: Uint8Array | string }>
}
```

Files from a table: each one's size and tag, and a lazy import of its content (text is UTF-8), loaded on its first `read` and then kept. A file with no `load` is known by its size and tag alone and never read. The Nitro module lists a release's `cargo.mjs` so: it runs from the cargo modules.

### The Cargo

```ts
type CargoLoader = (file: string, info: MarinerFileInfo) => Promise<CargoModule>
type CargoModule = { cargo?: unknown; default?: unknown } // the function each request runs
```

With `files` or `origin`, `cargo` imports a `cargo.mjs` of the dir by its path (`app1/cargo.mjs`, `_releases/app1/v1/cargo.mjs`). A server that bundled them returns the module it bundled. With `origin`, a release's cargo exists when this resolves for its path.

The handler imports each file once per version (its path and tag) and runs the module's `cargo` (or default) export per request. What it keeps, and dirs an earlier mariner-fe built: [The Cargo Modules It Keeps](#the-cargo-modules-it-keeps).

## toNodeUpgrade

```ts
function toNodeUpgrade(handler: MarinerHandler): NodeUpgrade

type NodeUpgrade = {
  (request: http.IncomingMessage, socket: Duplex, head: Buffer): void // the server's 'upgrade' listener
  wants: (request: http.IncomingMessage) => boolean // its shouldUpgradeCallback
  close: () => void // ends every WebSocket open; a later handshake gets a 503
}
```

The WebSockets of the site behind a handler with [`proxy`](./proxy), on a `node:http` server (experimental). `sail serve --proxy` is `toNodeListener` with it.

```ts
import http from 'node:http'
import { createMarinerHandler, toNodeListener, toNodeUpgrade } from 'mariner-fe/server'

const handler = createMarinerHandler({ dist: 'dist', rootBase: 'mfe', proxy: 'http://localhost:8000' })
const upgrade = toNodeUpgrade(handler)
const server = http.createServer({ shouldUpgradeCallback: upgrade.wants }, toNodeListener(handler))
server.on('upgrade', upgrade)

process.once('SIGTERM', () => {
  handler.stopping()
  upgrade.close() // a WebSocket has no response to finish: server.close() would wait for it
  server.close(() => handler.close())
})
```

- **The handshake** for a path outside `/{rootBase}/` goes to the site with the headers a page's request gets, over Node's own client (`node:http`, `node:https`, or the site's Unix socket). The `proxy.fetch` option is not used for it.
- **Once the site switches protocols**, the two connections are joined both ways. Mariner reads none of the frames. What the site answers instead goes back as it came.
- **No answer** within 30 s, or none at all, is a `502` (logged).
- **`wants`** takes only a WebSocket (`Upgrade: websocket`) for a path of the site's. It leaves every other request with `Upgrade` (a path of Mariner's, `h2c`) to Node, which answers it as the plain request it also is. Where Node has no `shouldUpgradeCallback`, the listener answers those itself through the handler and closes the connection after (a `400` for one with a body).
- **A handler without `proxy`** takes none: every request is a plain one.
- **The code** is imported on the first upgrade, so `mariner-fe/server` stays free of Node modules until then.

## Constants

`Cache-Control` and `Vary` values the handler sends:

| Name               | Value                                 | Sent on                                                                     |
| ------------------ | ------------------------------------- | --------------------------------------------------------------------------- |
| `CACHE_IMMUTABLE`  | `public, max-age=31536000, immutable` | Content-hashed files                                                        |
| `CACHE_REVALIDATE` | `no-cache`                            | `navigator.js`, the import maps, `mariner-island.js`, every other file      |
| `VARY_RELEASE`     | `Origin, Cookie, Mariner-Release`     | What the request's release choice decides (`navigator.js`, the maps, cargo) |

Limits and defaults of server rendering:

| Name                     | Value                               | What it is                                                                                |
| ------------------------ | ----------------------------------- | ----------------------------------------------------------------------------------------- |
| `RENDER_SERVICE_TIMEOUT` | `3000`                              | How long a render call may take by default, in ms                                         |
| `RENDER_MAX_ISLANDS`     | `64`                                | The most islands one call of [the render endpoint](./endpoints#the-render-endpoint) takes |
| `RENDER_MAX_BODY`        | 2 MiB                               | The largest body of the render endpoint                                                   |
| `PAGE_MAX_BODY`          | 8 MiB                               | The largest page [the page endpoint](./endpoints#the-page-endpoint) takes                 |
| `RENDER_CACHE_SIZE`      | 64 MiB                              | The [render cache](#the-render-cache)'s default size                                      |
| `STORE_TIMEOUT`          | `50`                                | How long a read of a shared store may take by default, in ms                              |
| `PROXY_CACHE_SIZE`       | 64 MiB                              | The proxy's [page cache](./proxy#whole-pages-kept)'s default size                         |
| `PROXY_MAX_BODY`         | 4 MiB                               | The largest page a buffered render of [the proxy](./proxy) reads                          |
| `PROXY_MODES`            | `buffered`, `in-order`, `any-order` | The proxy's modes                                                                         |
| `WARM_LEVELS`            | `none`, `modules`, `render`         | The values of [`warm`](./endpoints#warming)                                               |

## Advanced

### The Context

A handler's second argument says what stands in front of it:

```ts
type MarinerHandlerContext = {
  cached?: MarinerCacheKey // a cache in front keys this response by these
  address?: string // the client's IP address: the proxy's X-Forwarded-For (toNodeListener gives the socket's)
}

type MarinerCacheKey = {
  cookies: string[] | true // the cookies it keys by (true: the whole Cookie header)
  headers: string[] // the request headers, in lower case
  query: string[] | true // the query parameters (true: the whole query)
}
```

`cached` is for a cache that keeps responses the request's release choice decides: `cargo-data.js` and an `inline` app's `navigator.js`.

- **The cache keys everything the choice reads** (the override header and cookie, the seed cookie, the inline query parameters): the handler leaves `Cache-Control` and `Vary` to it.
- **It leaves one of them out**: the response is `no-store`, with a warning once per path.
- **The response draws a canary seed** (it sets the `mariner_seed` cookie), **or its cargo failed**: `no-store`, whatever the cache keys.
- **No `304`**: under a cache the handler answers none itself. The cache does.

The [Nitro module](../../guide/nitro#cache-rules-and-mariner-s-headers) passes its cache rules' keys this way.

### The Render Cache

Experimental. `renderCache` is the cache of the apps' kept renders, in this process. Only apps built with `ssr: { cache }` use it ([Caching per Microfrontend](../../guide/ssr-caching)), in the render endpoint, the proxy and the preview pages.

| Key            | Default             | What it does                                                                                                                                                                                                                   |
| -------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `maxSize`      | `RENDER_CACHE_SIZE` | Its size in bytes, from 1024                                                                                                                                                                                                   |
| `store`        | none                | A [store shared between processes](../../guide/ssr-caching#a-store-shared-between-processes) behind it: an unstorage storage, or a spec (`redis://…`, `fs:<dir>`). With `renderThreads` a spec only: each thread makes its own |
| `storeTimeout` | `STORE_TIMEOUT`     | How long a read of the store may take, in ms                                                                                                                                                                                   |

`renderCache: false` keeps nothing. The renders still see the request narrowed to what the cache's key would hold, so an app renders alike with the cache on or off.

### toNodeListener in Detail

- **The URL** is built from the `Host` header (`https` on a TLS socket). An unreadable `Host`, or one with credentials, falls back to `localhost`. Mariner reads `X-Forwarded-Proto: https` itself, for its cookies' `Secure`.
- **The `Request`** is read from Node's as the handler asks, not built whole for every request. Its URL, method, headers, `signal` and body are its own. `get` and `has` read Node's headers, and the first `set`, `append` or `delete` makes fetch's `Headers`. The body readers (`text()`, `json()`, …), `clone()` and the other members go to a fetch `Request` made then.
- **Passing it on**: it is `instanceof Request` and works as a `RequestInit`, but `fetch()` and `new Request()` take only fetch's own. Write `fetch(new Request(request.url, request))`.
- **A request body** (`POST` and the other methods but `GET` and `HEAD`) is the `Request`'s body stream, read from the socket as the handler reads it. A body the handler stops reading (it cancels the stream) flows away, so the connection goes on.
- **When the client goes away**, the request's `signal` aborts and the body stream is cancelled.
- **Response headers** keep their usual spelling (`Content-Type`, `ETag`), each `Set-Cookie` on its own line.
- **Response bodies**: none for `HEAD`, `204` and `304`. A body Mariner's handler already holds (its files, import maps, the render endpoint's JSON, a page the proxy rewrote) goes out at once with its `Content-Length`. Any other body streams (chunked), waiting for the socket to drain.
- **Mariner's own answers** reach this listener as objects that pass for a `Response` (`instanceof Response`) without being fetch's. The listener writes them from what they hold. Called any other way (Bun, Deno, Nitro, a test), the handler returns fetch's own `Response`.
- **Errors**: a handler that throws is a `500` (logged), and so is a response whose body was read before it could be sent. A method fetch has no `Request` for (`TRACE`, `CONNECT`) is a `405`.

### Reading From an Origin

- **A file is fetched when first asked for**, in one request for everyone asking at the time, and kept. The content-hashed files the handler names stay until `maxBytes` runs short. The others stay for `ttl`, then are asked for again with `If-None-Match` (or `If-Modified-Since`).
- **A `404` or `410`** is a missing file. A `401` or `403` is too, said once: give the origin's credentials in `headers`.
- **While the origin cannot be reached**, or answers `5xx`, the copy it has is used. Without one the request fails.
- **A static host lists no directories**, so `list` reads what the dir says of itself: the apps of `_releases/mariner-releases.json`, of the import maps and of `apps`, their releases and the shared packages' from the index, and the island runtime from `mariner-island.json`.

### The Cargo Modules It Keeps

- **The live apps' modules** (up to 256) are kept apart from the releases' (overrides and canaries: up to 32, the least recently run dropped first). A changed file is imported again, and a file's module is dropped when the dir no longer has it.
- **On Node**, `dist` imports a version as `cargo.mjs?v={etag}`. Node keeps each module it imported, so memory grows with each new version of a file (a deploy), not with requests.
- **A dir mariner-fe 3.0.x built** has `cargo.js` instead. The handler asks for `cargo.mjs` first, and for `cargo.js` only where a dir has no `cargo.mjs`. With `origin`, which cannot list the dir, it asks the loader for `cargo.mjs`, then for `cargo.js` when that rejects. So a loader that knows its files by path needs the new names, and keeps the old ones for a dir an earlier mariner-fe built.
- **An `inline` app on a page that embeds its cargo**: its module requested with `?mariner_cargo=page` (the [renderer](./rendering)'s pinned `src`) has `null` in place of its data, without a run, `no-store`.
