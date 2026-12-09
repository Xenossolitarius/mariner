# Nitro, Route Rules and Deploy

::: warning Experimental
`mariner-fe/nitro` is experimental: its options and what it answers under route rules may change in a minor release. It is tested with Nitro `3.0.261103-rc` (a release candidate, which mariner-fe pins as a devDependency; the optional peer range is `^3.0.261103-rc`).
:::

[`sail serve`](./serve-mode) is Mariner's own server for a build. `mariner-fe/nitro` puts the same handler in a [Nitro](https://nitro.build) 3 server, which adds two things `sail serve` does not have:

- **Deployment anywhere Nitro deploys**: a Node server, Bun, Deno, Cloudflare Workers and the other Nitro presets. The dist dir and every cargo go into the server build, so the server reads no files at run time.
- **Route rules** over Mariner's URLs: a cache for `cargo-data.js`, headers per app, redirects, proxies, CORS.

Or, with [`origin`](#an-origin-instead-of-the-files), the server reads the dist dir from the static host it was uploaded to, and only chooses the releases in front of it.

Everything else is what `sail serve` answers, from the same code: cache headers, `ETag` and `304`, `Vary`, CORS, releases, canaries, overrides (signed too), `runtime` and `inline` cargo, the island runtime, `importmap.js`, and `_releases/` never served.

## Setup

```bash
pnpm add -D nitro@3.0.261103-rc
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

Nitro 3 needs Node `>=22.22.0` (its `engines`); mariner-fe itself supports `^22.18.0 || ^24.11.0 || >=26.0.0`.

## Options

The module's options are `sail serve`'s, under the same names as the handler's ([`mariner-fe/server`](/api/server)):

| Option           | `sail serve`                                            | Default                             | What it does                                                                                                                                                                                                 |
| ---------------- | ------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `dist`           | `--dist`                                                | `dist`                              | Where `sail build` wrote, against Nitro's `rootDir`                                                                                                                                                          |
| `rootBase`       | `--rootBase`                                            | none                                | The `--rootBase` the apps were built with: the dir is `{dist}/{rootBase}`, served under `/{rootBase}/` (the module's routes: `/{rootBase}/**`, or every path)                                                |
| `overrides`      | `--overrides`                                           | `false`                             | The `Mariner-Release` header, the `mariner_release` cookie and the override endpoint ([Overrides](./releases#overrides))                                                                                     |
| `overrideSecret` | `SAIL_OVERRIDE_SECRET`                                  | `SAIL_OVERRIDE_SECRET`, at run time | Take only [signed overrides](./releases#signed-overrides). Left out, the server reads the variable from its environment when it runs: the secret stays out of the build                                      |
| `canary`         | `_releases/{app}/canary.json` (`sail promote --canary`) | the dir's `canary.json` files       | Canaries by app, in place of the dir's: `{ app1: { release: 'v1', share: 10 } }`, `null` for none                                                                                                            |
| `preview`        | `--preview`                                             | `false`                             | The [preview pages](./preview), with `mariner.host.html` from `rootDir` (or `{ template }`). Node-compatible presets only (they read the template from disk); elsewhere the module warns and leaves them out |
| `cors`           | (always on)                                             | `true`                              | Mariner's CORS. `false`: none from Mariner, for a `cors` route rule to answer                                                                                                                                |
| `origin`         | (none)                                                  | none                                | The dist dir on a static host, read at run time ([below](#an-origin-instead-of-the-files)): `https://static.example.com/cdn/`                                                                                |
| `originHeaders`  | (none)                                                  | none                                | Headers for every request to the origin, written into the build. A secret: `SAIL_ORIGIN_AUTHORIZATION` in the server's environment, sent as `Authorization`                                                  |
| `releaseTtl`     | (1 s)                                                   | `1000` with `origin`                | With `origin`: how long the release history and the origin's files that may change are used before they are read again, in ms                                                                                |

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

| Preset              | Builds    | Runs                                                                                                                          |
| ------------------- | --------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `node` (default)    | Yes       | Yes: Mariner's integration and E2E tests run `.output/server/index.mjs`                                                       |
| `cloudflare-module` | Yes       | Its Worker module answers in Mariner's tests, run in Node with `cloudflare:workers` stubbed; not yet in `workerd` or deployed |
| `deno-server`       | Yes       | Not run by Mariner's tests                                                                                                    |
| `bun`               | Yes       | Not run by Mariner's tests                                                                                                    |
| Others              | Not tried | Should work wherever Nitro's fetch handler does: the module needs no file system                                              |

`preview: true` applies on Node-compatible presets (`node`, `bun`, `deno-server`); on the others the module warns and leaves the preview pages out.

## Limits

- The server build holds the whole dist dir (shared dependencies and every release's hashed files included): a large dir makes a large server bundle, which matters on Workers, whose scripts have a size limit. [Pruning](./releases#pruning) old releases keeps it down, and `origin` leaves the files out.
- A change to the dist dir needs a new server build: the server never reads the dir again (with `origin`, only a change to the cargo does).
- As in `sail serve`, no `cargo.mjs` is ever served, an app's or a release's (`404`; nor the `cargo.js` of a dir an earlier mariner-fe built): it is server code, which the handler runs and a browser never gets. Still keep secrets in the server's environment rather than the cargo's source: the dist dir is a deploy artifact.
- Nitro's dev server (`nitro dev`) is not tested: build the server (`sail dev` is the development server for the apps).
- No server rendering yet (experimental in `sail serve`): the module does not answer the [render endpoint](./server-rendering#the-render-service-over-http) (`sail serve --render`'s `POST /{rootBase}/_mariner/render`: a request there is a `404`), and its preview pages render the islands of `ssr` apps in the browser. It would have to bundle the apps' server modules; it leaves them out of the server build.
