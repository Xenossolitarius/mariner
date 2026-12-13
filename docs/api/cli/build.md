# sail build

`sail build` builds your apps for production, into files any web server can send. Run it before a deploy, locally or in CI.

```bash
sail build --all                      # every app, into dist/
sail build -n app1 --release v1.4.0   # one app, as a named release
sail build --all --json > build.json  # with a report, for CI
```

A page then loads an app with `<script type="module" src="/app1/navigator.js">` or an [island tag](../../guide/islands). [Building for Production](../../guide/building) is the guide.

## Options

```bash
sail build [options]
```

| Option and variable                       | What it does                                                                                                                    | Default                             |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `--cargo <mode>`<br>`SAIL_CARGO`          | How apps get their data from the server when their config does not say: the [cargo mode](#cargo-mode)                           | `build`                             |
| `--public-url <url>`<br>`SAIL_PUBLIC_URL` | The [origin of the files](#public-url), when it is not the page's (`https://cdn.example.com`)                                   | none                                |
| `--release <id>`<br>`SAIL_RELEASE`        | The name of the [release](#releases) this build records for each app                                                            | the time + a hash                   |
| `--no-promote`                            | Record the releases, and leave the live ones live                                                                               | made live                           |
| `--no-release`                            | Record no release. `sail rollback` cannot come back to this build                                                               | recorded                            |
| `--json`                                  | Print a [report as JSON](#json-report)                                                                                          | off                                 |
| `-t, --threads <n>`<br>`SAIL_THREADS`     | How many apps build at once                                                                                                     | [half the cores](./#worker-threads) |
| `--types`                                 | Write each TypeScript app's [declarations](#declarations) too, for `sail check --types`                                         | off                                 |
| `--import-map`                            | Write pointers and an [import map](#with-import-map) instead of linking the files                                               | off                                 |
| `--overrides`                             | Let testers pick a release with `?mariner=` in a page's URL ([overrides](../../guide/releases#overrides)). For a staging server | off                                 |
| `--overlay`                               | Write `mariner-overlay.js`, so pages can open [the overlay](../../guide/building#the-overlay-on-a-build). For a staging server  | off                                 |
| `--prerender`                             | Write the [HTML](#prerendering) of each app that renders on the server (experimental)                                           | off                                 |
| `--prerender-base <path>`                 | With `--prerender`: the path the pages are under (`/shop`), for apps with routes                                                | `''`                                |

It also takes the [common options](./#common-options): `--all`, `--navigator`, `--fleet`, `--mode`, `--rootBase`, `--dist` and `--yes`.

## Output

```
dist/{rootBase}/
  app1/
    navigator.js             # what a page loads
    mariner-manifest.json    # its files, imports and release
    cargo.mjs                # only for runtime and inline cargo
    prerendered/             # --prerender: its HTML
    navigator-[hash].d.ts    # --types: its declarations
    .vite/manifest.json      # Vite's own list of assets
  _shared/                   # the shared packages
  _releases/                 # the releases
  importmap.js               # the apps by name
  mariner-island.js          # the runtime of the island tag
```

`navigator.js` keeps its URL from build to build, and the files it loads have a hash in their name. Last, the build links the directory: each import of a shared package names the file it is in, such as `_shared/vue@3/index-[hash].js`. So one script tag loads an app and all it needs, with no import map.

[Build Output](../../guide/building#build-output) explains each file, and [Shared Dependencies](../../guide/shared-dependencies) the packages. The [island runtime](../../guide/islands#the-runtime) is written even when an app failed, with its record `mariner-island.json` and a copy under a hashed name, `mariner-island-[hash].js`, with its source map.

## Progress

In a terminal you see the builds that run, then a row per app with the size of its `navigator.js`, the gzip size and the time. Without one, each app is a plain line on stdout, and warnings and failures go to stderr.

- **`✔`** built
- **`▲`** built, with [warnings](#warnings) under the row
- **`✖`** failed, with its output under the row

An app that fails does not stop the others. The shared packages are not built then (the directory keeps the last ones) and neither is an `--import-map` map, but the apps that did build are linked. The build exits with code `1`. Warnings alone exit with `0`.

A shared fleet is one build, so its time is there once, under its apps. An app with `ssr: true` (experimental) has its server module at the end of its row: `ssr server-Bzonz9WV.mjs 208 kB`. See [Progress and Summary](../../guide/building#progress-and-summary).

## Cargo Mode

An app's [cargo](../../guide/cargo) is its data from the server, which its code reads with `useCargo()`. The cargo mode says when that data is made. An app sets it in its `mariner.config` (`cargo: { mode: 'runtime' }`). `--cargo` is for the apps that set none.

| Mode                  | When the cargo runs              | Where `useCargo()` reads it                                                      | Needs                                                         |
| --------------------- | -------------------------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `build`               | Once, in the build               | The app's code                                                                   | Nothing                                                       |
| `runtime`             | On every request                 | `/{rootBase}/{app}/cargo-data.js`                                                | [`sail serve`](./serve). A static host has no `cargo-data.js` |
| `inline`              | On every request                 | The first line of `navigator.js`, `const __MARINER_CARGO__=…;` (`null` as built) | `sail serve`. A static host gives `null`                      |
| `page` (experimental) | Never: your backend has the data | The page: a render call's `cargo`, or the script the backend embeds, else `null` | [A backend that sends it](../../guide/ssr-cargo)              |

Only `runtime` and `inline` write a `cargo.mjs`. With `page`, a `cargo.ts` is sample data for `sail dev`, and `cargo-data.js` is a `404`.

The build names the apps that need more than files: `cargo per request on sail serve: pricing (inline), app1 (runtime)`, and `cargo from the page: account (a render call's cargo, or the script the backend embeds; else null)`. A config with another `cargo.mode` fails that app's build.

[Cargo Modes](../../guide/cargo#cargo-modes) helps you choose.

## Public URL

When the files are on another origin than the pages, such as a CDN, name it:

```bash
sail build --all --public-url https://cdn.example.com
```

The URLs of images and fonts in your CSS, and those of the `--import-map` map, then start with it. JavaScript needs nothing: its URLs follow the file they are in. The value is an origin only, as a path goes in `--rootBase`. Anything else fails before the build starts.

## Releases

Every build records a [release](../../guide/releases) of each app it builds, in `{dist}/{rootBase}/_releases/`, and makes it live. [`sail rollback`](./releases#sail-rollback) can then go back to it. A build whose output is the same as the live release records none, unless `--release` names one.

```bash
# For testers: the live release stays live
sail build -n app1 --release pr-123 --no-promote
```

An id is made of letters, digits, `.`, `_` and `-`, such as a git sha or `pr-123`. See [Building Without Going Live](../../guide/releases#building-without-going-live).

## JSON Report

```bash
sail build --all --json > build.json
```

The report is the only thing on stdout: the apps with their sizes, files, times and warnings, the shared packages, the link step, the import map and the totals. The progress goes to stderr. The exit code is the same as without `--json`.

[Building: JSON Report](../../guide/building#json-report) has every field. Its TypeScript type is `BuildReport` from `mariner-fe`.

## Advanced

### Warnings

A warning is listed under its app and has a code in the JSON report. [What Each Warning Means](../../guide/building#what-each-warning-means) has them all. These come from comparing the apps of the directory with each other, as [`sail check`](./check) does:

| Code                 | What is wrong                                                                                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `breaking-export`    | An app no longer exports a name another app (or its canary) imports, or imports a name another app does not export                          |
| `breaking-type`      | With `--types`: the type of such a name, or of a navigator's props, changed                                                                 |
| `lighthouse-owner`   | A page would refuse a [Lighthouse](../../guide/lighthouse) beacon (shared state) that this app defines, as another app defines it otherwise |
| `lighthouse-action`  | An action of a beacon is called that an app defining it does not have                                                                       |
| `lighthouse-initial` | A beacon's `initial` is no JSON literal                                                                                                     |
| `helm-conflict`      | Two apps have routes for the same URL ([Helm](../../guide/helm#sail-check-and-the-build))                                                   |
| `helm-query`         | Two apps own the same query key                                                                                                             |
| `helm-link`          | A link by name to another app's route is broken                                                                                             |
| `helm-table`         | The build could not read an app's routes                                                                                                    |
| `helm-pattern`       | A route that a pattern cannot say: it is skipped or loosened                                                                                |

`island` is for the island runtime: it could not be written, or an app of the directory was built by a newer mariner-fe than the runtime there. Missing navigators and shared packages are warnings too, and so is an app whose declared range does not accept the shared version.

### Declarations

`--types` writes each TypeScript app's declarations (`navigator-[hash].d.ts`), and those of the apps it was built against (`imports-[hash].d.ts`). The manifest names them in `types`. The build then compares the types as `sail check --types` does.

It costs a type generation: on the playground, `--all` takes 1.15 s instead of 0.65 s. See [Declarations](../../guide/building#declarations-types) and [Checking Imports Across Apps: Types](../../guide/check#types).

### Prerendering

`--prerender` (experimental) renders each app built with `ssr: true`, once per entry of its config's `ssr: { prerender }`: a list, or a function that gives one. It writes `{app}/prerendered/{name}.html` and `{name}.json`. See [Prerendering](../../guide/prerendering).

- **A render that fails** has no file, and an app whose list fails has none at all. Both make the build exit with code `1`
- **A `prerender` warning** says that there was nothing to render, that an app rendered nothing for a path, or that a build without the option removed an app's earlier HTML
- **`--prerender-base` without `--prerender`** exits with code `1`

### With `--import-map`

`navigator.js` is then a pointer (`export * from "./navigator-[hash].js"`) to the app's code, and each shared package has one too. `importmap.json` and `importmap.js` map the pointers to the hashed files. Nothing requires the map. See [Import Maps](../../guide/import-maps).

Without it, `importmap.js` has only names: `navigator:app1` for `app1/navigator.js`.

### What a Later Command Keeps

The build decides whether the map takes overrides and has the overlay. `sail link`, `sail map`, `sail rollback` and `sail promote` write the map again and keep both as they were. A build without `--overlay` removes a `mariner-overlay.js` that an earlier one wrote.

### Build Modes

How a [fleet](../../guide/fleets) is built depends on its mode:

- **`isolated`**, and apps in no fleet: each app is a build of its own, in a worker thread, several at once. Imports of other apps (`navigator:*`) stay URLs
- **`shared`**: one Vite build for all the fleet's apps. Code they have in common goes in `chunks/`, and their imports of each other are bundled. Imports of apps outside the fleet stay URLs

The shared packages are built after the apps, into `_shared/`. Then the directory is linked. See [Building: Build Modes](../../guide/building#build-modes).

### CSS Handling

An app's CSS is in its JavaScript, and is added to the page when the app loads (`vite-plugin-css-injected-by-js`). An app built with `ssr: true` (experimental) also has it as a file, `style-[hash].css`, for pages rendered on the server. See [CSS Injection](../../guide/building#css-injection).

### Assets

Images and fonts are written as `[name]-[hash].[ext]`, and files under 4 KiB go into the code. What is in `public/` is copied as it is, without a hash. See [Building: Assets](../../guide/building#assets).

### `--ssr` of 2.x

`sail build --ssr` was 2.x's name for `--cargo runtime`. It fails before building and says so (`sail build --ssr is now sail build --cargo runtime.`), as the name is kept for server rendering.
