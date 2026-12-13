# Serve Mode

`sail serve` is Mariner's server for what `sail build` wrote. You need it when an app's data must be fresh on every page load, or when a new version should go to some of your visitors first. If you need neither, any static host does.

```bash
sail build --all
sail serve
```

<Diagram label="The browser asks sail serve for an app. The server sends the app's files from dist, runs the app's cargo for fresh data, and picks the release this visitor gets.">
  <Flow>
    <PageSketch url="shop.example.com" />
    <Arrow both label="asks for an app" />
    <div class="m-group mariner">
      <p class="title">sail serve</p>
      <Box title="Its files" note="with cache headers" />
      <Box title="Its data" note="fresh, from its cargo" />
      <Box title="Its release" note="live, or one you try out" />
    </div>
    <Arrow both />
    <div class="m-column"><Box kind="file" title="dist/" note="read on each request" /></div>
  </Flow>
</Diagram>

It serves the apps, not your page. The page stays where it is and loads them from `http://localhost:3000`, or wherever you run it.

## Starting It

```bash
sail serve --port 8080 --dist ./build-output
```

| Flag                        | Default     | What it sets                                                            |
| --------------------------- | ----------- | ----------------------------------------------------------------------- |
| `-p, --port <port>`         | `3000`      | Port number                                                             |
| `-h, --hostname <hostname>` | `localhost` | Hostname to bind                                                        |
| `-b, --rootBase <base>`     | `""`        | The path the files are under, the `--rootBase` the apps were built with |
| `--dist <dir>`              | `dist`      | The build output directory. Files are read from `{dist}/{rootBase}`     |
| `--preview`                 | `false`     | Also serve the apps' [preview pages](#preview-pages)                    |
| `--overrides`               | `false`     | Let a tester pick a release ([overrides](./releases#overrides))         |
| `--render`                  | `false`     | Answer the [render endpoint](#the-render-endpoint) (experimental)       |

The [CLI reference](../api/cli/serve) has the rest, such as several processes on one port. The [fleet config](./fleets) can hold them all.

## Fresh Data on Every Request

An app's server data comes from its [cargo](./cargo), a function in `cargo.ts`. Build with `--cargo runtime`, and `sail serve` runs that function on every page load:

```bash
sail build --all --cargo runtime
sail serve
```

The browser gets the app's code from `navigator.js`, the same for everyone, and its data from a small module beside it:

```
GET /app1/cargo-data.js

export default {"greeting":"Hello","timestamp":1711234567890};
```

`--cargo inline` sends both in one file instead. An app can choose for itself with `cargo: { mode: 'inline' }` in its `mariner.config`, and its choice wins over the flag. [Cargo Modes](./cargo#cargo-modes) compares them, and [How It Works](#how-it-works) shows each request.

Two things to know:

- **The function does not see the request.** It takes no arguments, no cookies and no headers: the data is fresh, not personal. What depends on the visitor comes from your page, as [props](./islands#props).
- **The function may fail.** Then the app still loads, and `useCargo()` returns `null`. Write the app so that it can show itself without the data:

```ts
const cargo = useCargo<MyData>()
const greeting = cargo?.greeting ?? 'Default greeting'
```

## Independent Deployment

Build one app, copy its files over, and the next request gets them. The server needs no restart:

```bash
# Rebuild only app1
sail build --navigator app1 --cargo runtime

# Deploy dist/app1/ and dist/_shared/, which the build rewrote (the link step can rewrite other apps' files too)
# Other apps (app2, shared, etc.) are untouched
```

- **Its code**: the next request for `navigator.js` returns the new one. With `--import-map` that is the new pointer, which names the new hashed module.
- **Its cargo**: the next request for `cargo-data.js` (`runtime`) or `navigator.js` (`inline`) runs the new `cargo.mjs`.
- **A new `runtime` app, or a `cargo.mjs` an app did not have**: answered within a second, as the server reads the dir again.

To go back, run [`sail rollback app1`](./releases#rollback-and-promote) where the files are.

::: tip
To upgrade `mariner-fe` itself without downtime, run several serve instances behind a load balancer and restart them one by one.
:::

## Caching

`sail serve` sends the right header for each file, so you set up nothing:

| Files                                                                           | `Cache-Control`                       | So the browser                                    |
| ------------------------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------- |
| With a hash in the name: chunks, images, shared packages                        | `public, max-age=31536000, immutable` | keeps them for good                               |
| With a stable name: `navigator.js`, `mariner-island.js`, `importmap.js`, others | `no-cache`, with an `ETag`            | asks, and gets a short `304` when nothing changed |
| Fresh data: `cargo-data.js`, and `navigator.js` of an `inline` app              | `no-store`                            | asks every time                                   |

A proxy or a CDN in front must keep these headers, and `Vary` with them. [Cache Headers in Detail](#cache-headers-in-detail) says why.

## Releases, Canaries and Overrides

Every build is kept as a [release](./releases). `sail serve` can give one visitor another release than the next:

- **A canary** gives a new release to a share of your visitors: `sail promote app1 v1.4.1 --canary 10`. The server sees the change within a second, with no restart.
- **An override** lets a tester run one release of one app against everything else in production. Turn it on with `sail serve --overrides`.

See [Releases, Rollback and Canary](./releases) for the commands.

## Preview Pages

`sail serve --preview` adds the [preview pages](./preview) `sail dev` has, for the build: each app alone on a page, with a panel for its props, its instances and its errors. Use it to look at a build before it goes out:

```bash
sail build --all --cargo inline
sail serve --preview
# http://localhost:3000/_preview/app1
```

The page is your host template `mariner.host.html` when the working directory has one. The panel shows the last run of a `runtime` or `inline` app's cargo with its mode, and says when a `build` app's cargo is in its code. The islands of [`ssr` apps](./server-rendering) are rendered with the build's server modules (`?ssr=0`: in the browser only).

Previews are off by default. Keep `--preview` for checking a build, in CI or before a deploy, not on the server that serves the site.

## Root Base Path

Built with `--rootBase`? Give the server the same one:

```bash
sail build --all --cargo runtime --rootBase microfrontends
sail serve --rootBase microfrontends
```

It reads the files from `dist/microfrontends/`, where the build wrote them, and answers under that path:

```
GET /microfrontends/app1/navigator.js   → serves app1
GET /microfrontends/shared/navigator.js → serves shared
```

## The Handler in Your Own Server

You can answer Mariner's requests from a server you already run. `mariner-fe/server` exports what `sail serve` runs as a function that takes a `Request` and returns a `Response`, with the same options as the flags:

::: code-group

```ts [Node]
import http from 'node:http'
import { createMarinerHandler, toNodeListener } from 'mariner-fe/server'

const handler = createMarinerHandler({
  dist: './dist',
  rootBase: 'cdn',
  overrides: true,
  overrideSecret: process.env.SAIL_OVERRIDE_SECRET,
})
http.createServer(toNodeListener(handler)).listen(4200)
```

```ts [Bun]
import { createMarinerHandler } from 'mariner-fe/server'

Bun.serve({ port: 4200, fetch: createMarinerHandler({ dist: './dist', rootBase: 'cdn' }) })
```

```ts [Deno]
import { createMarinerHandler } from 'npm:mariner-fe/server'

Deno.serve({ port: 4200 }, createMarinerHandler({ dist: './dist', rootBase: 'cdn' }))
```

:::

In a server that already routes requests, hand it Mariner's: `if (url.pathname.startsWith('/cdn/')) return handler(request)`. The [Server API](/api/server/) has every option, and [Bun and Deno](./runtimes) what differs there.

Where there is no file system (Cloudflare Workers and other edge runtimes), there are two ways:

- The handler reads the dir over fetch from the static host it is uploaded to ([`origin`](./releases#at-the-edge)):

```ts
// At the edge, in front of the static host (canaries, overrides, rollbacks on the uploaded dir)
const handler = createMarinerHandler({ origin: 'https://static.example.com/cdn/', rootBase: 'cdn' })
```

- The [Nitro module](./nitro) (experimental) bundles the dist dir and every cargo into a server build and runs the same handler, with Nitro's route rules over it.

## Production Deployment Checklist

1. Build: `sail build --all`, with `--cargo runtime` or `inline` where apps need fresh data and set no `cargo.mode`. `sail build` names the apps whose cargo needs `sail serve`.
2. Check that `dist/` has a `navigator.js` and a `mariner-manifest.json` for each app, a `cargo.mjs` where the data is fresh, and `_shared/` if apps share dependencies. `sail doctor` checks that they are linked.
3. Deploy the `dist/` directory to your server.
4. Start it, without `--preview`: `sail serve --port 4200 --dist ./dist`.
5. Let your reverse proxy (nginx, Caddy) forward to it, keeping its `Cache-Control` and `Vary` headers. Send `X-Forwarded-Proto`, which makes its cookies `Secure`.
6. Set up monitoring and a health check. `/{rootBase}/_mariner/health` and `/{rootBase}/_mariner/ready` answer one ([Health and Readiness](./ssr-production#health-and-readiness), experimental).
7. Open the page and check that `/{appname}/cargo-data.js` (`runtime`) or `/{appname}/navigator.js` (`inline`) has fresh data.

A static host serves a build too, without per-request cargo: see [Static Hosting](./cargo#static-hosting). To deploy to a platform Nitro deploys to (Bun, Deno, Cloudflare Workers and others), see [Nitro, Route Rules and Deploy](./nitro).

## Advanced

### How It Works

When the server starts, it lists the apps of `{dist}/{rootBase}` (the directories with a `navigator.js`). As requests come, it:

1. **Reads** each app's `mariner-manifest.json`, the [release](./releases) records and canaries in `_releases/`, `_shared/mariner-shared.json` and the import map. They say which files are content-hashed, which apps run cargo in which mode, and which release each app runs. It reads them again at most once a second, so a deploy, a rollback, a canary change or a new `cargo.mjs` shows without a restart.
2. **Answers** from what it read: a file, a `navigator.js` or an import map of the request's release, or a cargo run. Every file is read from disk on each request.

#### `runtime`: `cargo-data.js`

A request for `/{appname}/cargo-data.js` of an app whose manifest (or the request's release's) says `runtime`:

1. **Runs the cargo**: the function that the `cargo.mjs` of the request's release exports. That is the live release's, an [override](./releases#overrides)'s or a canary's own. The file is [imported once per version](#cargo-modules).
2. **Answers with a module**: the result as its default export, never cached (`Cache-Control: no-store`).

```
Request: GET /app1/cargo-data.js

Response:
  export default {"greeting":"Hello","timestamp":1711234567890};
```

The navigator imports this module, so every page load gets fresh data, while the code stays the same file for everyone and is revalidated like any other `navigator.js`. [`<mariner-island>`](./islands) starts loading `cargo-data.js` together with `navigator.js` (a module preload, when the page has the build's `importmap.js`), so the data does not wait for the code.

#### `inline`: the Data in `navigator.js`

A request for `/{appname}/navigator.js` of an `inline` app runs the cargo the same way. The answer is the release's `navigator.js` with the data in place of the marker on its first line, and everything after it byte for byte as built. It is never cached:

```
Request: GET /pricing/navigator.js

Response:
  const __MARINER_CARGO__={"greeting":"Hello","timestamp":1711234567890};
  …the app's code, as built
```

An inline app has no `cargo-data.js` (a `404`), and neither has a `build` app. `HEAD` gets the headers alone and runs no cargo.

Each inline release also has a copy of its `navigator.js` under a content-hashed name (`navigator-3fa94c1e.js`, kept with the [release](./releases)). `sail serve` answers a copy the same way, `no-store` and never `immutable`:

- With its own release's data, when the request runs or may run that release: an override it names, the live release, the canary's
- Else with `null`: a URL alone never runs another release's cargo, and a copy never gets another release's data

A static host serves the copy as built, with `null`.

::: info
Each app gets its own data (its own `cargo-data.js`, or a constant of its own module), also when several are on one page.
:::

### What Per-Request Cargo Adds to the Build

For every app with a `cargo.ts` whose [cargo mode](./cargo#cargo-modes) is `runtime` or `inline`, the build writes into `dist/{rootBase}/{app}/`:

- **`navigator.js`**: the microfrontend. With `runtime`, `useCargo()` reads the default export of `/{app}/cargo-data.js`. With `inline`, the file's first line holds the data, `null` until `sail serve` fills it in.
- **`cargo.mjs`**: the compiled cargo function, ready to run on the server. A dist dir built by an earlier mariner-fe (3.0.x) keeps its `cargo.js` instead, and runs as before.

Apps with `build` cargo, and apps without a `cargo.ts`, build as usual and need nothing from the server.

### Cargo Modules

Each `cargo.mjs` (an app's, and a release's for overrides and canaries) is imported once per version of the file, with its content tag in the URL (`cargo.mjs?v={tag}`), and kept. Each request calls its exported function again, so the data is fresh while the module loads once. A deploy that changes `cargo.mjs` is a new version, imported on its first request.

::: warning State at the top of `cargo.mjs`
The module lives as long as its version is served, so code at its top level runs once, not per request. A cache or a client created there is shared by the requests (useful for a connection pool). Anything that must be fresh per request belongs inside the function.
:::

Node keeps every module it imported, so the process's memory grows by one module per version of a `cargo.mjs` it served, not per request: a server that runs for months needs no restarts for it. The handler keeps the live apps' modules (up to 256) apart from the releases' (up to 32, the least recently run dropped first), and lets go of a file's module when the dir no longer has it.

### Apps Without Cargo

If an app has no `cargo.ts`, its navigator never imports `cargo-data.js` and has no cargo line, and `useCargo()` returns `null`. A `build` app's data is in its code: `sail serve` runs nothing for it.

### When Cargo Fails

A cargo that throws, or returns what JSON cannot hold, does not take the app down. `cargo-data.js` answers `export default null`, and an `inline` app's `navigator.js` starts with `const __MARINER_CARGO__=null;`. The navigator still loads, and `useCargo()` in the browser returns `null`.

### Cache Headers in Detail

| Files                                                                                                                                                     | `Cache-Control`                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Content-hashed files: chunks, assets, shared dependency modules (and hashed navigators with `--import-map`), `mariner-island-[hash].js` and its sourcemap | `public, max-age=31536000, immutable` |
| `navigator.js`, `mariner-island.js`, `mariner-overlay.js`, pointers (`--import-map`), `importmap.json`/`.js`, manifests, other                            | `no-cache`, with an `ETag`            |
| `cargo-data.js` (`runtime`), `navigator.js` of an `inline` app (and its releases' copies), `_mariner/choice`, `_mariner/route`, `_mariner/releases`       | `no-store`, no `ETag`                 |

- **Hashed files** are named after their content, so they can be cached forever. They are recognized from the manifests and the release records (the island runtime's copies by their name), read again at most once a second. A later deployment's files are `immutable` too.
- **Stable names** change with each deployment, so browsers revalidate them on every load: `navigator.js` (the app's code, or with [`--import-map`](./import-maps) a pointer), the [island](./islands) runtime and the import map. An unchanged file is a `304`. `navigator.js` is never `immutable`, even if a manifest listed it.
- **The import map** carries the island runtime's hashed name (`window.__MARINER__.island`) and, for a build with [`--overlay`](./building#the-overlay-on-a-build), the releases the overlay lists, as they are at that request.
- **What depends on the release** the request runs ([canary or override](./releases#canary)) also says `Vary: Origin, Cookie, Mariner-Release`: `navigator.js`, `importmap.js`/`importmap.json` and `cargo-data.js`. So a shared cache never gives one browser's release to another.

### How a Release Is Chosen

For each app, a request gets the first of these:

1. The release an [override](./releases#overrides) names: the `Mariner-Release` header, or the `mariner_release` cookie that `/{rootBase}/_mariner/override?app1=pr-123&return=<page>` sets. Off by default, on with `--overrides`.
2. A [canary](./releases#canary), by the browser's `mariner_seed` cookie. It applies with or without `--overrides`.
3. The live release.

The choice shows in four places:

- The import map: `navigator:app1` and `app1/navigator.js` mapped to the release's entry module
- `navigator.js` itself, an `inline` app's with that release's data
- A `runtime` app's `cargo-data.js`
- `/{rootBase}/_mariner/choice`, JSON with each app's chosen entry. An [island page without `importmap.js`](./islands#release-choice-without-a-map) asks it with credentials, once per page load.

A backend can ask which app has a page at a URL: `/{rootBase}/_mariner/route?url=/shop/42`, [the route lookup](./helm#asking-which-app-has-a-url). When it forwards the visitor's headers, the answer is for the releases that visitor runs.

With `--overrides`, the import map the server answers also carries the releases (for `?mariner=`). With `SAIL_OVERRIDE_SECRET` set, the server takes only [signed overrides](./releases#signed-overrides) (`sail releases sign`), and the map carries no releases. What carries the cookies on a page of another origin is in [Cookies and Other Origins](./releases#cookies-and-other-origins).

### The Release Index

`--release-index` answers `/{rootBase}/_mariner/releases`: JSON of each app's live release, its canary and the releases the dir keeps, with what their manifests say of `exports`, `imports` and `types`. There is no cargo and no code in it, and it is `no-store`.

[`sail check --against <url>`](./check#against-what-is-deployed) reads it to check the canaries and, with `--all-releases`, every release a page may run. `_releases/` is never served, so without the index it sees only the live versions.

It is off by default (`404`), because it tells whoever asks which releases exist.

### The Render Endpoint

`sail serve --render` (experimental) lets a backend ask for the HTML of its page's apps. It answers `POST /{rootBase}/_mariner/render`: the backend sends its page's islands as JSON and gets back their HTML, the head part, and the `Cache-Control` and cookies for the page. Each app's release is the one this server chooses for that browser.

```bash
SAIL_RENDER_SECRET=… sail serve --render --render-origin https://cdn.example.com
```

| Flag                    | Default | What it sets                                |
| ----------------------- | ------- | ------------------------------------------- |
| `--render-origin <url>` | none    | The origin the browser loads the build from |
| `--render-timeout <ms>` | `3000`  | How long a call may take                    |

Callers send `Authorization: Bearer` with `SAIL_RENDER_SECRET`, which is read from the environment only. Without it `sail serve` warns that anyone who reaches the server can call it. The startup lines name the endpoint.

See [Server Rendering: the render service over HTTP](./render-service) for what a backend sends and does with the answer, and the [Server API](/api/server/endpoints#the-render-endpoint) for the status codes.

### Static Assets

Any request under `/{rootBase}/` is answered as a file from `{dist}/{rootBase}/`: navigators, shared dependencies, assets, manifests, the import map and the island runtime.

- Requests cannot leave the dist directory (`/app1/../../etc/passwd` is a `404`)
- Missing files return `404`
- `_releases/` and each app's `cargo.mjs` are never served: cargo is server code
- Only `GET` and `HEAD` are served (other methods: `405`). The [render endpoint](#the-render-endpoint) takes `POST`
- **CORS** headers are on all responses, as your page may be on another origin. A request with an `Origin` gets it back with `Access-Control-Allow-Credentials: true` (its cookies carry a canary's side and overrides), one without gets `*`. Every answer says `Vary: Origin`. `OPTIONS` returns `204`, allowing `GET, HEAD` and the headers asked for.

#### Example Requests

```
GET /app1/navigator.js              → navigator code (no-cache)
GET /app1/cargo-data.js             → runtime cargo, run for this request (no-store)
GET /pricing/navigator.js           → inline cargo app: its code with this request's data (no-store)
GET /_shared/vue@3/index-muxI2Ppv.js → shared dependency (immutable)
GET /app1/logo.x8Kj2mN1.png         → static file from dist/app1/ (immutable)
GET /importmap.js                   → import map (no-cache)
GET /mariner-island.js              → island runtime (no-cache)
GET /mariner-island-Ab3dE7fG.js     → island runtime by its hashed name (immutable)
GET /_mariner/override?app1=pr-123&return=/page → sets the override cookie, back to /page (302)
GET /_mariner/releases              → the release index, with --release-index (no-store; else 404)
GET /_releases/app1/v1/release.json → 404
GET /nonexistent/anything           → 404
```

### Architecture Overview

`sail serve` is two parts: Mariner's handler, a fetch handler (`(Request) => Promise<Response>`) that decides every answer, and a small `node:http` adapter in front of it (no HTTP framework). The handler reads the dist dir through a [file interface](/api/server/#the-files) of three functions (`read`, `stat`, `list`), the disk for `sail serve`, and imports each `cargo.mjs` through a loader (Node's `import()` here).

```
Browser               node:http adapter          Handler                       Disk
  |                          |                      |                            |
  |  GET /app1/navigator.js  |                      |                            |
  |------------------------->|  Request             |                            |
  |                          |--------------------->|  stat + read navigator.js  |
  |                          |                      |<-------------------------->|
  |                          |  Response            |  (no-cache: a 304 when the |
  |  the navigator's code    |<---------------------|   browser has it already)  |
  |<-------------------------|                      |                            |
  |  GET /app1/cargo-data.js |                      |                            |
  |------------------------->|--------------------->|  stat cargo.mjs: a version |
  |                          |                      |  not imported yet?         |
  |                          |                      |  import cargo.mjs?v={tag}  |
  |                          |                      |<-------------------------->|
  |                          |                      |  run cargo()               |
  |  export default {...}    |<---------------------|                            |
  |<-------------------------|                      |                            |
```
