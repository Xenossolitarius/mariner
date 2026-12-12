# Serve Mode

Serve mode is Mariner's production server for built microfrontends. It serves the build with the right cache headers, and runs the [cargo](./cargo) of `runtime` and `inline` apps to deliver **per-request server-side data** without rebuilding navigators.

## Workflow

### 1. Build with Per-Request Cargo

```bash
sail build --all --cargo runtime   # or inline; an app's cargo.mode in its mariner.config wins
```

For every app with a `cargo.ts` whose [cargo mode](./cargo#cargo-modes) is `runtime` or `inline`, this produces (in `dist/{rootBase}/{app}/`):

- **`navigator.js`**: the microfrontend. `runtime`: `useCargo()` reads the default export of `/{app}/cargo-data.js`. `inline`: its first line holds the data, `null` until `sail serve` fills it in
- **`cargo.mjs`**: the compiled cargo function, ready to execute on the server. A dist dir built by an earlier mariner-fe (3.0.x) keeps its `cargo.js` instead, and runs as before

Apps with `build` cargo, and apps without a `cargo.ts`, build as usual and need nothing from the server.

### 2. Start the Serve Server

```bash
sail serve
```

Options:

| Flag                        | Default     | Description                                                                      |
| --------------------------- | ----------- | -------------------------------------------------------------------------------- |
| `-p, --port <port>`         | `3000`      | Port number                                                                      |
| `-h, --hostname <hostname>` | `localhost` | Hostname to bind                                                                 |
| `-b, --rootBase <base>`     | `""`        | Base path for serving (the `--rootBase` the apps were built with)                |
| `--dist <dir>`              | `dist`      | The build output directory; files are read from `{dist}/{rootBase}`              |
| `--preview`                 | `false`     | Also serve the apps' [preview pages](./preview) (see below)                      |
| `--overrides`               | `false`     | Take [overrides](./releases#overrides) (signed ones with `SAIL_OVERRIDE_SECRET`) |
| `--render`                  | `false`     | Answer the [render endpoint](#the-render-endpoint) (experimental)                |
| `--render-origin <url>`     | none        | With `--render`: the origin the browser loads the build from                     |
| `--render-timeout <ms>`     | `3000`      | With `--render`: how long a call may take                                        |

Example with options:

```bash
sail serve --port 8080 --dist ./build-output
```

## Preview Pages

`sail serve --preview` adds the [preview pages](./preview) `sail dev` has, for the build: `/_preview/app1` mounts the built app1 as an island, with the panel (props, instances, errors) and the host template `mariner.host.html` from the working directory. The panel shows the last run of a `runtime` or `inline` app's cargo (each `cargo-data.js` or `navigator.js` request runs it), with its mode, and says when a `build` app's cargo is in its code.

```bash
sail build --all --cargo inline
sail serve --preview
# http://localhost:3000/_preview/app1
```

They are off by default: keep `--preview` for checking a build (in CI, or before a deploy), not on the server that serves the site. The islands of [`ssr` apps](./server-rendering) are rendered with the build's server modules (`?ssr=0`: in the browser only).

## The Render Endpoint

`sail serve --render` (experimental) answers `POST /{rootBase}/_mariner/render`: a backend's server sends its page's islands as JSON and gets back their HTML, the head part, the `Cache-Control` and the cookies for the page, each app's release chosen as this server chooses it for the browser. Callers send `Authorization: Bearer` with `SAIL_RENDER_SECRET` (read from the environment only); without it `sail serve` warns that anyone who reaches the server can call it. The startup lines name the endpoint.

```bash
SAIL_RENDER_SECRET=… sail serve --render --render-origin https://cdn.example.com
```

See [Server Rendering: the render service over HTTP](./server-rendering#the-render-service-over-http) for what a backend sends and does with the answer, and the [Server API](/api/server#the-render-endpoint) for the status codes.

## How It Works

When the serve server starts, it lists the apps of `{dist}/{rootBase}` (the directories with a `navigator.js`). As requests come, it:

1. **Reads** each app's `mariner-manifest.json`, the [release](./releases) records and canaries in `_releases/`, `_shared/mariner-shared.json` and the import map, to learn which files are content-hashed, which apps run cargo in which mode, and which release each app runs: again at most once a second, so a deploy, a rollback, a canary change or a new `cargo.mjs` shows without a restart
2. **Answers** each request from what it read: a file, a `navigator.js` or an import map of the request's release, or a cargo run

When a request arrives for `/{appname}/cargo-data.js` (an app whose manifest, or the request's release's, says `runtime`), the serve server:

1. **Runs cargo**: calls the function the `cargo.mjs` of the request's release exports (the live one, an [override](./releases#overrides)'s or a canary's: its own), [imported once per version](#cargo-modules) of the file
2. **Answers with a module**: the result as its default export, never cached (`Cache-Control: no-store`)

```
Request: GET /app1/cargo-data.js

Response:
  export default {"greeting":"Hello","timestamp":1711234567890};
```

The navigator imports this module, so every page load gets fresh data, while the navigator code itself stays the same file for everyone and is revalidated like any other `navigator.js`. [`<mariner-island>`](./islands) starts loading `cargo-data.js` with `navigator.js` (a module preload, when the page has the build's `importmap.js`), so the data does not wait for the code.

When a request arrives for `/{appname}/navigator.js` of an `inline` app, the serve server runs the cargo of the release the request runs the same way, and answers that release's `navigator.js` with the data in place of the marker on its first line (everything after it byte for byte as built), never cached:

```
Request: GET /pricing/navigator.js

Response:
  const __MARINER_CARGO__={"greeting":"Hello","timestamp":1711234567890};
  …the app's code, as built
```

An inline app has no `cargo-data.js` (a `404`), and neither has a `build` app. `HEAD` gets the headers alone and runs no cargo.

Each inline release also has a copy of its `navigator.js` under a content-hashed name (`navigator-3fa94c1e.js`, kept with the [release](./releases)). `sail serve` answers a copy the same way: never `immutable`, `no-store`, with its release's data when the request runs or may run that release (an override it names, the live release, the canary's), else `null`: a URL alone never runs another release's cargo. A copy never gets another release's data. A static host serves the copy as built, with `null`.

::: info
Each app gets its own data (its own `cargo-data.js`, or a constant of its own module). When multiple navigators are loaded on the same page, each gets its own data with no cross-contamination.
:::

The cargo function takes no arguments: it does not see the request (its cookies or headers), so per request means fresh, not per user. What depends on the visitor comes from the host page, as [props](./islands#props).

Every other request is a file from the build, read from disk on each request.

## Caching

| Files                                                                                                                                                     | `Cache-Control`                       |
| --------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Content-hashed files: chunks, assets, shared dependency modules (and hashed navigators with `--import-map`), `mariner-island-[hash].js` and its sourcemap | `public, max-age=31536000, immutable` |
| `navigator.js`, `mariner-island.js`, `mariner-overlay.js`, pointers (`--import-map`), `importmap.json`/`.js`, manifests, other                            | `no-cache`, with an `ETag`            |
| `cargo-data.js` (`runtime`), `navigator.js` of an `inline` app (and its releases' copies), `_mariner/choice`, `_mariner/route`, `_mariner/releases`       | `no-store`, no `ETag`                 |

Hashed files are named after their content, so they can be cached forever. `navigator.js` (the app's code, or with [`--import-map`](./import-maps) a pointer), the [island](./islands) runtime `mariner-island.js` and the import map change with each deployment, so browsers revalidate them on every load: an unchanged file is a `304` (every answer has an `ETag`). `navigator.js` is never `immutable`, even if a manifest listed it. Hashed files are recognized from the manifests and the release records (and the island runtime's copies by their name), read again at most once a second: a later deployment's files are `immutable` too. The import map carries the island runtime's hashed name (`window.__MARINER__.island`) and, for a build with [`--overlay`](./building#the-overlay-on-a-build), the releases the overlay lists, as they are at that request.

`navigator.js`, `importmap.js`/`importmap.json` and `cargo-data.js` depend on the release the request runs ([canary or override](./releases#canary)), so they also say `Vary: Origin, Cookie, Mariner-Release`: a shared cache never gives one browser's release to another.

## Releases, Canaries and Overrides

`sail serve` gives each request the release of each app it should run: an [override](./releases#overrides) the request names (the `Mariner-Release` header, or the `mariner_release` cookie the override endpoint `/{rootBase}/_mariner/override?app1=pr-123&return=<page>` sets), else a [canary](./releases#canary) by the browser's `mariner_seed` cookie, else the live release. It applies the choice in the import map (`navigator:app1` and `app1/navigator.js` mapped to the release's entry module), in `navigator.js` itself (an `inline` app's with that release's data), and in a `runtime` app's `cargo-data.js`. An [island page without `importmap.js`](./islands#release-choice-without-a-map) asks `/{rootBase}/_mariner/choice` (with credentials, once per page load) and gets each app's chosen entry, as JSON. A backend that asks which app has a page at a URL (`/{rootBase}/_mariner/route?url=/shop/42`, [the route lookup](./helm#asking-which-app-has-a-url)) and forwards the visitor's headers is answered for the releases that visitor runs. See [Releases, Rollback and Canary](./releases) for the commands, and for what carries the cookies on a page of another origin. Overrides are off by default: `--overrides` turns the header, the cookie and the endpoint on, and puts the releases in the import map it answers (`?mariner=`). With `SAIL_OVERRIDE_SECRET` set, it takes only [signed overrides](./releases#signed-overrides) (`sail releases sign`), and the map carries no releases. A canary applies either way.

`--release-index` answers `/{rootBase}/_mariner/releases`: JSON of each app's live release, its canary and the releases the dir keeps, with what their manifests say of `exports`, `imports` and `types` (no cargo, no code; `no-store`). It is what [`sail check --against <url>`](./check#against-what-is-deployed) reads to check the canaries and, with `--all-releases`, every release a page may run, which `_releases/` (never served) would otherwise hide. Off by default: it tells who asks which releases exist (`404` without it).

## Cargo Modules

Each `cargo.mjs` (an app's, and a release's for overrides and canaries) is imported once per version of the file, with its content tag in the URL (`cargo.mjs?v={tag}`), and kept: each request calls its exported function again, so the data is fresh on every request while the module loads once. A deploy that changes `cargo.mjs` is a new version, imported on its first request.

Node keeps every module it imported, so the process's memory grows by one module per version of a `cargo.mjs` it served, not per request: a server that runs for months needs no restarts for it. The handler keeps the live apps' modules (up to 256) apart from the releases' (up to 32, the least recently run dropped first), and lets go of a file's module when the dir no longer has it.

::: warning State at the top of `cargo.mjs`
The module lives as long as its version is served, so code at its top level runs once, not per request. A cache or a client created there is shared by the requests (useful for a connection pool); anything that must be fresh per request belongs inside the function.
:::

## Cargo Failure Handling

If the cargo function throws an error (or returns what JSON cannot hold), `cargo-data.js` answers `export default null`, and an `inline` app's `navigator.js` starts `const __MARINER_CARGO__=null;`. The navigator still loads, so the microfrontend remains available even when the data layer has a transient failure.

::: warning
When cargo fails, `useCargo()` in the browser returns `null`. Design your app to handle missing cargo data gracefully:

```ts
const cargo = useCargo<MyData>()
const greeting = cargo?.greeting ?? 'Default greeting'
```

:::

## Apps Without Cargo

If an app has no `cargo.ts`, its navigator never imports `cargo-data.js` and has no cargo line, and `useCargo()` returns `null`. A `build` app's data is in its code: `sail serve` runs nothing for it.

## Independent Deployment

Files are read from disk on each request, so you can update individual microfrontends without restarting:

```bash
# Rebuild only app1
sail build --navigator app1 --cargo runtime

# Deploy dist/app1/ and dist/_shared/, which the build rewrote (the link step can rewrite other apps' files too)
# Other apps (app2, shared, etc.) are untouched
```

- **Navigator code**: the next request for `navigator.js` returns the new code (with `--import-map`: the new pointer, which names the new hashed module)
- **Cargo**: the next request for `cargo-data.js` (`runtime`) or `navigator.js` (`inline`) runs the new `cargo.mjs` (a new version of the file: imported once)
- **A new `runtime` app, or a `cargo.mjs` an app did not have**: answered within a second, as the server reads the dir again

To go back, run [`sail rollback app1`](./releases#rollback-and-promote) where the files are: the next request gets the release before.

::: tip
To upgrade `mariner-fe` itself without downtime, run several serve instances behind a load balancer and restart them one by one.
:::

## Static Assets

The serve server also handles every other request:

- Any request under `/{rootBase}/` is served as a file from `{dist}/{rootBase}/`: navigators, shared dependencies, assets, manifests, the import map and the island runtime
- Requests cannot leave the dist directory (`/app1/../../etc/passwd` is a `404`)
- CORS headers are set on all responses: a request with an `Origin` gets it back with `Access-Control-Allow-Credentials: true` (its cookies carry a canary's side and overrides), one without gets `*`; every answer says `Vary: Origin`. `OPTIONS` returns `204`, allowing `GET, HEAD` and the headers asked for
- `_releases/` (the release records: a `runtime` or `inline` release's cargo is server code) is never served
- Only `GET` and `HEAD` are served (other methods: `405`)
- Missing files return `404`

### Example Requests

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

## Root Base Path

Use `--rootBase` when the apps were built with one:

```bash
sail build --all --cargo runtime --rootBase microfrontends
sail serve --rootBase microfrontends
```

The server reads files from `dist/microfrontends/`, where the build wrote them, and expects this URL pattern:

```
GET /microfrontends/app1/navigator.js   → serves app1
GET /microfrontends/shared/navigator.js → serves shared
```

## Architecture Overview

`sail serve` is two parts: Mariner's handler, a fetch handler (`(Request) => Promise<Response>`) that decides every answer, and a small `node:http` adapter in front of it (no HTTP framework). The handler reads the dist dir through a [file interface](/api/server#the-files) of three functions (`read`, `stat`, `list`), the disk for `sail serve`, and imports each `cargo.mjs` through a loader (Node's `import()` here).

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

## The Handler in Your Own Server

The handler is exported as [`mariner-fe/server`](/api/server), with the same options as `sail serve`'s flags:

```ts
// Node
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

```ts
// Bun
Bun.serve({ port: 4200, fetch: createMarinerHandler({ dist: './dist', rootBase: 'cdn' }) })

// Deno
Deno.serve({ port: 4200 }, createMarinerHandler({ dist: './dist', rootBase: 'cdn' }))
```

In a server that already routes requests, hand it Mariner's: `if (url.pathname.startsWith('/cdn/')) return handler(request)`. On Bun and Deno it reads the dist dir through their Node APIs (Mariner's tests run it in Node only). Where there is no file system (Cloudflare Workers and other edge runtimes), the handler reads the dir from the static host it is uploaded to, over fetch ([`origin`](./releases#at-the-edge)), or the [Nitro module](./nitro) (experimental) bundles the dist dir and every cargo into a server build and mounts the same handler, with Nitro's route rules over it.

```ts
// At the edge, in front of the static host (canaries, overrides, rollbacks on the uploaded dir)
const handler = createMarinerHandler({ origin: 'https://static.example.com/cdn/', rootBase: 'cdn' })
```

## Production Deployment Checklist

1. Build, with per-request cargo where apps need it: `sail build --all` (each app's `cargo.mode`), or `--cargo runtime`/`inline` for the apps that set none. `sail build` names the apps whose cargo needs `sail serve`
2. Verify `dist/` contains `navigator.js` and `mariner-manifest.json` (and `cargo.mjs` where applicable) for each app, and `_shared/` if apps share dependencies (`sail doctor` checks that they are linked)
3. Deploy the `dist/` directory to your server
4. Start the serve server: `sail serve --port 4200 --dist ./dist` (without `--preview`)
5. Configure your reverse proxy (nginx, Caddy, etc.) to forward requests to the serve server, keeping its `Cache-Control` and `Vary` headers (and sending `X-Forwarded-Proto`, which makes its cookies `Secure`)
6. Set up health checks and monitoring for the serve process
7. Test that `/{appname}/cargo-data.js` (`runtime`) or `/{appname}/navigator.js` (`inline`) returns fresh data in the browser

A static host serves a build too, without per-request cargo: see [Static Hosting](./cargo#static-hosting). To deploy to a platform Nitro deploys to instead (Bun, Deno, Cloudflare Workers and others), see [Nitro, Route Rules and Deploy](./nitro).
