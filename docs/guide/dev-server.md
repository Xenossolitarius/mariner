# The Dev Server

`sail dev` runs your apps while you work on them. It serves each app at a URL of its own and updates the page as you save. The page can be your own site, on any port, or a [preview page](./preview) that Mariner makes for you.

```bash
sail dev                     # asks which apps to run
sail dev --all               # every app of the workspace
sail dev -n catalog,orders   # these two
```

<Diagram label="Your own page on localhost port 5500 loads the catalog and the orders from sail dev on localhost port 3000. Inside sail dev each app has a Vite server of its own. When you save a file, the change goes back to the page.">
  <Flow>
    <div class="m-group mariner">
      <p class="title">sail dev, localhost:3000</p>
      <div class="m-row">
        <Box kind="catalog" title="catalog" note="its own Vite" />
        <Box kind="orders" title="orders" note="its own Vite" />
      </div>
    </div>
    <Arrow label="each change" />
    <PageSketch url="localhost:5500" header="none" />
  </Flow>
</Diagram>

Once it runs, it prints where everything is:

```
╭─ Mariner dev · http://localhost:3000 ───────────╮
│  catalog    isolated   /catalog/navigator.js    │
│  orders     isolated   /orders/navigator.js     │
│  _preview   /_preview/{app}                     │
╰─────────────────────────────────────────────────╯
```

## The Dev Import Map

To see the apps on your own page, add two scripts to its `<head>`, then a tag where each app goes:

```html
<script src="http://localhost:3000/importmap.js"></script>
<script type="module" src="http://localhost:3000/mariner-island.js"></script>

<mariner-island name="catalog">Loading…</mariner-island>
```

The second script is the one behind the [`<mariner-island>`](./islands) tag, as in production. The first, `importmap.js`, is for development. Load it before any module script. It brings:

- **Names for the apps.** A script on your page can import an app by its name, as the apps do between themselves:

  ```html
  <script src="http://localhost:3000/importmap.js"></script>
  <script type="module">
    import { navigator } from 'navigator:app1'
    navigator.mount('#app1')
  </script>
  ```

- **Hot updates for React and Vue apps.** A React app does not start in development without it.
- **The [dev overlay](#the-dev-overlay)**, hidden until you ask for it.

Everything it does, line by line: [Inside `importmap.js`](#inside-importmap-js).

## Dev Index Page

Open `http://localhost:3000/` to see what runs: each app with its URL, its island tag to copy, and a link to its [preview page](./preview). The page also has the two script tags for your own page and the list of shared packages. It only says where things are, and mounts nothing itself.

`--open` opens a page once the server is ready, and the <kbd>o</kbd> key opens it again:

```bash
sail dev --all --open                              # the dev index page
sail dev --all --open http://localhost:5500/       # your host page
sail dev --all --open /demo/                       # a path on the dev server
```

## HMR (Hot Module Replacement)

Save a file and the page follows. There is nothing to set up.

| You change                                    | The page                                                                                        |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| A component                                   | Updates the component in place. A [Lit](./lit#hmr) app has no hot updates: the page loads again |
| CSS, or a Tailwind class                      | Gets the new styles at once                                                                     |
| `navigator.ts`                                | Loads again, and the pages of the other apps too, since they may import from it                 |
| `cargo.ts`, or a file it imports              | Loads again, and the [cargo](./cargo) (the app's data from the server) runs with the new code   |
| `mariner.config.ts`, `.env`, the fleet config | Nothing yet: press <kbd>r</kbd> in the console                                                  |

React and Preact keep the state of the component you edit. [Svelte](./svelte#hmr) and [Solid](./solid#hmr) start it over.

## The Dev Console

Every line in the console says which app it is about:

```
14:02:11 [app1]     hmr update /src/App.vue
14:02:11 [app3]     Re-optimizing dependencies because vite config has changed
14:02:12 [app1]     cargo ran in 3 ms
14:02:12 [_shared]  built react@19 (react, react/jsx-dev-runtime) in 174 ms → reloading pages
14:02:15 [mariner]  restarted in 412 ms
```

`[_shared]` is about [shared packages](#shared-dependencies), and `[mariner]` about the dev server itself.

### Keyboard Shortcuts

| Key | What it does                                                                             |
| --- | ---------------------------------------------------------------------------------------- |
| `h` | List the shortcuts                                                                       |
| `o` | Open the page from `--open`, or the [dev index page](#dev-index-page)                    |
| `u` | Print the apps and URLs again (with the shared packages built since)                     |
| `r` | Restart: find the apps again (added, removed, the fleet config) and reload their configs |
| `t` | Generate types for every TypeScript app running, into `.mariner/mariner.d.ts`            |
| `l` | Turn the [request log](#request-log) on or off                                           |
| `c` | Clear the screen                                                                         |
| `q` | Quit (<kbd>Ctrl</kbd>+<kbd>C</kbd> too)                                                  |

Press <kbd>r</kbd> after you add an app, install a package, or change a config or a `.env` file. The port stays the same, and the console says what changed. Details: [What a Restart Does](#what-a-restart-does).

The [types](./type-generation) other apps see follow your changes by themselves: [Types Follow the Navigators](#types-follow-the-navigators).

## The Dev Overlay

The overlay lists the apps on the page and what went wrong. Press <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> (<kbd>Option</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd> on a Mac, not while typing in a field), or add `?mariner-overlay` to the page's URL. It works on any page that loads the dev `importmap.js`: your own, or a [preview page](./preview).

<LiveDemo path="?mariner-overlay" title="The overlay, on a shop made of six apps">

It opens with the demo. Press **Break me** on the card under "Below deck", and the overlay shows the error, the app and what it was doing.

</LiveDemo>

For each app the page loaded, it shows:

- its version and, when the page knows it, the [release](./releases) it runs
- how many times it is on the page, and whether each island is mounted, loading or failed
- when it loaded, and how long its last import, mount and update took
- its [cargo](./cargo): the data, when it ran and how long it took

Below are the apps that run but are not on this page, the last errors, and the page's timings. Errors from before you opened it are there too. When the apps use [Lighthouse](./lighthouse#the-overlay) (shared state) or [Helm](./helm#the-overlay) (navigation), each has a section of its own.

It stays open across reloads in that tab until you close it: `×`, the shortcut again, or `?mariner-overlay=0`. More: [The Overlay in Detail](#the-overlay-in-detail).

## Port and Host Configuration

| Flag                    | Default                        | Description                                                                          |
| ----------------------- | ------------------------------ | ------------------------------------------------------------------------------------ |
| `-p, --port <port>`     | `3000`                         | The port                                                                             |
| `-h, --hostname <host>` | `localhost`                    | The host to listen on                                                                |
| `--origin <url>`        | from `--hostname` and `--port` | Where browsers reach the server, when that is [another address](#the-origin-in-urls) |
| `--https`               | `false`                        | Serve over [HTTPS](#https-support)                                                   |

To open the apps on a phone in the same network, listen on every interface:

```bash
sail dev --port 8080 --hostname 0.0.0.0
```

The console then shows your machine's network address, the one to use on the phone:

```
╭─ Mariner dev · http://192.168.1.20:8080 ─────────────╮
```

Put options you always use in the [fleet config](./fleets#configure-the-whole-workspace): `dev: { port: 8080 }`.

## HTTPS Support

```bash
sail dev --https
```

Mariner makes a certificate for `localhost` and signs it itself, so the browser warns you the first time. Accept it, or add the certificate to your system's trust store. [The certificate](#the-certificate) is kept and renewed for you.

## Advanced

### One Vite Server per App, or One per Fleet

`sail dev` is a plain `node:http` server with Vite servers behind it. When you run it, it:

1. Finds every app by its `mariner.config.{ts,js}`
2. Picks the ones to run, from the flags or by [asking](../api/cli/#navigator-selection)
3. Groups them by the [fleet config](./fleets), if there is one
4. Starts the Vite servers, sends each request to the right one, and prints the URLs

**By default each app has a Vite server of its own** (`isolated`): its own `node_modules` resolution, its own pre-bundled dependencies, its own HMR connection, and its `mariner.config.ts` as Vite's config. One app can use Vue 3.4 and another Vue 3.5, with different plugins, and one that crashes leaves the others running. The price is memory and a slower start: there is one Vite per app, and a package two apps use is pre-bundled twice.

**The apps of a [shared fleet](./fleets#shared-mode) have one Vite server together**: one set of plugins (one per plugin name), one pass of pre-bundling, one PostCSS setup, one HMR connection. It starts faster and needs less memory. In return the apps must agree on dependency versions and plugins, and a bad plugin in one app can break them all.

An app has the same URL either way, `/{appname}/navigator.js`, which is also its URL in a build. So a page or another app imports it the same whichever mode it runs in.

### How a Request Finds Its App

The first part of the path names the app. Here app1 runs on its own, and app2 in the shared fleet `shared-vue`:

```
GET /app1/navigator.js  →  app1's Vite server               →  app1/navigator.ts
GET /app2/navigator.js  →  the fleet shared-vue's server   →  /_fleet/shared-vue/app2/navigator.ts
```

Only whole path segments count: `/shared` never takes `/shared-vue/...`.

#### Special Paths

| Path                          | What answers                                                                            |
| ----------------------------- | --------------------------------------------------------------------------------------- |
| `/` (`/{rootBase}/`)          | The [dev index page](#dev-index-page)                                                   |
| `/importmap.js`               | [The dev import map](#the-dev-import-map)                                               |
| `/mariner-island.js`          | The [island](./islands) runtime                                                         |
| `/mariner-overlay.js`         | The [dev overlay](#the-dev-overlay)                                                     |
| `/_preview/...`               | [Preview pages](./preview) of the apps                                                  |
| `/_mariner/render`            | [The render endpoint](./render-service#the-endpoint-in-sail-dev) (`POST`, experimental) |
| `/_mariner/choice`            | The release choice: every app on its `navigator.js`                                     |
| `/_mariner/route?url=...`     | [The route lookup](./helm#asking-which-app-has-a-url): which apps have a page at a URL  |
| `/{appname}/navigator.js`     | The app's navigator                                                                     |
| `/{appname}/@vite/client`     | Vite's client, for hot updates                                                          |
| `/{appname}/node_modules/...` | The app's pre-bundled dependencies                                                      |
| `/{appname}/@react-refresh`   | React's refresh runtime, for a React app                                                |
| `/{appname}/src/...`          | Source files                                                                            |
| `/_shared/{name}@{line}/...`  | [Shared packages](#shared-dependencies)                                                 |
| `/_fleet/{fleet}/...`         | A shared fleet's Vite server: its client, pre-bundled dependencies and source files     |

With `--rootBase mfe`, all of them are under `/mfe/`. An app cannot take Mariner's files, since its name has no dots, and [`sail doctor`](../api/cli/check#sail-doctor) fails an app named `_shared`, `_fleet` or `_preview`. (An app named `_preview` would keep its URLs, and no preview would show.)

### Inside `importmap.js`

It is a classic script, so it runs at once, before any module. It adds:

- **An import map** with a name for every running app: `navigator:app1` → `http://localhost:3000/app1/navigator.js`. The addresses come from the script's own `src`, so a page on another origin works as it is.
- **React Fast Refresh**, when a React app runs (a Vite server with `@vitejs/plugin-react` or `-swc`): the globals the plugin's modules check, and every React app's refresh runtime, injected into React's global hook. See [Several React Apps](#several-react-apps).
- **Vue's hot updates**, when a Vue app runs, for every copy of Vue on the page. Each copy sets `__VUE_HMR_RUNTIME__` as it loads and knows only its own components, so without the script an update would reach only the copy loaded last. With it, every copy gets every update. That covers two Vue apps with a Vue each, or a Vue app on a Nuxt page.
- **The overlay's recorder**, so errors from before the overlay opens are in it.
- **The removal of dev CSS links**, for [server rendering](./render-service#the-endpoint-in-sail-dev) (experimental). When `sail dev` renders an app, it puts links to the app's CSS in the head (`link[data-mariner-css][data-mariner-dev]`). Once the app's first island has mounted, its styles are Vite's own and the script removes the links. A build's CSS link stays.

It is at the same URL as the `importmap.js` of an [`--import-map` build](./import-maps), so the same tag works in development and against such a build.

It does not load the island runtime, which has a tag of its own. The exception is `importmap.js?island`, which [`mariner-fe/next`](./next#in-development) and [`mariner-fe/nuxt`](./nuxt#in-development) write in development: it imports the runtime itself, after the map and React's preamble, so no React app starts too early. `window.__MARINER__.island` names the runtime (`{ url, version }`).

Under a strict [Content Security Policy](./csp):

- The map's text goes in through the [Trusted Types](./csp#trusted-types) policy `mariner`.
- On a page without `<meta property="csp-nonce">`, the script adds one with the nonce it found. Vite's client reads the nonce for the apps' styles only from there.

On a page that runs [es-module-shims in shim mode](./import-maps#es-module-shims), the map goes in as an `importmap-shim`, as a build's does.

### Several React Apps

Each React app with its own Vite server also has its own refresh runtime. The preamble from Vite's docs (`import RefreshRuntime from '…/app3/@react-refresh'`) sets up one of them, so it refreshes that app only: an edit to another one is sent, and silently not applied.

`importmap.js` sets up every app's. An edit to any app refreshes it in place and keeps its state, and an instance mounted after another app's refresh renders its current code. A shared fleet has one runtime for all its React apps.

A build needs none of this: built React apps have no refresh code.

### The Overlay in Detail

It shows, for each app whose navigator the page loaded:

- its version, from the app's `package.json`
- when the page loaded its `navigator.js`, how many instances are mounted, and the last of its `mariner:*` [performance measures](./islands#performance)
- its islands on the page (`#id`), each `mounted`, still loading, or failed (`import failed`, `mount failed`)
- its cargo's last run, read from the dev server when you open it

**The errors** are `mariner:error` events from the frameworks' adapters, Lighthouse and Helm, and `mariner-island:error` from islands. Each error is listed once, with the app, the phase, and the release when known. <kbd>Clear</kbd> empties the list. The page's `mariner:*` measures are listed newest first.

**[Lighthouse](./lighthouse#the-overlay)'s section** shows each beacon (a piece of shared state) with its owners, actions, value, last writer (and the action it called) and readers. Below are the last writes, action calls and events. An editor sets a beacon's JSON as the page would, and the apps update at once. The overlay reads the page's runtime and never loads one.

**[Helm](./helm#the-overlay)'s section** shows the page base, each app's routes (`live`, or known from the map), each live app's match, and the last navigations: who started them, and how they ended (`committed`, `aborted`, `refused by …`, `failed`).

The overlay is a module of its own, `/mariner-overlay.js`. `importmap.js` loads it with `import()` the first time it opens, so there is no script element for a [CSP](./csp) to judge: the nonce of `importmap.js` trusts it, and [Trusted Types](./csp#trusted-types) have nothing to check. It renders into a shadow root, so its CSS and the page's never meet, and its `<style>` has the page's nonce.

#### On a Build

A build has no overlay unless you ask for one: [`sail build --overlay`](./building#the-overlay-on-a-build) writes `mariner-overlay.js` into the dist dir, and an `importmap.js` that opens it the same way. Without the flag, the map has no shortcut and no recorder, and a URL alone opens nothing, so production stays as it was.

On a build the overlay shows each app's [releases](./releases) where `sail dev`'s shows the cargo: the live one, a canary and its share, the newest ten the dir keeps, and the one this page runs (`this page`). The errors, islands and measures are as in development, and so are Lighthouse's beacons and log, from when the overlay opens and without the editor.

### Cross-App HMR Bridge

With one Vite server per app, a change to `shared/navigator.ts` is seen by the shared app's server only. The apps that import it would keep the old module, which the browser has already cached. So Mariner connects the servers' file watchers: when a navigator changes in one, all the others tell their pages to reload.

```
shared/navigator.ts saved
       ↓
shared's Vite watcher detects change
       ↓
app1's and app2's Vite servers send full-reload
       ↓
the pages load again and fetch /shared/navigator.js with the new code
```

The console says so on a line of its own. A shared fleet does not need the bridge: its apps are in one Vite, which passes changes between them itself.

### Cargo HMR

When `cargo.ts` (or `.js`) changes, or any file it imports, the cargo plugin's `hotUpdate` hook drops the old data (the `virtual:mariner-cargo` module) and reloads the page. The cargo then runs again through Vite's module runner, so the edited files count.

Loading the page yourself runs it again too, so data that changed on the server shows on the next load.

### Port Allocation

Each Vite server has its own port for the WebSocket that carries hot updates. With the dev server on port 3000, the first app has 10001, the next 10002, and so on:

```
hmrPort = 10001 + (serverPort - 3000) * 100 + appIndex
```

So two dev servers on different ports never collide. (Past port 65535 the blocks start again from 10001.) A shared fleet has one Vite server, so one port. The socket is `ws://`, or `wss://` with `--https`, and connects to the host the app's code was loaded from.

### What a Restart Does

<kbd>r</kbd> finds the apps again and makes new Vite servers:

- Every `mariner.config` is loaded anew, so new plugins, a changed `define`, `.env` files and newly installed packages count.
- The [fleet config](./fleets) is read again: its fleets, and the apps' `defaults`. When an option of `sail dev` itself changed there, such as the port, a line asks you to start it again.
- The selection you started with is applied once more. `--all` runs the apps there are now, a new one included. `--fleet shared-vue` runs the apps the fleet lists now. `-n app1,app2` runs the named apps that are still there.

The console says what changed:

```
14:02:15 [mariner]  restarted in 612 ms
14:02:15 [mariner]  added app9 (isolated) /app9/navigator.js
14:02:15 [mariner]  removed legacy-app
14:02:15 [mariner]  app2: isolated → fleet shared-vue
```

The HTTP server keeps its port, and requests that arrive meanwhile wait. When a config does not load, the fleet is gone from the fleet config, or no app is left to run, it says so (`restart failed: …`) and the running servers stay. To run other apps, quit and start `sail dev` with them.

### Types Follow the Navigators

When a TypeScript app's navigator changes, or a file it imports through relative imports (a props type in `src/props.ts`), `sail dev` generates that app's types again and puts them into `.mariner/mariner.d.ts`. The other apps' types stay as they were. Each time is one line:

```
14:05:02 [app1]     navigator.ts changed → .mariner/mariner.d.ts updated in 182 ms
14:05:40 [app1]     props.ts changed → types not generated, the last ones kept: [UNRESOLVED_IMPORT] Could not resolve './missing' in navigator.d.ts
```

- **What starts it.** The navigator, a script it reaches, and a `.vue` or `.svelte` component it reaches, whose props are in the types (see [`.vue` Components](./type-generation#vue-components) and [`.svelte` Components](./type-generation#svelte-components)). Styles, files outside the app's imports, packages, `navigator:*` imports and path aliases do not.
- **Several files at once are one run.** Changes settle for 300 ms, one generation runs at a time, and what changes meanwhile is in the next one.
- **Other apps that are behind are generated along**: those whose files are newer than `.mariner/mariner.d.ts`, changed while `sail dev` was not running. So [`sail doctor`](../api/cli/check#sail-doctor)'s "types older than a navigator" check keeps its meaning.
- **An app that fails keeps its last types.** When no app succeeded, nothing is written, and the file's age still shows it is behind.
- **The cost** is a worker for about 150 ms per change, or about 400 ms for an app with `.vue` components (with Golar). `sail dev --no-types` turns it off.

<kbd>t</kbd> generates the types of every TypeScript app running, also with `--no-types`. It waits for a generation that is already running, and the dev server keeps serving meanwhile.

### Request Log

<kbd>l</kbd>, or starting with `-d, --debug`, logs each request the dev server answers: the app (or the fleet, `_shared`, or `mariner` for its own pages and 404s), the file it went to, the status and the time. Use it to see why an app's file is not found:

```
14:03:40 [app1]     GET /app1/navigator.js → /navigator.ts 200 18 ms
14:03:40 [app1]     GET /app1/src/App.vue → /src/App.vue 200 1 ms
14:03:41 [mariner]  GET /nope 404 0 ms
```

### More About the Console

- A shared fleet has one Vite server for all its apps. A line that names a file of one of them has that app's name, any other the fleet's.
- The cargo logs one line per run. One that throws or does not compile is a warning: `cargo failed in 4 ms, useCargo() returns null: …`.
- Warnings are yellow and errors red, on stderr. Without colors (no terminal, or `NO_COLOR`) they start with `warning:` and `error:`, and Vite's own colors are removed.
- Mariner sets `clearScreen: false` on every Vite server, so nothing clears the screen but <kbd>c</kbd>.

The box at the start gives each app's mode: `isolated`, or the shared fleet that runs it. It also lists the shared packages built so far, marks the apps with [`ssr: true`](./server-rendering) (experimental), and names the [render endpoint](./render-service#the-endpoint-in-sail-dev) a backend can call for them.

**Without a terminal** (piped output, `CI` set, `TERM=dumb`) the same lines are plain, so logs and scripts can read them:

```
Mariner Dev: http://localhost:3000
  app1      fleet shared-vue       /app1/navigator.js
  app3      isolated               /app3/navigator.js
  tides     isolated          ssr  /tides/navigator.js
  _shared   pinia@4, react@19, vue@3
  _preview  /_preview
  _render   POST /_mariner/render
```

There are no shortcuts then. The dev server never reads stdin and never switches the terminal to raw mode, so it runs the same under a process manager, in CI or in a test runner. In a terminal, it restores the terminal when you quit.

### Which Browser Opens

`--open` and <kbd>o</kbd> use the system's default browser (`open`, `xdg-open`, `explorer.exe`). `BROWSER` names another program, and `BROWSER=none` opens nothing and prints the URL instead. `SAIL_OPEN=http://localhost:5500/` is the same as `--open http://localhost:5500/`.

### The Origin in URLs

In development, the apps import each other and the shared packages by full URLs on the dev server's origin (Vite's `server.origin`), and so are Vite's own asset URLs. So the origin must be one the browser can reach.

It comes from `--hostname` and `--port`. With a hostname that means every interface (`0.0.0.0` or `::`) there is no such address to open, so Mariner takes the machine's network address: its first IPv4 address that is not loopback, or `localhost` without a network. A phone that loads `http://192.168.1.20:8080/app1/navigator.js` finds every import in it at `192.168.1.20` too.

When neither is right, set it with `--origin` (or `SAIL_ORIGIN`): for another interface, a hostname that resolves to the machine, or a tunnel or proxy in front of the dev server. It is the protocol, host and port, without a path. The server still listens on `--hostname` and `--port`:

```bash
sail dev --hostname 0.0.0.0 --origin http://my-laptop.local:3000
sail dev --origin https://abc123.tunnel.example.com   # behind a tunnel to localhost:3000
```

A proxy or tunnel must also forward the apps' [HMR ports](#port-allocation), or hot updates do not arrive.

### The Certificate

Mariner makes it with [`selfsigned`](https://github.com/jfromaniello/selfsigned), which is loaded only with `--https`, and serves through `node:https`.

- It is kept at `node_modules/.mariner/_pem.key`.
- It is valid for `localhost`, `localhost.localdomain`, `lvh.me`, `*.lvh.me`, `127.0.0.1` and `::1`, for 30 days.
- It is used again while it is valid for more than two more days, and replaced when it expires sooner or the file is not a certificate. [`sail doctor`](../api/cli/check#sail-doctor) says until when it is valid.

### CORS Headers

Any page may load the apps, whatever its origin. The dev server sends these headers and answers an `OPTIONS` request with `204 No Content`:

```
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: *
Access-Control-Allow-Headers: *
```

You cannot change them. The [render endpoint](./render-service#the-endpoint-in-sail-dev) has none, since only a server calls it.

### Shared Dependencies

Apps that list a package in [`shared`](./shared-dependencies) import it from the same URL as in a build (`/_shared/vue@3/index.js`, under `--rootBase` if one is given). The dev server answers it with a development build, so every app on the page uses one copy whichever Vite server it comes from.

- A package is built when it is first asked for, with the entry points the apps have imported so far, and kept in `node_modules/.mariner/shared/`.
- When an app imports a new entry point (`react/jsx-dev-runtime`), the package is built again and every open page reloads, as with Vite's own dependency optimizer.
- The known entry points are saved in `node_modules/.mariner/shared/specifiers.json`. The next session builds them as it starts, so the first requests do not wait.
- Shared modules are served with `Cache-Control: no-cache`.
- Every session builds the packages afresh, so after upgrading one, a restart is enough.

### Dependency Pre-bundling

Vite pre-bundles an app's npm packages. Mariner points it at the app's navigator (`optimizeDeps.entries`), so it finds what the app uses from there. It leaves out imports of other apps (`navigator:*`, in `optimizeDeps.exclude`), which the browser resolves when it runs them, and the packages in [`shared`](#shared-dependencies), which come from `/_shared/`.
