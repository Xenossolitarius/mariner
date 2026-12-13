# Dev Server Architecture

Mariner's dev server is built on raw `node:http` — no Express, Koa, or connect. Each microfrontend gets its own Vite dev server in middleware mode, providing full dependency isolation during development.

## Overview

When you run `sail dev`, the framework:

1. **Discovers** all apps by scanning for `mariner.config.{ts,js}` files
2. **Selects** which apps to run (via CLI flags, or a prompt in a terminal: see [Navigator Selection](../api/cli#navigator-selection))
3. **Groups** apps by fleet configuration (if any)
4. **Creates** a Vite dev server per app (isolated mode) or per fleet (shared mode)
5. **Mounts** each Vite server as middleware on the HTTP server
6. **Routes** requests to the correct app based on URL path
7. **Prints** the apps and their URLs, then labels every log line with the app it is about (see [The Dev Console](#the-dev-console))

## Isolated Mode Architecture

In isolated mode, each app gets its own Vite dev server instance. This is the default behavior and provides maximum isolation.

```
Browser
  │
  ├─ GET /app1/navigator.js ──► Vite Server (app1) ──► app1/navigator.ts
  ├─ GET /app2/navigator.js ──► Vite Server (app2) ──► app2/navigator.ts
  └─ GET /shared/navigator.js ─► Vite Server (shared) ► shared/navigator.ts
```

Each Vite server:

- Has its own `node_modules` resolution
- Runs its own dependency optimization (`optimizeDeps`)
- Has its own HMR WebSocket connection
- Uses its own `mariner.config.ts` as the Vite config

### Benefits

- **True isolation**: App A using Vue 3.4 doesn't conflict with App B using Vue 3.5
- **Independent crashes**: One app's dev server crashing doesn't affect others
- **Full config independence**: Each app can use completely different Vite plugins

### Trade-offs

- **Higher memory usage**: One Vite instance per app
- **Slower startup**: Multiple servers must initialize and optimize dependencies
- **No shared pre-bundling**: Common packages are pre-bundled separately for each app

## Shared Mode Architecture

In shared mode (a [fleet](./fleets) with `mode: 'shared'`), all apps in a fleet share a single Vite dev server.

```
Browser
  │
  ├─ GET /app1/navigator.js ───┐
  ├─ GET /app2/navigator.js ────┼── Single Vite Server (mounted at /_fleet/fleet-name/)
  └─ GET /shared/navigator.js ─┘
```

Fleet apps keep the URL they have in isolated mode and in a build, `/{appname}/navigator.js`, so a page or another app imports them the same way whichever mode they run in.

The shared server:

- Merges plugins from all apps (deduped by plugin name)
- Has a single `optimizeDeps` pass covering all apps
- Uses one HMR WebSocket connection for all apps
- Is mounted at `/_fleet/{fleet-name}/`: its own requests (`@vite/client`, pre-bundled dependencies, the apps' source files) go there

### Benefits

- **Faster startup**: One Vite server instead of many
- **Shared pre-bundling**: Common packages optimized once
- **Lower memory**: Single `node_modules` resolution
- **Shared PostCSS**: Tailwind and other CSS tools configured once

### Trade-offs

- **No dependency isolation**: All apps must use compatible dependency versions
- **Shared plugin config**: Conflicting plugins cause errors
- **Coupled failures**: A bad plugin in one app can break the shared server

## Request Routing

The HTTP server routes requests based on URL path segments.

### Isolated Mode Routing

```
Request: GET /app1/navigator.js
         ↓
Strip base (/app1) → /navigator.js
         ↓
Pass to app1's Vite middleware
         ↓
Vite transforms and returns navigator.ts
```

### Shared Mode Routing

```
Request: GET /app1/navigator.js
         ↓
Match app base (/app1) → app1 is in the shared-vue fleet
         ↓
Rewrite to the app's files on the fleet server → /_fleet/shared-vue/app1/navigator.ts
         ↓
Pass to the fleet's Vite middleware
```

The fleet server's own URLs (`/_fleet/shared-vue/@vite/client`, `/_fleet/shared-vue/node_modules/...`) go to its middleware unchanged. Routes match whole path segments: `/shared` never takes `/shared-vue/...`.

### Special Paths

| Path Pattern                  | Handler                                                                                |
| ----------------------------- | -------------------------------------------------------------------------------------- |
| `/` (`/{rootBase}/`)          | [Dev index page](#dev-index-page)                                                      |
| `/importmap.js`               | [The dev import map](#the-dev-import-map)                                              |
| `/mariner-island.js`          | The [island](./islands) runtime                                                        |
| `/mariner-overlay.js`         | The [dev overlay](#the-dev-overlay)                                                    |
| `/_preview/...`               | [Preview pages](./preview) of the apps                                                 |
| `/_mariner/render`            | [The render endpoint](./render-service#the-endpoint-in-sail-dev) (POST, experimental)  |
| `/_mariner/choice`            | The release choice: every app on its `navigator.js`                                    |
| `/_mariner/route?url=...`     | [The route lookup](./helm#asking-which-app-has-a-url): which apps have a page at a URL |
| `/{appname}/navigator.js`     | Navigator entry (transformed)                                                          |
| `/{appname}/@vite/client`     | Vite client runtime (HMR)                                                              |
| `/{appname}/node_modules/...` | Pre-bundled dependencies                                                               |
| `/{appname}/@react-refresh`   | React refresh runtime (if React)                                                       |
| `/{appname}/src/...`          | Source files (HMR, source maps)                                                        |
| `/_shared/{name}@{line}/...`  | Shared dependencies (see below)                                                        |
| `/_fleet/{fleet}/...`         | A shared fleet's Vite server                                                           |

`importmap.js`, `mariner-island.js` and `mariner-overlay.js` are file names, and app names have no dots, so no app takes them. `_shared`, `_fleet` and `_preview` are Mariner's: `sail doctor` fails an app named after one of them. An app named `_preview` would still keep its URLs (the previews are asked last), but no preview would show.

## The Dev Import Map

`http://localhost:3000/importmap.js` (`/{rootBase}/importmap.js`) is a classic script for a host page in development. Load it first in `<head>`, before any module script:

```html
<script src="http://localhost:3000/importmap.js"></script>
<script type="module">
  import { navigator } from 'navigator:app1'
  navigator.mount('#app1')
</script>
```

It runs at once and adds these:

- An import map after itself, naming every running app: `navigator:app1` → `http://localhost:3000/app1/navigator.js`. A host page imports apps by the same names their own code uses, and the URLs come from the script's own `src`, so a page on another origin works as it is
- When a React app runs (a Vite server with `@vitejs/plugin-react` or `-swc`), what React Fast Refresh needs before the app loads: the globals plugin-react's modules check, and every React app's refresh runtime (`/app3/@react-refresh`, a shared fleet's once) injected into React's global hook. Without a React app, none of it
- The [dev overlay](#the-dev-overlay), hidden: what it shows is recorded from here on, and its code loads the first time it opens
- When a Vue app runs, Vue's hot updates for every copy of Vue on the page: each copy sets `__VUE_HMR_RUNTIME__` as it loads and keeps its own components, so without it an update reached only the copy loaded last (a Vue app on a Nuxt page, two Vue apps with a Vue each never changed); the global then hands each update to every copy
- For [server rendering](./render-service#the-endpoint-in-sail-dev) (experimental): once an app's first island mounted, it removes the CSS links `sail dev`'s render put in the head for the app (`link[data-mariner-css][data-mariner-dev]`), whose styles are then Vite's own. A build's CSS file link stays

It is the URL of an [`--import-map` build's](./import-maps) `importmap.js`, so a page loads the same tag in development and against such a build. It loads nothing else unless asked: the island runtime is a tag of its own (`/mariner-island.js`), in development and in production alike, except as `importmap.js?island` (what [`mariner-fe/next`](./next#in-development) and [`mariner-fe/nuxt`](./nuxt#in-development) write in development), which then imports the runtime itself, after the map and the preambles, so no React app starts before its preamble; `window.__MARINER__.island` names it (`{ url, version }`, the readable runtime), as a build's map names its hashed copy. The map's text goes in through the [Trusted Types](./csp#trusted-types) policy `mariner`, and on a page without `<meta property="csp-nonce">` the script adds one with the nonce it found (Vite's dev client reads the apps' style nonce from there only). On a page that runs [es-module-shims in shim mode](./import-maps#es-module-shims) the map goes in as an `importmap-shim`, as a build's does.

### The Dev Overlay

Any page that loads the dev `importmap.js` has a small overlay, hidden until you ask for it: press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> (<kbd>Option</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> on a Mac; not while typing in a field), or add `?mariner-overlay` to the page's URL. It stays open across reloads in that tab until you close it (`×`, the shortcut again, or `?mariner-overlay=0`). It works on the host page you develop against, on another origin, under a strict CSP, the same as on the [preview pages](./preview).

It shows, for each app whose navigator the page loaded:

- its version (the app's `package.json`) and, when the page knows it, the release it runs
- when the page loaded its `navigator.js`, how many instances are mounted, and the last of its `mariner:*` [performance measures](./islands#performance)
- its islands on the page (`#id`), each `mounted`, still loading, or failed (`import failed`, `mount failed`)
- its cargo, read from the dev server when you open it (its last run: the data, when it ran, how long it took)

Then the apps running that the page has not loaded, the last errors (`mariner:error` from the adapters, Lighthouse and Helm, `mariner-island:error` from islands, once per error, with the app, the phase and the release when known; <kbd>Clear</kbd> empties them), and the page's `mariner:*` measures, newest first.

Below, [Lighthouse](./lighthouse#the-overlay) when the page's apps use it: each beacon with its owners, actions, value, last writer (and the action it called) and readers, the last writes, action calls and events, and an editor that sets a beacon's JSON as the page (the apps update at once). It reads the page's runtime and never loads one. Below it, [Helm](./helm#the-overlay) when an app uses it: the page base, each app's routes (`live`, or known from the map), each live app's match, and the last navigations with who started them and how they ended (`committed`, `aborted`, `refused by …`, `failed`).

`importmap.js` records all of it from the moment it runs, before any app: errors that happen before you open the overlay are there when you do. The overlay itself is a module (`/mariner-overlay.js`) that `importmap.js` loads with `import()` the first time it opens (no script element: the nonce of `importmap.js` trusts it, and [Trusted Types](./csp#trusted-types) have nothing to check), into a shadow root (the page's CSS and the overlay's never meet), with the page's [CSP nonce](./csp) on its `<style>`.

#### On a Build

A build has no overlay unless it asks for one: [`sail build --overlay`](./building#the-overlay-on-a-build) writes `mariner-overlay.js` into the dist dir and an `importmap.js` that opens it the same way (<kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>, `?mariner-overlay`). Without the flag (the default) the map has no shortcut and no recorder, and a URL alone opens nothing, so production stays as it was. On a build the overlay shows each app's [releases](./releases) where `sail dev`'s shows the cargo: the live one, a canary and its share, the newest ten the dir keeps, and the one this page runs (`this page`), with the errors, islands and measures as in development, and Lighthouse's beacons and log (from when it opens, without the editor).

### Several React Apps

Each isolated React app has its own Vite server, and its components register with that server's refresh runtime. A preamble with one app's runtime (`import RefreshRuntime from '…/app3/@react-refresh'`, as pages used to paste) refreshes that app only: an edit to another one is sent, and silently not applied. `importmap.js` injects every runtime, and keeps each one's refresh handler on React's renderer, so an edit to any app refreshes it in place, keeping its state, and an instance of one app mounted after another app's refresh renders its current code.

A build needs none of it: built React apps have no refresh code.

## HMR (Hot Module Replacement)

HMR works out of the box for all Vite-supported frameworks (Vue, React, etc.). No manual setup is required — Mariner configures HMR automatically for each dev mode.

### What Triggers HMR

| File changed                 | What happens                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------ |
| Component (`.vue`, `.tsx`)   | Vite hot-updates the component in place — no full reload                       |
| CSS / Tailwind               | Styles are injected instantly via Vite's CSS HMR                               |
| `navigator.ts`               | Full page reload (entry point change)                                          |
| `cargo.ts`                   | Full page reload — cargo function re-executes and fresh data is injected       |
| Shared navigator (cross-app) | Full reload of all consuming apps via the cross-app HMR bridge (isolated mode) |

### Intra-App HMR

Within a single app, Vite's standard HMR works as expected:

- **Vue**: Component-level hot replacement via `@vitejs/plugin-vue`
- **React**: Fast Refresh via `@vitejs/plugin-react`
- **CSS**: Instant style injection without page reload
- **Other files**: Vite's module graph determines whether to hot-update or full-reload

Since each app runs on its own Vite dev server (isolated mode) or shares one (shared mode), the HMR experience is identical to a standard Vite project.

### Cross-App HMR Bridge

In isolated mode, each app has its own Vite server. When `shared/navigator.ts` changes, only the shared app's Vite server detects it. Without intervention, consuming apps like `app1` would keep running with stale imports — the browser has already cached the ES module from `/shared/navigator.js` and won't re-fetch it.

Mariner solves this with a **cross-app HMR bridge**:

1. After all Vite dev servers are created, Mariner connects their file watchers
2. When a navigator file changes in any Vite server, all OTHER servers send a `full-reload` signal to their connected browser clients
3. The consuming apps reload and re-fetch the updated navigator modules

```
shared/navigator.ts saved
       ↓
shared's Vite watcher detects change
       ↓
HMR bridge notifies app1's Vite server + app2's Vite server
       ↓
app1 and app2 send full-reload to their browser clients
       ↓
browsers reload → re-fetch /shared/navigator.js with updated code
```

::: info
In shared fleet mode, cross-app HMR works natively through Vite's module graph — navigators resolve to actual file paths within the same Vite instance, so Vite propagates changes automatically. The bridge is only needed for isolated mode.
:::

### Cargo HMR

When a `cargo.ts` or `cargo.js` file changes, or any file it imports, the cargo plugin's `hotUpdate` hook:

1. Invalidates the `virtual:mariner-cargo` module in Vite's module graph
2. Triggers a full page reload
3. On reload, the cargo runs again through Vite's module runner, so the edited files count
4. The page receives fresh cargo data

This means you can edit your cargo function, or a helper it imports, and see updated server-side data immediately — no manual refresh needed. A manual reload runs the cargo again too, so data that changes on the server shows up on the next load.

### Port Allocation

Each isolated app needs its own WebSocket port for HMR. Mariner calculates unique ports to avoid collisions:

```
hmrPort = basePort + (serverPort - 3000) * 100 + appIndex
```

For example, with the default server port 3000 and base HMR port:

- App 0: port calculated from base + index 0
- App 1: port calculated from base + index 1
- etc.

In shared mode, all apps use a single HMR port since they share one Vite instance.

### HMR Protocol

- **HTTP mode**: Uses `ws://` WebSocket protocol
- **HTTPS mode**: Uses `wss://` WebSocket protocol

The HMR client URL is configured automatically based on the server's hostname and the calculated port.

### HMR Summary by Mode

| Feature                     | Isolated Mode                | Shared Fleet Mode                    |
| --------------------------- | ---------------------------- | ------------------------------------ |
| WebSocket connections       | One per app (unique ports)   | One for all apps in fleet            |
| Intra-app component HMR     | Native Vite HMR              | Native Vite HMR                      |
| Cross-app navigator changes | Full reload via HMR bridge   | Native Vite module graph propagation |
| Cargo file changes          | Full reload via cargo plugin | Full reload via cargo plugin         |
| CSS changes                 | Instant injection            | Instant injection                    |

## HTTPS Support

Enable HTTPS with the `--https` flag:

```bash
sail dev --https
```

Mariner auto-generates a self-signed certificate using [`selfsigned`](https://github.com/jfromaniello/selfsigned), loaded only when `--https` is passed:

- Certificate cached at `node_modules/.mariner/_pem.key`
- Valid for `localhost`, `localhost.localdomain`, `lvh.me`, `*.lvh.me`, `127.0.0.1` and `::1`
- 30-day validity period
- Reused while the certificate itself is valid for more than two more days; replaced when it expires sooner, has expired, or the file is not a certificate (`sail doctor` says until when it is valid)
- Uses `node:https` instead of `node:http` for the server

::: warning
Self-signed certificates will trigger browser security warnings. You'll need to accept the certificate or add it to your system's trust store for local development.
:::

## CORS Headers

The dev server sets permissive CORS headers on all responses:

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: *
Access-Control-Allow-Headers: *
```

`OPTIONS` preflight requests return `204 No Content`. This ensures microfrontends can be loaded from any host page during development, regardless of origin.

## Dependency Pre-bundling

Mariner configures Vite's `optimizeDeps.entries` to point at each app's navigator file. This tells Vite which entry points to scan for dependency discovery during pre-bundling.

Virtual module imports (`navigator:*`) are added to `optimizeDeps.exclude` to prevent Vite from trying to pre-bundle cross-app imports (they're resolved at runtime, not at the file system level).

Packages an app lists in [`shared`](./shared-dependencies) are excluded from pre-bundling too: they are served from `/_shared/` instead.

## Shared Dependencies

Apps that list a package in `shared` import it from the same URL in dev as in a build (`/_shared/vue@3/index.js`, under `--rootBase` if one is given). The dev server answers those URLs itself, with development builds of the packages, so every app on the page uses one copy whatever Vite server serves it.

- A package is built when it is first requested, with the entry points the apps have imported so far, and kept in `node_modules/.mariner/shared/`
- When an app imports a new entry point (`react/jsx-dev-runtime`), the package is rebuilt and every open page reloads, as with Vite's own dependency optimizer
- The known entry points are saved in `node_modules/.mariner/shared/specifiers.json`; the next session builds them at startup, so first requests do not wait
- Shared modules are served with `Cache-Control: no-cache`
- Every session builds the packages afresh, so upgrading a package needs only a restart

## The Dev Console

Once the server listens, `sail dev` prints where everything is: the dev server URL, then each app with its mode (`isolated`, or the shared fleet that runs it) and its navigator URL, the shared packages built so far, and the [preview pages](./preview).

```
╭─ Mariner dev · http://localhost:3000 ────────────────╮
│  app1       fleet shared-vue   /app1/navigator.js    │
│  shared     fleet shared-vue   /shared/navigator.js  │
│  app3       isolated           /app3/navigator.js    │
│  _shared    pinia@4 · react@19 · vue@3               │
│  _preview   /_preview/{app}                          │
╰──────────────────────────────────────────────────────╯
  o open · u urls · r restart · t types · l request log · c clear · q quit   (h shows this)
```

Without an interactive terminal (piped output, `CI` set, `TERM=dumb`) the same lines are printed plain, without a box, colors or shortcuts, so logs and scripts can read them:

```
Mariner Dev: http://localhost:3000
  app1      fleet shared-vue  /app1/navigator.js
  shared    fleet shared-vue  /shared/navigator.js
  app3      isolated          /app3/navigator.js
  _shared   pinia@4, react@19, vue@3
  _preview  /_preview
```

An app with [`ssr: true`](./server-rendering) (experimental) is marked `ssr`, and the last line is the [render endpoint](./render-service#the-endpoint-in-sail-dev) the dev server answers for a backend:

```
Mariner Dev: http://localhost:3000
  app1      isolated       /app1/navigator.js
  tides     isolated  ssr  /tides/navigator.js
  _preview  /_preview
  _render   POST /_mariner/render
```

### Labeled Logs

Every Vite server logs through Mariner, so each line says which app it is about, with a timestamp and a color of its own per app:

```
14:02:11 [app1]     hmr update /src/App.vue
14:02:11 [app3]     Re-optimizing dependencies because vite config has changed
14:02:12 [app1]     cargo ran in 3 ms
14:02:12 [_shared]  built react@19 (react, react/jsx-dev-runtime) in 174 ms → reloading pages
14:02:15 [mariner]  restarted in 412 ms
```

- A shared fleet's Vite server logs for all its apps: a line that names a file of one of them is labeled with that app, any other with the fleet's name
- `[_shared]` is the [shared dependencies](#shared-dependencies) builder; `[mariner]` is the dev server itself (restarts, the request log of unknown URLs, the shortcuts)
- The cargo logs one line per run, and a cargo that throws or does not compile is a warning on its app (`cargo failed in 4 ms, useCargo() returns null: …`)
- A change to a navigator in isolated mode logs the reload of the other apps' pages (the [cross-app HMR bridge](#cross-app-hmr-bridge))
- A TypeScript app's [types](#types-follow-the-navigators) generated again is one line on its app: `navigator.ts changed → .mariner/mariner.d.ts updated in 180 ms`
- Warnings are yellow and errors red, on stderr. Without colors (no terminal, or `NO_COLOR`) they start with `warning:` and `error:` instead, and Vite's own colors are removed

Mariner sets `clearScreen: false` on every Vite server, so the screen is never cleared under you.

### Keyboard Shortcuts

In an interactive terminal the console reads single keys:

| Key | What it does                                                                                  |
| --- | --------------------------------------------------------------------------------------------- |
| `h` | List the shortcuts                                                                            |
| `o` | Open the page from [`--open`](#opening-the-browser), or the [dev index page](#dev-index-page) |
| `u` | Print the apps and URLs again (with the shared packages built since)                          |
| `r` | Restart: find the apps again (added, removed, the fleet config) and reload their configs      |
| `t` | Generate types for every TypeScript app running, into `.mariner/mariner.d.ts`                 |
| `l` | Turn the request log on or off                                                                |
| `c` | Clear the screen                                                                              |
| `q` | Quit (<kbd>Ctrl</kbd>+<kbd>C</kbd> too)                                                       |

`r` finds the apps again and creates the Vite servers again: every `mariner.config` is loaded anew (new plugins, a changed `define`, `.env` files or newly installed packages are picked up), the [fleet config](./fleets) is read again (its fleets and the apps' `defaults`; for a new port or another option of `sail dev` itself, a line asks you to start it again), and the selection `sail dev` started with is applied once more. `--all` runs the apps there are now, a new one included; `--fleet shared-vue` the apps `fleet.config.json` lists for it now, on its Vite server; `-n app1,app2` the named apps that are still there. The console says what changed:

```
14:02:15 [mariner]  restarted in 612 ms
14:02:15 [mariner]  added app9 (isolated) /app9/navigator.js
14:02:15 [mariner]  removed legacy-app
14:02:15 [mariner]  app2: isolated → fleet shared-vue
```

The HTTP server keeps its port, and requests that arrive meanwhile wait. A config that no longer loads, a fleet that is gone from the fleet config, or a selection with no app left is reported (`restart failed: …`) and the running servers stay. To run another selection, quit and start `sail dev` with it.

`t` generates the types of every TypeScript app running, after any generation already running (it never says busy), on a worker from the package's build; the dev server keeps serving meanwhile. Its outcome is one line, as for [types that follow the navigators](#types-follow-the-navigators).

### Types Follow the Navigators

When a TypeScript app's navigator changes, or a file its declarations come from (what `navigator.ts` imports through relative imports, followed: a props type in `src/props.ts`), `sail dev` generates that app's declarations again and puts them into `.mariner/mariner.d.ts`, keeping every other app's block as it was. An editor that saves several files at once is one generation: changes settle for 300 ms, one generation runs at a time, and what changes meanwhile is the next one. Each is one line, never the generator's log:

```
14:05:02 [app1]     navigator.ts changed → .mariner/mariner.d.ts updated in 182 ms
14:05:40 [app1]     props.ts changed → types not generated, the last ones kept: [UNRESOLVED_IMPORT] Could not resolve './missing' in navigator.d.ts
```

- Only the app that changed is generated, with any app whose files are newer than `.mariner/mariner.d.ts` (changed while `sail dev` was not running): once the file is written, every block in it is as new as its app's files, so [`sail doctor`](../api/cli#sail-doctor)'s "types older than a navigator" check keeps its meaning
- An app that fails (an import that does not resolve) keeps its last declarations; nothing is written when no app succeeded, so the file's age still shows it is behind
- A `.vue` or `.svelte` component the navigator's imports reach starts one too (its props are in the declarations, see [`.vue` Components](./type-generation#vue-components) and [`.svelte` Components](./type-generation#svelte-components)); styles and files outside the app's imports never do; packages, `navigator:*` and path aliases stay imports in the declarations, so their changes do not either
- It costs a worker for about 150 ms per change (types are bundled as `sail generate` does; an app with `.vue` components about 400 ms with Golar), so it is on by default; `sail dev --no-types` turns it off, and `t` still generates on demand

Without a terminal there are no shortcuts: the dev server never reads stdin and never switches the terminal to raw mode, so it runs the same under a process manager, in CI or in a test runner. On exit (`q`, <kbd>Ctrl</kbd>+<kbd>C</kbd>) the terminal is restored.

### Request Log

`l` (or starting with `-d, --debug`) logs each request the dev server answers, labeled with the app (or the fleet, `_shared`, or `mariner` for its own pages and 404s), with the file it was routed to, the status and the time:

```
14:03:40 [app1]     GET /app1/navigator.js → /navigator.ts 200 18 ms
14:03:40 [app1]     GET /app1/src/App.vue → /src/App.vue 200 1 ms
14:03:41 [mariner]  GET /nope 404 0 ms
```

Useful for diagnosing routing in multi-app setups.

### Opening the Browser

`--open` opens a page once the server is ready, and sets what `o` opens:

```bash
sail dev --all --open                              # the dev index page
sail dev --all --open http://localhost:5500/       # your host page
sail dev --all --open /demo/                       # a path on the dev server
SAIL_OPEN=http://localhost:5500/ sail dev --all
```

The browser is the system's default (`open`, `xdg-open`, `explorer.exe`); `BROWSER` names another program, and `BROWSER=none` opens nothing (the URL is printed instead).

### Dev Index Page

The dev server's own URL, `http://localhost:3000/` (`/{rootBase}/` with `--rootBase`), answers a small page listing the apps, their mode, their navigator URLs and their island tags (`<mariner-island name="app1"></mariner-island>`), a link to each app's [preview page](./preview) and to all of them together, the script tags of the [island](./islands) runtime and of the [dev import map](#the-dev-import-map), and the shared packages. It mounts nothing itself, it only says where things are; a preview page mounts the apps. Point `--open` at your host page to open that instead.

## Port and Host Configuration

| Flag                    | Default                        | Description                                   |
| ----------------------- | ------------------------------ | --------------------------------------------- |
| `-p, --port <port>`     | `3000`                         | HTTP server port                              |
| `-h, --hostname <host>` | `localhost`                    | Hostname to bind                              |
| `--origin <url>`        | from `--hostname` and `--port` | Where browsers reach the server, for its URLs |
| `--https`               | `false`                        | Enable HTTPS with self-signed cert            |

Example:

```bash
sail dev --port 8080 --hostname 0.0.0.0
```

This makes the dev server accessible on all network interfaces at port 8080.

Imports of other apps and of shared dependencies are full URLs on the dev server's origin (Vite's `server.origin`), as are Vite's own asset URLs in dev, so the origin must be one the browser can reach. It comes from `--hostname` and `--port`, except for a hostname that binds every interface (`0.0.0.0` or `::`): no device can open `http://0.0.0.0:8080`, so Mariner uses the machine's network address instead (its first IPv4 address that is not loopback, `localhost` without a network). The ready box and the dev index page show that URL:

```
╭─ Mariner dev · http://192.168.1.20:8080 ─────────────╮
```

A phone on the same network loads `http://192.168.1.20:8080/app1/navigator.js`, and every import in it points back at `192.168.1.20`.

`--origin <url>` (or `SAIL_ORIGIN`) sets the origin when neither is right: another interface, a hostname that resolves to the machine, or a tunnel or proxy in front of the dev server. It is an origin only (protocol, host and port, no path); the server still listens on `--hostname` and `--port`:

```bash
sail dev --hostname 0.0.0.0 --origin http://my-laptop.local:3000
sail dev --origin https://abc123.tunnel.example.com   # behind a tunnel to localhost:3000
```

The HMR WebSocket of each app connects to the host its code was loaded from, on the app's HMR port (see [Port Allocation](#port-allocation)), so a proxy or tunnel must forward those ports too for hot updates.
