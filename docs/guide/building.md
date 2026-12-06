# Building for Production

Mariner builds each microfrontend into a standalone navigator that can be deployed independently. The build system supports isolated builds, shared fleet builds, and SSR builds with per-request cargo.

## Basic Build

```bash
sail build --all
```

This builds every discovered app into `dist/{appname}/`, then builds the [shared dependencies](./shared-dependencies) into `dist/_shared/` and writes the optional [import map](./import-maps).

## Progress and Summary

In a terminal, `sail build` shows a live task list: each running build with a spinner, its time and the last lines of its Vite output, the apps still waiting for a thread, and a row per app as it ends:

```
◇  Building 8 apps on 4 threads
│  ✔ js-test           60 B  gz     80 B    93 ms
│  ✔ envs              90 B  gz     96 B    93 ms
│  ✔ shared           558 B  gz    378 B   114 ms
│  ✔ lazy              57 B  gz     70 B    11 ms
│  ✔ app3           2.86 kB  gz  1.40 kB    32 ms
│  ✔ tailwind-vue   9.21 kB  gz  3.20 kB   197 ms
│  ✔ app1           6.54 kB  gz  3.06 kB    74 ms
│  ✔ app2           9.14 kB  gz  3.66 kB   247 ms
◇  _shared: pinia@4 · react-dom@19 · react@19 · vue@3   import map: 21 entries
│
└  Done in 458 ms
```

A row gives the size of the app's entry module (`navigator-[hash].js`, what a page loads first) and its gzip size, then how long its build took (without the time it waited for a thread). An app of a [shared fleet](#shared-fleet-build) names its fleet after the time; the fleet's apps are one build, shown as one task while it runs.

- **✔** built
- **▲** built with warnings, listed under the row: a Vite or plugin warning naming the app, a [cargo](./cargo) that failed (so `useCargo()` returns `null`), a navigator or shared package the import map cannot find, a shared version the app's declared range does not accept. Warnings no single app is responsible for (a shared fleet's own, the shared dependencies') get a row of their own: `▲ shared-vue: …`
- **✖** failed: the row keeps the build's output and its error

```
◇  Building 3 apps on 3 threads
│  ✖ checkout  failed in 85 ms
│      vite v8.4.1 building client environment for production...
│      ✗ Build failed in 8ms
│      [UNRESOLVED_IMPORT] Could not resolve './src/missing.js' in checkout/navigator.js
│  ▲ app2       9.14 kB  gz  3.66 kB   164 ms
│      cargo failed in 13 ms, useCargo() returns null: API down
│  ✔ app1       6.54 kB  gz  3.06 kB   178 ms
▲  Skipped _shared and the import map: an app failed (dist/ keeps the last ones)
│
└  Build failed: 1 of 3 apps · 182 ms · 1 warning
```

An app that fails does not stop the others: every app is built, then the shared dependencies and the import map are skipped (the dist dir keeps the last ones, which still match the apps that did build). The exit code is `1` when an app, the shared dependencies or the import map failed; warnings alone exit `0`.

### Without a Terminal

In CI, in a pipe or with `TERM=dumb`, the same build prints plain lines in a stable order, without colors or cursor movement: a line per app on stdout as it ends, warnings and failures (with the build's output) on stderr.

```
Building 8 apps on 4 threads
built   envs              90 B  gz     96 B    84 ms
built   js-test           60 B  gz     80 B    84 ms
built   app3           2.86 kB  gz  1.40 kB    94 ms
built   tailwind-vue   12.9 kB  gz  4.08 kB    88 ms  shared-vue
built   app1           6.62 kB  gz  3.02 kB    88 ms  shared-vue
_shared: pinia@4 (4.1.0) · react-dom@19 (19.3.1) · react@19 (19.3.1) · vue@3 (3.5.47) · 86 ms
import map: dist/importmap.json · 21 entries
Done in 444 ms
```

On stderr: `warning: app2: cargo failed in 13 ms, …`, `error: checkout: …` after the failed build's output, and `Build failed: 1 of 3 apps · …`.

### JSON Report

`--json` prints the build's report as one JSON document on stdout, and nothing else there: the progress (the plain lines above) goes to stderr. It is for CI: size budgets, warnings as annotations, a dashboard.

```bash
sail build --all --json > build.json
sail build --all --json | jq '.apps[] | {name, gzip: .entry.gzip}'
```

```json
{
  "version": 1,
  "ok": true,
  "mode": "production",
  "ssr": false,
  "rootBase": "",
  "outDir": "dist",
  "threads": 4,
  "ms": 444,
  "apps": [
    {
      "name": "app1",
      "fleet": "shared-vue",
      "status": "built",
      "ms": 88,
      "entry": { "file": "navigator-yslbxBSN.js", "bytes": 6541, "gzip": 3064 },
      "files": 1,
      "bytes": 6541,
      "warnings": []
    }
  ],
  "shared": {
    "status": "built",
    "ms": 86,
    "packages": [
      { "name": "vue", "line": "3", "version": "3.5.47", "apps": ["app1", "app2", "shared", "tailwind-vue"] }
    ]
  },
  "importMap": { "status": "written", "path": "dist/importmap.json", "entries": 21, "apps": 8 },
  "warnings": [],
  "totals": { "apps": 8, "built": 8, "failed": 0, "warnings": 0, "errors": 0 }
}
```

| Field                          | Meaning                                                                                                                                                          |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                      | The report's shape (`1`)                                                                                                                                         |
| `ok`                           | `false` when an app, the shared dependencies or the import map failed (the exit code is then `1`)                                                                |
| `threads`                      | Worker threads (`0` when only shared fleets were built)                                                                                                          |
| `apps[]`                       | In build order. `fleet`: the shared fleet it was built with. `status`: `built` or `failed` (with `error`)                                                        |
| `apps[].entry`                 | The entry module: `file`, `bytes`, `gzip` (level 9, as Vite measures). `null` for a failed app                                                                   |
| `apps[].files`, `apps[].bytes` | The app's content-hashed files (entry, chunks, assets) and their total size                                                                                      |
| `apps[].warnings[]`            | `{ code, message }`; `code`: `vite`, `cargo`, `shared-range`, `missing-navigator` or `missing-shared`                                                            |
| `shared`                       | `status`: `built`, `failed` (with `error`) or `skipped` (an app failed); `packages`: each built `name@line` with its `version` and the apps that share it        |
| `importMap`                    | `status`: `written`, `failed` or `skipped`; `path` (relative to the working directory), `entries` (its `imports`), `apps` (every built app of the dist dir)      |
| `warnings[]`                   | Warnings no app of this build is responsible for: `{ source, code, message }`, `source` being a shared fleet, `_shared`, or an app of the dist dir not built now |
| `totals`                       | `apps`, `built`, `failed`, `warnings` (every warning, the apps' included), `errors`                                                                              |

Paths and times are relative and in milliseconds. The types ship with `mariner-fe`:

```ts
import type { BuildReport } from 'mariner-fe'

const report: BuildReport = JSON.parse(await readFile('build.json', 'utf8'))
const heavy = report.apps.filter((app) => (app.entry?.gzip ?? 0) > 50_000)
```

There is no environment variable for `--json`: it changes what stdout carries, so a script asks for it explicitly.

## Build Modes

### Isolated Build (Default)

Each app is built independently using its own `mariner.config.ts`. Apps are built in parallel using a worker pool.

```bash
sail build --fleet test
```

```
dist/
  _shared/                    # dependencies apps share by URL
  app1/
    navigator.js              # stable pointer
    navigator-YLv4Hknz.js     # the code, content-hashed
    mariner-manifest.json
    .vite/manifest.json
  app2/
    ...
  importmap.json
  importmap.js
```

**How it works:**

1. Discover and select apps
2. Create a worker pool (default: half of CPU cores, max 4)
3. Send each app to a worker thread
4. Each worker loads the app's `mariner.config.ts` and runs a Vite build
5. Output lands in `dist/{appname}/`
6. Shared dependencies are built into `dist/_shared/` and the import map is written

**Plugins applied per app:**

1. User plugins from `mariner.config.ts`
2. `cssInjectedByJs`: inlines CSS into the JS bundle
3. Shared dependencies: rewrites imports of the packages in `shared` to `/_shared/` URLs
4. `resolveVirtualNavigators`: rewrites `navigator:*` imports to external URLs
5. `resolveCargo`: resolves `useCargo()` to baked JSON data
6. `buildAssetUrls`: sets `base` to `/{rootBase}/{app}/`; asset URLs from JavaScript are relative to the module
7. Navigator output: splits the entry into pointer + hashed module and writes `mariner-manifest.json`

### Shared Fleet Build

When a fleet uses `"mode": "shared"`, all apps in the fleet are built together in a single Vite build with multiple entry points.

```bash
sail build --fleet shared-vue
```

**How it works:**

1. Find the common root directory of all fleet apps
2. Merge all app configs (plugins deduped by name, externals and `shared` combined)
3. Build with multiple entries: `{ 'app1/navigator': '...', 'app2/navigator': '...' }`
4. Rolldown automatically deduplicates shared code into chunks

```
dist/
  app1/
    navigator.js
    navigator-[hash].js
  shared/
    navigator.js
    navigator-[hash].js
  tailwind-vue/
    navigator.js
    navigator-[hash].js
  chunks/
    vue-DkE3x9f2.js     # code the fleet's apps have in common
    pinia-Bx7mK1a3.js
```

**Benefits of shared builds:**

- Common code is extracted into shared chunks
- Smaller total bundle size across the fleet's apps
- Browser caches shared chunks across apps

Shared chunks only serve the apps of one fleet. To share a dependency across fleets and independently built apps, use [`shared`](./shared-dependencies).

**Plugins applied:**

1. Merged user plugins (deduped)
2. `cssInjectedByJs`
3. Shared dependencies (merged `shared` of the fleet's apps)
4. `resolveVirtualNavigatorsFleet`: same-fleet navigators resolved to files (bundled together), cross-fleet navigators remain external
5. `public/` files: a root-relative URL (`/vite.svg`) resolves to the importing app's `public/` dir
6. `resolveCargo`
7. `buildAssetUrls`: sets `base` to `/{rootBase}/`
8. Navigator output (one pointer, hashed module and manifest per app)

### SSR Build

Build with the `--ssr` flag to load cargo per request instead of baking data in at build time:

```bash
sail build --all --ssr
```

**What changes with `--ssr`:**

1. `useCargo()` reads the default export of `/{appname}/cargo-data.js`, a module the navigator imports instead of holding the data
2. After the navigator builds, `cargo.ts` is built for each app that has one, as `dist/{appname}/cargo.js`

```
dist/
  app1/
    navigator.js
    navigator-[hash].js   # imports /app1/cargo-data.js
    cargo.js              # the cargo function, for the serve server
    mariner-manifest.json
```

`cargo-data.js` is not a file in `dist/`. [`sail serve`](./serve-mode) answers it by running `cargo.js` for each request. Because the data lives in its own module, the navigator itself stays immutable and cacheable.

::: tip
Use `--ssr` when your cargo data is dynamic (user-specific, time-sensitive, feature flags). Use a regular build when cargo data is static and known at deploy time.
:::

## Worker Pool

Builds (and type generation) use a worker pool for parallelism.

### Defaults

- **Thread count**: `Math.min(Math.floor(os.cpus().length / 2), 4)`
- Half of available CPU cores, capped at 4, and never more than the apps built on their own (a shared fleet is one build in the main thread)
- Override with `-t, --threads <n>`

### How It Works

- Workers are `node:worker_threads` running bundled build scripts
- Each worker receives a task (app config + build options) via JSON message
- Tasks are queued FIFO: workers pull the next task when idle
- Task data is JSON-serialized (circular references removed)

```bash
# Use 8 threads for a large workspace
sail build --all --threads 8
```

## Build Output

### Pointer and Hashed Module

Each navigator is written as two files:

```js
// dist/app1/navigator.js: the stable URL everyone imports
export * from './navigator-YLv4Hknz.js'
```

```js
// dist/app1/navigator-YLv4Hknz.js: the code (simplified)
import { ref } from '/_shared/vue@3/index.js' // shared dependency
import { pinia } from '/shared/navigator.js' // another app
export const navigator = { mount(id) { ... }, unmount() { ... } }
export const cargo = { greeting: 'Hello' } // baked cargo data (non-SSR)
```

The hashed module is named after its content, so it never changes and can be cached forever. The pointer is the only file that changes between deployments: serve it with `no-cache`. Host pages and other apps import the pointer, so a new deployment reaches them on their next load. The [import map](./import-maps) can point pages straight at the hashed module instead.

### App Manifest

`dist/{appname}/mariner-manifest.json` describes the build for tools and for `sail serve` / `sail map`:

```json
{
  "version": 1,
  "name": "app1",
  "entry": "navigator-YLv4Hknz.js",
  "pointer": "navigator.js",
  "exports": ["cargo", "navigator"],
  "files": ["navigator-YLv4Hknz.js", "vite.9_Odcje3.svg", "vue.oVO2mBjE.svg"],
  "integrity": { "navigator-YLv4Hknz.js": "sha384-…" },
  "navigators": ["lazy", "shared"],
  "shared": {
    "vue@3": { "name": "vue", "range": "^3.5.47", "version": "3.5.47", "line": "3", "specifiers": ["vue"] }
  },
  "cargo": "baked"
}
```

| Field        | Meaning                                                                         |
| ------------ | ------------------------------------------------------------------------------- |
| `entry`      | The hashed navigator module                                                     |
| `pointer`    | The stable file that re-exports it                                              |
| `exports`    | Names the navigator exports                                                     |
| `files`      | Every immutable file of the app: entry, chunks and assets                       |
| `integrity`  | sha384 of every JavaScript module in `files`                                    |
| `navigators` | Other apps this one imports, statically or lazily                               |
| `shared`     | Dependencies loaded from `/_shared/`, with the range declared and version built |
| `cargo`      | `baked` (regular build), `runtime` (`--ssr`) or `null` (no `cargo.ts`)          |

Paths are relative to the app's directory; chunks of a shared fleet start with `../chunks/`.

Every build also produces Vite's standard `.vite/manifest.json`.

### CSS Injection

Mariner uses `vite-plugin-css-injected-by-js` to inline all CSS into the navigator bundle. There are **no separate CSS files** in the build output. When the navigator loads, it creates `<style>` elements and appends them to the document.

This design ensures:

- One module per app to load
- No FOUC (flash of unstyled content): styles load with the code
- No need to configure CSS loading in the host page

### Assets

Vite handles the assets your code references (images, fonts, audio, video):

- Imported files are emitted as `[name]-[hash].[ext]`.
- Files under 4 KiB are inlined as data URLs (Vite's `build.assetsInlineLimit`).
- `public/` files are copied as they are, without a hash. Serve them `no-cache`, as [`sail serve`](./serve-mode#caching) does.

```
src/logo.png  →  dist/app1/logo-BxK2m9Qa.png
```

A navigator runs on pages of other origins and paths, so its asset URLs cannot be relative to the page:

- **From JavaScript**, an asset URL is relative to the module that uses it: `new URL('logo-BxK2m9Qa.png', import.meta.url)`. It points at the app's own server wherever the page is.
- **From CSS**, the URL is `/{rootBase}/{app}/logo-BxK2m9Qa.png`. The CSS is injected into the page, so on a page of another origin these URLs need [`--public-url`](#public-url).

## Building Individual Apps

Build a single app without touching others:

```bash
sail build --navigator app1
```

This is useful for:

- Incremental deployments (rebuild only what changed)
- CI pipelines that build apps in separate jobs
- Faster iteration when working on a single app

The shared dependencies and the import map are rebuilt for every app in `dist/`, not just the one built: see [Building Some Apps](./shared-dependencies#building-some-apps). When apps are built in separate jobs and merged afterwards, run [`sail map`](./import-maps#sail-map) on the merged directory.

## Root Base Path

Use `--rootBase` to serve everything under a path:

```bash
sail build --all --rootBase microfrontends
```

This affects:

- Output directory: `dist/microfrontends/{appname}/`
- Cross-app import URLs: `/microfrontends/shared/navigator.js`
- Shared dependency URLs: `/microfrontends/_shared/vue@3/index.js`
- Asset paths in the built output

Slashes around the value are ignored: `/microfrontends/` is the same as `microfrontends`. Pass the same `--rootBase` to `sail serve` and `sail map`.

## Public URL

`--public-url` sets the origin the files are served from, for the [import map](./import-maps#serving-from-another-origin):

```bash
sail build --all --public-url https://cdn.example.com
```

It makes the import map's URLs absolute, and the asset URLs in CSS too, so styles work on pages of another origin. JavaScript and its imports keep their URLs: they resolve against the module, wherever the page is.

`sail map --public-url` rewrites only the map. To change the CSS asset URLs, build again.

## Build + Serve Workflow

For production deployments with dynamic cargo:

```bash
# 1. Build all apps with SSR
sail build --all --ssr

# 2. Deploy the dist/ directory
# 3. Start the production server
sail serve --port 4200 --dist ./dist
```

See [Serve Mode](./serve-mode) for details on the production server.
