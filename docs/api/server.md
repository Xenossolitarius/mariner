# Server API

Imported from `mariner-fe/server`: the handler [`sail serve`](/guide/serve-mode) runs, for a server of your own. It is a fetch handler, `(Request) => Promise<Response>`, so it runs wherever fetch's `Request` and `Response` are: Node, Bun, Deno, Workers. It also has, experimental, the render service for server-rendered islands: in your server's process ([`createMarinerRenderer`](#createmarinerrenderer)) or over HTTP, the handler's [render endpoint](#the-render-endpoint) (`sail serve --render`). The entry has no CLI code and imports nothing of Node until it reads a dist dir on disk, answers a preview page or renders.

## createMarinerHandler

```ts
function createMarinerHandler(options: MarinerHandlerOptions): MarinerHandler

type MarinerHandler = {
  (request: Request, context?: MarinerHandlerContext): Promise<Response>
  close: () => void // stops what it watches (the preview's host template)
  warmed: Promise<WarmReport> // warming finished (never rejects; failures are in the report)
  stopping: () => void // a graceful stop began: /_mariner/ready answers 503 stopping from now on
  renderCacheStats: () => RenderCacheStats | undefined // the render cache's counts (experimental); none before a render, or off
  pageCacheStats: () => PageCacheStats | undefined // the proxy's page cache's counts (experimental); none before the proxy answered, or off
}
```

It answers what `sail serve` answers, from the same code: the apps' files (content-hashed ones `immutable`, the rest `no-cache` with an `ETag` and `304`), `navigator.js` and the import maps of the release each request runs (an override, a canary side, the live one), `runtime` cargo (`cargo-data.js`) and `inline` cargo (in `navigator.js`, and in each inline release's copy, `navigator-[hash].js`) run per request, the release choice for island pages without a map (`/{rootBase}/_mariner/choice`), the [route lookup](#the-route-lookup) (`/{rootBase}/_mariner/route`), the override endpoint, CORS, the [health and readiness probes](#health-and-readiness), with `releaseIndex` the release index (`/{rootBase}/_mariner/releases`), with `preview` the preview pages, and, with `render`, the [render endpoint](#the-render-endpoint) (`POST /{rootBase}/_mariner/render`); with `proxy`, every other path goes to the site behind it, its pages' `ssr` islands rendered ([the proxy](#the-proxy)). An `inline` app's module requested with `?mariner_cargo=page` (the [render service](#createmarinerrenderer)'s pinned `src`, on a page that embeds the app's cargo) gets `null` in place of its data, without a run, `no-store`. `_releases/` and each app's `cargo.mjs` (server code; and the `cargo.js` of a dir an earlier mariner-fe built) are never served, and it answers `GET`, `HEAD` and `OPTIONS` only (`405` otherwise; the render endpoint `POST` only).

The dir is on disk (`dist`), in files you give it (`files`), or on another server it reads over fetch (`origin`: a static host, a bucket, a CDN). With `origin` the handler runs at the edge, in front of the host the build was uploaded to; see [Releases at the edge](/guide/releases#at-the-edge).

```ts
import http from 'node:http'
import { createMarinerHandler, toNodeListener } from 'mariner-fe/server'

const handler = createMarinerHandler({ dist: './dist', rootBase: 'cdn', overrides: true })
http.createServer(toNodeListener(handler)).listen(4000)
```

### Options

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
  preview?: boolean | { template?: string }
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

| Option           | `sail serve`              | Default                 | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---------------- | ------------------------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist`           | `--dist`                  | `dist`                  | Where `sail build` wrote, on disk: the files are read from `{dist}/{rootBase}` (`node:fs`), each cargo imported with `import()`                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `files`          | (none)                    | none                    | The files from elsewhere instead (a bundle, a store): `{dist}/{rootBase}` as [`MarinerFiles`](#the-files). Give `cargo` with it                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `origin`         | (none)                    | none                    | Or the dir on another server, read over fetch: its URL (what `sail build` wrote to `{dist}/{rootBase}`), or [`{ url, …RemoteFilesOptions }`](#remotefiles). Never imports code from it: give `cargo`                                                                                                                                                                                                                                                                                                                                                                                      |
| `cargo`          | (none)                    | `import()` of the file  | How a `cargo.mjs` is imported, with `files` or `origin`. With `origin`, a release's cargo exists when this resolves for its path; without it, runtime and inline cargo is `null` (said once per app)                                                                                                                                                                                                                                                                                                                                                                                      |
| `rootBase`       | `--rootBase`              | none                    | The URL path the dir is served under: `cdn` for `/cdn/…`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `overrides`      | `--overrides`             | `false`                 | The `Mariner-Release` header, the `mariner_release` cookie, the override endpoint (`/{rootBase}/_mariner/override`) and the releases the import map carries for `?mariner=`                                                                                                                                                                                                                                                                                                                                                                                                               |
| `overrideSecret` | `SAIL_OVERRIDE_SECRET`    | none                    | With overrides: take only [signed values](/guide/releases#signed-overrides). The handler reads no environment: pass `process.env.SAIL_OVERRIDE_SECRET`                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `canary`         | (the dir's `canary.json`) | the dir's               | Canaries by app, in place of `_releases/{app}/canary.json`: `{ release, share }`, `null` for none. An app not named keeps its file's                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `releaseTtl`     | (1 s)                     | `1000`                  | How long what it read of the dir (manifests, releases, canaries) is used before it reads it again, in ms (with `origin`, the files' own `ttl` comes on top)                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `preview`        | `--preview`               | `false`                 | The [preview pages](/guide/preview) at `/{rootBase}/_preview/…`, with `mariner.host.html` from the working directory (or `{ template }`). Reads the template from disk. With `serverModules` (or `dist`), the islands of `ssr` apps are [rendered on the server](/guide/preview#server-rendering)                                                                                                                                                                                                                                                                                         |
| `cors`           | (always on)               | `true`                  | Mariner's CORS: an `Origin` echoed with credentials allowed (else `*`), `Vary: Origin`, preflights answered. `false`: no CORS headers, for something in front to answer                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `releaseIndex`   | `--release-index`         | `false`                 | `/{rootBase}/_mariner/releases`: JSON (`no-store`) of each app's live release, canary and kept releases with their manifests' `exports`, `imports` and `types` (no cargo, no code), what [`sail check --against <url>`](/guide/check#against-what-is-deployed) reads to see them. `404` without it                                                                                                                                                                                                                                                                                        |
| `render`         | `--render`                | `false`                 | The [render endpoint](#the-render-endpoint), `POST /{rootBase}/_mariner/render` (experimental): `true`, or `{ origin, timeout, secret }` (`--render-origin`, `--render-timeout`, `SAIL_RENDER_SECRET`). `404` without it                                                                                                                                                                                                                                                                                                                                                                  |
| `serverModules`  | (`import()` of the file)  | with `dist`, `import()` | `ServerModuleLoader`: how an `ssr` app's server module is imported, with `files` or `origin` (never read from the origin: its `info` there is a fixed one). `render` and `proxy` need it (with `dist` it is Node's `import()` of the file)                                                                                                                                                                                                                                                                                                                                                |
| `proxy`          | `--proxy`                 | none                    | Mariner in front of the site ([below](#the-proxy), experimental): its origin, or `MarinerProxyOptions`. Needs a `rootBase`                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `renderCache`    | `--render-cache`          | 64 MiB                  | The render service's cache of the apps' kept renders, in this process ([caching per microfrontend](/guide/server-rendering#caching-per-microfrontend), experimental): `{ maxSize }` in bytes (from 1024), or `false` for none (renders still see the narrowed request). Only apps built with `ssr: { cache }` use it. `store`: a [store shared between processes](/guide/server-rendering#a-store-shared-between-processes) behind it, an unstorage storage or a spec (`redis://…`, `fs:<dir>`; with `renderThreads` a spec only), `storeTimeout` how long a read of it may take (ms, 50) |
| `renderThreads`  | `--render-threads`        | none                    | The render service in this many worker threads ([render threads](/guide/server-rendering#render-threads), experimental): a render past the timeout is stopped with its thread, which is replaced. Needs `dist` (each thread reads the dir from disk)                                                                                                                                                                                                                                                                                                                                      |
| `warm`           | `--warm`                  | `'modules'`             | What the handler imports as soon as it is made, before `/{rootBase}/_mariner/ready` says ready ([below](#health-and-readiness), experimental): `'none'`, `'modules'` (every live and canary release's `cargo.mjs` and server module) or `'render'` (then each `ssr` app rendered once with empty props)                                                                                                                                                                                                                                                                                   |

### Health and readiness

Experimental. Every handler answers two probes, before anything else it does (the proxy included): `GET` or `HEAD`, `Cache-Control: no-store`, `application/json`, no CORS, no secret; another method is a `405` with `Allow: GET, HEAD`.

| URL                           | Answers                                                                                                                                                        |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/{rootBase}/_mariner/health` | `200` `{"status":"ok"}`, always: it checks nothing else (not the files, not the site behind `proxy`)                                                           |
| `/{rootBase}/_mariner/ready`  | `200` `{"status":"ready"}` once `warmed` resolved and before `stopping()`; else `503` `{"status":"warming"}` or `{"status":"stopping"}`, with `Retry-After: 1` |

The handler starts warming as it is made (`warm`, default `'modules'`): it imports the live and canary releases' `cargo.mjs` files and, with `render`, `proxy` or `preview` and a server module loader, their server modules, through the caches the requests use. With `'render'` it then renders each `ssr` app once, with empty props, in one call (its cargo runs then). `warmed` resolves with what it did:

```ts
type WarmReport = {
  level: WarmLevel
  ms: number
  cargo: number // cargo modules imported
  modules: number // server modules imported
  rendered: number // apps rendered once ('render')
  failures: { app: string; what: 'state' | 'cargo' | 'module' | 'render'; error: string }[]
}
```

A failure is logged and leaves that app cold; `warmed` never rejects, and `/ready` says ready once it settled. Requests are answered while it runs: to take no traffic before, listen once `warmed` resolved (as `sail serve --workers` does in each worker), or let a load balancer probe `/ready`.

Call `stopping()` when the server begins a graceful stop (`SIGTERM`), before it closes: `/ready` answers `stopping` from then on, so a load balancer takes the server out while the requests in flight finish.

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

`WARM_LEVELS` (`['none', 'modules', 'render']`) and the types `WarmLevel` and `WarmReport` are exported. Why liveness must not depend on anything else, and a Kubernetes example: [Health and readiness](/guide/server-rendering#health-and-readiness).

### The context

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

Say what a cache in front of the handler keys a response by, and the responses the request's release choice decides (`cargo-data.js`, an `inline` app's `navigator.js`) leave `Cache-Control` and `Vary` to that cache when it keys everything the choice reads (the override header and cookie, the seed cookie, the inline query parameters), and are `no-store` (with a warning, once per path) when it does not. A response that draws a canary seed (it sets the `mariner_seed` cookie) or whose cargo failed is `no-store` whatever the cache keys, and under a cache the handler answers no `304` itself (the cache does). The [Nitro module](/guide/nitro#cache-rules-and-mariner-s-headers) passes its cache rules' keys this way.

## The Files

`dist` reads a directory on disk. Anything else (files a bundler put in the server, an object store) goes in through three functions:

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

Paths are relative to `{dist}/{rootBase}`, `/`-separated, with no leading `/` and no `.` or `..` segments (`app1/navigator.js`, `_releases/app1/v1/release.json`; `''` is the dir). `read` and `stat` return `null` for a directory or a missing file; `list` returns the names a directory holds, files and directories, or `[]`. The `etag` is sent as the file's `ETag`, and a `cargo.mjs` is imported again when its tag changes: Mariner's is the first 8 characters of the bytes' SHA-256 in base64url.

### bundledFiles

```ts
function bundledFiles(table: Record<string, BundledFile>): MarinerFiles

type BundledFile = {
  size: number
  etag: string
  load?: () => Promise<Uint8Array | string | { default: Uint8Array | string }>
}
```

Files from a table: each one's size and tag, and a lazy import of its content (text is UTF-8), loaded on its first `read` and then kept. A file with no `load` is known by its size and tag alone and never read (the Nitro module lists a release's `cargo.mjs` so: it runs from the cargo modules).

### The cargo

```ts
type CargoLoader = (file: string, info: MarinerFileInfo) => Promise<CargoModule>
type CargoModule = { cargo?: unknown; default?: unknown } // the function each request runs
```

With `files`, `cargo` imports a `cargo.mjs` of the dir (`app1/cargo.mjs`, `_releases/app1/v1/cargo.mjs`): a server that bundled them returns the module it bundled. mariner-fe 3.0.x built it as `cargo.js`: the handler asks for `cargo.mjs` first and for `cargo.js` only where a dir has no `cargo.mjs` (with `origin`, where it lists nothing, it asks the loader for `cargo.mjs`, then for `cargo.js` when that rejects), so a loader that knows its files by path needs the new names, and keeps the old ones for a dir an earlier mariner-fe built. The handler imports each file once per version (its path and tag) and runs the module's `cargo` (or default) export per request; a changed file is imported again. It keeps the live apps' modules (up to 256) apart from the releases' (overrides and canaries: up to 32, the least recently run dropped first), and drops a file's module when the dir no longer has it. On Node, `dist` imports a version as `cargo.mjs?v={etag}`: Node keeps each module it imported, so memory grows with each new version of a file (a deploy), not with requests.

### remoteFiles

```ts
function remoteFiles(origin: string | URL, options?: RemoteFilesOptions): MarinerFiles

type MarinerOrigin = string | ({ url: string } & RemoteFilesOptions)

type RemoteFilesOptions = {
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>)
  fetch?: (input: URL, init: RequestInit) => Promise<Response>
  ttl?: number // default 1000 (ms)
  maxBytes?: number // default 32 MiB
  apps?: string[]
}
```

The files of a dist dir on another server, read over fetch: what `origin` uses (`createMarinerHandler({ origin })` is `remoteFiles` with the `cargo.mjs` files and the server modules left out: never code from the origin). A file is fetched when first asked for, by everyone asking at the time in one request, and kept: the content-hashed files the handler names until `maxBytes` runs short (the least recently used go first), the others for `ttl`, then asked again with `If-None-Match` (or `If-Modified-Since`). A `404` or `410` is a missing file; a `401` or `403` too, said once (give the origin's credentials in `headers`: a function is called for each request, for a token that rotates). While the origin cannot be reached, or answers `5xx`, the copy it has is used; without one the request fails.

A static host lists no directories, so `list` reads what the dir says of itself: the apps of `_releases/mariner-releases.json`, of the import maps and of `apps`, their releases and the shared packages' from the index, and the island runtime from `mariner-island.json`. A dir built with `--no-release` and without a map needs `apps`.

On Workers, Deno and Bun nothing else is needed; `origin` with a token from the environment:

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

A release's cargo (`_releases/app1/v1/cargo.mjs`, for an override or a canary) runs only if it is bundled too. The [Nitro module](/guide/nitro#an-origin-instead-of-the-files)'s `origin` bundles every `cargo.mjs` of a local copy of the dir this way.

## toNodeListener

```ts
function toNodeListener(handler: (request: Request) => Promise<Response>): http.RequestListener
```

`node:http` in front of a fetch handler, written by hand (no dependency): `sail serve` is `http.createServer(toNodeListener(createMarinerHandler(…)))`.

- The `Request`'s URL is built from the `Host` header (`https` on a TLS socket; an unreadable `Host`, or one with credentials, falls back to `localhost`), its headers as Node joined them. Mariner reads `X-Forwarded-Proto: https` itself, for its cookies' `Secure`.
- The `Request` is read from Node's as the handler asks, not built whole for every request: its URL, method, headers (`get` and `has` read Node's; the first `set`, `append` or `delete` makes fetch's `Headers`), `signal` and body are its own, and the body readers (`text()`, `json()`, …), `clone()` and the other members go to a fetch `Request` made then. It is `instanceof Request` and works as a `RequestInit`, but `fetch()` and `new Request()` take only fetch's own: pass it on as `fetch(new Request(request.url, request))`.
- A request body (`POST` and the other methods but `GET` and `HEAD`) is the `Request`'s body stream, read from the socket as the handler reads it; a body the handler stops reading (it cancels the stream) flows away, so the connection goes on.
- When the client goes away, the request's `signal` aborts and the body stream is cancelled.
- Headers keep their usual spelling (`Content-Type`, `ETag`), each `Set-Cookie` on its own line.
- No body for `HEAD`, `204` and `304`. A body Mariner's handler already holds (its files, import maps, the render endpoint's JSON, a page the proxy rewrote) goes out at once with its `Content-Length`; any other body streams (chunked), waiting for the socket to drain.
- Mariner's handler gives this listener those answers as they are: objects that pass for a `Response` (`instanceof Response`) without being fetch's, which the listener writes from what they hold. Called any other way (Bun, Deno, Nitro, a test), the handler returns fetch's own `Response`.
- A handler that throws is a `500` (logged), and so is a response whose body was read before it could be sent; a method fetch has no `Request` for (`TRACE`, `CONNECT`) is a `405`.

## toNodeUpgrade

```ts
function toNodeUpgrade(handler: MarinerHandler): NodeUpgrade

type NodeUpgrade = {
  (request: http.IncomingMessage, socket: Duplex, head: Buffer): void // the server's 'upgrade' listener
  wants: (request: http.IncomingMessage) => boolean // its shouldUpgradeCallback
  close: () => void // ends every WebSocket open; a later handshake gets a 503
}
```

The site's WebSockets on a `node:http` server, for a handler with [`proxy`](#the-proxy) (experimental): `sail serve --proxy` is `toNodeListener` with it. A WebSocket handshake for a path outside `/{rootBase}/` goes to the site with Node's own client (`node:http`, `node:https`, or the site's Unix socket; not the `proxy.fetch` option), with the headers a page's request gets. Once the site switches protocols, the two connections are joined both ways and Mariner reads none of the frames; what the site answers instead goes back as it came. No answer within 30 s, or none at all, is a `502` (logged).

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

- `wants` takes only a WebSocket (`Upgrade: websocket`) for a path of the site's. As the server's `shouldUpgradeCallback`, it leaves every other request with `Upgrade` (a path of Mariner's, `h2c`) to Node, which answers it as the plain request it also is. Where Node has no such option, the listener answers those itself through the handler, its connection closed after (a `400` for one with a body).
- A handler without `proxy` takes none: every request is a plain one.
- The tunnel's code is imported on the first upgrade, so the module graph of `mariner-fe/server` stays free of Node modules until then.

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

`dist` reads the dir through their Node APIs (`node:fs`, `import()` of a file URL). Both are in Mariner's tests, `render` and `proxy` too: see [Bun and Deno](../guide/runtimes).

## Server rendering (experimental)

What a renderer of [`ssr` apps](../guide/server-rendering) uses with their server modules (`{app}/server-[hash].mjs`):

| Export                                       | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `installServerRuntimes()`                    | Installs the server's Lighthouse and Helm runtimes at `globalThis[Symbol.for('mariner.lighthouse')]` and `[Symbol.for('mariner.helm')]`: each app of each page view gets a graph and a Helm of its own ([Lighthouse on the server](../guide/server-rendering#lighthouse-on-the-server), [Helm on the server](../guide/server-rendering#helm-on-the-server)). `RenderScope`'s `url` and `base` are the page view's route. Call it before the first server module is imported (each module's core keeps the runtime it finds on first use); a second call does nothing. `createMarinerRenderer`, `sail serve --render` and `sail dev` call it themselves |
| `runRender(scope, render)`                   | Runs `render` (and everything it awaits) in a page view: `scope` is a `RenderScope`, what the server modules read. Resolves with `render`'s result. An `AsyncLocalStorage`                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `renderIsland(scope, island, render)`        | Inside `runRender`: runs one island's `render` in the page view of `scope`. With `installServerRuntimes()`, the island's Lighthouse is a copy of its app's state before the renders: it sees its own writes, never another island's. `island` is a `PageIsland`, `{ index, app?, id? }`: its place in the page view (a later island's writes win when they are merged), its app, its id (the warnings name it)                                                                                                                                                                                                                                         |
| `prepareRoutes({ apps, signal?, request? })` | Inside `runRender`, before the islands render: Helm's route at the scope's `url` under its `base`, and each app's `defineRoutes` loaders that match (each app on its own). `renderRedirect(app?)`, inside `renderIsland`: where the island's render navigated, else undefined. The renderers call both                                                                                                                                                                                                                                                                                                                                                 |
| `renderScope()`                              | The scope of the render running now (an island's inside `renderIsland`), else `undefined`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `setRenderOrigin(origin)`                    | The origin the browser loads the apps from (`https://cdn.example.com`, no path): the server modules put their asset URLs on it. Set it before importing them (a module reads it once). `undefined` clears it                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `provideNavigator(app, module)`              | Another app's server module as a server module's `navigator:{app}` imports read it outside every page view (code at module scope): the last one given wins. Inside a page view they read the scope's `navigators[app]`. The render service calls it for each server module it loads ([An app importing another](../guide/server-rendering#an-app-importing-another))                                                                                                                                                                                                                                                                                   |
| `RenderScope`, `PageIsland`, `RenderGlobal`  | Types: the scope, an island of it, and `globalThis[Symbol.for('mariner.render')]` (`{ protocol: 1, scope?, run?, origin?, navigator? }`; `navigator(app)`: the module a `navigator:{app}` import reads, the scope's else the last provided), which the server modules read without importing anything                                                                                                                                                                                                                                                                                                                                                  |

```ts
type RenderScope = {
  cargo?: Record<string, unknown> // app → its cargo: useCargo() in runtime, inline and page mode (null without a value)
  state?: Record<string, Record<string, unknown>> // app → its own beacons as an earlier call of the page view left them
  sources?: Record<string, string> // app → the URL of the server module rendering it (its __mariner_source__ export)
  pinias?: Record<string, PagePinia[]> // filled while rendering: app → the pinias its islands rendered with
  navigators?: Record<string, object> // app → the server module its navigator:{app} imports read in this page view
}
type PagePinia = { index: number; state: () => unknown } // the island's index, its stores' state
```

`sources` matters when one process holds two releases of an app (a canary, an override): each server module's definitions are kept apart, and a page view replays those of the module it renders the app with. A server module exports its URL as `__mariner_source__`. The state script the page carries (`data-mariner="lighthouse"`) is the render service's: a renderer of your own gets the graphs per page view, not the script. The same for Pinia: a Vue app's `createPinia` in a server build notes each page view's pinia on the scope (`pinias`), whose stores the render service embeds (`data-mariner="pinia"`, [vue-router and Pinia on the server](../guide/server-rendering#vue-router-and-pinia-on-the-server)).

## createMarinerRenderer

::: warning Experimental
Server rendering is experimental: this API may change in a minor release.
:::

The render service in your server's process: one call per page view renders its islands with the [`ssr` apps](../guide/server-rendering)' server modules, each app's release chosen once as `sail serve` chooses it, its cargo run once. See [Rendering a page in your server](../guide/server-rendering#rendering-a-page-in-your-server-createmarinerrenderer).

```ts
function createMarinerRenderer(options?: MarinerRendererOptions): MarinerRenderer

type MarinerRenderer = {
  renderIslands: (input: RenderIslandsInput, options?: RenderCallOptions) => Promise<RenderIslandsResult>
  renderIslandsStream: (
    input: RenderIslandsInput,
    options?: { signal?: AbortSignal },
  ) => AsyncIterableIterator<RenderStreamPart>
  matchRoutes: (url: string | URL, options?: MatchRoutesOptions) => Promise<MatchedRoutes> // which apps have a page at a URL
  close: () => void // forgets the server modules it imported, and the kept renders; with threads, stops them
  cacheStats: () => RenderCacheStats | undefined // { hits, misses, entries, size, maxSize, store? }; undefined with cache: false
}
```

| Option           | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dist`           | Where `sail build` wrote (default `dist`): it reads `{dist}/{rootBase}` through `node:fs` and imports each `cargo.mjs` and server module with `import()`, Node's modules loaded on first use                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `files`          | Or the dir as `MarinerFiles`, with `serverModules` (required) and `cargo` (without it, `runtime` and `inline` cargo is `null`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `serverModules`  | `ServerModuleLoader`: `(file, info) => Promise<ServerModule>`, how a server module (`{app}/server-[hash].mjs`) is imported                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `cargo`          | `CargoLoader`, as `createMarinerHandler`'s                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `rootBase`       | The URL path the dir is served under (`sail build --rootBase`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `origin`         | The origin the browser loads the dir from (`https://cdn.example.com`, no path): the islands' `src` and the head's URLs are on it, and it is the server modules' [render origin](#server-rendering-experimental), set before the first import. None: root-relative URLs                                                                                                                                                                                                                                                                                                                                                                           |
| `overrides`      | The forwarded `mariner-release` header and `mariner_release` cookie pick releases (off by default)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `overrideSecret` | With overrides on, only values signed with it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `canary`         | Canaries by app, over the dir's `canary.json`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `releaseTtl`     | How long what it read of the dir is used before it reads it again (ms, default 1000)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `timeout`        | How long a call may take (ms, default `RENDER_SERVICE_TIMEOUT`, 3000): the islands not rendered by then keep their fallbacks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `onCargoRun`     | `(app, { data, ms, at, error? }) => void`, each cargo run (none for an app the call or the context gives its cargo)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `cache`          | The cache of the apps' kept renders ([caching per microfrontend](../guide/server-rendering#caching-per-microfrontend)): `{ maxSize }` in bytes (default `RENDER_CACHE_SIZE`, 64 MiB; from 1024), or `false` for none. Only apps built with `ssr: { cache }` use it. `store`: a [store shared between processes](../guide/server-rendering#a-store-shared-between-processes) behind it (experimental): an unstorage storage, or a spec (`redis://host:port`, `fs:<dir>`) it makes the store from on first use (with `threads`: each thread its own; a storage object is refused there); `storeTimeout`: a read's wait in ms (`STORE_TIMEOUT`, 50) |
| `threads`        | Render in this many worker threads ([render threads](../guide/server-rendering#render-threads), experimental; needs `dist`): a render that outlives the timeout is stopped with its thread, which is replaced. The cache's `maxSize` is shared among them. None: this thread renders                                                                                                                                                                                                                                                                                                                                                             |

```ts
type RenderIslandsInput = {
  islands: { app: string; props?: Record<string, unknown>; id?: string }[] // give the island's id: the app's ids include it
  request?: {
    url?: string // absolute: the renders' context.request, a cookie's Secure
    headers?: Record<string, string | string[] | undefined> // cookie, mariner-release, accept-language, user-agent…
    method?: string // 'POST': the page answers a form, its React Router route's action runs; anything else is a GET
    body?: string | Uint8Array // the form as it came (bytes in process only), its content-type among the headers
  }
  context?: string | string[] // the previous call's, for the same page view; the tokens of calls made in parallel, merged
  seed?: string // a canary seed for a visitor without one (up to 64 of A-Z a-z 0-9 _ -): the same in every call of the page view
  nonce?: string // the page's CSP nonce, on the head part's tags
  base?: string // the page's Helm base ('/shop'; '' or none: no base): the routes match request.url's path under it
  cargo?: Record<string, unknown> // app → its cargo for the page view, from the backend (JSON only): in place of a run
  embedded?: string[] // the apps whose cargo script the page has already: their head part leaves it out
  cache?: boolean // false: no kept render looked up or kept, and the renders see the whole request
  inOrder?: boolean // a streamed call for a page written in order: an island's HTML may come in parts (RenderStreamRest)
}

type RenderCallOptions = {
  signal?: AbortSignal // aborts the call's renders (the islands not rendered keep their fallbacks)
  timeout?: number // ms, in place of the renderer's for this call
  context?: false // a call no other call of the page view follows: the result's context is '' (no token made)
}

type RenderIslandsResult = {
  islands: RenderedIsland[] // in the input's order
  head: string // before </head>: each app's CSS file, cargo and Lighthouse state, then the renders' head; once per app per page view
  context: string // for the next call of the same page view
  cacheControl: string // the page's: no-store with per-request cargo, a call's cargo, a canary, an override or a loader's data, else no-cache
  cookies: string[] // Set-Cookie values: the canary seed drawn for this visitor, or the input's seed a canary used (Path=/); what a form's action set
}

type RenderedIsland = {
  app: string
  id?: string
  html?: string // absent: the island keeps its fallback (error says why)
  attributes: Record<string, string> // src (the release's module, pinned) and, with html, ssr: ''
  release?: string // absent: the dir has no release records
  ms: number
  error?: string
  redirect?: string // its render navigated to this URL: no html, the island renders in the browser
  submitted?: true // its router ran an action for the page's form: with redirect, answer a 303 there
  cached?: true // a kept render, replayed (ssr: { cache }): its ms the replay's
  rest?: true // a streamed call with inOrder: its HTML's later parts follow as RenderStreamRest parts
}

type RenderCacheStats = { hits: number; misses: number; entries: number; size: number; maxSize: number }
```

A call never rejects for what an app does; a bad input rejects with a `TypeError`. The release, the cargo and the server module are the chosen release's: a release's own `_releases/{app}/{id}/cargo.mjs`, the live app's `{app}/cargo.mjs`. An `inline` app's `src` carries `?mariner_cargo=page`. A `context` keeps the releases, cargo values and each app's Lighthouse state of the calls before (a token it cannot read is ignored: the call chooses afresh); an array of tokens, from calls made in parallel, is merged (their releases, cargo and state, the apps they list, the first one's seed). `seed` is used only when a canary needs a seed and the request has none (no `mariner_seed` cookie, no seed in the context): every call of a page view sent the same seed splits every app with it, and each call whose canary used it returns the same cookie ([one call per microfrontend](../guide/server-rendering#one-call-per-microfrontend)). The `head` is grouped per app, in the order of the apps' first islands: the heads of one call per app, joined in the page's app order, are the `head` of one call for the page. The head's Lighthouse part is one `<script type="application/json" data-mariner="lighthouse" data-app="{app}">` per app whose islands wrote or read something the page needs: `{ "state": { key: value }, "seen": [[key, value], [key]] }` ([Lighthouse on the server](../guide/server-rendering#lighthouse-on-the-server)), with the app's Helm data in `seen` (`mariner:helm:data`: [Helm on the server](../guide/server-rendering#helm-on-the-server)); a later call's has only what changed.

`cargo` gives apps their cargo from the backend ([Cargo from the backend](../guide/server-rendering#cargo-from-the-backend)): an app's value, else the `context`'s, else a run. An app in cargo mode `runtime`, `inline` or `page` renders with it, its head part embeds it (`data-mariner="cargo"`), the `context` carries it and the call is `no-store`; an app in mode `build`, or without cargo, refuses it: its islands come back with an `error`, no `html`, their `src`, and nothing embedded. A `page` app given none renders with the context's value, else `null`. A key for an app the call has no island of, or cannot render, is ignored. `cargo` must be a plain object whose keys are apps' names and whose values JSON gives back as they are (no function, `NaN`, `Date`, class instance or cycle; `undefined` is no value): else a `TypeError` naming the app and the path.

An app built with `ssr: { cache }` ([Caching per microfrontend](../guide/server-rendering#caching-per-microfrontend)) renders with the request narrowed to what its key holds (the URL's origin, with its path and query when the app has routes; the headers and cookies its `vary` names), and an island whose inputs repeat within `maxAge` is replayed (`cached: true`): the same `html`, `head`, state scripts and `context` as a render. `cache: false` in the input looks nothing up and gives the renders the whole request. `RENDER_CACHE_SIZE` and the types `RenderCacheOptions` and `RenderCacheStats` are exported.

With a `store` in the cache's options, a process that has no render of its own for an island asks the store, and replays a record another process wrote (`cached: true`, the same bytes) and keeps it; each render is written there too, with the app's `maxAge` as its time to live. A store is anything with unstorage's `getItem` and `setItem` (`getItemRaw`/`setItemRaw` when it has them), the type `CacheStore`: unstorage 1.17 or 2 (`createStorage({ driver })`), a Nitro storage mount. Its reads wait `storeTimeout` at most; it is never waited for on a write, and five failures in a row leave it alone for 10 s at a time. `cacheStats().store` is `StoreStats`: `{ hits, misses, failures, skipped, writes, dropped }`. `STORE_TIMEOUT` and the types `CacheStore` and `StoreStats` are exported ([a store shared between processes](../guide/server-rendering#a-store-shared-between-processes)).

### renderIslandsStream

```ts
type RenderStreamPart = RenderStreamStart | RenderStreamApp | RenderStreamRest | RenderStreamEnd
type RenderStreamStart = { type: 'start'; head: string } // first, before any render: each app's stylesheet and modulepreload
type RenderStreamApp = { type: 'app'; app: string; islands: RenderedIsland[]; head: string; markup: string }
type RenderStreamRest = { type: 'rest' } & RenderedRest // with inOrder: a part of an island's HTML, after its app's part
type RenderedRest = { app: string; id: string; html: string; last?: true; error?: string }
type RenderStreamEnd = { type: 'end'; context: string; cacheControl: string; cookies: string[] }

for await (const part of renderer.renderIslandsStream(input, { signal: request.signal })) {
  if (part.type === 'start') response.write(part.head + '</head><body>…') // the early head
  if (part.type === 'app') response.write(part.markup)
}
```

The same call as `renderIslands`, its parts as they finish (experimental): first a `RenderStreamStart`, as soon as each app's release is chosen and its files looked at (no cargo run, no render): per app in first-island order its stylesheet (`<link rel="stylesheet" data-mariner-css>`) and `<link rel="modulepreload">` of the island's pinned `src`, with the `nonce`; nothing for an app it cannot render or the `context` lists ([the early head](../guide/server-rendering#the-early-head)). The renders start one turn of the event loop after it, so what the caller writes for it reaches the socket before any render. Then a `RenderStreamApp` per app of the call, in the order the apps finish (an app's `islands` and `head` as a call for that app alone gives them, without the stylesheets the start part has; `markup` their [`streamedMarkup`](#streamedmarkup)), then the `RenderStreamEnd`. Every island needs a unique `id` (a `TypeError`, thrown at once). The timeout ends the renders still running: their apps' parts come then, the islands without HTML. Leaving the loop early (`break`, `return()`) or aborting `signal` ends the renders; a failure of the call itself is thrown from the iterator. Write the page's headers first: [Streamed pages](../guide/server-rendering#streamed-pages).

With `inOrder: true` (a page written in order), an island whose navigator gives its HTML in parts (React's server entry: [React's HTML in parts](../guide/server-rendering#react-s-html-in-parts)) comes with `rest: true` and its shell as `html`; then its `RenderStreamRest` parts, in order, after its app's part: each `html` to write right after the island (after its marker), the last with `last: true` (and `error` when a part failed after the shell). Hold what follows the island until its last part. The `RenderStreamEnd` comes after every rest; the timeout covers them. `renderIslands`, a call without `inOrder` and an app with `ssr: { cache }` give the whole HTML.

### streamedMarkup

```ts
import { streamedMarkup, type RenderedApp } from 'mariner-fe/server'

type RenderedApp = { app: string; islands: RenderedIsland[]; head: string }

// One microfrontend's call (its islands with their ids), written as its result on a streamed page
response.write(streamedMarkup({ app: 'catalog', islands: result.islands, head: result.head }))
```

A microfrontend's result on a [streamed page](../guide/server-rendering#streamed-pages) (experimental): `<template data-mariner-result="{app}">` holding the call's `head` and a `<template data-mariner-island="{id}">` per island (its `attributes`, its `html`), then `<mariner-swap hidden></mariner-swap>`, with which the island runtime swaps it into the islands sent with `stream` ([Islands](../guide/islands#streamed-results-stream)). An island without an `id` is left out. The head's tags carry the call's `nonce` already; the markup adds no script.

### inOrderMarkup

```ts
import { inOrderMarkup, type InOrderIsland } from 'mariner-fe/server'

type InOrderIsland = {
  id: string // the call's island id
  props?: Record<string, unknown> // written as the props attribute
  fallback?: string // the island's content when the result has no HTML
  attributes?: Record<string, string> // more attributes for the tag (loading, class…); the result's win
  head?: boolean // false: leave the app's head part out (it went before its first island)
}

// In order: at the island's place in the page, once its app's part came
response.write(inOrderMarkup(part, { id: 'catalog-1', props: { id: 'compass' }, fallback: 'Loading…', head: first }))
```

One island of an app's result ([`RenderStreamApp`](#renderislandsstream), or `{ app, islands, head }` of a call) written in place on a page streamed [in order](../guide/server-rendering#in-order) (experimental): the app's head part as `<template data-mariner-result="{app}">` and `<mariner-swap>` (unless `head: false`, or the head is empty), then `<mariner-island id name props …>` with the result's `attributes` (`src`, `ssr`) and its HTML (else `fallback`, and no `ssr`: it mounts), then a bare `<mariner-swap hidden></mariner-swap>`, with which the island runtime begins the island before the document ends and which then leaves the page ([Islands](../guide/islands#streamed-results-stream)). Every marker is `hidden`: no place in the page's layout. No inline script.

### embeddedCargo

```ts
import { embeddedCargo } from 'mariner-fe/server'

embeddedCargo('account', { name: 'Ada' }, nonce)
// <script type="application/json" data-mariner="cargo" data-app="account" nonce="…">{"name":"Ada"}</script>
```

An app's cargo as the script its browser code reads first (experimental): what the render service's head part embeds for an app given its cargo, for a page whose backend writes it itself (a client-only island of a `page` app, a call that failed: [Client-only islands and the embedded script](../guide/server-rendering#client-only-islands-and-the-embedded-script)). The JSON's `<`, U+2028 and U+2029 are escaped (the text never ends the script), the app's name and the nonce HTML-escaped; a value JSON has no text for is `null`. Put it in the head, before the app's code loads, and once per app: the browser reads the first.

## The route lookup

`GET /{rootBase}/_mariner/route?url=/shop/42` says which apps have a page at a URL: the routes each app declares to [Helm](../guide/helm), read from the build's manifests, matched as the page matches them. A backend asks it to send a real `404`, and to preload the code of the app that matches ([Asking Which App Has a URL](../guide/helm#asking-which-app-has-a-url)). It renders nothing and runs no cargo.

`sail serve`, the handler and the [Nitro module](/guide/nitro) always answer it, `sail dev` too. In process it is a method of the [renderer](#createmarinerrenderer), which needs no app with `ssr`:

```ts
const mariner = createMarinerRenderer({ dist: 'dist', rootBase: 'cdn' })

const { matches, unread, head, cookies } = await mariner.matchRoutes('/shop/42', {
  request: { headers: req.headers },
})
```

```ts
type MatchRoutesOptions = {
  base?: string // the page base the routes are under (window.__MARINER__.helm.base); default none
  request?: RenderRequestInfo // the visitor's headers: cookie, mariner-release, x-forwarded-proto
  seed?: string // the canary seed drawn for this page view, for a visitor without one (the render call's)
  nonce?: string // the page's CSP nonce, on the head's tags
  origin?: string // where the browser loads the apps from; default the renderer's origin, else root-relative URLs
}

type MatchedRoutes = {
  matches: MatchedRoute[] // the apps with a page there, most specific route first, one route each
  unread: string[] // the apps part of whose routes the build could not read
  head: string // for <head>: the matching apps' stylesheets (those built with ssr) and their modules preloaded
  cookies: string[] // Set-Cookie values for the page's response: the canary seed drawn for this visitor
}

type MatchedRoute = {
  app: string
  name: string | null // the route's name (helm('app:name')); null for a route without one
  pattern: string // '/shop/:id', under the router's own base
  params: Record<string, string | number> // a number for a param typed Number
  release?: string // the release this visitor runs; absent without release records, and in sail dev
  src: string // that release's module, for the island's src
}
```

The URL is a path (`/shop/42?color=red`) or a whole `http(s)` URL; only its path is matched. **No app has the URL when `matches` and `unread` are both empty.** A URL or an option it cannot take rejects with a `TypeError`.

Over HTTP the options are query parameters (`url`, `base`, `seed`, `nonce`, `origin`), and the request's own headers stand for the visitor's: forward `Cookie`, `Mariner-Release` and `X-Forwarded-Proto`. The default `origin` is the [`render` option's](#the-render-endpoint) (`--render-origin`), and the dev server's own URL in `sail dev`.

| Status | When                                                               |
| ------ | ------------------------------------------------------------------ |
| `200`  | The answer as JSON, a URL no app has included (`matches` empty)    |
| `400`  | No `url`, or a value it cannot take: `{ "error": "…" }` names it   |
| `405`  | Another method than `GET`, `HEAD` or `OPTIONS` (`sail dev`: `404`) |

Every answer is `no-store`, with the CORS headers of the other files. It takes no secret: `importmap.js`, which every visitor can read, has the apps' named routes and modules already. The seed it drew is in `cookies`, not in a `Set-Cookie` of its own, since the caller is your server and not the browser.

## The render endpoint

::: warning Experimental
Server rendering is experimental: the endpoint and its JSON may change in a minor release. The [Nitro module](/guide/nitro#the-render-endpoint) answers it too (`render`), with the server modules in its server build.
:::

`createMarinerRenderer` over HTTP, for a backend in any language: with `render` (`sail serve --render`), the handler answers `POST /{rootBase}/_mariner/render`. One call per page view (or one per island, [with the context](../guide/server-rendering#one-call-per-island-the-context), or one per microfrontend in parallel, [with the seed](../guide/server-rendering#one-call-per-microfrontend)); the release choice, the dir's state and the cargo modules are the handler's own (each `cargo.mjs` imported once for both), and an island's pinned `src` runs no second cargo in the browser. See [The render service over HTTP](../guide/server-rendering#the-render-service-over-http). [`mariner-fe/next`](../guide/next#two-ways-to-render) and [`mariner-fe/nuxt`](../guide/nuxt#two-ways-to-render) call it too when given a `url` (or `MARINER_RENDER_URL`) in place of `dist`, at the edge as well.

```ts
type MarinerRenderOptions = {
  origin?: string // the origin the browser loads the dir from (no path): the islands' src, the head's URLs
  timeout?: number // ms a call may take (default 3000): the islands not rendered by then keep their fallbacks
  secret?: string // what a caller sends as Authorization: Bearer <secret>
}
```

```http
POST /cdn/_mariner/render HTTP/1.1
Content-Type: application/json
Authorization: Bearer <SAIL_RENDER_SECRET>

{
  "islands": [{ "app": "shop", "props": { "sku": "42" }, "id": "shop-1" }],
  "request": { "url": "https://www.example.com/shop/42", "headers": { "cookie": "mariner_seed=…", "accept-language": "de" } },
  "nonce": "r4nd0m"
}
```

The body is a [`RenderIslandsInput`](#createmarinerrenderer), the answer a `RenderIslandsResult` (JSON, `Cache-Control` the result's `cacheControl`): put `head` before the page's `</head>`, each island's `html` inside its `<mariner-island>` with its `attributes`, each of `cookies` as a `Set-Cookie` of the page, and send `context` with the next call of the same page view.

| Status | When                                                                                                                                                                        |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `200`  | The islands: each one rendered or with its `error` (a failing app, a timeout, an app without a server module never fail the call)                                           |
| `400`  | The body is not JSON, not a `RenderIslandsInput` (the error names the field: a `cargo` value JSON cannot give back too), or has more than `RENDER_MAX_ISLANDS` (64) islands |
| `401`  | With a `secret`: no `Authorization: Bearer` header, or another secret (`WWW-Authenticate: Bearer realm="mariner"`)                                                          |
| `404`  | Without `render`, for any method                                                                                                                                            |
| `405`  | Another method than `POST` (`Allow: POST`)                                                                                                                                  |
| `413`  | A body larger than `RENDER_MAX_BODY` (2 MiB), by its `Content-Length` or as it is read                                                                                      |

With `Accept: application/x-ndjson` the answer is the call streamed (experimental): `200`, `Content-Type: application/x-ndjson; charset=utf-8`, `Cache-Control: no-store`, `X-Accel-Buffering: no`, one [`RenderStreamPart`](#renderislandsstream) as JSON per line, each app's as it finishes, the end line last ([One call, streamed](../guide/server-rendering#one-call-streamed-ndjson)). Each island needs its `id` (`400` otherwise); the checks before it (`400`, `401`, `405`, `413`) answer JSON as above. A failure after the first line ends the body with no end line; a caller that closes the connection aborts the renders. `sail dev` streams the same way.

A problem is `{ "error": "…" }` (JSON, `no-store`). The secret is compared in constant time (hashes of both); without one, whoever reaches the server may call the endpoint (`sail serve --render` warns): keep it on a private network, or set `SAIL_RENDER_SECRET`. The endpoint sends no CORS headers (no browser page calls it) and is checked before everything else, so no app named `_mariner` can shadow it. `RENDER_MAX_ISLANDS` and `RENDER_MAX_BODY` are exported.

A backend on the same machine may call it over a Unix domain socket: `sail serve --render --socket <path>` listens there ([Unix socket](./cli#unix-socket)), and in a server of your own `http.createServer(toNodeListener(handler)).listen(path)` does (Node then removes the file when the server closes; its buffers stay the system's: `sail serve --socket-buffer` is the CLI's). The callers give the path as `MARINER_RENDER_SOCKET` next to `MARINER_RENDER_URL` ([Over a Unix socket](../guide/server-rendering#over-a-unix-socket)), and the least size of each connection's buffers as `MARINER_RENDER_SOCKET_BUFFER` (128 KiB by default; `off`); `mariner-fe/next` and `mariner-fe/nuxt` take them as `socket` and `socketBuffer` too.

`sail dev` answers the same path with the same JSON, checks and status codes (no `404`: it always answers, whatever `--no-ssr` says; no `401`: it has no secret), rendering the apps' sources through their Vite dev servers: each island's `src` the app's dev `navigator.js`, no `release`, the head's CSS links marked `data-mariner-dev` (the dev `importmap.js` removes them once the app mounted), `context` carrying the cargo values, a call's `cargo` by each app's `cargo.mode` in its `mariner.config` (a `page` app given none: the context's, else a run of its sample `cargo.ts`, else `null`), `no-store` and no cookies. See [The endpoint in `sail dev`](../guide/server-rendering#the-endpoint-in-sail-dev).

## The page endpoint

::: warning Experimental
Server rendering is experimental: the endpoint and its JSON may change in a minor release (with the [packages that call it](#the-packages-side)). The [Nitro module](/guide/nitro#the-render-endpoint) answers it too, with `render`.
:::

A backend's whole page, posted once it is made: wherever the render endpoint is answered (`sail serve --render`, `createMarinerHandler({ render })`, the Nitro module with `render`, `sail dev`), the handler answers `POST /{rootBase}/_mariner/page` too, with the same secret. Mariner renders the page's islands exactly as [the proxy](#the-proxy) renders a buffered page, over the posted HTML instead of the site's answer: a backend that keeps its page in hand (a middleware after the template ran) gets the proxy's result without putting Mariner in front of its site, and writes no tag of its own beyond the island and the cargo script.

```http
POST /cdn/_mariner/page HTTP/1.1
Content-Type: application/json
Authorization: Bearer <SAIL_RENDER_SECRET>

{
  "html": "<!doctype html><html><head>…</head><body>… <mariner-island ssr name=\"cart\" props=\"{…}\">…</mariner-island> …</body></html>",
  "request": { "url": "https://shop.example/product/1", "headers": { "cookie": "…", "accept-language": "de" } },
  "headers": { "cache-control": "private, max-age=60", "content-security-policy": "…", "vary": "Accept-Encoding" },
  "base": "/shop"
}
```

| Field     | What it is                                                                                                                                                                                                     |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `html`    | The page as the backend made it (required)                                                                                                                                                                     |
| `request` | The visitor's request, as the render endpoint's `request` (required): `url`, `headers` with lower-case names; the release choice reads `cookie` (`mariner_seed`, `mariner_release`) and `mariner-release`      |
| `headers` | The page's own response headers the answer depends on, and only these: `cache-control` (the strictest of it and the render's is answered), `content-security-policy` (its nonce goes on what is added), `vary` |
| `base`    | The page's Helm base (the proxy's `Mariner-Base`), checked as the render endpoint checks it                                                                                                                    |

The islands that render are those with `ssr`, not `stream` and not `data-mariner-rendered`, in one `renderIslands` call with the request, the base, the nonce and the page's own cargo scripts (their JSON as the call's `cargo`, no second script); each answer's attributes and HTML go in place (an island without HTML loses `ssr`: it mounts in the browser over its fallback), the head part before `</head>` (else after `<body>`, else before the first island). The answer, `200`, `application/json`, `Cache-Control: no-store`:

```ts
type PageAnswer = {
  html: string // the page to send
  headers: { 'cache-control'?: string; vary?: string } // set cache-control (in place of the page's), add vary's names to its Vary
  cookies: string[] // Set-Cookie values to append after the page's own
  islands: { app: string; id?: string; error?: string; cached?: true }[] // every island that renders here, in page order
  rendered: boolean // false: no island renders here, html is the page as posted (headers {}, nothing to set)
  redirect?: string // an island redirected while it rendered: where to, for a 302 in place of the page
  submitted?: true // redirect is where a form's action sent the visitor: answer a 303 there, always
}
```

`vary` holds the names the page's `vary` lacks (`Cookie`, with overrides `Mariner-Release` too), none when the answer is `no-store` or the page varies by `*`. An island with an `error` (its app failed, timed out, or its props are no JSON object) is left to the browser: a backend logs them, one line per page view. `redirect` is where the first island in page order that redirected went ([An island's redirect](/guide/server-rendering#an-island-s-redirect)): a path on the page's own origin, else a URL. A backend that takes it answers `302` with it, `no-store`, the page's cookies and `cookies`; `html` is the page all the same, that island left to the browser. A form the page answers goes in `request` as `method` (`"POST"`) and `body` (its text), with its `content-type`, `origin` and `sec-fetch-site` headers: its React Router route's action runs ([Forms and actions](/guide/server-rendering#forms-and-actions)), and a `redirect` with `submitted` is answered `303`. When the call itself fails, every island loses `ssr` and `headers` is empty: the page is still answered. The checks and problems are the render endpoint's (`404` without `render`, `405`, `401`, `400` naming the field, a `{ "error" }` JSON `no-store`), with `413` past `PAGE_MAX_BODY` (8 MiB, the page as JSON); no NDJSON: streamed pages are the pipe's (below) or the proxy's. `sail dev` answers it alike (no secret, the dev renderer's 5 s, its dev URLs). `PAGE_MAX_BODY` and the types (`PageInput`, `PageHeaders`, `PageAnswer`, `PageIslandReport`) are exported.

### The pipe

The same endpoint takes the page as it is: a call with `Content-Type: text/html` is the pipe, any other type (or none) the JSON form above, unchanged. The page's bytes are the body, the rest goes in the call's headers, and the answer is the page itself, its metadata in the answer's headers: no JSON to build or read on either side, and the answer can be copied to the visitor as it arrives, streamed in order or in any order.

```http
POST /cdn/_mariner/page HTTP/1.1
Content-Type: text/html; charset=utf-8
Authorization: Bearer <SAIL_RENDER_SECRET>
Mariner-Url: https://shop.example/product/1
Mariner-Page-Cache-Control: private, max-age=60
Mariner-Page-Vary: Accept-Encoding
Mariner-Base: /shop
Mariner-Stream: in-order
Cookie: session=…; mariner_seed=…
Accept-Language: de
User-Agent: Mozilla/5.0 …

<!doctype html><html><head>…</head><body>… <mariner-island ssr name="cart" props="{…}">…</mariner-island> …</body></html>
```

| Request header                         | What it is                                                                                                                                          |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Content-Type`                         | `text/html`, in UTF-8 (`charset=utf-8` or none; another charset is a `400`)                                                                         |
| `Mariner-Url`                          | The visitor's URL, an absolute `http(s)` URL (required)                                                                                             |
| the visitor's headers                  | As the backend forwards them (`Cookie`, `Mariner-Release`, `Accept-Language`, `User-Agent`): every header that is not the call's own                |
| `Mariner-Page-Cache-Control`           | The page's `Cache-Control` (the strictest of it and the render's is answered)                                                                       |
| `Mariner-Page-Content-Security-Policy` | The page's policy: its nonce goes on what is added                                                                                                  |
| `Mariner-Page-Vary`                    | The page's `Vary`                                                                                                                                   |
| `Mariner-Base`                         | The page's Helm base, checked as the proxy's `Mariner-Base`                                                                                         |
| `Mariner-Stream`                       | `buffered` (default, `false`), `in-order`, `any-order` (`true`): how the page comes back, as the [proxy's modes](#the-proxy); another value a `400` |

The call's own headers are never the visitor's: `Accept`, `Accept-Encoding`, `Authorization`, `Content-Type`, `Content-Length`, `Host`, `Expect`, the connection's (`Connection`, `Keep-Alive`, `Transfer-Encoding`, `TE`, `Trailer`, `Upgrade`, `Proxy-*`) and every `Mariner-*` header but `Mariner-Release` (the visitor's override). Every other header is: a backend sends the visitor's `User-Agent` or none (an empty one where its client always adds the header: the JDK's, Mint's), never its HTTP client's.

The answer is `200` `text/html; charset=utf-8`, the page:

- **Buffered**: rendered as the JSON form renders it, sent once complete with its `Content-Length`. When an island renders here, `Cache-Control` (the strictest of the page's and the render's) and `Vary` (the page's with the names it lacks), else neither: the page as posted. `Set-Cookie` per cookie (a drawn seed). `Mariner-Island-Errors` when an island was left to the browser: `[{ "app", "id"?, "error" }]` as JSON, every character past ASCII escaped, each error at most 500 characters. `Mariner-Island-Redirect` when an island redirected: the JSON form's `redirect`, the body the page all the same. A failed call: the page with every island's `ssr` removed and the errors header.
- **In order** and **in any order**: the proxy's streamed page with the page in hand (the site never asked): `Cache-Control: no-store, private`, `X-Accel-Buffering: no`, the seed cookie for a visitor without one before the first byte (none in `sail dev`), chunked, each part as it is ready ([The proxy](#the-proxy)); the islands' failures in Mariner's log. The first part (the page up to its first island, or to its last `</body>` in any order) leaves before any island renders: on the bench's heavy page after 0.7–0.9 ms instead of about 30 ms.

A backend copies the answer's body to the visitor as it arrives, sets `Cache-Control` (replacing the page's), merges `Vary`, appends each `Set-Cookie`, passes `X-Accel-Buffering`, and logs `Mariner-Island-Errors`; one that takes an island's redirect answers `302` when the buffered answer has `Mariner-Island-Redirect`. Until the answer's first byte any failure (the network, the timeout, a status other than `200`) sends the page as it was without `ssr`; after it, the answer is the page. The checks and problems are the JSON form's (`404`, `405`, `401`, `413` past 8 MiB of page, `400` naming the header, a `{ "error" }` JSON). `URL_HEADER`, `PAGE_HEADER_PREFIX`, `ISLAND_ERRORS_HEADER` and `ISLAND_REDIRECT_HEADER` are its names in the code (`proxy/page-endpoint.ts`).

### The packages' side

The per-language packages (`integrations/`: Go, Python, Ruby, Java, .NET, Elixir, Rust) call the page endpoint from a middleware, through the pipe by default or in the JSON form, configured as the Laravel package is (`MARINER_RENDER_URL`, the render endpoint's URL, whose sibling `…/_mariner/page` they post to; `MARINER_RENDER_SECRET`; `MARINER_RENDER_TIMEOUT`, 1.5 s, until the answer's first byte (the JSON form: the whole answer); `MARINER_BASE`; `MARINER_STREAM`, `buffered` by default, `in-order`, `any-order` (or `true`); `MARINER_PAGE_FORM`, `pipe` by default or `json`; `MARINER_PROXY`; `MARINER_ISLAND_REDIRECTS`, off by default: a buffered page is a `302` where an island redirected; `MARINER_RENDER_SOCKET`, a Unix domain socket every call connects to in place of the URL's host and port, [for Mariner on the same machine](../guide/server-rendering#over-a-unix-socket); `MARINER_RENDER_SOCKET_BUFFER`, the least size of each socket connection's buffers, 128 KiB by default, `off` the system's). The island helper writes `<mariner-island ssr name="…" props="…">fallback</mariner-island>` (`ssr` first, the props JSON in the attribute, escaped as the [Islands guide](/guide/islands) says), the cargo helper the script [`embeddedCargo`](#embeddedcargo) writes.

On a `200` HTML page holding `<mariner-island` the middleware posts the page's bytes (in UTF-8: a page in another charset is converted, and the answer converted back as it arrives, a character it cannot write as a numeric reference), the visitor's URL and forwarded headers, the page's `Cache-Control`, `Content-Security-Policy` and `Vary` as `Mariner-Page-*`, the base and the mode. Its timeout runs until the answer's headers and first part, none after them: a streamed page may take as long as its slowest island. Until then any failure (no answer, the timeout, a status other than `200`, an answer that is no page) sends the page as it was with every `<mariner-island ssr ` made `<mariner-island `, so those islands mount in the browser, and logs one line. Then it sets `Cache-Control` (in place of the page's), merges `Vary`, appends each `Set-Cookie`, passes `X-Accel-Buffering`, logs `Mariner-Island-Errors` in one line, and copies the answer's body to the visitor part by part as it arrives (its `Content-Length` with a buffered answer, chunked with a streamed one). An answer that breaks off after its first part cannot be taken back: the visitor's response ends there, aborted, with one log line. A streamed answer's first part comes on its own, before any render, so the middleware reads, writes and flushes it apart from the rest: a streamed page costs the backend more CPU than a buffered one (the Go package: +0.13–0.16 ms per light page, +40–48%; +6–7% on the heavy page). Buffered, the default, costs it least; a streamed mode buys an early first byte with it. Behind `sail serve --proxy` (the `Mariner-Proxy: 1` request header) it posts nothing: the proxy renders the page. `integrations/fixtures/page-endpoint.mjs` answers both forms as this endpoint does, with a pretend render, for their tests (a page holding `fixture:status=N`, `fixture:delay=N`, `fixture:pause=N` or `fixture:cut` answers a status, waits before its headers, waits between its two parts, or breaks off after the first; `fixture:bad-json` and `fixture:bad-answer` a JSON answer that is no JSON or has no `html`).

With `MARINER_PAGE_FORM=json` (each package's `form` option) the middleware posts [the JSON form](#the-page-endpoint) instead, as the packages did before the pipe: the page in `html`, the request, the page's headers and the base in the JSON, the answer's `html` sent with its `headers` and `cookies` applied and each island's `error` logged; the same fallback when the call fails, its timeout the deadline for the whole answer. It is buffered only: a streamed `MARINER_STREAM` is logged once and ignored. The pipe costs the backend less (no JSON to build or read on either side; [the measures](https://github.com/xenossolitarius/mariner/blob/main/ROADMAP.md)) and streams; the JSON form fits a backend that wants each island's result as data (`islands` with `error` and `cached`, `rendered`) rather than a header to parse, or one whose calls pass an intermediary (a WAF, a proxy) that refuses HTML request bodies.

The Laravel package (`integrations/laravel`, [its guide](/guide/laravel#the-pipe-form)) places the islands itself through the [render endpoint](#the-render-endpoint) (`MARINER_PAGE_FORM=render`, the default: one call or one per app, its NDJSON when streamed) or pipes the page with `MARINER_PAGE_FORM=pipe`: the page as proxy mode makes it (the `ssr` islands as written, each app's cargo from `Mariner::cargo()` as an embedded script), the same headers, the same timeout until the first byte and the same fallback, `MARINER_STREAM` and the route's `mariner:stream`/`mariner:in-order`/`mariner:buffered` as `Mariner-Stream`, the answer read whole when buffered and written part by part through a `StreamedResponse` when streamed (buffered when PHP compresses its output); a buffered answer that breaks off falls back too (nothing has gone out). A page whose view called `Mariner::island()` first (its `context` has no place in the pipe) or in a charset other than UTF-8 keeps the render calls.

## The proxy

::: warning Experimental
Mariner in front of the site is experimental: its options and headers may change in a minor release. The [Nitro module](/guide/nitro#mariner-in-front-of-the-page) takes it too (`proxy`).
:::

With `proxy`, every request outside `/{rootBase}/` goes to the site (any method; before CORS: the site's answers are its own), and a `200` HTML page that comes back has its `<mariner-island … ssr>` islands rendered by the render service in the handler's process, with the original request's URL, cookies and headers. See [Mariner in Front of the Site](/guide/proxy).

```ts
type MarinerProxyOptions = {
  origin: string // the site's origin, http(s), no path; or 'unix:' and the site's Unix socket ('unix:/run/site/site.sock')
  mode?: ProxyMode // 'buffered' (default), 'in-order' or 'any-order', when the page's Mariner-Stream header says nothing
  base?: string // the pages' Helm base, when their Mariner-Base header says nothing
  islandRedirects?: boolean // a buffered page is a 302 where its island redirected, when its Mariner-Island-Redirects header says nothing (default false)
  islandActions?: boolean // a form an app's React Router rendered runs its route's action, unless the page's Mariner-Island-Actions header says 0 (default false)
  timeout?: number // ms a page's renders may take (default: the render option's, else 3000)
  maxBody?: number // the largest page a buffered render reads, the largest form an action gets (default PROXY_MAX_BODY, 4 MiB)
  fetch?: (request: Request) => Promise<Response> // how the site is fetched (default: undici's request() on Node, else the global fetch); not with a unix: origin
  cache?: false | { maxSize?: number; store?: CacheStore; storeTimeout?: number } // whole pages kept (default PROXY_CACHE_SIZE, 64 MiB, in this process; a store shared between processes behind it)
}

type PageCacheStats = {
  hits: number
  misses: number
  entries: number
  size: number
  maxSize: number
  store?: StoreStats
}
```

A WebSocket to a path of the site's goes to the site through [`toNodeUpgrade`](#tonodeupgrade), which `sail serve --proxy` and `sail dev --proxy` attach ([WebSockets](/guide/proxy#websockets)).

A `unix:` origin is a site listening on a Unix domain socket of the same machine ([A site on a Unix socket](/guide/proxy#a-site-on-a-unix-socket)): each request goes there over Node's client (undici, plain HTTP/1.1, its connections kept), with the visitor's `Host` and the same `X-Forwarded-*` headers; `fetch` with it is refused, and so is the origin in the Nitro module. A bad option throws a `TypeError` when the handler is made; so does a `proxy` without a `rootBase`. `PROXY_MODES` lists the modes, `PROXY_MAX_BODY` is the default limit and `PROXY_CACHE_SIZE` the page cache's default size; all are exported.

A page is kept whole when the site's answer says a shared cache may keep it (`public` or `s-maxage` with a lifetime; no `private`, `no-store`, `no-cache`, `Set-Cookie` or `Vary: *`) and every app rendered on it keeps its renders (`ssr: { cache }`) and rendered it the same for every request its key covers; it is answered from the cache, with an `Age`, before the site is asked, for the shortest of their times ([whole pages kept](/guide/proxy#whole-pages-kept)). A streamed page is kept by the same rules once it has gone out, as the buffered page its renders make: its first visitor gets the stream (`no-store, private`), the next one the page. `handler.pageCacheStats()` counts the pages answered from it (`hits`) and rendered to be kept (`misses`). With `cache.store` (an unstorage storage; experimental) the pages and what the proxy knows of each URL go to a store shared between processes too, and the page views of a process asking for a buffered page while it renders it to be kept wait for that render ([whole pages kept](/guide/proxy#whole-pages-kept)).

| The site's page                                                                         | What Mariner does                                                                                                                                                                             |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Not a `200` `text/html` (UTF-8 or no charset) answer to a `GET`                         | Passes it through: status, headers (no connection headers, no `Mariner-*`), body                                                                                                              |
| No `ssr` island                                                                         | Its bytes as they came                                                                                                                                                                        |
| Buffered                                                                                | One `renderIslands`; the head part before `</head>`; the strictest `Cache-Control`; the site's `Content-Length` and `ETag` dropped; `Cookie` in `Vary`; the render's cookies after the site's |
| Kept (buffered, or streamed to an earlier visitor)                                      | The kept page's bytes and headers, with `Age`; the site not asked, nothing rendered                                                                                                           |
| Buffered, an island redirected, with `islandRedirects` or `Mariner-Island-Redirects: 1` | A `302` to where it went, `no-store`, no body; the site's other headers and cookies, then the render's cookies                                                                                |
| A form (`POST`) with `islandActions`, the site's answer a `200` page                    | Buffered: the action of the app's route runs first, then the page as above, `no-store` with the action's cookies; its `redirect()` a `303`                                                    |
| `Mariner-Stream: in-order`                                                              | Streamed: each island in place once its app rendered it, the early head before the first island waiting; `no-store, private`, `X-Accel-Buffering: no`, the seed cookie for a new visitor      |
| `Mariner-Stream: any-order`                                                             | Streamed: each island as a `stream` island with its fallback (ids assigned), its app's early head before it; each app's `streamedMarkup` before the last `</body>`; the same headers          |

## Constants

| Name               | Value                                 | Sent on                                                                     |
| ------------------ | ------------------------------------- | --------------------------------------------------------------------------- |
| `CACHE_IMMUTABLE`  | `public, max-age=31536000, immutable` | Content-hashed files                                                        |
| `CACHE_REVALIDATE` | `no-cache`                            | `navigator.js`, the import maps, `mariner-island.js`, every other file      |
| `VARY_RELEASE`     | `Origin, Cookie, Mariner-Release`     | What the request's release choice decides (`navigator.js`, the maps, cargo) |
