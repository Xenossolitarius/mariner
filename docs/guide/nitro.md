# Nitro, Route Rules and Deploy

[Nitro](https://nitro.build) builds a server for the platform you choose: Node, Bun, Deno, Cloudflare Workers and others. `mariner-fe/nitro` puts your built apps and Mariner's own server into that build.

Use it to deploy your apps to one of those platforms, or to add Nitro's route rules to their URLs: a cache, a redirect, a header. If one Node process is enough, [`sail serve`](./serve-mode) does the same with nothing to configure.

<Diagram label="sail build writes the dist directory. The Nitro build puts it into a server of its own, with Mariner's code, for the platform you choose: Node, Cloudflare Workers, or Bun and Deno.">
  <Flow>
    <Box kind="file" title="dist/" note="from sail build" />
    <Arrow />
    <Box kind="mariner" title="nitro build" note="your apps and Mariner's server" />
    <Arrow label="for" />
    <div class="m-column">
      <Box title="Node" />
      <Box title="Cloudflare Workers" />
      <Box title="Bun, Deno" />
    </div>
  </Flow>
</Diagram>

::: warning Experimental
`mariner-fe/nitro` is experimental: its options and what it answers under route rules may change in a minor release. It is tested with Nitro `3.0.261211-rc`, a release candidate. mariner-fe pins that version as a devDependency, and its optional peer range is `^3.0.261211-rc`.
:::

## Setup

Install Nitro, then build your apps:

::: code-group

```bash [pnpm]
pnpm add -D nitro@3.0.261211-rc
pnpm sail build --all --cargo runtime --rootBase cdn
```

```bash [npm]
npm install -D nitro@3.0.261211-rc
npx sail build --all --cargo runtime --rootBase cdn
```

:::

Add the module to the Nitro config, with the directory and the `--rootBase` of that build:

```ts
// nitro.config.ts
import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  modules: [mariner({ dist: './dist', rootBase: 'cdn' })],
})
```

Build the server and start it:

```bash
npx nitro build                  # writes .output/
node .output/server/index.mjs    # PORT and HOST set where it listens
```

Your apps are now under `/cdn/`: `/cdn/catalog/navigator.js`, `/cdn/mariner-island.js`, `/cdn/importmap.js`. The answers are those of `sail serve`, from the same code.

- **The server holds a copy of the files.** Build it again after each `sail build`, and after a `sail rollback`, a `sail promote` or a canary change. To avoid that, read the files [from a static host](#an-origin-instead-of-the-files).
- **Build the apps first.** The Nitro build fails when the directory is not there.
- **Nitro 3 needs Node `>=22.22.0`** (its `engines`). mariner-fe itself supports `^22.19.0 || ^24.11.0 || >=26.0.0`.

## Presets

A preset is the platform Nitro builds for. Set it in the config, and leave it out for Node:

```ts
// nitro.config.ts
export default defineConfig({
  preset: 'cloudflare-module',
  modules: [mariner({ dist: './dist', rootBase: 'cdn' })],
})
```

| Preset              | For                                                                   |
| ------------------- | --------------------------------------------------------------------- |
| `node` (default)    | One Node process                                                      |
| `node-cluster`      | [Several Node processes](#several-processes-node-cluster) on one port |
| `cloudflare-module` | Cloudflare Workers                                                    |
| `bun`               | [Bun](./runtimes)                                                     |
| `deno-server`       | [Deno](./runtimes)                                                    |

Mariner's tests run these five ([how](#what-is-tested)). The others are not tried. They should work wherever Nitro's fetch handler does, since the module needs no file system.

Use the runtime's own preset: with `proxy`, the `node` output does not run on Bun or Deno.

## Options

The options are those of `sail serve`, under the same names as in [`mariner-fe/server`](/api/server/). The ones you are most likely to set:

| Option      | What it does                                                                                             |
| ----------- | -------------------------------------------------------------------------------------------------------- |
| `dist`      | Where `sail build` wrote. `dist` by default                                                              |
| `rootBase`  | The `--rootBase` the apps were built with                                                                |
| `overrides` | Lets a tester see another [release](./releases) in their browser ([Overrides](./releases#overrides))     |
| `canary`    | Gives a share of the visitors another release, in place of what `sail promote --canary` wrote in the dir |
| `origin`    | Reads the files [from a static host](#an-origin-instead-of-the-files) instead of the server build        |
| `render`    | The endpoint a backend calls to [render islands](#server-rendering)                                      |
| `proxy`     | Puts the server [in front of your site](#server-rendering)                                               |

```ts
mariner({
  dist: './dist',
  rootBase: 'cdn',
  overrides: true, // signed only when SAIL_OVERRIDE_SECRET is set where it runs
  canary: { checkout: { release: '20261206-101500-3fa94c1e', share: 10 } },
})
```

The rest are in [Every Option](#every-option).

## Route Rules

[Route rules](https://nitro.build/docs/routing) are Nitro's way to say something about a URL in the config. They work on Mariner's URLs too:

```ts
// nitro.config.ts
export default defineConfig({
  modules: [mariner({ dist: './dist', rootBase: 'cdn' })],
  routeRules: {
    // Run the cargo of catalog at most once a minute
    '/cdn/catalog/cargo-data.js': { cache: { maxAge: 60, swr: true } },
    // A header for one app's files
    '/cdn/checkout/**': { headers: { 'x-team': 'checkout' } },
    // An app was renamed: send its old URLs to the new ones
    '/cdn/old-checkout/**': { redirect: { to: '/cdn/checkout/**', status: 301 } },
    // An app still runs elsewhere
    '/cdn/legacy/**': { proxy: 'https://legacy.example.com/cdn/legacy/**' },
  },
})
```

- **Cache only the cargo** (an app's server data, here of an app built with [`runtime` cargo](./cargo)). Mariner already sends the right `Cache-Control` for every other file.
- **With overrides or a canary**, two visitors may get two releases. The cache rule must then keep them apart: see [Safe Recipes](#safe-recipes).
- **Never set a `Cache-Control` that lets caches keep every file**: a new release would wait until they expire. See [Unsafe Recipes](#unsafe-recipes).

## Server Rendering

The server can also write the apps' HTML, for apps built with [`ssr: true`](./ssr-apps). This is experimental in `sail serve` and here. There are two ways, the same two as with `sail serve`:

::: code-group

```ts [In front of your site]
// Visitors ask this server. It asks your site for the page
// and sends it on with the islands rendered
mariner({ dist: './dist', rootBase: 'cdn', proxy: 'https://backend.internal' })
```

```ts [Called by your backend]
// Your backend asks POST /cdn/_mariner/render for the HTML of its islands
mariner({ dist: './dist', rootBase: 'cdn', render: true })
```

:::

Not sure which? [Server Rendering](./server-rendering) compares them. What each does is in its own guide: [Mariner in Front of the Site](./proxy) and [the render service](./render-service).

The apps' server code goes into the server build, so this runs on Workers too. It also means that a new release of an `ssr` app needs a new server build.

More in Advanced: [the render endpoint](#the-render-endpoint), [in front of the page](#mariner-in-front-of-the-page), [the server modules in the build](#the-server-modules-in-the-build), [kept renders](#kept-renders) and [Workers](#on-workers).

## An Origin Instead of the Files

With `origin`, the server build holds no files. The server reads them from the static host you uploaded `dist/cdn/` to, and only chooses the release in front of it:

```ts
mariner({
  origin: 'https://static.example.com/cdn/', // dist/cdn/, uploaded as it is
  rootBase: 'cdn',
  dist: './dist', // for the cargo and the server modules, when it is built
})
```

A `sail rollback`, a `sail promote` or a canary change on the uploaded directory then applies within a second or two, with no new server build. The bundle stays small, which helps on Workers.

What the server keeps, where the cargo comes from and how to read a private bucket: [The Origin in Detail](#the-origin-in-detail).

## Advanced

### How It Serves

The module mounts two handlers on `/{rootBase}/**`: a middleware, then Mariner's route handler. What they answer is what `sail serve` answers: cache headers, `ETag` and `304`, `Vary`, CORS, releases, canaries, overrides (signed too), `runtime` and `inline` cargo, the island runtime and `importmap.js`. `_releases/` is never served.

- **Files.** The Nitro build reads the dist dir and puts every file in the server build, as a lazy import (text, or bytes for images and fonts) with its size and content tag (the `ETag`). Each is loaded on its first request and then kept in memory. Of `_releases/` it takes only the release records and canaries, which the handler reads. Nothing reads the file system at run time, so the same build runs on Workers. Nitro's own `public/` assets are not used: Mariner answers its files itself, with its headers.
- **Cargo.** Every `cargo.mjs` of the dir (each app's, and each release's for overrides and canaries) is imported statically into the server build, so Nitro's bundler takes it and what it imports. Each request runs the function of the release it gets, as `sail serve` does.
- **Cargo on Workers** runs in the Workers runtime, with the packages' Node builds. Node's APIs are there only through `nodejs_compat`: Nitro turns it on for the `cloudflare-*` presets, and Workers has it by default from compatibility date 2026-08-04.
- **The request as it came in.** A cache rule hands the route handler a request narrowed to what it keys, with other cookies and headers removed. The middleware keeps the original for Mariner, which checks that the rule keys everything its release choice reads ([below](#cache-rules-and-mariner-s-headers)).
- **Headers.** The middleware adds CORS to every answer, cache hits included (a cache rule stores no CORS headers). It keeps Mariner's `Cache-Control` and `Vary` over what a cache rule or a `cors` rule would put in their place. A `headers` rule sets its headers after everything else: see the [unsafe recipes](#unsafe-recipes).

Releases, canaries and overrides work as in `sail serve`, with one difference: the files are the build's. A rollback, a promote or a canary change takes effect with the next server build, unless you set `canary` in the options or use [`origin`](#an-origin-instead-of-the-files).

### Every Option

All of them, with the `sail serve` option each one matches. Their types are in the [Nitro API](/api/nitro).

| Option           | `sail serve`                                            | Default                                     | What it does                                                                                                                                                                                                                              |
| ---------------- | ------------------------------------------------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist`           | `--dist`                                                | `dist`                                      | Where `sail build` wrote, against Nitro's `rootDir`                                                                                                                                                                                       |
| `rootBase`       | `--rootBase`                                            | none                                        | The `--rootBase` the apps were built with: the dir is `{dist}/{rootBase}`, served under `/{rootBase}/` (the module's routes: `/{rootBase}/**`, or every path)                                                                             |
| `overrides`      | `--overrides`                                           | `false`                                     | The `Mariner-Release` header, the `mariner_release` cookie and the override endpoint ([Overrides](./releases#overrides))                                                                                                                  |
| `overrideSecret` | `SAIL_OVERRIDE_SECRET`                                  | `SAIL_OVERRIDE_SECRET`, at run time         | Take only [signed overrides](./releases#signed-overrides). Left out, the server reads the variable from its environment when it runs: the secret stays out of the build                                                                   |
| `canary`         | `_releases/{app}/canary.json` (`sail promote --canary`) | the dir's `canary.json` files               | Canaries by app, in place of the dir's: `{ app1: { release: 'v1', share: 10 } }`, `null` for none                                                                                                                                         |
| `preview`        | `--preview`                                             | `false`                                     | The [preview pages](./preview), with `mariner.host.html` from `rootDir` (or `{ template }`). Node-compatible presets only (they read the template from disk); elsewhere the module warns and leaves them out                              |
| `cors`           | (always on)                                             | `true`                                      | Mariner's CORS. `false`: none from Mariner, for a `cors` route rule to answer                                                                                                                                                             |
| `origin`         | (none)                                                  | none                                        | The dist dir on a static host, read at run time ([An Origin Instead of the Files](#an-origin-instead-of-the-files)): `https://static.example.com/cdn/`                                                                                    |
| `originHeaders`  | (none)                                                  | none                                        | Headers for every request to the origin, written into the build. A secret: `SAIL_ORIGIN_AUTHORIZATION` in the server's environment, sent as `Authorization`                                                                               |
| `releaseTtl`     | (1 s)                                                   | `1000` with `origin`                        | With `origin`: how long the release history and the origin's files that may change are used before they are read again, in ms                                                                                                             |
| `releaseIndex`   | `--release-index`                                       | `false`                                     | `/{rootBase}/_mariner/releases`, the release index that [`sail check --against <url>`](./check#against-what-is-deployed) reads                                                                                                            |
| `render`         | `--render`                                              | `false`                                     | The [render endpoint](#the-render-endpoint), `POST /{rootBase}/_mariner/render`, and the page endpoint, `/_mariner/page`: `true` or `{ origin, timeout, secret }`. The secret left out is `SAIL_RENDER_SECRET`, read at run time          |
| `proxy`          | `--proxy`                                               | none                                        | [Mariner in front of the page](#mariner-in-front-of-the-page): the site's origin, or `{ origin, mode, base, islandRedirects, islandActions, timeout, maxBody, cache }`. Needs a `rootBase`                                                |
| `serverModules`  | (every one in the dir)                                  | `'all'`                                     | With `render` or `proxy`: which [server modules](#the-server-modules-in-the-build) go into the server build, `'all'` (every kept release's) or `'live'` (the live and canary releases')                                                   |
| `renderCache`    | `--render-cache`                                        | 64 MiB; 8 MiB on serverless and edge        | With `render` or `proxy`: the cache of the apps' kept renders, per instance ([`ssr: { cache }`](./ssr-caching)): `{ maxSize }` in bytes, or `false` for none; `store`: a storage mount's name ([shared between instances](#kept-renders)) |
| `warm`           | `--warm`                                                | `'modules'` where the server listens itself | What the server imports as it starts, before `/{rootBase}/_mariner/ready` says ready: `'none'`, `'modules'` or `'render'` ([Health and Readiness](#health-and-readiness)). Serverless and edge presets: none, with a warning when set     |

### Several Processes: `node-cluster`

`node-cluster` is the counterpart of `sail serve --workers`. Its `index.mjs` forks `NITRO_CLUSTER_WORKERS` processes (default: one per core), which share the port through `node:cluster`. Each is the whole server, with the module's handler, render service and proxy of its own.

Unlike `sail serve --workers`, it does not replace a worker that exits. The server exits once none is left.

### Cache Rules and Mariner's Headers

A Nitro `cache` rule keeps a response per key: the path, the request headers in `varies`, the cookies in `allowCookies`, the query parameters in `allowQuery`. What Mariner answers under one:

| Response                                                         | Without a rule      | Under a cache rule                                                                                                                                                         |
| ---------------------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Content-hashed files (`mariner-island-[hash].js` too)            | `immutable`         | Kept; Mariner's `immutable` stays                                                                                                                                          |
| `navigator.js`, `importmap.js`, `mariner-island.js`, other files | `no-cache` + `ETag` | Never kept (the cache keeps nothing `no-cache`); Mariner's `no-cache` stays, the `304`s still answered. Mariner warns once per path: the rule does nothing there           |
| `cargo-data.js`, an `inline` app's `navigator.js`                | `no-store`          | Kept when the rule keys everything the release choice reads; Mariner leaves `Cache-Control` to the rule. Else `no-store`, kept by nothing, and Mariner warns once per path |

What the release choice reads, and so what the rule must key:

- **With `overrides: true`**: the `Mariner-Release` header (`varies: ['mariner-release']`) and the `mariner_release` cookie (`allowCookies`). For an `inline` app's `navigator.js` also `?mariner=` (`allowQuery`), which the import map puts in its URL.
- **When the app has a canary**: the `mariner_seed` cookie. For an `inline` app's `navigator.js` also `?mariner_seed=`. That keeps an entry per browser, since each has its own seed.
- **With overrides off and no canary**: nothing. One entry serves everyone.

A response that draws a canary seed (it sets the `mariner_seed` cookie) or whose cargo failed (`export default null`) is never kept, whatever the rule: the cache would strip the cookie, or keep the failure for `maxAge`.

The cargo function takes no arguments: it does not see the request. A cookie of your own in `allowCookies` (a session) gives each value an entry of its own and its own `maxAge`, not different data.

#### What the Browser Gets

Where Mariner leaves `Cache-Control` to the rule, the cache sends `max-age={maxAge}` (with `swr`, `s-maxage` too, and `stale-while-revalidate` with `staleMaxAge`). It adds a `Vary` of what it keys (`cookie, mariner-release, Origin`), and browsers keep their copy per `Vary`.

A CDN in front may not honor `Vary: Cookie`: many key by URL alone. It would give one browser's entry, a release or a canary side, to another. So with a rule that keys cookies or `Mariner-Release`, keep the cache on the server:

- **`sendCacheControl: false`**: no `max-age` goes out, and the response has no `Cache-Control` at all.
- **Then a `headers` rule of `Cache-Control: private, no-cache`** on the same path, when a CDN in front keeps `.js` files that have none (Cloudflare's cache does, by extension).

The `headers` rule sets the header on the way out, after the cache kept the response. So the cache still answers (`x-cache: HIT`, the cargo run once), shared caches keep nothing, and browsers ask again on every load, with the cache's `ETag`.

### Safe Recipes

With overrides or a canary, the rule keys what chooses the release:

```ts
export default defineConfig({
  modules: [mariner({ dist: './dist', rootBase: 'cdn', overrides: true })],
  routeRules: {
    // Runtime cargo: run at most once a minute per release choice,
    // kept on the server only
    '/cdn/catalog/cargo-data.js': {
      cache: {
        maxAge: 60,
        swr: true,
        varies: ['mariner-release'],
        allowCookies: ['mariner_release'],
        sendCacheControl: false,
      },
      // Kept by no CDN, revalidated by browsers
      // (the cache above still answers)
      headers: { 'cache-control': 'private, no-cache' },
    },
    // An inline app with a canary: per seed and per override,
    // as the import map's URL carries them too
    '/cdn/pricing/navigator.js': {
      cache: {
        maxAge: 30,
        varies: ['mariner-release'],
        allowCookies: ['mariner_release', 'mariner_seed'],
        allowQuery: ['mariner', 'mariner_seed'],
        sendCacheControl: false,
      },
    },
  },
})
```

- **Without overrides and canaries**, the cargo needs no key at all: `'/cdn/catalog/cargo-data.js': { cache: { maxAge: 60, swr: true } }` runs it once a minute for everyone.
- **With a session cookie of your own** and nothing else to key, `{ cache: { maxAge: 60, swr: true, allowCookies: ['session'] } }` keeps one entry per session.
- **A `headers` rule** sets a `Cache-Control` only to revalidate. Without one, Mariner's stays.

For CORS from a rule, turn Mariner's off. Allow what overrides and canaries need from another origin, which is cookies and the `Mariner-Release` header:

```ts
modules: [mariner({ dist: './dist', rootBase: 'cdn', cors: false })],
routeRules: {
  '/cdn/**': {
    cors: {
      origin: ['https://www.example.com'],
      credentials: true,
      allowHeaders: ['mariner-release'],
    },
  },
},
```

### Unsafe Recipes

- **A `headers` rule whose `Cache-Control` lets caches keep a response**, such as `'/cdn/**': { headers: { 'cache-control': 'public, max-age=600' } }`. h3, the HTTP layer of Nitro, sets it last, over Mariner's. Browsers and CDNs then keep `navigator.js` and the import map for ten minutes: a release, a rollback or a canary waits for them to expire, and a CDN may give one browser's release to another. The module warns when it builds (not for one with `no-cache` or `no-store`). Leave `Cache-Control` to Mariner: hashed files are `immutable` already.
- **A cache rule that keys cookies or `Mariner-Release` behind a CDN that ignores `Vary`**, without `sendCacheControl: false`. The rule's `max-age` goes out, and the CDN keys by URL alone. With `sendCacheControl: false` alone, a CDN that keeps `.js` files without a `Cache-Control` still does: add the `private, no-cache` `headers` rule.
- **A `cors` rule with Mariner's CORS on.** Both answer: Mariner may allow a preflight that the rule would refuse, and their headers mix. The module warns: set `cors: false`.

Two more are safe, but do nothing:

- **Not keying the release choice** on `cargo-data.js` or an inline `navigator.js` (`allowCookies: ['session']` with overrides on). Mariner answers `no-store` and warns, so nothing is cached.
- **A cache rule on `navigator.js`, `importmap.js` or `mariner-island.js`.** Nothing is kept, since they are revalidated on every load, and Mariner warns. The `304`s they answer are the saving there.

### The Origin in Detail

**What is kept.** The server reads each file from the static host when it is first asked for. Files with a content hash in their name are kept in memory, up to 32 MiB. The others are asked for again with `If-None-Match` after `releaseTtl` (1 s). See also [Releases at the edge](./releases#at-the-edge).

**The cargo comes from the server build.** The server never imports code from the origin. The cargo modules (`runtime` and `inline` cargo, each release's too) come from the local `{dist}/{rootBase}` when the server is built, as without `origin`. So build the server where the build is, and build it again when the cargo changes.

- Without a local dir the module warns, and `runtime` and `inline` cargo answer `null`.
- Apps with `build` cargo need no local dir, so you can leave `dist` out. With `render` or `proxy` keep it: the [server modules](#the-server-modules-in-the-build) come from it too.

**A private bucket.** Give its credentials in the server's environment: `SAIL_ORIGIN_AUTHORIZATION` is sent as `Authorization` on every request to the origin, and read at run time. Headers that are not secret go in `originHeaders`. A file the origin refuses (`401`, `403`) counts as missing, and the server warns once.

### The Render Endpoint

```ts
mariner({ dist: './dist', rootBase: 'cdn', render: true })
```

`POST /{rootBase}/_mariner/render` answers a backend's call as [`sail serve --render`](./render-service) does, with the same checks and answers: JSON, or NDJSON streamed with `Accept: application/x-ndjson`.

- **The secret.** Set `SAIL_RENDER_SECRET` in the server's environment. The backend sends it as `Authorization: Bearer …`. Without one the endpoint answers anyone, and the server warns once. A `secret` in the options is written into the server build, so prefer the environment.
- **No CORS.** Mariner's CORS middleware leaves the endpoint alone: a backend calls it, a browser does not.
- **`origin`** is the URL the islands' `src` start with. Leave it out when they load from this server: the URLs are then root-relative.
- **`timeout`** is the render's, 3000 ms by default.

With `render`, [the page endpoint](./render-service#a-whole-page-the-page-endpoint) is answered too: `POST /{rootBase}/_mariner/page`, with the same secret. A backend posts its page whole, as JSON or piped (its bytes in, the page out, streamed in order or in any order too), and the page is rendered as the proxy renders it. The server build then holds the proxy's part too, loaded on the first call.

### Mariner in Front of the Page

```ts
mariner({ dist: './dist', rootBase: 'cdn', proxy: 'https://backend.internal' })
```

With `proxy` the module mounts its handler on every path. Nitro's own routes come first, then Mariner's URLs under `/{rootBase}/`. Every other path is the site's.

- **The site's HTML pages** come back with their `ssr` islands rendered: buffered, in order or in any order as the page's `Mariner-Stream` header says, at the base its `Mariner-Base` header gives.
- **Anything else** (JSON, redirects, errors, files, other methods) passes through untouched.
- **What the proxy sends and keeps** is described in [Mariner in Front of the Site](./proxy): it is the same code. The Laravel package's proxy mode (`MARINER_PROXY=true`) writes its pages for it.

The options are those of `sail serve --proxy`:

```ts
{ origin, mode: 'buffered' | 'in-order' | 'any-order', base, islandRedirects, islandActions, timeout, maxBody, cache }
```

There is no `fetch`: the proxy uses the runtime's own. The site's origin is a server the Nitro server can reach. The client's address goes to it as `X-Forwarded-For` where Nitro's runtime knows it (Node presets).

With `render` or `proxy`, one page view works as in `sail serve`: each app's release is chosen once (canaries, overrides), its cargo runs once, and its head part (CSS, cargo, state) is written once.

#### Route Rules Over the Site's Paths

They apply as Nitro applies them (redirects, headers, proxies of their own). Avoid two, which the module warns about when it builds:

- **A `headers` rule that sets a storable `Cache-Control` on the site's pages.** It replaces the page's own, which is `no-store` for a page view with per-request cargo, a canary or an override. A cache would then give one visitor's page to others.
- **A cache rule that does not key the `mariner_seed` cookie** (and with `overrides` the `mariner_release` cookie and the `Mariner-Release` header). Under a cache rule the handler gets only what the rule keys. So a canary's side is drawn again on every page view, and overrides never apply there.

A page whose islands Mariner renders is never stored anyway: it is `no-cache` at least, and has a `Set-Cookie` with a new seed. A cache rule there keeps the site's other answers only.

### The Site's WebSockets

With `proxy`, a WebSocket to a path of the site's goes to the site, as behind [`sail serve --proxy`](./proxy#websockets). The module turns on Nitro's `features.websocket` for it, unless your config sets it: `false` keeps it off, and the site gets no WebSocket.

A WebSocket route of your own still comes first. A path under `/{rootBase}/` is never passed on. The preset decides how the rest are passed on:

| Preset                                  | How                                                                                                                                                                                             |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node`, `node-cluster`                  | The two connections are joined as `sail serve` joins them: no frame is read, the site's subprotocol and extensions hold, and what it answers instead of switching (a `401`) goes to the browser |
| `cloudflare-module`, `cloudflare-pages` | The platform's `fetch` opens the site's WebSocket: its subprotocol and its refusal reach the browser                                                                                            |
| `node-middleware`, `bun`, `deno-server` | Message by message, through [crossws](https://crossws.h3.dev)'s proxy                                                                                                                           |
| Others                                  | Not passed on                                                                                                                                                                                   |

- **Message by message** means the browser is connected before the site has answered. It is told the first subprotocol it offered, whichever the site picks, and a refusal comes as a close (code `1011`) after the `open`.
- **A `cache` rule over the WebSocket's path** breaks it: Nitro gives a cached route no upgrade, and the site gets a plain request for the page. Turn it off for that path: `routeRules: { '/**': { cache: { maxAge: 60 } }, '/live': { cache: false } }`.
- **Stopping**: on `node` and `node-cluster` the open WebSockets end with the stop signal, as in `sail serve`; on `bun` and `deno-server` too, with the close code 1001.

### The Server Modules in the Build

A **server module** is the code `sail build` writes for rendering an `ssr` app. The module puts them in the server build as a virtual module, `#mariner/server-modules`, with one lazy `import()` each, which Nitro bundles as chunks of their own. A server module is imported on its first render and kept, and nothing reads the file system. The handler never serves them (`404`, as in `sail serve`).

`serverModules` chooses which ones go in:

- **`'all'`** (default): every server module that the dir's live apps and kept releases name. An override, a rollback, a promotion or a canary change on the dir then renders without a new server build (with `origin` the uploaded dir changes, and the module is already in the build).
- **`'live'`**: only those of the live releases and the canaries (the module's `canary` option over the dir's `canary.json`). A release whose module is not in the build fails to render, with an error that names the option. Its islands keep their fallbacks and mount in the browser.

Each server module bundles its framework (Vue's or React's server renderer), so they are large next to the browser files. Past 10 MiB of them the build warns. `sail link --prune` keeps fewer releases, and `'live'` keeps one or two per app.

With [`origin`](#an-origin-instead-of-the-files), the files come from the static host and the server modules from the local `{dist}/{rootBase}`, as the cargo modules do: the server never imports code from the origin. Build the server where the build is.

### Kept Renders

An app built with [`ssr: { cache }`](./ssr-caching) has its islands' renders kept for their inputs, in each instance's memory:

- **64 MiB** on the presets whose server listens itself (`node`, `bun`, `deno-server`, and `node-cluster`, where each worker has its own)
- **8 MiB** on the serverless and edge presets, whose instances are many, small and short-lived (a Worker's isolate has 128 MB in all)

`renderCache: { maxSize }` sets it, `renderCache: false` turns it off.

With `proxy`, [whole pages](./proxy#whole-pages-kept) are kept too, in each instance: those the site lets shared caches keep, and whose apps all keep their renders. The sizes are the same: 64 MiB, or 8 MiB (`EDGE_RENDER_CACHE_SIZE`). `proxy: { origin, cache: { maxSize } }` sets it, `cache: false` turns it off.

A Nitro cache rule over the site's paths keeps none of these pages, since Mariner sends a rendered page as `no-cache` at least. This cache is Mariner's own, keyed by the apps' releases.

**Shared between instances** (experimental): name a [storage mount](https://nitro.build/docs/storage) of the Nitro config as the caches' `store`, and each instance asks it when it has no render (or page) of its own, then replays what another instance kept ([a store shared between processes](./ssr-caching#a-store-shared-between-processes)):

```ts
// nitro.config.ts
export default defineConfig({
  // Cloudflare: { driver: 'cloudflare-kv-binding', binding: 'RENDERS' }
  storage: { renders: { driver: 'redis', url: process.env.REDIS_URL } },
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

- **Only a name.** A store object cannot go into a server build, so the options keep the mount's name and the server gets it through Nitro's `useKV` (`nitro/kv`). A name the config has no mount for warns when the server is built: Nitro's default storage takes it, in each instance's memory.
- **A slow store.** A read waits 50 ms at most (`storeTimeout`), then the island renders.
- **Expiry.** Records carry their own, so a driver that keeps none (a file system, a KV with a minimum time to live) never gives an expired one.

### On Workers

**Node compatibility.** Rendering keeps each page view apart with an `AsyncLocalStorage`: `globalThis.AsyncLocalStorage` where the runtime has one, else `node:async_hooks`. On Cloudflare Workers that is Node compatibility (`nodejs_compat`), which Nitro's `cloudflare-*` presets turn on (`cloudflare.nodeCompat`, on by default). `wrangler.json` gets the flag for compatibility dates up to 2026-08-04, after which Workers has it by default.

The module warns when `cloudflare.nodeCompat` is `false`: every render would fail, and the islands would mount in the browser. Nothing else of Node is needed, since the server modules are built for a web worker target.

**Packages Nitro installs.** Nitro installs what a preset's polyfills need when they are missing (`unenv` for an older compatibility date). In CI it does so without asking, which rewrites the project's `node_modules`. Set `deps: { install: false }` in the Nitro config to have it fail instead.

### Health and Readiness

The module answers the two probes of `sail serve` (experimental) under its routes, with no CORS from its middleware. Both take `GET` and `HEAD`:

| URL                           | Answer                                                                                                 |
| ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| `/{rootBase}/_mariner/health` | `200` `{"status":"ok"}` whenever the server answers. It checks nothing else                            |
| `/{rootBase}/_mariner/ready`  | `200` `{"status":"ready"}`, else `503` with `warming` or `stopping` as the status and `Retry-After: 1` |

See [Health and readiness](./ssr-production#health-and-readiness) for what each is for and a Kubernetes example.

**Presets whose server listens itself** warm up: `node`, `node-cluster`, `node-middleware`, `bun`, `deno-server`, and the hosts' presets built on `node`, such as `heroku` or `render-com`.

- A Nitro plugin starts the handler as the server starts, and warms it in the background from the bundled modules. `warm` says how much: `'modules'` (default) imports every server module and cargo module the live and canary releases name, and `'render'` also renders each `ssr` app once.
- Requests are answered meanwhile, and `/ready` says `warming` until it has finished.
- On `SIGTERM` or `SIGINT`, `/ready` answers `stopping` at once, before Nitro's own shutdown closes the server.
- With `node-cluster` each worker warms and answers for itself. A probe reaches whichever worker the connection went to.

**Serverless and edge presets** (`aws-lambda`, `netlify`, `vercel`, `cloudflare-module`, …), on Node or not, warm nothing: each instance imports a module on its first render. `/ready` answers `200` `ready` once the instance runs, as `/health` does. The platform decides when an instance takes traffic and when it stops, and probes it its own way.

### What Is Tested

| Preset              | Builds    | Runs                                                                                                                                                                                           |
| ------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `node` (default)    | Yes       | Yes: Mariner's integration and E2E tests run `.output/server/index.mjs`, the proxy and the render endpoint too                                                                                 |
| `cloudflare-module` | Yes       | Yes, in `workerd`, the runtime Workers run on: proxied pages (buffered and streamed), the render endpoint, the probes and the site's WebSockets; not deployed to Cloudflare by Mariner's tests |
| `node-cluster`      | Yes       | Yes: the integration tests run it with two workers (`NITRO_CLUSTER_WORKERS=2`), a proxied page rendered by each and `SIGTERM` stopping both                                                    |
| `node-middleware`   | Yes       | Yes, behind a Node server of the test's own: a proxied page and the site's WebSockets                                                                                                          |
| `deno-server`       | Yes       | Yes, on Deno: proxied pages (buffered and streamed), the render endpoint, the probes, the site's WebSockets and `SIGTERM`                                                                      |
| `bun`               | Yes       | Yes, on Bun: the same                                                                                                                                                                          |
| Others              | Not tried | Should work wherever Nitro's fetch handler does: the module needs no file system                                                                                                               |

### Limits

- **A large dir makes a large server.** The server build holds the whole dist dir, with shared dependencies and every release's hashed files. That matters on Workers, whose scripts have a size limit. [Pruning](./releases#pruning) old releases keeps it down, and `origin` leaves the files out.
- **A change to the dist dir needs a new server build**: the server never reads the dir again. With `origin`, only a change to the cargo does.
- **The server modules are the build's.** A new release of an `ssr` app needs a new server build, with `origin` too. With `origin`, `sail rollback`, `sail promote` and canaries take effect without one, among the releases already bundled.
- **No `cargo.mjs` is ever served**, an app's or a release's (`404`), as in `sail serve`. The same goes for the `cargo.js` of a dir an earlier mariner-fe built. It is server code, which the handler runs and a browser never gets. Still keep secrets in the server's environment rather than in the cargo's source: the dist dir is a deploy artifact.
- **Without `render` or `proxy`** the server build holds no server module. The render endpoint is a `404`, and the preview pages render the islands of `ssr` apps in the browser. With either, they render them on the server, as `sail serve --preview` does.
- **Whole pages and renders are kept per instance**, and between instances only through a named storage mount ([Kept Renders](#kept-renders)).
- **The preview pages** (`preview: true`) need a Node-compatible preset (`node`, `bun`, `deno-server`). On the others the module warns and leaves them out.
- **Nitro's dev server (`nitro dev`) is not tested.** Build the server: `sail dev` is the development server for the apps.
