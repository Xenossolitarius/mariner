# Nitro, Route Rules and Deploy

::: warning Experimental
`mariner-fe/nitro` is experimental: its options and what it answers under route rules may change in a minor release. It is tested with Nitro `3.0.261211-rc` (a release candidate, which mariner-fe pins as a devDependency; the optional peer range is `^3.0.261211-rc`).
:::

[`sail serve`](./serve-mode) is Mariner's own server for a build. `mariner-fe/nitro` puts the same handler in a [Nitro](https://nitro.build) 3 server, which adds two things `sail serve` does not have:

- **Deployment anywhere Nitro deploys**: a Node server, Bun, Deno, Cloudflare Workers and the other Nitro presets. The dist dir and every cargo go into the server build, so the server reads no files at run time.
- **Route rules** over Mariner's URLs: a cache for `cargo-data.js`, headers per app, redirects, proxies, CORS.

It also does what [`sail serve --render`](./server-rendering#the-render-service-over-http) and [`sail serve --proxy`](./proxy) do (server rendering, experimental): the [render endpoint](#the-render-endpoint) for a backend, and [Mariner in front of the page](#mariner-in-front-of-the-page), the site's pages sent on with their islands rendered. The apps' server modules go into the server build, so this runs on Workers too.

Or, with [`origin`](#an-origin-instead-of-the-files), the server reads the dist dir from the static host it was uploaded to, and only chooses the releases in front of it.

Everything else is what `sail serve` answers, from the same code: cache headers, `ETag` and `304`, `Vary`, CORS, releases, canaries, overrides (signed too), `runtime` and `inline` cargo, the island runtime, `importmap.js`, and `_releases/` never served.

## Setup

```bash
pnpm add -D nitro@3.0.261211-rc
sail build --all --cargo runtime --rootBase cdn
```

```ts
// nitro.config.ts
import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  modules: [mariner({ dist: './dist', rootBase: 'cdn' })],
})
```

```bash
npx nitro build                  # the node preset: .output/
node .output/server/index.mjs    # PORT and HOST set where it listens
```

Build the apps first: the Nitro build reads `{dist}/{rootBase}` and bundles it. After each `sail build` (and each `sail rollback`, `sail promote` or canary change, which change the dir), build the server again. The module fails the build when the dir is not there.

Nitro 3 needs Node `>=22.22.0` (its `engines`); mariner-fe itself supports `^22.19.0 || ^24.11.0 || >=26.0.0`.

## Options

The module's options are `sail serve`'s, under the same names as the handler's ([`mariner-fe/server`](/api/server)):

| Option           | `sail serve`                                            | Default                                     | What it does                                                                                                                                                                                                                                                             |
| ---------------- | ------------------------------------------------------- | ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dist`           | `--dist`                                                | `dist`                                      | Where `sail build` wrote, against Nitro's `rootDir`                                                                                                                                                                                                                      |
| `rootBase`       | `--rootBase`                                            | none                                        | The `--rootBase` the apps were built with: the dir is `{dist}/{rootBase}`, served under `/{rootBase}/` (the module's routes: `/{rootBase}/**`, or every path)                                                                                                            |
| `overrides`      | `--overrides`                                           | `false`                                     | The `Mariner-Release` header, the `mariner_release` cookie and the override endpoint ([Overrides](./releases#overrides))                                                                                                                                                 |
| `overrideSecret` | `SAIL_OVERRIDE_SECRET`                                  | `SAIL_OVERRIDE_SECRET`, at run time         | Take only [signed overrides](./releases#signed-overrides). Left out, the server reads the variable from its environment when it runs: the secret stays out of the build                                                                                                  |
| `canary`         | `_releases/{app}/canary.json` (`sail promote --canary`) | the dir's `canary.json` files               | Canaries by app, in place of the dir's: `{ app1: { release: 'v1', share: 10 } }`, `null` for none                                                                                                                                                                        |
| `preview`        | `--preview`                                             | `false`                                     | The [preview pages](./preview), with `mariner.host.html` from `rootDir` (or `{ template }`). Node-compatible presets only (they read the template from disk); elsewhere the module warns and leaves them out                                                             |
| `cors`           | (always on)                                             | `true`                                      | Mariner's CORS. `false`: none from Mariner, for a `cors` route rule to answer                                                                                                                                                                                            |
| `origin`         | (none)                                                  | none                                        | The dist dir on a static host, read at run time ([below](#an-origin-instead-of-the-files)): `https://static.example.com/cdn/`                                                                                                                                            |
| `originHeaders`  | (none)                                                  | none                                        | Headers for every request to the origin, written into the build. A secret: `SAIL_ORIGIN_AUTHORIZATION` in the server's environment, sent as `Authorization`                                                                                                              |
| `releaseTtl`     | (1 s)                                                   | `1000` with `origin`                        | With `origin`: how long the release history and the origin's files that may change are used before they are read again, in ms                                                                                                                                            |
| `render`         | `--render`                                              | `false`                                     | The [render endpoint](#the-render-endpoint), `POST /{rootBase}/_mariner/render`, and the page endpoint, `/_mariner/page`: `true` or `{ origin, timeout, secret }`. The secret left out is `SAIL_RENDER_SECRET`, read at run time                                         |
| `proxy`          | `--proxy`                                               | none                                        | [Mariner in front of the page](#mariner-in-front-of-the-page): the site's origin, or `{ origin, mode, base, timeout, maxBody, cache }`. Needs a `rootBase`                                                                                                               |
| `serverModules`  | (every one in the dir)                                  | `'all'`                                     | With `render` or `proxy`: which [server modules](#the-server-modules-in-the-build) go into the server build, `'all'` (every kept release's) or `'live'` (the live and canary releases')                                                                                  |
| `renderCache`    | `--render-cache`                                        | 64 MiB; 8 MiB on serverless and edge        | With `render` or `proxy`: the cache of the apps' kept renders, per instance ([`ssr: { cache }`](./server-rendering#caching-per-microfrontend)): `{ maxSize }` in bytes, or `false` for none; `store`: a storage mount's name ([shared between instances](#kept-renders)) |
| `warm`           | `--warm`                                                | `'modules'` where the server listens itself | What the server imports as it starts, before `/{rootBase}/_mariner/ready` says ready: `'none'`, `'modules'` or `'render'` ([Health and Readiness](#health-and-readiness)). Serverless and edge presets: none, with a warning when set                                    |

```ts
mariner({
  dist: './dist',
  rootBase: 'cdn',
  overrides: true, // signed only when SAIL_OVERRIDE_SECRET is set where the server runs
  canary: { checkout: { release: '20261206-101500-3fa94c1e', share: 10 } },
})
```

## How It Serves

The module mounts two handlers on `/{rootBase}/**`: a middleware, then Mariner's route handler.

- **Files.** When the server is built, the module reads the dist dir and puts every file in the server build: a lazy import per file (text, or bytes for images and fonts), with its size and content tag (the `ETag`), each loaded on its first request and then kept in memory. Of `_releases/` it takes only the release records and canaries, which the handler reads (and never serves). Nothing reads the file system at run time, so the same build runs on Workers. Nitro's own `public/` assets are not used: Mariner answers its files itself, with its headers.
- **Cargo.** Every `cargo.mjs` of the dir (each app's, and each release's for overrides and canaries) is imported statically into the server build, so Nitro's bundler takes it and what it imports. Each request runs the function of the release it gets, as `sail serve` does. On Workers the cargo runs in the Workers runtime: Node's APIs only through `nodejs_compat` (Nitro turns it on for the `cloudflare-*` presets, and Workers has it by default from compatibility date 2026-08-04).
- **The request as it came in.** A cache rule hands the route handler a request narrowed to what it keys (other cookies and headers removed); the middleware keeps the original for Mariner, which checks that the rule keys everything its release choice reads (below).
- **Headers.** The middleware adds CORS to every answer, cache hits included (a cache rule stores no CORS headers), and keeps Mariner's `Cache-Control` and `Vary` over what a cache rule or a `cors` rule would put in their place. A `headers` rule sets its headers after everything else: see the [unsafe recipes](#unsafe-recipes).

Releases, canaries and overrides work as in `sail serve`, with one difference: the files are the build's, so a rollback, a promote or a canary change takes effect with the next server build (or set `canary` in the options).

## An Origin Instead of the Files

```ts
mariner({
  origin: 'https://static.example.com/cdn/', // what sail build wrote to dist/cdn/, uploaded as it is
  rootBase: 'cdn',
  dist: './dist', // a local copy of the dir, for its cargo modules only (leave it out with build cargo)
})
```

With `origin` the server build holds no files: the handler reads them from the static host at run time (see [Releases at the edge](./releases#at-the-edge)): each file when first asked for, the content-hashed ones kept (up to 32 MiB), the others asked again with `If-None-Match` after `releaseTtl` (1 s). So a `sail rollback`, `sail promote` or canary change on the uploaded dir applies within a second or two, with no new server build, and the bundle stays small (on Workers too).

The server never imports code from the origin. The cargo modules (runtime and inline cargo, each release's too) come from the local `{dist}/{rootBase}` when the server is built, as without `origin`: build the server where the build is, and rebuild it when the cargo changes. Without a local dir the module warns, and runtime and inline cargo answer `null`. Apps with `build` cargo need nothing.

A private bucket: give its credentials in the server's environment, `SAIL_ORIGIN_AUTHORIZATION` (sent as `Authorization` on every request to the origin, read at run time), or headers that are not secret in `originHeaders`. A file the origin refuses (`401`, `403`) counts as missing, and the server warns once.

## Server Rendering

::: warning Experimental
Server rendering is experimental, in `sail serve` and here: see [Server Rendering](./server-rendering) and [Mariner in Front of the Site](./proxy).
:::

With `render` or `proxy`, the module puts the `ssr` apps' server modules into the server build, and the handler renders their islands in the server's process, as `sail serve --render` and `sail serve --proxy` do: one page view, each app's release chosen once (canaries, overrides), its cargo run once, the head part (CSS, cargo, state) once per app.

### The Render Endpoint

```ts
mariner({ dist: './dist', rootBase: 'cdn', render: true })
```

`POST /{rootBase}/_mariner/render` answers a backend's call (JSON, or NDJSON streamed with `Accept: application/x-ndjson`) as [`sail serve --render`](./server-rendering#the-render-service-over-http) does, with the same checks and answers. Set `SAIL_RENDER_SECRET` in the server's environment: the backend sends it as `Authorization: Bearer …`. Without one the endpoint answers anyone, and the server warns once. A `secret` in the options is written into the server build: prefer the environment. Mariner's CORS middleware leaves the endpoint alone (a backend calls it, not a browser).

With `render`, [the page endpoint](./server-rendering#a-whole-page-the-page-endpoint) is answered too: `POST /{rootBase}/_mariner/page`, a backend's page posted whole (as JSON, or piped: its bytes in, the page out, streamed in order or in any order too) and rendered as the proxy renders it, with the same secret (the server build then holds the proxy's part too, loaded on the first call).

`origin` is the URL the islands' `src` start with (the module's own origin when they load from it: leave it out for root-relative URLs); `timeout` is the render's, 3000 ms by default.

### Mariner in Front of the Page

```ts
mariner({ dist: './dist', rootBase: 'cdn', proxy: 'https://backend.internal' })
```

With `proxy` the module mounts its handler on every path: Nitro's own routes first, Mariner's URLs under `/{rootBase}/`, and every other path the site's. The site's HTML pages come back with their `ssr` islands rendered, buffered, in order or in any order as its `Mariner-Stream` header says, at the base its `Mariner-Base` header gives; anything else (JSON, redirects, errors, files, other methods) passes through untouched. What the proxy sends and keeps is [Mariner in Front of the Site](./proxy)'s, the same code. The Laravel package's proxy mode (`MARINER_PROXY=true`) writes its pages for it.

The options are `sail serve --proxy`'s: `{ origin, mode: 'buffered' | 'in-order' | 'any-order', base, islandRedirects, islandActions, timeout, maxBody, cache }` (not `fetch`: the proxy uses the runtime's own). The site's origin is a server the Nitro server reaches; the client's address goes to it as `X-Forwarded-For` where Nitro's runtime knows it (Node presets).

**Route rules over the site's paths.** They apply as Nitro applies them (redirects, headers, proxies of their own), with two to avoid, which the module warns about when it builds:

- A `headers` rule that sets a storable `Cache-Control` on the site's pages: it replaces the page's (`no-store` for a page view with per-request cargo, a canary or an override), so a cache would give one visitor's page to others.
- A cache rule that does not key the `mariner_seed` cookie (and with `overrides` the `mariner_release` cookie and the `Mariner-Release` header): under a cache rule the handler gets only what the rule keys, so a canary's side is drawn again on every page view, and overrides never apply there. A page whose islands Mariner renders is never stored anyway (`no-cache` at least, `Set-Cookie` with a new seed): such a rule keeps the site's other answers only.

### The Site's WebSockets

With `proxy`, a WebSocket to a path of the site's goes to the site, as behind [`sail serve --proxy`](./proxy#websockets): the module turns on Nitro's `features.websocket` unless your config sets it (`false` keeps it off, and the site gets no WebSocket), and a WebSocket route of your own still comes first. A path under `/{rootBase}/` is never passed on. The preset decides how:

| Preset                                  | How                                                                                                                                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node`, `node-cluster`                  | The two connections are joined as `sail serve` joins them: no frame is read, the site's subprotocol and extensions hold, and what it answers instead of switching (a `401`) goes to the browser |
| `cloudflare-module`, `cloudflare-pages` | The platform's `fetch` opens the site's WebSocket: its subprotocol and its refusal reach the browser                                                                                            |
| `node-middleware`, `bun`, `deno-server` | Message by message, through [crossws](https://crossws.h3.dev)'s proxy                                                                                                                           |
| Others                                  | Not passed on                                                                                                                                                                                   |

- **Message by message** means the browser is connected before the site has answered: it is told the first subprotocol it offered, whichever the site picks, and a refusal comes as a close (code `1011`) after the `open`
- **A `cache` rule over the WebSocket's path** breaks it: Nitro gives a cached route no upgrade, and the site gets a plain request for the page. Turn it off for that path: `routeRules: { '/**': { cache: { maxAge: 60 } }, '/live': { cache: false } }`
- **Stopping**: on `node` and `node-cluster` the open WebSockets end with the stop signal, as in `sail serve`; on `bun` and `deno-server` too, with the close code 1001

### The Server Modules in the Build

The module writes a virtual module, `#mariner/server-modules`, with one lazy `import()` per server module, which Nitro bundles as chunks of their own: a server module is imported on its first render and kept, and nothing reads the file system. The handler never serves them (`404`, as in `sail serve`).

Which ones go in (`serverModules`):

- `'all'` (default): every server module the dir's live apps and kept releases name, so an override, a rollback, a promotion or a canary change on the dir renders without a new server build (with `origin` the uploaded dir changes, and the module is already in the build).
- `'live'`: only the live releases' and the canaries' (the module's `canary` option over the dir's `canary.json`). A release whose module is not in the build fails to render, naming the option; its islands keep their fallbacks and mount in the browser.

Each server module bundles its framework (Vue's or React's server renderer), so they are large next to the browser files: past 10 MiB of them the build warns. `sail link --prune` keeps fewer releases; `'live'` keeps one or two per app.

With [`origin`](#an-origin-instead-of-the-files), the files come from the static host and the server modules from the local `{dist}/{rootBase}`, as the cargo modules do: the server never imports code from the origin. Build the server where the build is.

### Kept Renders

An app built with [`ssr: { cache }`](./server-rendering#caching-per-microfrontend) has its islands' renders kept for their inputs in each instance's memory: 64 MiB on the presets whose server listens itself (`node`, `node-cluster`: each worker its own, `bun`, `deno-server`), 8 MiB on the serverless and edge presets, whose instances are many, small and short-lived (a Worker's isolate has 128 MB in all). `renderCache: { maxSize }` sets it, `renderCache: false` turns it off.

With `proxy`, the [whole pages](./proxy#whole-pages-kept) the site lets shared caches keep, whose apps all keep their renders, are kept too, in each instance: 64 MiB on the presets whose server listens itself, 8 MiB elsewhere (`EDGE_RENDER_CACHE_SIZE`). `proxy: { origin, cache: { maxSize } }` sets it, `cache: false` turns it off. A Nitro cache rule over the site's paths stores what Mariner sends (`no-cache` at least for a rendered page: nothing); this cache is Mariner's own, keyed by the apps' releases.

**Shared between instances** (experimental): name a [storage mount](https://nitro.build/docs/storage) of the Nitro config as the caches' `store`, and each instance asks it when it has no render (or page) of its own, then replays what another instance kept ([a store shared between processes](./server-rendering#a-store-shared-between-processes)):

```ts
// nitro.config.ts
export default defineConfig({
  storage: { renders: { driver: 'redis', url: process.env.REDIS_URL } }, // Cloudflare: { driver: 'cloudflare-kv-binding', binding: 'RENDERS' }
  modules: [
    mariner({
      dist: './dist',
      rootBase: 'mfe',
      proxy: { origin: 'https://site.internal', cache: { store: 'renders' } },
      renderCache: { store: 'renders' },
    }),
  ],
})
```

The server build gets the mount through Nitro's `useKV` (`nitro/kv`) and the options keep only its name: a store object cannot go into a server build. A name the config has no mount for warns when the server is built: Nitro's default storage takes it, in each instance's memory. A read waits 50 ms at most (`storeTimeout`), then the island renders; records carry their own expiry, so a driver that keeps none (a file system, a KV with a minimum time to live) never gives an expired one.

### On Workers

The render scope is an `AsyncLocalStorage`: `globalThis.AsyncLocalStorage` where the runtime has one, else `node:async_hooks`. On Cloudflare Workers that is Node compatibility (`nodejs_compat`), which Nitro's `cloudflare-*` presets turn on (`cloudflare.nodeCompat`, on by default; `wrangler.json` gets the flag for compatibility dates up to 2026-08-04, after which Workers has it by default). The module warns when `cloudflare.nodeCompat` is `false`: every render would fail and the islands would mount in the browser. Nothing else of Node is needed: the server modules are built for a web worker target.

Nitro installs what a preset's polyfills need when they are missing (`unenv` for an older compatibility date), and in CI it does so without asking, which rewrites the project's `node_modules`. Set `deps: { install: false }` in the Nitro config to have it fail instead.

## Health and Readiness

The module answers `sail serve`'s two probes (experimental) under its routes, with no CORS from its middleware: `GET`/`HEAD` `/{rootBase}/_mariner/health` (`200` `{"status":"ok"}` whenever the server answers, checking nothing else) and `/{rootBase}/_mariner/ready` (`200` `{"status":"ready"}`, else `503` `warming` or `stopping` with `Retry-After: 1`). See [Health and readiness](./server-rendering#health-and-readiness) for what each is for and a Kubernetes example.

- **Presets whose server listens itself** (`node`, `node-cluster`, `node-middleware`, `bun`, `deno-server`, and the hosts' presets built on `node`, such as `heroku` or `render-com`): a Nitro plugin starts the handler as the server starts and warms it in the background from the bundled modules (`warm`, default `'modules'`: every server module and cargo module the live and canary releases name; `'render'` also renders each `ssr` app once). Requests are answered meanwhile and `/ready` says `warming` until it finished. On `SIGTERM` or `SIGINT`, `/ready` answers `stopping` at once, before Nitro's own shutdown closes the server. With `node-cluster` each worker warms for itself and answers for itself: a probe reaches whichever worker the connection went to.
- **Serverless and edge presets**, on Node or not (`aws-lambda`, `netlify`, `vercel`, `cloudflare-module`, …): nothing is warmed (each instance imports a module on its first render), and `/ready` answers what `/health` answers, `200` `ready` once the instance runs: the platform decides when an instance takes traffic and when it stops, and probes it its own way.

## Cache Rules and Mariner's Headers

A Nitro `cache` rule keeps a response per key: the path, the request headers in `varies`, the cookies in `allowCookies`, the query parameters in `allowQuery`. What Mariner answers under one:

| Response                                                         | Without a rule      | Under a cache rule                                                                                                                                                         |
| ---------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Content-hashed files (`mariner-island-[hash].js` too)            | `immutable`         | Kept; Mariner's `immutable` stays                                                                                                                                          |
| `navigator.js`, `importmap.js`, `mariner-island.js`, other files | `no-cache` + `ETag` | Never kept (the cache keeps nothing `no-cache`); Mariner's `no-cache` stays, the `304`s still answered. Mariner warns once per path: the rule does nothing there           |
| `cargo-data.js`, an `inline` app's `navigator.js`                | `no-store`          | Kept when the rule keys everything the release choice reads; Mariner leaves `Cache-Control` to the rule. Else `no-store`, kept by nothing, and Mariner warns once per path |

What the release choice reads, and so what the rule must key:

- With `overrides: true`: the `Mariner-Release` header (`varies: ['mariner-release']`) and the `mariner_release` cookie (`allowCookies`); for an `inline` app's `navigator.js` also `?mariner=` (`allowQuery`), which the import map puts in its URL.
- When the app has a canary: the `mariner_seed` cookie; for an `inline` app's `navigator.js` also `?mariner_seed=`. That keeps an entry per browser (each has its own seed).
- Nothing, with overrides off and no canary: one entry for everyone.

A response that draws a canary seed (it sets the `mariner_seed` cookie) or whose cargo failed (`export default null`) is never kept, whatever the rule: the cache would strip the cookie, or keep the failure for `maxAge`.

The cargo function takes no arguments: it does not see the request. A cookie of your own in `allowCookies` (a session) gives each value an entry of its own and its own `maxAge`, not different data.

### What the Browser Gets

Where Mariner leaves `Cache-Control` to the rule, the cache sends `max-age={maxAge}` (with `swr`, `s-maxage` too, and `stale-while-revalidate` with `staleMaxAge`), with a `Vary` of what it keys (`cookie, mariner-release, Origin`). Browsers keep their copy per `Vary`. A CDN in front that does not honor `Vary: Cookie` (many key by URL alone) would give one browser's entry, a release or a canary side, to another. With a rule that keys cookies or `Mariner-Release`, keep the cache on the server:

- `sendCacheControl: false`: no `max-age` goes out, and the response has no `Cache-Control` at all.
- Then a `headers` rule of `Cache-Control: private, no-cache` on the same path, when a CDN in front keeps `.js` files that have none (Cloudflare's cache does, by extension). The `headers` rule sets it on the way out, after the cache kept the response: the cache still answers (`x-cache: HIT`, the cargo run once), shared caches keep nothing, and browsers ask again on every load, with the cache's `ETag`.

## Safe Recipes

```ts
export default defineConfig({
  modules: [mariner({ dist: './dist', rootBase: 'cdn', overrides: true })],
  routeRules: {
    // Runtime cargo, run at most once a minute per release choice, kept on the server only
    '/cdn/app1/cargo-data.js': {
      cache: {
        maxAge: 60,
        swr: true,
        varies: ['mariner-release'],
        allowCookies: ['mariner_release'],
        sendCacheControl: false,
      },
      // Kept by no CDN, revalidated by browsers (the cache above still answers)
      headers: { 'cache-control': 'private, no-cache' },
    },
    // An inline app with a canary: per seed and per override, as the import map's URL carries them too
    '/cdn/pricing/navigator.js': {
      cache: {
        maxAge: 30,
        varies: ['mariner-release'],
        allowCookies: ['mariner_release', 'mariner_seed'],
        allowQuery: ['mariner', 'mariner_seed'],
        sendCacheControl: false,
      },
    },
    // Headers per app (Cache-Control only to revalidate: Mariner's stays otherwise)
    '/cdn/checkout/**': { headers: { 'x-team': 'checkout' } },
    // An app renamed: its old URLs to the new ones
    '/cdn/old-checkout/**': { redirect: { to: '/cdn/checkout/**', status: 301 } },
    // An app still deployed elsewhere
    '/cdn/legacy/**': { proxy: 'https://legacy.example.com/cdn/legacy/**' },
  },
})
```

Without overrides and canaries, the cargo needs no key at all: `'/cdn/app1/cargo-data.js': { cache: { maxAge: 60, swr: true } }` runs it once a minute for everyone. With a session cookie of your own and nothing else to key, `{ cache: { maxAge: 60, swr: true, allowCookies: ['session'] } }` keeps one entry per session.

CORS from a rule instead of Mariner's: turn Mariner's off, and allow what overrides and canaries need from another origin (cookies, and the `Mariner-Release` header):

```ts
modules: [mariner({ dist: './dist', rootBase: 'cdn', cors: false })],
routeRules: {
  '/cdn/**': {
    cors: { origin: ['https://www.example.com'], credentials: true, allowHeaders: ['mariner-release'] },
  },
},
```

## Unsafe Recipes

- **A `headers` rule that sets a `Cache-Control` that lets caches keep a response** (`'/cdn/**': { headers: { 'cache-control': 'public, max-age=600' } }`). h3 sets it last, over Mariner's: browsers and CDNs keep `navigator.js` and the import map for ten minutes, so a release, a rollback or a canary waits for them to expire, and a CDN may give one browser's release to another. The module warns when it builds (not for one with `no-cache` or `no-store`). Leave `Cache-Control` to Mariner (hashed files are `immutable` already).
- **A cache rule that keys cookies or `Mariner-Release` behind a CDN that ignores `Vary`**, without `sendCacheControl: false`: the rule's `max-age` goes out, and the CDN keys by URL alone. With `sendCacheControl: false` alone, a CDN that keeps `.js` files without a `Cache-Control` still does: add the `private, no-cache` `headers` rule.
- **A `cors` rule with Mariner's CORS on**: both answer (a preflight Mariner allows that the rule would refuse, a mix of their headers). The module warns: set `cors: false`.
- **Not keying the release choice** on `cargo-data.js` or an inline `navigator.js` (`allowCookies: ['session']` with overrides on): not unsafe, since Mariner answers `no-store` and warns, but nothing is cached.
- **A cache rule on `navigator.js`, `importmap.js` or `mariner-island.js`**: nothing is kept (they are revalidated on every load), and Mariner warns. The `304`s they answer are the saving there.

## Presets

| Preset              | Builds    | Runs                                                                                                                                                                                           |
| ------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node` (default)    | Yes       | Yes: Mariner's integration and E2E tests run `.output/server/index.mjs`, the proxy and the render endpoint too                                                                                 |
| `cloudflare-module` | Yes       | Yes, in `workerd`, the runtime Workers run on: proxied pages (buffered and streamed), the render endpoint, the probes and the site's WebSockets; not deployed to Cloudflare by Mariner's tests |
| `node-cluster`      | Yes       | Yes: the integration tests run it with two workers (`NITRO_CLUSTER_WORKERS=2`), a proxied page rendered by each and `SIGTERM` stopping both                                                    |
| `deno-server`       | Yes       | Yes, on Deno: proxied pages (buffered and streamed), the render endpoint, the probes, the site's WebSockets and `SIGTERM`                                                                      |
| `bun`               | Yes       | Yes, on Bun: the same                                                                                                                                                                          |
| Others              | Not tried | Should work wherever Nitro's fetch handler does: the module needs no file system                                                                                                               |

Use the runtime's own preset: with `proxy`, the `node` output does not run on Bun or Deno ([Bun and Deno](./runtimes)).

`node-cluster` is `sail serve --workers`' counterpart: its `index.mjs` forks `NITRO_CLUSTER_WORKERS` processes (default: one per core), each the whole server with the module's handler, render service and proxy of its own, sharing the port through `node:cluster`. Unlike `sail serve --workers`, it does not replace a worker that exits; the server exits once none is left.

`preview: true` applies on Node-compatible presets (`node`, `bun`, `deno-server`); on the others the module warns and leaves the preview pages out.

## Limits

- The server build holds the whole dist dir (shared dependencies and every release's hashed files included): a large dir makes a large server bundle, which matters on Workers, whose scripts have a size limit. [Pruning](./releases#pruning) old releases keeps it down, and `origin` leaves the files out.
- A change to the dist dir needs a new server build: the server never reads the dir again (with `origin`, only a change to the cargo does).
- As in `sail serve`, no `cargo.mjs` is ever served, an app's or a release's (`404`; nor the `cargo.js` of a dir an earlier mariner-fe built): it is server code, which the handler runs and a browser never gets. Still keep secrets in the server's environment rather than the cargo's source: the dist dir is a deploy artifact.
- Nitro's dev server (`nitro dev`) is not tested: build the server (`sail dev` is the development server for the apps).
- Server rendering is experimental. Without `render` or `proxy` the server build holds no server module: the render endpoint is a `404`, and the preview pages render the islands of `ssr` apps in the browser (with either, they render them on the server, as `sail serve --preview` does).
- The proxy keeps whole pages and microfrontends' renders per instance, and between instances only through a named storage mount ([Kept Renders](#kept-renders))
- The server modules are the build's: a new release of an `ssr` app needs a new server build, with `origin` too (only `sail rollback`, `sail promote` and canaries among the bundled releases take effect without one).
