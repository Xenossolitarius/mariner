# Building for Production

`sail build` turns your apps into plain files in `dist/`. Any static host can serve them, and you can build and deploy one app without touching the others.

```bash
sail build --all
```

<Diagram label="sail build turns the apps catalog and orders into the dist folder. Each app has its own folder there, with its code and a manifest. Beside them are _shared, the packages both apps share, and mariner-island.js, the script behind the island tag.">
  <Flow>
    <div class="m-column">
      <Box kind="catalog" title="catalog" note="your app" />
      <Box kind="orders" title="orders" note="your app" />
    </div>
    <Arrow label="sail build" />
    <div class="m-group">
      <p class="title">dist/</p>
      <div class="m-row">
        <Box kind="catalog" title="catalog/" note="its code and a manifest" />
        <Box kind="orders" title="orders/" note="its code and a manifest" />
      </div>
      <div class="m-row">
        <Box kind="mariner" title="_shared/" note="packages both apps share" />
        <Box kind="mariner" title="mariner-island.js" note="the script behind the tag" />
      </div>
    </div>
  </Flow>
</Diagram>

## One Script Tag

Load `mariner-island.js` once, then put a tag where each app goes:

```html
<script type="module" src="https://mfe.example.com/mariner-island.js"></script>

<mariner-island name="app1"></mariner-island>
```

Or import the app and start it yourself:

```html
<div id="app1"></div>
<script type="module">
  import { navigator } from 'https://mfe.example.com/app1/navigator.js'
  navigator.mount('#app1')
</script>
```

Either way, that one script loads everything the app needs: its own code, the packages it shares and the apps it imports. The page needs no import map. See [Islands](./islands) and [Navigators](./navigators) for what a page can do with each, and [the link step](#navigator-js-and-the-link-step) for how it works.

## Build Output

Each app gets a folder of its own, and what the apps have in common is beside them:

```
dist/
  mariner-island.js           # the script behind <mariner-island>
  importmap.js                # optional: names for the apps
  _shared/                    # packages the apps share by URL
    vue@3/index-muxI2Ppv.js
  _releases/                  # what a rollback needs
  app1/
    navigator.js              # the app's code
    logo-BxK2m9Qa.png         # its images and fonts
    mariner-manifest.json     # what the build holds
  app2/
    ...
```

There are two kinds of files, and your host should cache them differently:

| Files                                                                                  | Serve with                                          |
| -------------------------------------------------------------------------------------- | --------------------------------------------------- |
| With a hash in the name (`index-muxI2Ppv.js`, `logo-BxK2m9Qa.png`)                     | `public, max-age=31536000, immutable`: kept forever |
| With a stable name (`navigator.js`, `mariner-island.js`, `importmap.js`, the manifest) | `no-cache`: the browser asks whether it changed     |

`navigator.js` changes with every build of its app, and that is how a deploy reaches the page: the next load gets the new file. [`sail serve`](./serve-mode#caching) sends these headers for you.

`_shared/` holds only the packages your apps chose to [share](./shared-dependencies). Every other package is in the code of the app that uses it. `_releases/` is there because every build is kept as a [release](./releases), so you can go back to it.

## Building Individual Apps

Name the apps to build, or a [fleet](./fleets) of them:

```bash
sail build --navigator app1
sail build --navigator app1,app2
sail build --fleet shop
```

The other apps in `dist/` stay as they are, so one team can release its app alone. The shared packages are built again and the whole dir is linked, for every app in `dist/`, not only the ones you built ([Building Some Apps](./shared-dependencies#building-some-apps)).

When each app is built in a CI job of its own, merge the outputs into one directory and run [`sail link`](#sail-link) on it. Before a deploy, [`sail check`](./check) tells you whether the new build still fits the apps that are live.

## Root Base Path

Use `--rootBase` when the files are served under a path, not at the root of a domain:

```bash
sail build --all --rootBase microfrontends
```

The files go to `dist/microfrontends/`, and the apps find each other there:

- An app: `dist/microfrontends/{appname}/`
- An app that imports another: `/microfrontends/shared/navigator.js`
- A shared package: `/microfrontends/_shared/vue@3/index-muxI2Ppv.js`
- The island runtime: `dist/microfrontends/mariner-island.js`, whose tags load the apps under `/microfrontends/`
- Images and fonts: the same path

Slashes around the value are ignored: `/microfrontends/` is the same as `microfrontends`. Give `sail serve`, `sail link` and `sail map` the same `--rootBase`, or set it once for all of them in the [fleet config](./fleets).

## Public URL

When the files are on another origin than the page, such as a CDN, say which:

```bash
sail build --all --public-url https://cdn.example.com
```

It makes the image and font URLs in your CSS absolute. JavaScript does not need it: its imports and its asset URLs follow the file they are in, wherever the page is.

With `--import-map` the [import map's](./import-maps#serving-from-another-origin) URLs become absolute too. `sail map --public-url` rewrites only the map: to change the URLs in the CSS, build again.

## Fresh Data on Every Request

An app's server data is its [cargo](./cargo). By default the cargo runs once, during the build, and its data is part of the code. When the data must be fresh on every page load, build for that and let `sail serve` run the cargo:

```bash
# 1. Build all apps, with per-request cargo for the apps that set no cargo.mode
sail build --all --cargo runtime

# 2. Deploy the dist/ directory
# 3. Start the production server
sail serve --port 4200 --dist ./dist
```

An app can choose for itself with `cargo: { mode: 'runtime' }` in its `mariner.config`. `sail build` names the apps that need `sail serve`: on a static host a `runtime` app does not load. See [Serve Mode](./serve-mode) for the server, and [Cargo Modes](#cargo-modes) below for what the build writes.

## Assets

Import an image, a font or a sound, or name it in your CSS, and the build takes care of the rest:

```
src/logo.png  →  dist/app1/logo-BxK2m9Qa.png
```

- **Imported files** get a hash in their name: `[name]-[hash].[ext]`. Files under 4 KiB go into the code as data URLs (Vite's `build.assetsInlineLimit`).
- **`public/` files** are copied as they are, without a hash. Serve them with `no-cache`, as [`sail serve`](./serve-mode#caching) does.
- **CSS** is in the app's JavaScript: when the app loads, it adds its own `<style>`. There is no CSS file to link ([why](#css-injection)).

Your app runs on pages of other origins and paths, so its asset URLs cannot depend on the page:

- **From JavaScript**, a URL is relative to the module that uses it: `new URL('logo-BxK2m9Qa.png', import.meta.url)`. It points at the app's own server wherever the page is.
- **From CSS**, the URL is `/{rootBase}/{app}/logo-BxK2m9Qa.png`. The CSS is part of the page, so on a page of another origin these URLs need [`--public-url`](#public-url).

## Progress and Summary

In a terminal you see each app while it builds, then a row for each with the size of its `navigator.js`, the size gzipped and the time it took:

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

- **✔** built
- **▲** built with warnings, listed under the row ([what each means](#what-each-warning-means))
- **✖** failed, with the build's output and its error under the row

An app that fails does not stop the others. The exit code is `1` when anything failed, and `0` when there were only warnings.

## In CI

Where there is no terminal, the same build prints one plain line per app. For a size budget or a dashboard, ask for the report as JSON:

```bash
sail build --all --json > build.json
sail build --all --json | jq '.apps[] | {name, gzip: .entry.gzip}'
```

`--json` prints the report on stdout and nothing else there. The exit code is `1` when something failed, as without it. Every field is in [JSON Report](#json-report), and what to run between the build and the deploy is in [Checking Imports Across Apps](./check#in-ci).

## Advanced

### `navigator.js` and the Link Step

`navigator.js` is the app's code:

```js
// dist/app1/navigator.js (simplified)
import { ref } from '/_shared/vue@3/index-muxI2Ppv.js' // a shared dependency, by its hashed module
import { pinia } from '/shared/navigator.js' // another app, by its navigator.js
export const navigator = { mount(target, props) { ... } } // returns { update, unmount }
export const cargo = { greeting: 'Hello' } // cargo data in the code (cargo mode build)
```

So one import loads everything app1 links: its chunks, the shared packages it uses by their hashed URLs, and the apps it imports, which are code too. The browser fetches no file that only points at another one.

An app is first built with the shared packages' stable URLs (`/_shared/vue@3/index.js`). Once the shared dependencies are built, the **link step** goes through the whole dist dir, not only the apps this build made:

1. Rolldown's parser finds every import in every app module, shared fleet chunk and shared package: static imports, re-exports, and `import()` of a string.
2. Each import of a shared package is rewritten to name its content-hashed module.
3. Shared packages are linked to each other the same way (pinia → vue, react-dom → react), each after the ones it imports. A module whose imports changed gets a new hash, and the modules that import it name the new one.
4. Each manifest records what was pinned (`pins`), so linking again after a package was rebuilt finds those imports. Linking a linked dir changes nothing.

Apps are never pinned to each other: `/shared/navigator.js` stays as it is. A page loads one copy of each app's module whichever apps import it, and a new build of an app reaches every app that imports it.

Caching follows. `navigator.js` and `mariner-island.js` keep their names and change with a build, so they are `no-cache`. Everything else the build writes is content-hashed and can be cached forever: chunks, assets, every module of `_shared/`, `mariner-island-[hash].js`.

### What Linking Means for Deployments

- **An app goes live by its `navigator.js`.** A new build of an app changes that file. Host pages and the apps that import it load the new one on their next load, without a change. The build before stays in the dir as a [release](./releases): `sail rollback` puts it back.
- **Content-hashed files stay.** A build does not delete what an earlier one wrote, as a page or a release may still load it. `sail link --prune` deletes what nothing kept needs.
- **Shared packages are pinned.** Building `_shared/` again (a new version installed, an app that starts sharing a package or a subpath) gives its modules new hashes, and every module that imports them must name the new ones. `sail build` relinks the whole dist dir every time, the apps it did not build included. For a dist dir merged from separate builds, run [`sail link`](#sail-link).
- **Apps on one page should come from one linked dir.** Two apps share a package's instance (one Vue, one React, one store) only when they import the same hashed module. Apps built and linked separately, then put on one page, can load two copies of a singleton: link them together.
- **Packages that import each other** in a cycle keep the stable URL on those imports, as a hash cannot name its own. The link step writes the pointers those imports need and warns (`link-cycle`).

### `sail link`

`sail build` links what it writes. When apps are built in separate jobs and their outputs merged into one directory, link the merged directory:

```bash
sail link --dist dist --rootBase mfe
```

- It indexes `_shared/` again from each package's `mariner-package.json`, since merging overwrote `_shared/mariner-shared.json`.
- It links everything in the directory, the [releases](./releases) it keeps included.
- It writes the release index and the names-only `importmap.js` again.

It fails (exit code 1) and writes nothing when an app imports a navigator or a shared module the directory does not have. It warns when a shared version is outside the range an app declares. A second run says `nothing to change`.

`sail link --prune` then deletes what nothing kept needs: old releases (past `--keep`, default 5 per app, and `--grace`, default `7d`) and the files only they or earlier builds loaded. `--dry-run` lists it and `--json` prints the plan. It never touches host pages, static files or anything Mariner did not write. See [Pruning](./releases#pruning).

The island runtime is not linked, as no app imports it. Each merged build brought its own `mariner-island-[hash].js`. `sail link` makes the newest of them (or the running `mariner-fe`'s, when that is newer) the dir's `mariner-island.js` and record, then warns about apps built by a newer mariner-fe than that ([Versions](./islands#versions)).

### Import Map Mode

`sail build --import-map` links the other way. Every app's `navigator.js` is a one-line **pointer** to a content-hashed module, every shared package has a pointer too (`/_shared/vue@3/index.js`), and the code imports the pointers. An [import map](./import-maps) (`importmap.json`, `importmap.js`) maps each pointer to its hashed module.

```js
// dist/app1/navigator.js
export * from './navigator-YLv4Hknz.js'
```

Pick it when you want:

- **Live pointers everywhere**: a new build of a shared package reaches every app on the next load, with no relinking
- **The map's names and integrity**: `import('navigator:app1')`, and the browser checking every module against its sha384

The cost is a pointer request per app and per shared entry on pages without the map.

There is no environment variable for `--import-map`, because it changes what the build writes. A dist dir holds one kind: a linked build replaces the import map an `--import-map` build left with its [names-only map](./import-maps#the-names-only-map-of-a-linked-build) (with a warning), and an `--import-map` build points what a linked build pinned back at the pointers.

### Cargo Modes

Each app's [cargo](./cargo) is delivered by its **cargo mode**. An app sets it in its `mariner.config` (`cargo: { mode: 'inline' }`), and `--cargo <mode>` (`SAIL_CARGO`) is the mode of the apps that set none:

| Mode                  | When the cargo runs                      | What the build writes                                                                                                     |
| --------------------- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `build` (default)     | Once, in the build                       | The data in the code                                                                                                      |
| `runtime`             | On every request, by `sail serve`        | `cargo.mjs`. `useCargo()` reads the default export of `/{rootBase}/{app}/cargo-data.js`, a module the navigator imports   |
| `inline`              | On every request, by `sail serve`        | `cargo.mjs`. `navigator.js` starts with `const __MARINER_CARGO__=/*mariner:cargo*/null;`, the constant `useCargo()` reads |
| `page` (experimental) | Not in a build: the page brings the data | Neither. The backend gives the data in its [render call](./ssr-cargo) or in the page                                      |

Use `build` when the data is known at deploy time, or when the build goes to a static host. Use `runtime` or `inline` when it changes between page loads (time-sensitive data, feature flags). See [Cargo Modes](./cargo#cargo-modes) for what each costs.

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

- **`cargo.mjs`** is server code in one file. The packages it imports are inside, in their Node builds, and only Node's own modules are left as imports ([Using npm Packages](./cargo#using-npm-packages)).
- **`cargo-data.js` is not a file in `dist/`.** [`sail serve`](./serve-mode) answers it by running `cargo.mjs` for each request, so the navigator's code is the same for everyone and caches like any build. It keeps its stable URL: the link step never pins it.
- **An `inline` app's `navigator.js`** is answered with the request's data in place of the marker, and never cached. It has no integrity, in the manifest or in the import maps, and with `--import-map` it keeps its code (no pointer).
- **On a static host**, `runtime` apps do not load and `inline` cargo is `null`. `sail build` names the apps that need `sail serve`: `cargo per request on sail serve: pricing (inline), app1 (runtime)`.

`--ssr`, 2.x's name for `--cargo runtime`, fails and says so: the name is kept for server rendering.

### Build Modes

A [fleet](./fleets) is built in one of two modes: each app on its own (`isolated`, the default), or all of them together (`shared`).

#### Isolated Build (Default)

Each app is built from its own `mariner.config.ts`, several at a time on [worker threads](#worker-pool).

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

What happens, in order:

1. Discover and select apps
2. Create a worker pool (default: half of the CPU cores, at most 4)
3. Send each app to a worker thread
4. Each worker loads the app's `mariner.config.ts` and runs a Vite build
5. Output lands in `dist/{appname}/`
6. Shared dependencies are built into `dist/_shared/`
7. The [link step](#navigator-js-and-the-link-step) points every import of a shared package, in the whole dist dir, at its hashed module (with `--import-map`: the import map is written instead)
8. The [island](./islands) runtime is written as `dist/mariner-island.js`, with both kinds of links (a failure is a warning: the apps work without it)

Plugins applied to each app:

1. User plugins from `mariner.config.ts`
2. `cssInjectedByJs`: inlines CSS into the JS bundle
3. Shared dependencies: rewrites imports of the packages in `shared` to `/_shared/` URLs
4. `resolveVirtualNavigators`: rewrites `navigator:*` imports to external URLs
5. `resolveCargo`: resolves `useCargo()` to the app's cargo, as its [cargo mode](./cargo#cargo-modes) delivers it (the data, `cargo-data.js`, or the inline constant)
6. `buildAssetUrls`: sets `base` to `/{rootBase}/{app}/`; asset URLs from JavaScript are relative to the module
7. Navigator output: writes `mariner-manifest.json` (with `--import-map`, first splits the entry into a pointer and a hashed module)

#### Shared Fleet Build

When a fleet has `mode: 'shared'`, all its apps are one Vite build with several entry points. Code they have in common goes into chunks, so the fleet's apps are smaller together and the browser caches what they share.

```bash
sail build --fleet shared-vue
```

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

Shared chunks only serve the apps of one fleet. To share a dependency across fleets and independently built apps, use [`shared`](./shared-dependencies).

What happens, in order:

1. Find the common root directory of all fleet apps
2. Merge all app configs (plugins deduped by name, externals and `shared` combined)
3. Build with multiple entries: `{ 'app1/navigator': '...', 'app2/navigator': '...' }`
4. Rolldown moves the code they have in common into chunks

Plugins applied:

1. Merged user plugins (deduped)
2. `cssInjectedByJs`
3. Shared dependencies (merged `shared` of the fleet's apps)
4. `resolveVirtualNavigatorsFleet`: navigators of the same fleet resolved to files (bundled together), other fleets' stay external
5. `public/` files: a root-relative URL (`/vite.svg`) resolves to the importing app's `public/` dir
6. `resolveCargo`
7. `buildAssetUrls`: sets `base` to `/{rootBase}/`
8. Navigator output (a manifest per app; with `--import-map`, a pointer and a hashed module per app too)

An app of the fleet imports another by its `navigator.js` (`../shared/navigator.js`), like an app of another build: each app keeps one module, whoever imports it. The fleet's chunks are linked with the rest of the dist dir.

### Worker Pool

Apps are built in parallel on worker threads, and types are generated on them too. `-t, --threads <n>` sets how many:

```bash
# Use 8 threads for a large workspace
sail build --all --threads 8
```

The default is `Math.min(Math.floor(os.cpus().length / 2), 4)`: half of the CPU cores, at most 4. There are never more threads than apps built on their own (a shared fleet is one build in the main thread).

Workers are `node:worker_threads` that run bundled build scripts. Each one takes the next app when it is idle, in order (FIFO), and gets its task (the app's config and the build's options) as JSON, with circular references removed.

### The Island Runtime

Every build writes the [`<mariner-island>`](./islands) runtime at the root of the dist dir, with both kinds of links:

| File                           | What                                                                                                                                                                  |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mariner-island.js`            | The runtime, minified (about 8 kB, 3.3 kB gzipped), its first line naming the mariner-fe that built it; revalidated (a stable URL)                                    |
| `mariner-island-[hash].js`     | The same bytes under a content-hashed name: cache it forever                                                                                                          |
| `mariner-island-[hash].js.map` | Its sourcemap (both files end with `//# sourceMappingURL=` it), to the readable source                                                                                |
| `mariner-island.json`          | The record: `{ version, mariner, file, integrity, map }`, what a server reads to write the hashed tag; every `importmap.js` carries it as `window.__MARINER__.island` |

The package entry `mariner-fe/island` stays readable: a bundler that imports it minifies it with the rest. `sail dev` serves that readable file.

A build keeps the copies it replaces, as a cached page may ask for one. `sail link --prune` deletes them after the grace period. See [The Stable Name or the Hashed One](./islands#the-stable-name-or-the-hashed-one) and [Versions](./islands#versions).

### The Overlay on a Build

`sail build --overlay` gives a build the [overlay](./dev-server#on-a-build) `sail dev` has. Use it for a staging or preview deployment.

It writes `mariner-overlay.js` at the root of the dist dir, and an `importmap.js` that opens it with <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> or `?mariner-overlay`. On a build the overlay shows each app's releases (live, canary, the newest ten, the one the page runs) in place of the cargo, with the islands, errors and measures.

It is off by default and decided at build time, not by a URL. A build without `--overlay` removes a `mariner-overlay.js` an earlier one wrote, and its map has no shortcut.

The choice is kept in the map's `// mariner-overlay: on` line, as `--overrides` is. `sail link`, `sail map`, `sail rollback`, `sail promote` and `sail link --prune` keep it when they write the map again, and `--overlay` / `--no-overlay` on `sail link` and `sail map` change it. `sail serve` writes the line per request, with the releases it has then.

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

| Field        | Meaning                                                                                                                                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `entry`      | The navigator module: `navigator.js`, or `navigator-[hash].js` with `--import-map` (an `inline` cargo app: `navigator.js` in both)                                                                                                             |
| `pointer`    | `--import-map` only: the stable `navigator.js` that re-exports `entry`                                                                                                                                                                         |
| `exports`    | Names the navigator exports                                                                                                                                                                                                                    |
| `files`      | Every immutable (content-hashed) file of the app: chunks and assets, and `entry` when it is hashed                                                                                                                                             |
| `integrity`  | sha384 of every JavaScript module: `entry` (not for `inline` cargo: it changes per request) and the modules in `files`                                                                                                                         |
| `navigators` | Other apps this one imports, statically or lazily                                                                                                                                                                                              |
| `imports`    | What it imports from each of them: app → names (`*`: a namespace import, `export *` or `import()`), what [`sail check`](./check) compares with their `exports`                                                                                 |
| `shared`     | Dependencies loaded from `/_shared/`, with the range declared and version built (`mariner-fe@3` for [Lighthouse](./lighthouse#how-it-loads)'s core, when the app uses it)                                                                      |
| `cargo`      | The [cargo mode](./cargo#cargo-modes): `build`, `runtime`, `inline` or `page` (the app's `cargo.mode`, else `--cargo`), or `null` (no `cargo.ts`, and no `page` mode)                                                                          |
| `links`      | `pinned` (linked, the default) or `pointer` (`--import-map`)                                                                                                                                                                                   |
| `pins`       | What the link step pinned in the app's modules: each stable `_shared` URL → the hashed URL imported instead                                                                                                                                    |
| `lighthouse` | What the app does with [Lighthouse](./lighthouse), [below](#what-the-manifest-says-of-lighthouse-and-helm). Absent when it does nothing with it                                                                                                |
| `helm`       | The app's routes and links for [Helm](./helm), [below](#what-the-manifest-says-of-lighthouse-and-helm). Absent when it declares no route and links to none                                                                                     |
| `release`    | The [release](./releases) that is live: `{ id, at }` (none with `--no-release`)                                                                                                                                                                |
| `ssr`        | Only for an app built with `ssr: true` ([server rendering](./server-rendering), experimental): `{ server, css }`, its server module (`server-[hash].mjs`, which servers answer 404 for) and its CSS file (`style-[hash].css`), both in `files` |
| `mariner`    | The mariner-fe version that built the app (compared with the [island runtime's](./islands#versions))                                                                                                                                           |

Paths are relative to the app's directory; chunks of a shared fleet start with `../chunks/`.

Every build also produces Vite's standard `.vite/manifest.json`.

#### What the Manifest Says of Lighthouse and Helm

[`sail check`](./check) reads both to tell whether two apps fit together. [Its page](./check#lighthouse) has an example of each.

`lighthouse` is `{ defines, reads, calls, emits, listens }`:

- `defines`: `{ key, owners, actions, literal, initial?, persist? }` per beacon. `initial` is the value the import maps carry, and `persist: true` marks a persisted beacon.
- `reads`, `emits`, `listens`: beacon keys and event names
- `calls`: `{ key, action }`
- `dynamic: true` when a key could not be read

`helm` is `{ tables: [{ kind, file, base?, routes, issues? }], unread?, links? }`, as the build [read them](./helm#sail-check-and-the-build):

- `kind`: `vue-router`, `react-router` or `defineRoutes`
- `links`: `{ targets: [{ to, params }], dynamic? }`. `params: null` is a route the app follows or names without params.

### CSS Injection

Mariner uses `vite-plugin-css-injected-by-js` to put all CSS into the navigator bundle. There are **no separate CSS files** in the build output. When the navigator loads, it creates `<style>` elements and appends them to the document, with the page's nonce under a [Content Security Policy](./csp). An error adding them is logged, never thrown.

- One module per app to load
- No flash of unstyled content: styles load with the code
- No CSS to set up in the host page

An app built with [`ssr: true`](./ssr-apps#the-css-file) (experimental) also gets its CSS as a file, `style-[hash].css` in its directory, for a server-rendered page to link (`data-mariner-css="{app}"`). Its code still injects the CSS, except on a page with that link.

### Server Modules (`ssr: true`)

An app built with `ssr: true` (experimental) has a second build, run first in its build task: its **server module**, `server-[hash].mjs` in its directory. It is one self-contained ES module with everything bundled, whose navigator has `render`. See [Server Rendering](./ssr-apps#ssr-true-and-the-server-build).

No page loads it: the report's sizes leave it out, and `sail serve` answers 404 for it.

### Prerendered HTML (`--prerender`)

`sail build --prerender` (experimental) renders each app built with `ssr: true` and writes its HTML beside its code, `{app}/prerendered/{name}.html`, with the same as data in `{name}.json`. A page includes the file, and needs no server that renders. See [Prerendering](./prerendering).

It is the last step of the build, after the releases. A release keeps its own copy, so `sail rollback` and `sail promote` put it back.

### Declarations (`--types`)

`sail build --types` also writes each TypeScript app's declarations into its directory, for [`sail check --types`](./check#types):

| File                    | What it is                                                                                                                                                                      |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `navigator-[hash].d.ts` | The app's own declarations: what [`sail generate`](./type-generation) writes for it, `.vue` props included                                                                      |
| `imports-[hash].d.ts`   | The apps it imports, and the ones its types or theirs come from, as it was built against them: their `declare module 'navigator:…'` blocks, as `.mariner/mariner.d.ts` has them |

The manifest names them in `types` (`{ file, against: { file, apps } }`) and in `files`. So each release keeps its own, `sail link --prune` keeps them while a release lists them, and `sail serve` sends them as immutable. No page loads them, and the build report's sizes leave them out. A JavaScript app gets none. An app whose declarations fail gets a `types` warning, and the build goes on.

They come from type generation run during the build, for two groups of apps: the TypeScript apps built, and the TypeScript apps of the workspace they import or take types from. The second group is generated whether it is built now or not, because what the importer was built against is the workspace's source. An app no built app imports, found only in their types, takes a second round.

Then the build compares the types as `sail check --types` does, and warns `breaking-type` ([below](#breaking-export)).

It is opt-in because it costs a type generation. On the playground (7 TypeScript apps, 3 of them with `.vue` props read by Golar; an Apple M5, 4 threads, warm):

| Build                | Without `--types` | With `--types` | Declarations step                       |
| -------------------- | ----------------- | -------------- | --------------------------------------- |
| `sail build --all`   | 0.63–0.68 s       | 1.12–1.16 s    | 0.42–0.48 s                             |
| `sail build -n app1` | 0.29 s            | 0.59 s         | 0.25 s (app1 and the 2 apps it imports) |

`sail check --types` on that dir then takes 0.17 s (8 names of 5 pairs).

### The Rows in Detail

The live list shows each running build with its time and the last lines of its Vite output, and the apps still waiting for a thread. An app's row comes once the link step has run, so its size is the linked one, as `--json` reports it. An app that fails gets its row at once.

- **The size** is that of the app's entry module, what a page loads first: `navigator.js` as linked, or `navigator-[hash].js` with `--import-map`.
- **The time** is how long its build took, without the time it waited for a thread.
- **The apps of a [shared fleet](#shared-fleet-build)** are one build. Their rows name the fleet, and the fleet's time is on one line under them:

```
│  ✔ app1           6.54 kB  gz  3.06 kB            shared-vue
│  ✔ app2           9.14 kB  gz  3.66 kB            shared-vue
│    shared-vue: one Vite build for 2 apps · 412 ms
```

- **The releases line** says which [release](./releases) each app got: `released: v1.4.0 of 8 apps` with `--release v1.4.0`, or `3 apps unchanged` for apps whose output is the live release's. `--no-promote` keeps the live one live, and `--no-release` records none.
- **An app with `ssr: true`** (experimental) has its server module at the end of its row: `ssr server-Bzonz9WV.mjs 208 kB`.

A failed build keeps its output and its error under its row:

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

Every other app is still built. Then the shared dependencies are skipped (the dist dir keeps the last ones), and the link step runs, so the apps that did build import the shared packages the dir has. With `--import-map`, the import map is skipped too. The exit code is `1` when an app, the shared dependencies, the link step or the import map failed.

### What Each Warning Means

A warning is listed under the app's row (▲), and has its code in the [JSON report](#json-report). One that no single app is responsible for gets a row of its own, `▲ shared-vue: …`: a shared fleet's, the shared dependencies', or the dist dir's.

| Code                                       | What it says                                                                                                                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `vite`                                     | A warning of Vite or a plugin, naming the app                                                                                                                                                                |
| `cargo`                                    | The app's [cargo](./cargo) failed, so `useCargo()` returns `null`                                                                                                                                            |
| `shared-range`                             | A shared version is outside the range the app declares                                                                                                                                                       |
| `missing-navigator`, `missing-shared`      | The app imports an app or a shared package the dist dir does not have                                                                                                                                        |
| `missing-file`                             | A file the app's `mariner-manifest.json` lists is gone from the dist dir: build that app again                                                                                                               |
| `breaking-export`, `breaking-type`         | Two apps of the dir no longer fit together: a name that is gone, or (with `--types`) a name of another type ([below](#breaking-export))                                                                      |
| `lighthouse-owner`, `lighthouse-action`    | A page with this app and another would refuse a [Lighthouse](./lighthouse#ownership) beacon, or an action call ([below](#breaking-export))                                                                   |
| `lighthouse-initial`                       | A beacon's `initial` is no JSON literal, so the import maps cannot carry it. Until the app has loaded, the page reads `undefined`                                                                            |
| `helm-table`, `helm-pattern`               | Routes of the app's router the build could not read, or a pattern cannot say ([Helm](./helm#sail-check-and-the-build))                                                                                       |
| `helm-conflict`, `helm-query`, `helm-link` | Two apps on one URL, two owners of one query key, or a link to a route that does not fit ([below](#breaking-export))                                                                                         |
| `types`                                    | With `--types`: the app's declarations could not be written                                                                                                                                                  |
| `ssr-cargo`, `prerender`                   | [Server rendering](./server-rendering) (experimental): `useCargo()` called outside a function in an app with per-request cargo, or prerendered HTML that this build took away or that is older than the code |
| `link-cycle`                               | Shared packages import each other, so those imports keep a stable URL                                                                                                                                        |
| `import-map`, `import-map-removed`         | The names-only `importmap.js` could not be written, or the map an `--import-map` build left was replaced                                                                                                     |
| `island`                                   | `source` `mariner-island.js`: the [island runtime](./islands#the-runtime) could not be written, or an app of the dist dir was built by a newer mariner-fe than its runtime ([Versions](./islands#versions))  |
| `overlay`                                  | `source` `mariner-island.js` too: `mariner-overlay.js` could not be written or removed                                                                                                                       |

### `breaking-export`

After the link step, a build compares the apps it built with the others in the dist dir, as [`sail check`](./check) does. These are warnings, not failures: the other app may be rebuilt next. Before a deploy, run `sail check --against` the deployed apps.

| Warning                                                | The app it built                                                                                                                                                      | Example                                                                                                                                |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `breaking-export`                                      | No longer exports a name another app imports, or imports one another app does not export                                                                              | `no longer exports useCounter, which app1 imports (sail check)`                                                                        |
| `lighthouse-owner`                                     | Defines a [Lighthouse](./lighthouse) beacon that a page with another app of the dir (or its canary) would refuse                                                      | `defines the Lighthouse beacon "cart" with other owners than app1: on a page with both, the second definition is refused (sail check)` |
| `lighthouse-action`                                    | Calls an action a definer lacks, or defines a beacon without an action another app calls                                                                              | `calls empty() of the Lighthouse beacon "cart", which app1 defines without it: on a page with both the call does nothing (sail check)` |
| `helm-conflict`                                        | Has routes that match the same URLs as another app's                                                                                                                  |                                                                                                                                        |
| `helm-query`                                           | Owns a query key another app owns too                                                                                                                                 |                                                                                                                                        |
| `helm-link`                                            | Links by name to a route that is not there, misses a param, or gives one that holds something else now. Or it is the target, and no longer fits a link of another app | `has no route order, which def-app links to (sail check)`                                                                              |
| `breaking-type`, with [`--types`](#declarations-types) | Changed the type of a name another app imports, or a navigator's props                                                                                                | `changed the type of formatPrice, which app1 imports (sail check --types): Type '…' is not assignable to type '…'.`                    |
| `breaking-type`                                        | Was built against another type than the one the provider has                                                                                                          | `imports formatPrice from navigator:shared, whose type in shared is another …`                                                         |

`sail check` fails on all of them (on the types with `--types`). See [its Lighthouse](./check#lighthouse) and [Helm](./check#helm) parts.

### Without a Terminal

In CI, in a pipe or with `TERM=dumb`, the same build prints plain lines in a stable order, without colors or cursor movement. Each app has a line on stdout as it ends. Warnings and failures (with the build's output) go to stderr.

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

- With `--import-map`, the line after the releases is `import map: dist/importmap.json · 21 entries`, and there is no `linked: …` line.
- With [`--types`](#declarations-types), a line before `linked: …` names the apps whose declarations were written: `declarations: app1, app2, … · 477 ms` (`· built against shared` when it also generated apps it did not build).
- On stderr: `warning: app2: cargo failed in 13 ms, …`, `error: checkout: …` after the failed build's output, and `Build failed: 1 of 3 apps · …`.

### JSON Report

`--json` prints the build's report as one JSON document on stdout, and nothing else there. The progress (the plain lines above) goes to stderr.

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

| Field                          | Meaning                                                                                                                                                                                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                      | The report's shape (`1`)                                                                                                                                                                                                                                             |
| `ok`                           | `false` when an app, the shared dependencies, the link step, the import map, the releases, the declarations (`--types`) or a prerendered file (`--prerender`) failed (the exit code is then `1`)                                                                     |
| `threads`                      | Worker threads (`0` when only shared fleets were built)                                                                                                                                                                                                              |
| `apps[]`                       | In build order. `fleet`: the shared fleet it was built with. `status`: `built` or `failed` (with `error`)                                                                                                                                                            |
| `apps[].entry`                 | The entry module, as linked: `file`, `bytes`, `gzip` (level 9, as Vite measures). `null` for a failed app                                                                                                                                                            |
| `apps[].files`, `apps[].bytes` | The app's files (entry, chunks, assets) and their total size; declarations (`--types`) are not counted                                                                                                                                                               |
| `apps[].server`                | Only for an app built with [`ssr: true`](./server-rendering) (experimental): its server module, `file` (`server-[hash].mjs`) and `bytes`. Not counted in `files` and `bytes`, as no page loads it                                                                    |
| `apps[].warnings[]`            | `{ code, message }`, the codes in [What Each Warning Means](#what-each-warning-means)                                                                                                                                                                                |
| `shared`                       | `status`: `built`, `failed` (with `error`) or `skipped` (an app failed); `packages`: each built `name@line` with its `version` and the apps that share it                                                                                                            |
| `links`                        | `pinned` (the default) or `pointer` (`--import-map`)                                                                                                                                                                                                                 |
| `link`                         | The link step over the dist dir: `status` (`linked` or `failed`, with `error`), `pinned` (imports of shared packages that name a hashed module), `relinked` (modules it rewrote), `apps`, `packages`                                                                 |
| `importMap`                    | `null` without `--import-map`. Else `status`: `written`, `failed` or `skipped`; `path` (relative to the working directory), `entries` (its `imports`), `apps` (every built app of the dist dir)                                                                      |
| `types`                        | `null` without `--types`. Else `status`: `written` or `failed` (with `error`); `apps[]`: `name`, `file`, `against` (the apps whose declarations it recorded), `tool` (`golar`, `vue-tsc`, … when not plain TypeScript); `providers`: apps generated, not built; `ms` |
| `releases`                     | `null` with `--no-release`. Else `status`: `recorded`, `failed` (with `error`) or `skipped`; `promoted`; `apps[]`: `name`, `id`, `recorded` (`false`: the output is the live release's), `live`, `previous`                                                          |
| `prerender`                    | `null` without `--prerender` (experimental). Else `status` and `apps[]`, [below](#prerender-in-the-report)                                                                                                                                                           |
| `warnings[]`                   | Warnings no app of this build is responsible for: `{ source, code, message }`. `source` is a shared fleet, `_shared`, a shared package (`link-cycle`), `mariner-island.js`, or an app of the dist dir not built now                                                  |
| `totals`                       | `apps`, `built`, `failed`, `warnings` (every warning, the apps' included), `errors`                                                                                                                                                                                  |

Paths are relative and times are in milliseconds. The types ship with `mariner-fe`:

```ts
import type { BuildReport } from 'mariner-fe'

const report: BuildReport = JSON.parse(await readFile('build.json', 'utf8'))
const heavy = report.apps.filter((app) => (app.entry?.gzip ?? 0) > 50_000)
```

There is no environment variable for `--json`: it changes what stdout carries, so a script asks for it explicitly.

#### `prerender` in the Report

- `status`: `written`, `failed` (a render or an app's list failed, or the step with `error`) or `skipped` (the link step or the releases failed)
- `apps[]`: `name`, `release`, `live` (`false`: the files wait in the release, `--no-promote`), `files[]`, and `error` when its list of renders failed
- `files[]`: `name`, `url`, `file`, `bytes`, `ms`, `empty` when the app rendered nothing there, and `error`
- `ms`
