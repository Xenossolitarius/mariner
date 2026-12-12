# Building for Production

Mariner builds each microfrontend into a standalone navigator that can be deployed independently. The build system supports isolated builds, shared fleet builds, and [cargo](./cargo) delivered three ways: in the code, or per request on `sail serve`.

## Basic Build

```bash
sail build --all
```

This builds every discovered app into `dist/{appname}/` and the [shared dependencies](./shared-dependencies) into `dist/_shared/`, then links them: every import of a shared package names its content-hashed module. It also writes `dist/mariner-island.js`, the [`<mariner-island>`](./islands) runtime.

## One Script Tag

`dist/app1/navigator.js` is app1's code. A page needs nothing else:

```html
<div id="app1"></div>
<script type="module">
  import { navigator } from 'https://mfe.example.com/app1/navigator.js'
  navigator.mount('#app1')
</script>
```

That one import loads everything app1 links: its chunks, the shared packages it uses (`/_shared/vue@3/index-muxI2Ppv.js`, by their hashed URLs), and the apps it imports (`/shared/navigator.js`, which are code too). No pointer is fetched on the way, and the page needs no import map. How it works, and what it means for deployments: [`navigator.js` and the Link Step](#navigator-js-and-the-link-step). For stable pointers and an import map instead, build with [`--import-map`](#import-map-mode).

## Progress and Summary

In a terminal, `sail build` shows a live task list: each running build with a spinner, its time and the last lines of its Vite output, the apps still waiting for a thread and the ones built, then a row per app once the link step has run (so the sizes are the linked ones, as `--json` reports them; an app that fails gets its row at once):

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
◇  _shared: pinia@4 · react-dom@19 · react@19 · vue@3   linked: 9 imports pinned · 7 modules rewritten
◇  released: 8 apps (sail releases lists them)
│
└  Done in 458 ms
```

The last step records a [release](./releases) of each app built (`--release <id>` names it, `--no-promote` keeps the live one live, `--no-release` records none): `released: v1.4.0 of 8 apps`, or `3 apps unchanged` for apps whose output is the same as the live release's.

A row gives the size of the app's entry module (`navigator.js`, what a page loads first, as linked; `navigator-[hash].js` with `--import-map`) and its gzip size, then how long its build took (without the time it waited for a thread). The apps of a [shared fleet](#shared-fleet-build) are one build, shown as one task while it runs: their rows name the fleet, and the fleet's build time is on a line under them, once:

```
│  ✔ app1           6.54 kB  gz  3.06 kB            shared-vue
│  ✔ app2           9.14 kB  gz  3.66 kB            shared-vue
│    shared-vue: one Vite build for 2 apps · 412 ms
```

- **✔** built
- **▲** built with warnings, listed under the row: a Vite or plugin warning naming the app, a [cargo](./cargo) that failed (so `useCargo()` returns `null`), a navigator or shared package the dist dir does not have, a file the app's `mariner-manifest.json` lists that the dist dir lost (build that app again), a shared version the app's declared range does not accept. Warnings no single app is responsible for (a shared fleet's own, the shared dependencies', shared packages that import each other in a cycle) get a row of their own: `▲ shared-vue: …`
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
▲  Skipped _shared: an app failed (dist/ keeps the last one, and the apps that built are linked to it)
◇  linked: 2 imports pinned · 2 modules rewritten
│
└  Build failed: 1 of 3 apps · 182 ms · 1 warning
```

An app that fails does not stop the others: every app is built, then the shared dependencies are skipped (the dist dir keeps the last ones) and the link step still runs, so the apps that did build import the shared packages the dir has. With `--import-map`, the import map is skipped too. The exit code is `1` when an app, the shared dependencies, the link step or the import map failed; warnings alone exit `0`.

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
linked: 9 imports pinned · 7 modules rewritten · 25 ms
released: 8 apps (sail releases lists them) · 4 ms
Done in 444 ms
```

With `--import-map`, the line after the releases is `import map: dist/importmap.json · 21 entries`, and there is no `linked: …` line. With [`--types`](#declarations-types), a line before `linked: …` names the apps whose declarations were written: `declarations: app1, app2, … · 477 ms` (`· built against shared` when it also generated apps it did not build).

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
  "cargo": "build",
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
      "entry": { "file": "navigator.js", "bytes": 6556, "gzip": 3070 },
      "files": 1,
      "bytes": 6556,
      "cargo": "build",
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
  "links": "pinned",
  "link": { "status": "linked", "mode": "pinned", "pinned": 9, "relinked": 7, "apps": 8, "packages": 4, "ms": 25 },
  "importMap": null,
  "types": null,
  "prerender": null,
  "releases": {
    "status": "recorded",
    "promoted": true,
    "apps": [{ "name": "app1", "id": "20261206-101500-3fa94c1e", "recorded": true, "live": true, "previous": null }],
    "ms": 4
  },
  "warnings": [],
  "totals": { "apps": 8, "built": 8, "failed": 0, "warnings": 0, "errors": 0 }
}
```

| Field                          | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                      | The report's shape (`1`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `ok`                           | `false` when an app, the shared dependencies, the link step, the import map, the releases, the declarations (`--types`) or a prerendered file (`--prerender`) failed (the exit code is then `1`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `threads`                      | Worker threads (`0` when only shared fleets were built)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `apps[]`                       | In build order. `fleet`: the shared fleet it was built with. `status`: `built` or `failed` (with `error`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps[].entry`                 | The entry module, as linked: `file`, `bytes`, `gzip` (level 9, as Vite measures). `null` for a failed app                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `apps[].files`, `apps[].bytes` | The app's files (entry, chunks, assets) and their total size; declarations (`--types`) are not counted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `apps[].server`                | An app built with [`ssr: true`](./server-rendering) (experimental): its server module, `file` (`server-[hash].mjs`) and `bytes`, not counted in `files` and `bytes` (no page loads it). Absent otherwise. Its row in the progress ends with it: `ssr server-Bzonz9WV.mjs 208 kB`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `apps[].warnings[]`            | `{ code, message }`; `code`: `vite`, `cargo`, `shared-range`, `missing-navigator`, `missing-shared`, `missing-file` (a file its manifest lists that the dist dir does not have), `breaking-export` ([below](#breaking-export)), `lighthouse-owner` (a page with it and another app would refuse one's [Lighthouse](./lighthouse#ownership) beacon definition), `lighthouse-action` (it calls a beacon's action a definer lacks, or defines one without an action another app calls), `lighthouse-initial` (a beacon's `initial` is no JSON literal: the import maps cannot carry it), `helm-table` and `helm-pattern` (routes of the app's router the build could not read, or a pattern cannot say), `helm-conflict`, `helm-query` and `helm-link` (see [Helm](./helm#sail-check-and-the-build)), and with `--types` `breaking-type` and `types` (its declarations failed) |
| `shared`                       | `status`: `built`, `failed` (with `error`) or `skipped` (an app failed); `packages`: each built `name@line` with its `version` and the apps that share it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `links`                        | `pinned` (the default) or `pointer` (`--import-map`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `link`                         | The link step over the dist dir: `status` (`linked` or `failed`, with `error`), `pinned` (imports of shared packages that name a hashed module), `relinked` (modules it rewrote), `apps`, `packages`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `importMap`                    | `null` without `--import-map`. Else `status`: `written`, `failed` or `skipped`; `path` (relative to the working directory), `entries` (its `imports`), `apps` (every built app of the dist dir)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `types`                        | `null` without `--types`. Else `status`: `written` or `failed` (with `error`); `apps[]`: `name`, `file`, `against` (the apps whose declarations it recorded), `tool` (`golar`, `vue-tsc`, … when not plain TypeScript); `providers` (apps generated, not built); `ms`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `releases`                     | `null` with `--no-release`. Else `status`: `recorded`, `failed` (with `error`) or `skipped`; `promoted`; `apps[]`: `name`, `id`, `recorded` (`false`: the output is the live release's), `live`, `previous`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `prerender`                    | Only with `--prerender` (experimental), else `null`. `status`: `written`, `failed` (a render or an app's list failed, or the step with `error`) or `skipped` (the link step or the releases failed); `apps[]`: `name`, `release`, `live` (`false`: the files wait in the release, `--no-promote`), `files[]` (`name`, `url`, `file`, `bytes`, `ms`, `empty` when the app rendered nothing there, `error`), `error` when its list of renders failed; `ms`                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `warnings[]`                   | Warnings no app of this build is responsible for: `{ source, code, message }`, `source` being a shared fleet, `_shared`, a shared package (`link-cycle`), or an app of the dist dir not built now                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `totals`                       | `apps`, `built`, `failed`, `warnings` (every warning, the apps' included), `errors`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

The [island runtime](./islands#the-runtime) and the overlay have warnings of their own, under `warnings[]` with `source` `mariner-island.js`: `code` `island` when the runtime could not be written, or when an app of the dist dir was built by a newer mariner-fe than its runtime ([Versions](./islands#versions)); `code` `overlay` when `mariner-overlay.js` could not be written or removed.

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
  mariner-island.js           # the <mariner-island> runtime
  _shared/                    # dependencies apps share by URL
    vue@3/index-muxI2Ppv.js   # content-hashed
  app1/
    navigator.js              # the code
    mariner-manifest.json
    .vite/manifest.json
  app2/
    ...
```

**How it works:**

1. Discover and select apps
2. Create a worker pool (default: half of CPU cores, max 4)
3. Send each app to a worker thread
4. Each worker loads the app's `mariner.config.ts` and runs a Vite build
5. Output lands in `dist/{appname}/`
6. Shared dependencies are built into `dist/_shared/`
7. The [link step](#navigator-js-and-the-link-step) points every import of a shared package, in the whole dist dir, at its hashed module (with `--import-map`: the import map is written instead)
8. The [island](./islands) runtime is written as `dist/mariner-island.js`, in both modes (a failure is a warning: the apps work without it)

**Plugins applied per app:**

1. User plugins from `mariner.config.ts`
2. `cssInjectedByJs`: inlines CSS into the JS bundle
3. Shared dependencies: rewrites imports of the packages in `shared` to `/_shared/` URLs
4. `resolveVirtualNavigators`: rewrites `navigator:*` imports to external URLs
5. `resolveCargo`: resolves `useCargo()` to the app's cargo, as its [cargo mode](./cargo#cargo-modes) delivers it (the data, `cargo-data.js`, or the inline constant)
6. `buildAssetUrls`: sets `base` to `/{rootBase}/{app}/`; asset URLs from JavaScript are relative to the module
7. Navigator output: writes `mariner-manifest.json` (with `--import-map`, first splits the entry into a pointer and a hashed module)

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
  shared/
    navigator.js
  tailwind-vue/
    navigator.js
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
8. Navigator output (a manifest per app; with `--import-map`, a pointer and a hashed module per app too)

An app of the fleet imports another by its `navigator.js` (`../shared/navigator.js`), like an app of another build: each app keeps one module, whoever imports it. The fleet's chunks are linked with the rest of the dist dir.

### Cargo Modes

Each app's [cargo](./cargo) is delivered by its **cargo mode**: `build` (the default: the cargo runs once in the build, its data in the code), `runtime` (`cargo-data.js`, run per request by `sail serve`) or `inline` (in `navigator.js`, filled in per request by `sail serve`). An app sets it in its `mariner.config` (`cargo: { mode: 'inline' }`), and `--cargo <mode>` (`SAIL_CARGO`) is the mode of the apps that set none:

```bash
sail build --all --cargo runtime
```

**What changes with `runtime` and `inline`:**

1. `runtime`: `useCargo()` reads the default export of `/{rootBase}/{app}/cargo-data.js`, a module the navigator imports instead of holding the data. `inline`: `navigator.js` starts with `const __MARINER_CARGO__=/*mariner:cargo*/null;`, the constant `useCargo()` reads
2. After the navigator builds, `cargo.ts` is built for each app that has one, as `dist/{rootBase}/{app}/cargo.mjs`: server code in one file, the packages it imports inside (their Node builds), only Node's own modules left as imports ([Using npm Packages](./cargo#using-npm-packages))

```
dist/
  app1/                   # runtime
    navigator.js          # the code; imports /app1/cargo-data.js
    cargo.mjs             # the cargo function, for the serve server
    mariner-manifest.json
  pricing/                # inline
    navigator.js          # const __MARINER_CARGO__=/*mariner:cargo*/null; then the code
    cargo.mjs
    mariner-manifest.json
```

`cargo-data.js` is not a file in `dist/`. [`sail serve`](./serve-mode) answers it by running `cargo.mjs` for each request: the navigator's code is the same for every request and caches like any build. `cargo-data.js` keeps its stable URL: the link step never pins it. An `inline` app's `navigator.js` is answered with the request's data in place of the marker, never cached, and has no integrity (in the manifest and in the import maps); with `--import-map` it keeps its code (no pointer). On a static host, `runtime` apps do not load and `inline` cargo is `null`: `sail build` names the apps that need `sail serve` (`cargo per request on sail serve: pricing (inline), app1 (runtime)`).

::: tip
Use `runtime` or `inline` when your cargo data changes between page loads (time-sensitive data, feature flags). Use `build` when cargo data is static and known at deploy time, or when the build goes to a static host. Use `page` (experimental) when the backend rendering the page has the data and gives it in the [render call](./ssr-cargo) or the page. See [Cargo Modes](./cargo#cargo-modes) for what each costs.
:::

`--ssr`, 2.x's name for `--cargo runtime`, fails and says so: the name is kept for server rendering.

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

### `navigator.js` and the Link Step

`navigator.js` is the app's code:

```js
// dist/app1/navigator.js (simplified)
import { ref } from '/_shared/vue@3/index-muxI2Ppv.js' // a shared dependency, by its hashed module
import { pinia } from '/shared/navigator.js' // another app, by its navigator.js
export const navigator = { mount(target, props) { ... } } // returns { update, unmount }
export const cargo = { greeting: 'Hello' } // cargo data in the code (cargo mode build)
```

The app is built importing the shared packages by their stable URLs (`/_shared/vue@3/index.js`). Once the shared dependencies are built, `sail build` links the whole dist dir, not only the apps it built: Rolldown's parser finds every import in every app module, shared fleet chunk and shared package (static imports, re-exports, `import()` of a string), and each import of a shared package is rewritten to name its content-hashed module. Shared packages are linked to each other the same way (pinia → vue, react-dom → react), each after the ones it imports: a module whose imports changed gets a new hash, and the modules that import it name the new one. Each manifest records what was pinned (`pins`), so linking again after a package was rebuilt finds those imports; linking a linked dir changes nothing.

Apps are never pinned to each other: `/shared/navigator.js` stays as it is. A page loads one copy of each app's module whichever apps import it, and a new build of an app reaches every app that imports it.

Caching follows: `navigator.js` changes with every build of its app, so serve it with `no-cache`, and so is `mariner-island.js`, the island runtime, whose URL stays the same too. Everything else the build writes is content-hashed (chunks, assets, every module of `_shared/`, `mariner-island-[hash].js`): cache it forever. [`sail serve`](./serve-mode#caching) does both.

### The Island Runtime

Every build writes the [`<mariner-island>`](./islands) runtime at the root of the dist dir, in both link modes:

| File                           | What                                                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mariner-island.js`            | The runtime, minified (about 8 kB, 3.3 kB gzipped), its first line naming the mariner-fe that built it; revalidated (a stable URL)                                    |
| `mariner-island-[hash].js`     | The same bytes under a content-hashed name: cache it forever                                                                                                          |
| `mariner-island-[hash].js.map` | Its sourcemap (both files end with `//# sourceMappingURL=` it), to the readable source                                                                                |
| `mariner-island.json`          | The record: `{ version, mariner, file, integrity, map }`, what a server reads to write the hashed tag; every `importmap.js` carries it as `window.__MARINER__.island` |

The package entry `mariner-fe/island` stays readable (a bundler that imports it minifies it with the rest); `sail dev` serves that readable file. A build keeps the copies it replaces (a cached page may ask for one); `sail link --prune` deletes them after the grace period. See [The Stable Name or the Hashed One](./islands#the-stable-name-or-the-hashed-one) and [Versions](./islands#versions).

### The Overlay on a Build

`sail build --overlay` gives the build the [overlay](./dev-server#on-a-build) `sail dev` has: it writes `mariner-overlay.js` at the root of the dist dir and an `importmap.js` (names-only or `--import-map`) that opens it with <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> or `?mariner-overlay`. On a build it shows each app's releases (live, canary, the newest ten, the one the page runs) in place of the cargo, with the islands, errors and measures.

It is off by default and decided at build time, not by a URL: a build without `--overlay` removes a `mariner-overlay.js` an earlier one wrote, and its map has no shortcut. The choice is kept as `--overrides` is: the map's `// mariner-overlay: on` line, which `sail link`, `sail map`, `sail rollback`, `sail promote` and `sail link --prune` keep when they write the map again (`sail link`/`sail map --overlay` and `--no-overlay` change it), and `sail serve` writes per request with the releases it has then. Use it for a staging or preview deployment.

### What Linking Means for Deployments

- **An app goes live by its `navigator.js`.** Deploying a new build of an app changes its `navigator.js`; host pages and the apps that import it load the new one on their next load, without a change. The build before stays in the dir as a [release](./releases): `sail rollback` puts it back.
- **Content-hashed files stay.** A build no longer deletes what an earlier one wrote (a page or a release may still load it); `sail link --prune` deletes what nothing kept needs.
- **Shared packages are pinned.** Rebuilding `_shared/` (a new version installed, an app that starts sharing a package or a subpath) gives its modules new hashes, and every module that imports them must name the new ones. `sail build` relinks the whole dist dir every time, including the apps it did not build. For a dist dir merged from separate builds, run [`sail link`](#sail-link).
- **Apps on one page should come from one linked dir.** Two apps share a package's instance (one Vue, one React, one store) only when they import the same hashed module. Apps built and linked separately, then put on one page, can load two copies of a singleton: link them together.
- **Packages that import each other** in a cycle keep the stable URL on those imports (a hash cannot name its own); the link step writes the pointers those imports need and warns (`link-cycle`).

### `sail link`

`sail build` links what it writes. When apps are built in separate jobs and their outputs merged into one directory, link the merged directory:

```bash
sail link --dist dist --rootBase mfe
```

It indexes `_shared/` again from each package's `mariner-package.json` (merging overwrote `_shared/mariner-shared.json`), then links everything in it, the [releases](./releases) the directory keeps included, and writes the release index and the names-only `importmap.js` again. It fails (exit code 1) and writes nothing when an app imports a navigator or a shared module the directory does not have; it warns on a shared version an app's declared range does not accept. A second run says `nothing to change`.

`sail link --prune` then deletes what nothing kept needs: old releases (past `--keep`, default 5 per app, and `--grace`, default `7d`) and the files only they or earlier builds loaded. `--dry-run` lists it; `--json` prints the plan. It never touches host pages, static files or anything Mariner did not write. See [Pruning](./releases#pruning).

The island runtime is not linked (no app imports it): each merged build brought its `mariner-island-[hash].js`, and `sail link` makes the newest of them (or the running `mariner-fe`'s, when it is newer) the dir's `mariner-island.js` and record, then warns about apps built by a newer mariner-fe than that ([Versions](./islands#versions)).

### Import Map Mode

`sail build --import-map` writes what builds wrote before linking: every app's `navigator.js` is a one-line pointer to a content-hashed `navigator-[hash].js`, every shared entry has a pointer (`/_shared/vue@3/index.js`), the code imports the pointers, and the [import map](./import-maps) (`importmap.json`, `importmap.js`) maps each pointer to its hashed module.

```js
// dist/app1/navigator.js
export * from './navigator-YLv4Hknz.js'
```

Pick it when you want:

- **Live pointers everywhere**: a new build of a shared package reaches every app on the next load, with no relinking
- **The map's names and integrity**: `import('navigator:app1')`, and the browser checking every module against its sha384

The cost is a pointer request per app and per shared entry on pages without the map. There is no environment variable for `--import-map`: it changes what the build writes. A dist dir holds one mode: a linked build replaces the import map an `--import-map` build left with its [names-only map](./import-maps#the-names-only-map-of-a-linked-build) (with a warning), and an `--import-map` build points what a linked build pinned back at the pointers.

### App Manifest

`dist/{appname}/mariner-manifest.json` describes the build for tools and for `sail serve`, `sail link` and `sail map`:

```json
{
  "version": 1,
  "name": "app2",
  "entry": "navigator.js",
  "exports": ["navigator"],
  "files": ["Mariner-XCk9mTBU.png"],
  "integrity": { "navigator.js": "sha384-…" },
  "navigators": ["envs", "js-test", "shared"],
  "imports": { "envs": ["MARINER_GLOBAL_VARIABLE"], "js-test": [], "shared": ["pinia", "useCounter"] },
  "shared": {
    "vue@3": { "name": "vue", "range": "^3.5.47", "version": "3.5.47", "line": "3", "specifiers": ["vue"] }
  },
  "cargo": null,
  "links": "pinned",
  "pins": { "/_shared/vue@3/index.js": "/_shared/vue@3/index-muxI2Ppv.js" },
  "mariner": "3.0.0"
}
```

| Field        | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entry`      | The navigator module: `navigator.js`, or `navigator-[hash].js` with `--import-map` (an `inline` cargo app: `navigator.js` in both)                                                                                                                                                                                                                                                                                                                                        |
| `pointer`    | `--import-map` only: the stable `navigator.js` that re-exports `entry`                                                                                                                                                                                                                                                                                                                                                                                                    |
| `exports`    | Names the navigator exports                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `files`      | Every immutable (content-hashed) file of the app: chunks and assets, and `entry` when it is hashed                                                                                                                                                                                                                                                                                                                                                                        |
| `integrity`  | sha384 of every JavaScript module: `entry` (not for `inline` cargo: it changes per request) and the modules in `files`                                                                                                                                                                                                                                                                                                                                                    |
| `navigators` | Other apps this one imports, statically or lazily                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `imports`    | What it imports from each of them: app → names (`*`: a namespace import, `export *` or `import()`), what [`sail check`](./check) compares with their `exports`                                                                                                                                                                                                                                                                                                            |
| `shared`     | Dependencies loaded from `/_shared/`, with the range declared and version built (`mariner-fe@3` for [Lighthouse](./lighthouse#how-it-loads)'s core, when the app uses it)                                                                                                                                                                                                                                                                                                 |
| `cargo`      | The [cargo mode](./cargo#cargo-modes): `build`, `runtime`, `inline` or `page` (the app's `cargo.mode`, else `--cargo`), or `null` (no `cargo.ts`, and no `page` mode)                                                                                                                                                                                                                                                                                                     |
| `links`      | `pinned` (linked, the default) or `pointer` (`--import-map`)                                                                                                                                                                                                                                                                                                                                                                                                              |
| `pins`       | What the link step pinned in the app's modules: each stable `_shared` URL → the hashed URL imported instead                                                                                                                                                                                                                                                                                                                                                               |
| `lighthouse` | What the app does with [Lighthouse](./lighthouse): `{ defines, reads, calls, emits, listens }` (`defines`: `{ key, owners, actions, literal, initial?, persist? }` per beacon, the `initial` the import maps carry, `persist: true` for a persisted one; `calls`: `{ key, action }`; beacon keys and event names; `dynamic: true` when a key could not be read), what [`sail check`](./check#lighthouse) compares; absent when it does nothing with it                    |
| `helm`       | The app's routes and links for [Helm](./helm#sail-check-and-the-build), as the build read them: `{ tables: [{ kind, file, base?, routes, issues? }], unread?, links? }` (`kind`: `vue-router`, `react-router` or `defineRoutes`; `links`: `{ targets: [{ to, params }], dynamic? }` (`params: null`: a route followed or named without params), what [`sail check`](./check#helm) checks against the targets' tables); absent when it declares no route and links to none |
| `release`    | The [release](./releases) that is live: `{ id, at }` (none with `--no-release`)                                                                                                                                                                                                                                                                                                                                                                                           |
| `ssr`        | [Server rendering](./server-rendering) (experimental), an app built with `ssr: true`: `{ server, css }`, its server module (`server-[hash].mjs`, which servers answer 404 for) and its CSS file (`style-[hash].css`), both in `files`; absent otherwise                                                                                                                                                                                                                   |
| `mariner`    | The mariner-fe version that built the app (compared with the [island runtime's](./islands#versions))                                                                                                                                                                                                                                                                                                                                                                      |

Paths are relative to the app's directory; chunks of a shared fleet start with `../chunks/`.

Every build also produces Vite's standard `.vite/manifest.json`.

### Declarations (`--types`)

`sail build --types` also writes each TypeScript app's declarations into its directory, for [`sail check --types`](./check#types):

| File                    | What it is                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `navigator-[hash].d.ts` | The app's own declarations: what [`sail generate`](./type-generation) writes for it, `.vue` props included                                                                      |
| `imports-[hash].d.ts`   | The apps it imports, and the ones its types or theirs come from, as it was built against them: their `declare module 'navigator:…'` blocks, as `.mariner/mariner.d.ts` has them |

The manifest names them in `types` (`{ file, against: { file, apps } }`) and in `files`, so each release keeps its own, `sail link --prune` keeps them while a release lists them, and `sail serve` sends them as immutable. No page loads them, and the build report's sizes leave them out. A JavaScript app gets none; an app whose declarations fail gets a `types` warning and the build goes on.

They come from type generation run during the build, for the TypeScript apps built and the TypeScript apps of the workspace they import or take types from (built now or not: what the importer was built against is the workspace's source). An app no built app imports, found only in their types, takes a second round. Then the build compares the types as `sail check --types` does and warns `breaking-type` ([below](#breaking-export)).

It is opt-in because it costs a type generation. On the playground (7 TypeScript apps, 3 of them with `.vue` props read by Golar; an Apple M5, 4 threads, warm):

| Build                | Without `--types` | With `--types` | Declarations step                       |
| -------------------- | ----------------- | -------------- | --------------------------------------- |
| `sail build --all`   | 0.63–0.68 s       | 1.12–1.16 s    | 0.42–0.48 s                             |
| `sail build -n app1` | 0.29 s            | 0.59 s         | 0.25 s (app1 and the 2 apps it imports) |

`sail check --types` on that dir then takes 0.17 s (8 names of 5 pairs).

### CSS Injection

Mariner uses `vite-plugin-css-injected-by-js` to inline all CSS into the navigator bundle. There are **no separate CSS files** in the build output. When the navigator loads, it creates `<style>` elements and appends them to the document, with the page's nonce under a [Content Security Policy](./csp) (an error adding them is logged, never thrown).

This design ensures:

- One module per app to load
- No FOUC (flash of unstyled content): styles load with the code
- No need to configure CSS loading in the host page

An app built with [`ssr: true`](./ssr-apps#the-css-file) (experimental) also gets its CSS as a file, `style-[hash].css` in its directory, for a server-rendered page to link (`data-mariner-css="{app}"`); its code still injects the CSS, except on a page with that link.

### Server Modules (`ssr: true`)

An app built with `ssr: true` (experimental) has a second build, run first in its build task: its server module, `server-[hash].mjs` in its directory, one self-contained ES module (everything bundled) whose navigator has `render`. See [Server Rendering](./ssr-apps#ssr-true-and-the-server-build). The report's sizes leave it out (no page loads it), and `sail serve` answers 404 for it.

### Prerendered HTML (`--prerender`)

`sail build --prerender` (experimental) renders each app built with `ssr: true` and writes its HTML beside its code, `{app}/prerendered/{name}.html`, with the same as data in `{name}.json`. A page includes the file, and needs no server that renders. The last step of the build, after the releases: a release keeps its own copy, so `sail rollback` and `sail promote` put it back. See [Prerendering](./prerendering).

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

The shared dependencies are rebuilt, and the whole dist dir linked, for every app in `dist/`, not just the one built: see [Building Some Apps](./shared-dependencies#building-some-apps). When apps are built in separate jobs and merged afterwards, run [`sail link`](#sail-link) on the merged directory ([`sail map`](./import-maps#sail-map) with `--import-map`).

### `breaking-export`

A build of some apps compares, after the link step, what every app of the dist dir imports from the others with what they export (as [`sail check`](./check) does). When an app it built no longer exports a name another app imports, that app gets a `breaking-export` warning (`no longer exports useCounter, which app1 imports (sail check)`); when an app it built imports a name another app does not export, the importer gets it. It is a warning, not a failure: the other app may be rebuilt next. Before a deploy, run `sail check --against` the deployed apps.

An app it built whose [Lighthouse](./lighthouse) beacon definition a page with another app of the dir (or its canary) would refuse gets a `lighthouse-owner` warning (`defines the Lighthouse beacon "cart" with other owners than app1: on a page with both, the second definition is refused (sail check)`), and one that calls an action a definer lacks, or defines a beacon without an action another app calls, a `lighthouse-action` warning (`calls empty() of the Lighthouse beacon "cart", which app1 defines without it: on a page with both the call does nothing (sail check)`): `sail check` fails on both. A definition whose `initial` is no JSON literal gets `lighthouse-initial` (the import maps cannot carry it: until the app has loaded, the page reads `undefined`). An app it built whose routes match the same URLs as another app's gets `helm-conflict`; one that owns a query key another app owns too gets `helm-query`; a link by name that breaks (a route that is not there, a param missing, a param that holds something else now) gets `helm-link`, on the linking app or on the target it built (`has no route order, which def-app links to (sail check)`). See [Helm](./check#helm).

With [`--types`](#declarations-types), the same holds for types: an app it built that changed the type of a name another app imports, or a navigator's props, gets a `breaking-type` warning (`changed the type of formatPrice, which app1 imports (sail check --types): Type '…' is not assignable to type '…'.`), and an app it built that was built against another type than the one the provider has gets it (`imports formatPrice from navigator:shared, whose type in shared is another …`).

## Root Base Path

Use `--rootBase` to serve everything under a path:

```bash
sail build --all --rootBase microfrontends
```

This affects:

- Output directory: `dist/microfrontends/{appname}/`
- Cross-app import URLs: `/microfrontends/shared/navigator.js`
- Shared dependency URLs: `/microfrontends/_shared/vue@3/index-muxI2Ppv.js`
- The island runtime: `dist/microfrontends/mariner-island.js`, whose islands find the apps under `/microfrontends/`
- Asset paths in the built output

Slashes around the value are ignored: `/microfrontends/` is the same as `microfrontends`. Pass the same `--rootBase` to `sail serve`, `sail link` and `sail map`.

## Public URL

`--public-url` sets the origin the files are served from:

```bash
sail build --all --public-url https://cdn.example.com
```

It makes the asset URLs in CSS absolute, so styles work on pages of another origin, and with `--import-map` the [import map's](./import-maps#serving-from-another-origin) URLs too. JavaScript and its imports keep their URLs: they resolve against the module, wherever the page is.

`sail map --public-url` rewrites only the map. To change the CSS asset URLs, build again.

## Build + Serve Workflow

For production deployments with dynamic cargo:

```bash
# 1. Build all apps, with per-request cargo for the apps that set no cargo.mode
sail build --all --cargo runtime

# 2. Deploy the dist/ directory
# 3. Start the production server
sail serve --port 4200 --dist ./dist
```

See [Serve Mode](./serve-mode) for details on the production server.
