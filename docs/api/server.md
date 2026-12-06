# Server API

Imported from `mariner-fe/server`: the handler [`sail serve`](/guide/serve-mode) runs, for a server of your own. It is a fetch handler, `(Request) => Promise<Response>`, so it runs wherever fetch's `Request` and `Response` are: Node, Bun, Deno, Workers. The entry has no CLI code and imports nothing of Node until it reads a dist dir on disk or answers a preview page.

## createMarinerHandler

```ts
function createMarinerHandler(options: MarinerHandlerOptions): MarinerHandler

type MarinerHandler = {
  (request: Request, context?: MarinerHandlerContext): Promise<Response>
  close: () => void // stops what it watches (the preview's host template)
}
```

It answers what `sail serve` answers, from the same code: the apps' files (content-hashed ones `immutable`, the rest `no-cache` with an `ETag` and `304`), `navigator.js` and the import maps of the release each request runs (an override, a canary side, the live one), `runtime` cargo (`cargo-data.js`) and `inline` cargo (in `navigator.js`, and in each inline release's copy, `navigator-[hash].js`) run per request, the release choice for island pages without a map (`/{rootBase}/_mariner/choice`), the override endpoint, CORS, with `releaseIndex` the release index (`/{rootBase}/_mariner/releases`), and, with `preview`, the preview pages. `_releases/` and each app's `cargo.js` (server code) are never served, and it answers `GET`, `HEAD` and `OPTIONS` only (`405` otherwise).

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
}
```

| Option           | `sail serve`              | Default                | What it does                                                                                                                                                                                                                                                                                       |
| ---------------- | ------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dist`           | `--dist`                  | `dist`                 | Where `sail build` wrote, on disk: the files are read from `{dist}/{rootBase}` (`node:fs`), each cargo imported with `import()`                                                                                                                                                                    |
| `files`          | (none)                    | none                   | The files from elsewhere instead (a bundle, a store): `{dist}/{rootBase}` as [`MarinerFiles`](#the-files). Give `cargo` with it                                                                                                                                                                    |
| `origin`         | (none)                    | none                   | Or the dir on another server, read over fetch: its URL (what `sail build` wrote to `{dist}/{rootBase}`), or [`{ url, …RemoteFilesOptions }`](#remotefiles). Never imports code from it: give `cargo`                                                                                               |
| `cargo`          | (none)                    | `import()` of the file | How a `cargo.js` is imported, with `files` or `origin`. With `origin`, a release's cargo exists when this resolves for its path; without it, runtime and inline cargo is `null` (said once per app)                                                                                                |
| `rootBase`       | `--rootBase`              | none                   | The URL path the dir is served under: `cdn` for `/cdn/…`                                                                                                                                                                                                                                           |
| `overrides`      | `--overrides`             | `false`                | The `Mariner-Release` header, the `mariner_release` cookie, the override endpoint (`/{rootBase}/_mariner/override`) and the releases the import map carries for `?mariner=`                                                                                                                        |
| `overrideSecret` | `SAIL_OVERRIDE_SECRET`    | none                   | With overrides: take only [signed values](/guide/releases#signed-overrides). The handler reads no environment: pass `process.env.SAIL_OVERRIDE_SECRET`                                                                                                                                             |
| `canary`         | (the dir's `canary.json`) | the dir's              | Canaries by app, in place of `_releases/{app}/canary.json`: `{ release, share }`, `null` for none. An app not named keeps its file's                                                                                                                                                               |
| `releaseTtl`     | (1 s)                     | `1000`                 | How long what it read of the dir (manifests, releases, canaries) is used before it reads it again, in ms (with `origin`, the files' own `ttl` comes on top)                                                                                                                                        |
| `preview`        | `--preview`               | `false`                | The [preview pages](/guide/preview) at `/{rootBase}/_preview/…`, with `mariner.host.html` from the working directory (or `{ template }`). Reads the template from disk                                                                                                                             |
| `cors`           | (always on)               | `true`                 | Mariner's CORS: an `Origin` echoed with credentials allowed (else `*`), `Vary: Origin`, preflights answered. `false`: no CORS headers, for something in front to answer                                                                                                                            |
| `releaseIndex`   | `--release-index`         | `false`                | `/{rootBase}/_mariner/releases`: JSON (`no-store`) of each app's live release, canary and kept releases with their manifests' `exports`, `imports` and `types` (no cargo, no code), what [`sail check --against <url>`](/guide/check#against-what-is-deployed) reads to see them. `404` without it |

### The context

```ts
type MarinerHandlerContext = {
  cached?: MarinerCacheKey // a cache in front keys this response by these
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

Paths are relative to `{dist}/{rootBase}`, `/`-separated, with no leading `/` and no `.` or `..` segments (`app1/navigator.js`, `_releases/app1/v1/release.json`; `''` is the dir). `read` and `stat` return `null` for a directory or a missing file; `list` returns the names a directory holds, files and directories, or `[]`. The `etag` is sent as the file's `ETag`, and a `cargo.js` is imported again when its tag changes: Mariner's is the first 8 characters of the bytes' SHA-256 in base64url.

### bundledFiles

```ts
function bundledFiles(table: Record<string, BundledFile>): MarinerFiles

type BundledFile = {
  size: number
  etag: string
  load?: () => Promise<Uint8Array | string | { default: Uint8Array | string }>
}
```

Files from a table: each one's size and tag, and a lazy import of its content (text is UTF-8), loaded on its first `read` and then kept. A file with no `load` is known by its size and tag alone and never read (the Nitro module lists a release's `cargo.js` so: it runs from the cargo modules).

### The cargo

```ts
type CargoLoader = (file: string, info: MarinerFileInfo) => Promise<CargoModule>
type CargoModule = { cargo?: unknown; default?: unknown } // the function each request runs
```

With `files`, `cargo` imports a `cargo.js` of the dir (`app1/cargo.js`, `_releases/app1/v1/cargo.js`): a server that bundled them returns the module it bundled. The handler imports each file once per version (its path and tag) and runs the module's `cargo` (or default) export per request; a changed file is imported again. It keeps the live apps' modules (up to 256) apart from the releases' (overrides and canaries: up to 32, the least recently run dropped first), and drops a file's module when the dir no longer has it. On Node, `dist` imports a version as `cargo.js?v={etag}`: Node keeps each module it imported, so memory grows with each new version of a file (a deploy), not with requests.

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

The files of a dist dir on another server, read over fetch: what `origin` uses (`createMarinerHandler({ origin })` is `remoteFiles` with the `cargo.js` files left out). A file is fetched when first asked for, by everyone asking at the time in one request, and kept: the content-hashed files the handler names until `maxBytes` runs short (the least recently used go first), the others for `ttl`, then asked again with `If-None-Match` (or `If-Modified-Since`). A `404` or `410` is a missing file; a `401` or `403` too, said once (give the origin's credentials in `headers`: a function is called for each request, for a token that rotates). While the origin cannot be reached, or answers `5xx`, the copy it has is used; without one the request fails.

A static host lists no directories, so `list` reads what the dir says of itself: the apps of `_releases/mariner-releases.json`, of the import maps and of `apps`, their releases and the shared packages' from the index, and the island runtime from `mariner-island.json`. A dir built with `--no-release` and without a map needs `apps`.

On Workers, Deno and Bun nothing else is needed; `origin` with a token from the environment:

```ts
import { createMarinerHandler, type CargoModule } from 'mariner-fe/server'

// The runtime and inline cargo of the apps, bundled with the Worker (from the build, not from the bucket)
const cargoModules: Record<string, () => Promise<CargoModule>> = {
  'app1/cargo.js': () => import('./dist/mfe/app1/cargo.js'),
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

A release's cargo (`_releases/app1/v1/cargo.js`, for an override or a canary) runs only if it is bundled too. The [Nitro module](/guide/nitro#an-origin-instead-of-the-files)'s `origin` bundles every `cargo.js` of a local copy of the dir this way.

## toNodeListener

```ts
function toNodeListener(handler: (request: Request) => Promise<Response>): http.RequestListener
```

`node:http` in front of a fetch handler, written by hand (no dependency): `sail serve` is `http.createServer(toNodeListener(createMarinerHandler(…)))`.

- The `Request`'s URL is built from the `Host` header (`https` on a TLS socket; an unreadable `Host` falls back to `localhost`), its headers as Node joined them. Mariner reads `X-Forwarded-Proto: https` itself, for its cookies' `Secure`.
- When the client goes away, the request's `signal` aborts and the body stream is cancelled.
- Headers keep their usual spelling (`Content-Type`, `ETag`), each `Set-Cookie` on its own line.
- No body for `HEAD`, `204` and `304`; the body streams, waiting for the socket to drain.
- A handler that throws is a `500` (logged); a method fetch has no `Request` for (`TRACE`, `CONNECT`) is a `405`.

## Bun and Deno

Both take a fetch handler as it is:

```ts
// Bun
import { createMarinerHandler } from 'mariner-fe/server'
Bun.serve({ port: 4000, fetch: createMarinerHandler({ dist: './dist', rootBase: 'cdn' }) })
```

```ts
// Deno (deno run --allow-net --allow-read)
import { createMarinerHandler } from 'npm:mariner-fe/server'
Deno.serve({ port: 4000 }, createMarinerHandler({ dist: './dist', rootBase: 'cdn' }))
```

`dist` reads the dir through their Node APIs (`node:fs`, `import()` of a file URL). Mariner's tests run the handler in Node only.

## Constants

| Name               | Value                                 | Sent on                                                                     |
| ------------------ | ------------------------------------- | --------------------------------------------------------------------------- |
| `CACHE_IMMUTABLE`  | `public, max-age=31536000, immutable` | Content-hashed files                                                        |
| `CACHE_REVALIDATE` | `no-cache`                            | `navigator.js`, the import maps, `mariner-island.js`, every other file      |
| `VARY_RELEASE`     | `Origin, Cookie, Mariner-Release`     | What the request's release choice decides (`navigator.js`, the maps, cargo) |
