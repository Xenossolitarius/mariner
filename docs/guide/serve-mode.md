# Serve Mode

Serve mode is Mariner's production server for built microfrontends. It serves the build with the right cache headers, and pairs with SSR builds to deliver **per-request server-side data** without rebuilding navigators.

## Workflow

### 1. Build with SSR

```bash
sail build --ssr
```

For every app with a `cargo.ts`, this produces (in `dist/{appname}/`):

- **`navigator.js`**: the microfrontend. `useCargo()` reads the default export of `/{appname}/cargo-data.js`
- **`cargo.js`**: the compiled cargo function, ready to execute on the server

Apps without a `cargo.ts` file build as usual.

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

Example with options:

```bash
sail serve --port 8080 --dist ./build-output
```

## Preview Pages

`sail serve --preview` adds the [preview pages](./preview) `sail dev` has, for the build: `/_preview/app1` mounts the built app1 as an island, with the panel (props, instances, errors) and the host template `mariner.host.html` from the working directory. The panel shows the last run of an SSR app's cargo (each `cargo-data.js` request runs it), and says when a build baked the cargo in.

```bash
sail build --all --ssr
sail serve --preview
# http://localhost:3000/_preview/app1
```

They are off by default: keep `--preview` for checking a build (in CI, or before a deploy), not on the server that serves the site.

## How It Works

When the serve server starts, it:

1. **Scans** `{dist}/{rootBase}` for app directories containing `navigator.js`
2. **Registers** `/{appname}/cargo-data.js` for every app with a `cargo.js`
3. **Reads** each app's `mariner-manifest.json`, the [release](./releases) records and canaries in `_releases/`, `_shared/mariner-shared.json` and the import map, to learn which files are content-hashed and which release each app runs: again at most once a second, so a deploy, a rollback or a canary change shows without a restart

When a request arrives for `/{appname}/cargo-data.js`, the serve server:

1. **Runs cargo**: dynamically imports `cargo.js` (an [override](./releases#overrides)'s or a canary's release: its own) and executes the exported function
2. **Answers with a module**: the result as its default export, never cached (`Cache-Control: no-store`)

```
Request: GET /app1/cargo-data.js

Response:
  export default {"greeting":"Hello","timestamp":1711234567890};
```

The navigator imports this module, so every page load gets fresh data, while the navigator code itself stays the same file for everyone and is cached like any other build output.

::: info
Each app imports its own `cargo-data.js`. When multiple navigators are loaded on the same page, each gets its own data with no cross-contamination.
:::

Every other request is a file from the build, read from disk on each request.

## Caching

| Files                                                                                                       | `Cache-Control`                       |
| ----------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| Content-hashed files: chunks, assets, shared dependency modules (and hashed navigators with `--import-map`) | `public, max-age=31536000, immutable` |
| `navigator.js`, `mariner-island.js`, pointers (`--import-map`), `importmap.json`/`.js`, manifests, other    | `no-cache`, with an `ETag`            |
| `cargo-data.js`                                                                                             | `no-store`                            |

Hashed files are named after their content, so they can be cached forever. `navigator.js` (the app's code, or with [`--import-map`](./import-maps) a pointer), the [island](./islands) runtime `mariner-island.js` and the import map change with each deployment, so browsers revalidate them on every load: an unchanged file is a `304` (every answer has an `ETag`). `navigator.js` is never `immutable`, even if a manifest listed it. Hashed files are recognized from the manifests and the release records, read again at most once a second: a later deployment's files are `immutable` too.

`navigator.js`, `importmap.js`/`importmap.json` and `cargo-data.js` depend on the release the request runs ([canary or override](./releases#canary)), so they also say `Vary: Origin, Cookie, Mariner-Release`: a shared cache never gives one browser's release to another.

## Releases, Canaries and Overrides

`sail serve` gives each request the release of each app it should run: an [override](./releases#overrides) the request names (the `Mariner-Release` header, or the `mariner_release` cookie the override endpoint `/{rootBase}/_mariner/override?app1=pr-123&return=<page>` sets), else a [canary](./releases#canary) by the browser's `mariner_seed` cookie, else the live release. It applies the choice in the import map (`navigator:app1` and `app1/navigator.js` mapped to the release's entry module), in `navigator.js` itself, and in an SSR app's `cargo-data.js`. See [Releases, Rollback and Canary](./releases) for the commands, and for what carries the cookies on a page of another origin. Overrides are off by default: `--overrides` turns the header, the cookie and the endpoint on, and puts the releases in the import map it answers (`?mariner=`). With `SAIL_OVERRIDE_SECRET` set, it takes only [signed overrides](./releases#signed-overrides) (`sail releases sign`), and the map carries no releases. A canary applies either way.

## Cache Busting

The serve server uses a timestamp query parameter when importing cargo modules:

```ts
await import(`${cargoPath}?t=${Date.now()}`)
```

This ensures Node.js does not serve a cached version of the cargo module between requests. Each request gets fresh data from a fresh cargo execution.

## Cargo Failure Handling

If the cargo function throws an error, `cargo-data.js` answers `export default null`. The navigator still loads, so the microfrontend remains available even when the data layer has a transient failure.

::: warning
When cargo fails, `useCargo()` in the browser returns `null`. Design your app to handle missing cargo data gracefully:

```ts
const cargo = useCargo<MyData>()
const greeting = cargo?.greeting ?? 'Default greeting'
```

:::

## Apps Without Cargo

If an app has no `cargo.ts`, its navigator never imports `cargo-data.js`, and `useCargo()` returns `null`.

## Independent Deployment

Files are read from disk on each request, so you can update individual microfrontends without restarting:

```bash
# Rebuild only app1
sail build --ssr --navigator app1

# Deploy dist/app1/ and dist/_shared/, which the build rewrote (the link step can rewrite other apps' files too)
# Other apps (app2, shared, etc.) are untouched
```

- **Navigator code**: the next request for `navigator.js` returns the new code (with `--import-map`: the new pointer, which names the new hashed module)
- **Cargo**: the next request for `cargo-data.js` runs the new `cargo.js` (cache busting)

Restart the server to serve `cargo-data.js` of an app that had no `cargo.js` when it started. To go back, run [`sail rollback app1`](./releases#rollback-and-promote) where the files are: the next request gets the release before.

::: tip
For zero-downtime restarts, run multiple serve instances behind a load balancer and restart them one by one.
:::

## Static Assets

The serve server also handles every other request:

- Any request under `/{rootBase}/` is served as a file from `{dist}/{rootBase}/`: navigators, shared dependencies, assets, manifests, the import map and the island runtime
- Requests cannot leave the dist directory (`/app1/../../etc/passwd` is a `404`)
- CORS headers are set on all responses: a request with an `Origin` gets it back with `Access-Control-Allow-Credentials: true` (its cookies carry a canary's side and overrides), one without gets `*`; every answer says `Vary: Origin`. `OPTIONS` returns `204`, allowing `GET, HEAD` and the headers asked for
- `_releases/` (the release records: an SSR release's cargo is server code) is never served
- Only `GET` and `HEAD` are served (other methods: `405`)
- Missing files return `404`

### Example Requests

```
GET /app1/navigator.js              → navigator code (no-cache)
GET /app1/cargo-data.js             → cargo run for this request (no-store)
GET /_shared/vue@3/index-muxI2Ppv.js → shared dependency (immutable)
GET /app1/logo.x8Kj2mN1.png         → static file from dist/app1/ (immutable)
GET /importmap.js                   → import map (no-cache)
GET /mariner-island.js              → island runtime (no-cache)
GET /_mariner/override?app1=pr-123&return=/page → sets the override cookie, back to /page (302)
GET /_releases/app1/v1/release.json → 404
GET /nonexistent/anything           → 404
```

## Root Base Path

Use `--rootBase` when the apps were built with one:

```bash
sail build --all --ssr --rootBase microfrontends
sail serve --rootBase microfrontends
```

The server reads files from `dist/microfrontends/`, where the build wrote them, and expects this URL pattern:

```
GET /microfrontends/app1/navigator.js   → serves app1
GET /microfrontends/shared/navigator.js → serves shared
```

## Architecture Overview

```
Browser                         Serve Server                   Disk
  |                                 |                            |
  |  GET /app1/navigator.js         |                            |
  |-------------------------------->|  read navigator.js         |
  |  the navigator's code           |<---------------------------|
  |<--------------------------------|  (no-cache: a 304 when the |
  |                                 |   browser has it already)  |
  |  GET /_shared/vue@3/index-….js  |                            |
  |-------------------------------->|  (cached by the browser    |
  |<--------------------------------|   after the first load)    |
  |  GET /app1/cargo-data.js        |                            |
  |-------------------------------->|  import cargo.js?t=…       |
  |                                 |--------------------------->|
  |                                 |  run cargo()               |
  |  export default {...}           |                            |
  |<--------------------------------|                            |
```

## Production Deployment Checklist

1. Build with SSR: `sail build --all --ssr`
2. Verify `dist/` contains `navigator.js` and `mariner-manifest.json` (and `cargo.js` where applicable) for each app, and `_shared/` if apps share dependencies (`sail doctor` checks that they are linked)
3. Deploy the `dist/` directory to your server
4. Start the serve server: `sail serve --port 4200 --dist ./dist` (without `--preview`)
5. Configure your reverse proxy (nginx, Caddy, etc.) to forward requests to the serve server, keeping its `Cache-Control` headers
6. Set up health checks and monitoring for the serve process
7. Test that `/{appname}/cargo-data.js` returns fresh data in the browser
