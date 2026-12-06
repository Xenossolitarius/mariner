# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - Unreleased

### Breaking

- Requires Node.js `^22.18.0 || ^24.11.0 || >=26.0.0` (was `>=20.19`). Node 20 is end-of-life, and the bundled CLI libraries and `rolldown-plugin-dts` need Node 22.18+
- `vite` peer dependency narrowed to `^8.0.0` (was `^5 || ^6 || ^7 || ^8`): Mariner configures builds through Vite 8's `rolldownOptions`
- The CLI is `sail` (alias `sail-cli`), the name its `--help` always used; the `mariner` and `mariner-cli` executables are removed. Replace `mariner dev` with `sail dev`, and so on, in scripts
- With `--import-map`, a built navigator is two files: `navigator.js`, a stable pointer (`export * from "./navigator-[hash].js"`), and `navigator-[hash].js`, the code. Importing `/{app}/navigator.js` by URL works as before; tools that read `dist/{app}/navigator.js` as the code (to inline it into a template, say) must read the file named by `entry` in `mariner-manifest.json` instead. Without `--import-map` (the default), `navigator.js` is the code, as in 2.x
- `sail build` ends by linking `dist/{rootBase}/` as a whole (see Added), so it can rewrite files of apps it did not build: those whose imports of a shared package now name a different hashed module. When deploying a partial build, deploy every file it changed, or the whole dist dir
- SSR builds (`--ssr`) load cargo from `/{app}/cargo-data.js`, which `sail serve` answers per request, instead of `sail serve` prepending `const __MARINER_CARGO__=…` to the navigator. Build and serve with the same major version. When cargo fails, `useCargo()` returns `null`
- `sail serve --rootBase <base>` reads the build from `{dist}/{base}`, where `sail build --rootBase <base>` writes it. If you passed the base in `--dist` too (`--dist dist/<base>`), drop it
- Unused exports removed from `mariner-fe`: the `ServerCommands` enum and `ServerCommand` type, and the `MarinerMode`, `MarinerEnvs` and `MarinerInlineConfig` types. `getMarineConfigPaths` is renamed `getMarinerConfigPaths`, and `MarinerGlobal.fleet` is `FleetConfig | null` (an invalid fleet config was `false`)
- Navigator contract v2: `navigator.mount(target, props?)` mounts one instance of the app and returns its handle, `{ update(props), unmount() }`; the navigator itself has no `unmount`. `target` is a CSS selector or an element: a string is always a selector, so a React app is mounted with `mount('#app3')`, not `mount('app3')`, and a target that matches nothing throws, naming the selector. Several mounts of one navigator are several instances, each with its own state
- The framework adapters moved to entries of their own and create the framework app themselves, one per mount: `createVueNavigator(Component, { setup })` from `mariner-fe/navigator/vue` (was `createVueNavigator(app)` with an app made by `createApp`; plugins go in `setup: (app) => app.use(pinia)`, which runs on each app) and `createReactNavigator(Component, { root })` from `mariner-fe/navigator/react` (was `createReactNavigator(createRoot, Component)`). `mariner-fe/navigator` keeps `defineNavigator`, `useCargo`, the contract's types and `resolveTarget`, and imports no framework. `vue`, `react` and `react-dom` are optional peer dependencies: an app installs its own framework, as it already did
- `defineNavigator` types a navigator of contract v2: its `mount` returns `{ update, unmount }`. `defineNavigator({ … })` keeps the object's own type, `defineNavigator<Props>({ … })` types the props; it took and returned `any`
- In `sail dev`, the apps of a shared fleet are at `/{app}/navigator.js`, as isolated apps and builds are, instead of `/{fleet}/{app}/navigator.js`. Pages that load a fleet app in dev drop the fleet segment. The fleet's own Vite server (`@vite/client`, pre-bundled dependencies) moves to `/_fleet/{fleet}/`
- `mariner-fe/plugins`:
  - `resolveVirtualNavigatorsShared` is renamed `resolveVirtualNavigatorsFleet` ("shared" now means shared dependencies only).
  - Both navigator plugins take one options object instead of the internal server options: `resolveVirtualNavigators({ navigators, rootBase })`, `resolveVirtualNavigatorsFleet({ navigators, fleet, rootBase })`.
  - `transformBuildAssets` and `transformBuildAssetsShared` are replaced by `buildAssetUrls({ base })`, which leaves assets to Vite.
  - Their Vite plugin names start with `mariner-`.
- Built assets are named, inlined and placed by Vite:
  - Hashed files are `[name]-[hash].[ext]` (were `[name].[hash].[ext]`).
  - Files under 4 KiB are inlined as data URLs.
  - `public/` files are copied as they are, without a hashed copy.
  - In JavaScript, asset URLs are relative to the module (`new URL('logo-[hash].png', import.meta.url)`). In CSS, they are `/{rootBase}/{app}/…`, after the `--public-url` origin when one is given.
- In `sail dev`, `navigator:*` and shared-dependency imports are full URLs on the dev server (`http://localhost:3000/shared/navigator.js`), as Vite's own dev asset URLs already were. They are built on the dev server's origin: `--hostname` and `--port`, the machine's network address for `--hostname 0.0.0.0` or `::`, or `--origin` (see Added)
- Each command accepts only its own options: `--debug` belongs to `sail dev`, `--threads` to `sail build` and `sail generate`. Passing one elsewhere is an unknown option error; it was ignored

Migrating a navigator to contract v2:

```ts
// Vue, 2.x
import { createVueNavigator } from 'mariner-fe/navigator'
const app = createApp(App)
app.use(pinia)
export const navigator = createVueNavigator(app)
// Vue, 3.0: one app per mount, setup runs on each
import { createVueNavigator } from 'mariner-fe/navigator/vue'
export const navigator = createVueNavigator(App, { setup: (app) => app.use(pinia) })

// React, 2.x
export const navigator = createReactNavigator(createRoot, App)
// React, 3.0
import { createReactNavigator } from 'mariner-fe/navigator/react'
export const navigator = createReactNavigator(App)

// A host page, 2.x
navigator.mount('app3') // React: an element id; Vue: a selector
navigator.unmount()
// A host page, 3.0
const app3 = navigator.mount('#app3', { title: 'Hi' })
app3.update({ title: 'Hello' }) // new props, same state
app3.unmount()

// A hand-written navigator, 3.0: mount returns its instance's handle
import { defineNavigator, resolveTarget } from 'mariner-fe/navigator'
export const navigator = defineNavigator<{ title?: string }>({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    const app = render(element, props)
    return { update: (next) => app.update(next), unmount: () => element.replaceChildren() }
  },
})
```

### Added

- Navigator props: `mount('#app1', { title: 'Hi' })` passes them, `update(props)` replaces them and the app re-renders with its state kept (the Vue adapter renders the component with a `shallowReactive` props object, the React adapter renders it again). The adapters infer the props from the component where TypeScript sees its type, or take them explicitly (`createVueNavigator<{ title?: string }>(App)`, for a `.vue` file under a shim). Types `Navigator<Props>`, `MountedNavigator<Props>`, `NavigatorProps<typeof navigator>` and `AnyProps` are exported from `mariner-fe/navigator` (and the adapter entries), and `sail generate` writes each navigator's props into `.mariner/mariner.d.ts`
- `<mariner-island>`: a custom element that mounts an app where it stands, for server-rendered pages and CMS content: `<mariner-island name="app1" props='{"title":"Hi"}' loading="visible">fallback</mariner-island>`. Its runtime is one module with no imports (about 10 kB, 3 kB gzipped), `mariner-island.js`: `sail dev` serves it at `/{rootBase}/mariner-island.js`, `sail build` writes it to `dist/{rootBase}/mariner-island.js` (linked or `--import-map`), `sail serve` sends it `no-cache`, and `sail link`/`sail map` keep the one a merged dist dir has (or write it when none does). A `name` loads `{name}/navigator.js` next to the runtime's own URL, `src` any navigator URL. The children are the fallback until the app mounts, and stay when it fails. A change to the `props` attribute (JSON) or property updates the app; a change to `name` or `src` mounts the other app; removing the element unmounts it (a move within one task does not). `loading="visible"` waits until it scrolls into view, `loading="idle"` until the page is idle. It dispatches `mariner-island:mount` and `mariner-island:error` (with the phase that failed, after `console.error`), imports each navigator module once however many islands use it, and still mounts a navigator of contract v1, with one warning. `mariner-fe/island` defines it for bundled pages (`setIslandBase(url)` says where the apps are); `MarinerIslandElement` is in `HTMLElementTagNameMap`, and `sail generate` fills the global `MarinerIslands` map, so `MarinerIslandElement<'app1'>` has typed props. The dev index page shows each app's island
- `island` build warning: `sail build` could not write `mariner-island.js` (mariner-fe is not built)
- `shared` config option: dependencies loaded from one URL (`/_shared/vue@3/index.js`) instead of bundled into every app, so all apps on a page use one copy. Each package is built once per compatibility line (major, `0.minor` below 1.0) from the highest version installed, with every entry point the apps import; shared packages import each other (`pinia` → `vue`) from `/_shared/` too. CommonJS packages such as React keep their named exports. The build warns when an app's declared range does not accept the version built for its line. Bundling stays the default, and `build.rolldownOptions.external` still works for dependencies the host page provides
- Shared dependencies in `sail dev`: the dev server serves development builds from the same `/_shared/` URLs, rebuilding a package (and reloading pages) when an app imports a new entry point of it
- `mariner-manifest.json` next to each navigator: entry, exports, immutable files, sha384 integrity, imported navigators, shared dependencies, cargo mode, and how its code reaches `_shared/` (`links`, with the `pins` the link step made)
- Linked builds, the default: `sail build` builds the apps importing shared packages by their stable URL (`/_shared/vue@3/index.js`), then links the whole dist dir: Rolldown's parser finds every import in every app module, shared fleet chunk and shared package, and each import of a shared package is rewritten to name its content-hashed module (`/_shared/vue@3/index-muxI2Ppv.js`), shared packages in dependency order (pinia after vue). A module that changes gets a new content-hashed name, and the files that name it (`.vite/manifest.json`, Vite's preload lists, sourcemaps) follow. `navigator.js` is the app's code at a stable URL, apps keep importing each other by `navigator.js`, and `_shared/` has no pointers, so one `<script type="module">` importing `/{app}/navigator.js` loads the app and everything it links, with no pointer requests and no import map. Linking a linked dir changes nothing. The trade-off: a new build of a shared package reaches the apps by relinking them (which `sail build` does for the whole dist dir), not by moving a pointer; see Building: What Linking Means for Deployments
- `sail link`: links a dist dir merged from separate builds (re-indexing `_shared/` first), so every app imports the shared packages the dir now has; it removes the `_shared` pointers that linked code does not use, replaces an `--import-map` build's map with the names-only `importmap.js`, links the releases the dir keeps and writes their index again, says `nothing to change` when the dir is linked, and fails, writing nothing, when an app imports a navigator or shared module the dir does not have
- `sail build --import-map`: the other layout, with stable pointers (`navigator.js` and `_shared/{name}@{line}/{entry}.js`, each re-exporting its content-hashed module) that the code imports, so a new build of a shared package reaches apps built earlier by moving its pointer. It writes an optional import map, `importmap.json` and `importmap.js`, mapping every pointer to its hashed module, with `navigator:<name>` names and integrity: pages that add it skip the pointer requests. `--public-url <origin>` makes its URLs absolute for pages on another origin; `sail map` writes it again for a dist directory merged from separate `--import-map` builds, re-indexing `_shared/` from each package's `mariner-package.json`, and refuses a linked directory
- `sail serve` cache headers: `immutable` for content-hashed files, `no-cache` for `navigator.js`, pointers, the import map and manifests, `no-store` for `cargo-data.js`. It serves `_shared/` and the import map, answers `HEAD`, and rejects other methods with `405`
- Guided setup: plain `sail` in a terminal asks what to do (dev server, build, serve, generate types, link a merged build, write the import map), which apps (a fleet, then an app picker that filters as you type), and only the options that command needs (port, HTTPS, SSR, import map, public URL, dist directory). It ends with the command line that does the same (`↳ next time: sail dev -f shared-vue -p 3001`), and remembers the answers per workspace in `node_modules/.mariner/sail-choices.json` to preselect them next time
- `-y, --yes` on `dev`, `build`, `generate` and `serve`: never prompt; take the last choices (or the defaults) and print the command line that ran
- `-n, --navigator` takes several apps: `-n app1,app2`, or the flag repeated
- `SAIL_*` environment variables set option defaults (`SAIL_PORT`, `SAIL_HOSTNAME`, `SAIL_FLEET`, `SAIL_MODE`, `SAIL_ROOT_BASE`, `SAIL_PUBLIC_URL`, `SAIL_DIST`, `SAIL_THREADS`, `SAIL_RELEASE`); a flag wins, and `--help` names each one. Vite never exposes them to the apps, unlike `MARINER_*`
- Wrong values are caught before anything starts. In a terminal, an unknown app or fleet suggests the closest name and opens the picker, and a port in use offers the next free one. Without a terminal, the command fails and names the flag to pass (`Pass a free port: sail dev --port 3001`). Unknown commands and options suggest the one probably meant (`sail biuld` → `Did you mean build?`)
- `--help` is colored in a terminal and lists examples for every command
- An invalid `fleet.config.json` warning names the fleet and key (`"shared-vue.mode" must be one of: shared, isolated`), and a fleet that lists an app the workspace does not have is reported with the closest name. `MarinerGlobal.fleetProblem` (from `getMarinerSetup()`/`getMarinerGlobals()`) holds the warning instead of it being printed there
- `sail dev` prints, once ready, each app with its mode (`isolated` or its shared fleet) and navigator URL, and the shared packages served; a box in a terminal, plain stable lines otherwise
- `sail dev` labels every log line with a timestamp and the app it is about (`14:02:11 [app1] hmr update /src/App.vue`), in a color per app: each Vite server logs through Mariner, a shared fleet's lines go to the app whose file they name, and the shared dependency builder (`[_shared]`) and the dev server (`[mariner]`) have labels of their own. The cargo logs one line per run (`cargo ran in 3 ms`), and a failing cargo is a warning on its app. Warnings and errors go to stderr, in yellow and red, or with `warning:`/`error:` without colors
- `sail dev` keyboard shortcuts, in an interactive terminal only: `h` help, `o` open the browser, `u` show the URLs again, `r` restart, `t` generate types, `l` toggle the request log, `c` clear, `q` quit. Without a terminal, stdin is never read
- `r` in `sail dev` finds the apps again and restarts the Vite servers on the same port: every `mariner.config` is loaded anew, `fleet.config.json` is read again, and the selection `sail dev` started with (`--all`, `--fleet`, `-n`, or what the prompts chose) is applied once more, so added apps run, removed ones stop and apps move between fleets. It says what changed (`added app9 (isolated) /app9/navigator.js`, `removed legacy-app`, `app2: isolated → fleet shared-vue`); a fleet that is gone or a selection with no app left fails the restart and keeps the running servers
- `sail dev --origin <url>` (`SAIL_ORIGIN`): the origin the dev URLs are built on (imports of other apps and shared packages, Vite's asset URLs, the printed URLs), for a proxy, a tunnel or a host name of your own. With `--hostname 0.0.0.0` or `::` and no `--origin`, they use the machine's network address (its first IPv4 address that is not loopback), so other devices on the network can load the apps
- `sail dev -o, --open [url]` (`SAIL_OPEN`): opens your host page, a path on the dev server, or the dev index page once the server is ready; `BROWSER` names the browser, `BROWSER=none` opens nothing
- The dev server's root (`/{rootBase}/`) answers a small page listing the apps, their mode and navigator URLs, and the shared packages, with a link to each app's preview page and to all of them together
- `sail dev` serves `/{rootBase}/importmap.js`, the URL of an `--import-map` build's: a classic script for a host page's `<head>` that adds an import map of the running apps (`navigator:app1` → `http://localhost:3000/app1/navigator.js`, URLs from the script's own `src`, so a page on another origin works), and, when a React app runs, React Fast Refresh's preamble: every React app's refresh runtime, each keeping its refresh handler, so an edit to any of several isolated React apps refreshes it in place (a preamble pasted for one app refreshed only that one). It replaces the hand-written preamble pages needed for React apps in dev; it does not load the island runtime, which keeps its own tag in dev and production alike
- Preview pages, in `sail dev`: `/{rootBase}/_preview/{app}`, `/_preview?apps=app1,app3` and `/_preview` (every app with a navigator to mount) render the apps as `<mariner-island>`s on a page made per request, nothing written to disk, with a panel in a shadow root: a JSON props editor per instance (the app's `update` runs, its state stays; text that is not a JSON object is reported), unmount and remount, another instance, the app's last cargo run (read without running it again) and every island error and uncaught error of the page. The ready box lists `_preview`
- Host template for preview pages: `mariner.host.html` in the directory `sail` runs from. The dev scripts go first in its `<head>`, the islands replace its `<!-- mariner -->` placeholder (without one they go at the end of `<body>`, with a warning), and its relative URLs load from its folder at `/_preview/@host/` (styles, images, fonts and media, and other files only when the template names them; never dot files or `node_modules`). Open previews reload when the template or one of its files changes
- `sail serve --preview`: the same preview pages for a build (built navigators, the build's `importmap.js` first when it has one, the host template, an SSR app's last cargo run). Off by default
- `sail doctor` reports the preview pages' host template (found, with or without its placeholder), and fails an app named `_shared`, `_fleet`, `_preview`, `_releases` or `_mariner`, URL segments Mariner keeps
- `resolveCargo()` (`mariner-fe/plugins`) takes an optional `onRun({ app, ms, error })`, called after each cargo run instead of the failure warning, and its plugin's `api` says whether an app has a cargo and returns its last run (`hasCargo(app)`, `lastRun(app)`: data, time, duration, error)
- `sail build` shows a live task list in a terminal: the running builds with their time and last lines of Vite output, the apps waiting for a thread and the ones built, then a row per app with its entry module's size and gzip size as linked (the sizes `--json` reports) and its build time (`✔` built, `▲` with its warnings listed under it, `✖` failed with its output kept, at once), a shared fleet's apps with the fleet's one build time under them (`shared-vue: one Vite build for 3 apps · 2.1 s`), the shared dependencies with the link step (`linked: 9 imports pinned · 7 modules rewritten`) or the import map, and a summary (`└  Done in 4.8 s · 1 warning`). Warnings are attributed: a cargo that failed at build time, a Vite or plugin warning naming the app's files, a shared version outside the app's declared range, a navigator or shared package the link step or import map cannot find. Without a terminal it prints stable plain lines (one per app on stdout, warnings and failures on stderr)
- `sail build --json`: the build's report as one JSON document on stdout (apps with entry size, gzip size, files, time and warnings; shared dependencies; `links` mode, link step and import map; totals), the progress on stderr. Its TypeScript types (`BuildReport`, `AppBuildReport`, …) are exported from `mariner-fe`
- `sail generate` shows the same task list: a row per app, JavaScript apps listed as skipped, a failure with its output
- `sail completion <shell>` (zsh, bash, fish, PowerShell): Tab completes the commands and their options, app names after `-n` (one at a time in `app1,app2`), fleets after `-f` and modes after `-m` (from `.env.<mode>` files), read from the workspace without loading any config. The CLI starts without Vite (the commands load it when they run), so a completion takes about 50 ms instead of about 90 ms
- `sail create [name]`: a new app from a template, Vue, React or plain JavaScript, in TypeScript or JavaScript. In a terminal it asks the name, the folder (next to the other apps), the framework, the language, a fleet (one of `fleet.config.json`'s or a new one), dependencies to share and a sample cargo; flags answer each question (`--framework`, `--ts`/`--js`, `--fleet`, `--new-fleet` with `--fleet-mode`, `--shared`, `--cargo`, `--dir`, `--yes`), and without a terminal a missing name or framework fails naming the flag. It writes `package.json` (with the versions the workspace's apps already use), a `mariner.config` with `defineMarinerConfig()`, the navigator, a component, a `tsconfig.json` for TypeScript and the cargo, adds the app to `fleet.config.json` without reformatting it, and ends with the files, what to run next and the command line that does the same without prompts. It never overwrites a file, and removes what it wrote when it fails. First in the guided setup
- `sail doctor`: a checklist of the workspace with a fix for each problem, without starting a server or building: Node against `engines`, each TypeScript app's TypeScript, configs that fail to load, apps without a navigator, duplicate names, `fleet.config.json` and the apps its fleets name, each app's Vite, shared packages not installed or outside an app's declared range, the dev port and the HMR ports (one per Vite server: a shared fleet's apps share one, for the selection `sail dev` ran last), the `--https` certificate cache, `.mariner/mariner.d.ts` against the navigators, and the build: its links (what `sail link` would change, modules it lacks, linked and `--import-map` apps mixed) and its import map. A live checklist in a terminal, plain lines otherwise, `--json` for CI (types `DoctorReport`, `DoctorCheck`… exported from `mariner-fe`); exit code 1 when a check fails. Last in the guided setup
- Shell completion for `sail create` (`--framework`, `--language`, `--fleet`, `--fleet-mode`, `--shared` values) and `sail doctor`
- Build warnings for files an app's (or a shared package's) `mariner-manifest.json` lists that the dist dir does not have (`missing-file`, naming the app to build again), from the link step over the whole dist dir
- Releases: every `sail build` records a release of each app it builds in the dist dir, `_releases/{app}/{id}/release.json` (its manifest, the content-hashed entry module, the cargo of an SSR build; a linked build keeps a copy of `navigator.js` as `navigator-[hash].js` for it), indexed in `_releases/mariner-releases.json`, and makes it live. `--release <id>` (`SAIL_RELEASE`) names it (default: the build time and the entry's hash), `--no-promote` records it without making it live (a PR build), `--no-release` records none; a build whose output is the live release's records none, unless `--release` names one. A promoted build stops the app's canary. `mariner-manifest.json` says which release `navigator.js` is (`release`), and the build report has a `releases` part (`released: pr-123 of 3 apps`)
- `sail releases [app]` lists the releases newest first, the live one, a canary, a release never live and one whose files the dir lacks (`--json`); `sail rollback <app> [id]` makes the release that was live before (or the one named) live again, or stops a canary; `sail promote <app> <id>` makes a release live, `--canary <percent>` gives it to a share of users instead. They rewrite `navigator.js`, the manifest and the cargo from the record, write the release index and the import map again, build nothing, work on any static dir, and refuse (exit 1, changing nothing) a release whose files the dir lacks. In the guided setup (`List releases`), Tab completes their apps and release ids
- Canary in `sail serve`: a release promoted with `--canary <percent>` goes to that share of browsers, each kept on its side by a `mariner_seed` cookie (30 days, `HttpOnly`, `SameSite=Lax`, `Secure` over HTTPS). `sail serve` reads the canaries, the release records and the manifests again at most once a second, so a promote, a rollback or a deploy applies without a restart
- Overrides in `sail serve`, to test a release (a PR build) against the production apps, off by default: `sail serve --overrides` turns them on. Then the `Mariner-Release: app1@pr-123` request header, or the `mariner_release` session cookie that `/{rootBase}/_mariner/override?app1=pr-123&return=<page>` sets before sending the browser back (`app1=current` drops one). They choose what `navigator.js`, the import map and `cargo-data.js` answer, ahead of a canary. Without `--overrides` the header and the cookie are ignored, the endpoint answers `404`, and the import map carries no release list (`?mariner=` has none to pick); a canary works either way. The import map pins every app's chosen release by its content-hashed entry, so the modules a page imports never decide again. Cookies reach a page of another origin only on requests that carry credentials: the classic `importmap.js` script does for a same-site page, a module script (the island runtime's included, for the navigators it imports) needs `crossorigin="use-credentials"` (see Releases: Cookies and Other Origins)
- Overrides without the server: with `sail build --overrides`, `?mariner=app1@pr-123` on a page that loads `importmap.js` maps `navigator:app1` to that release for the tab (kept in `sessionStorage`, `app1@current` drops it, an unknown release is a console warning), on any static host. The map says so on its second line (`// mariner-overrides: on`), and the dir keeps the choice: `sail link`, `sail map`, `sail rollback`, `sail promote` and `--prune` write it as it was, `sail link`/`sail map` `--overrides`/`--no-overrides` change it, `sail doctor` reports a map that takes overrides
- Signed overrides: with `SAIL_OVERRIDE_SECRET` set (read from the environment only), `sail serve --overrides` takes only values signed with it (`app1@pr-123.{expires}.{HMAC-SHA256}`), checked on every request, the cookie's included; an unsigned, foreign, other release's or expired value is ignored. `sail releases sign <app> <id> [--expires 2h] [--json]` mints one and prints the header and the endpoint link with it. The map `sail serve` answers then carries no release list (a static map cannot check a signature), and `sail serve` warns when the secret is set without `--overrides`
- The names-only import map for linked builds: `sail build` (linked) writes `importmap.js`, mapping `navigator:<app>` to each app's `navigator.js` with URLs from the script's own `src` (no pointers, no integrity), so the one tag a host page loads in dev works against every build too. `sail link` writes it again for a merged dir; `sail map` still refuses a linked dir; `sail doctor` checks that it names every app
- `sail link --prune`: after linking, deletes the releases and content-hashed files nothing kept needs: per app it keeps the live release, a canary, the newest `--keep` (5) and any built, live or replaced within `--grace` (`7d`; `12h`, `30m`, `0`), and a file only once it has stopped being needed for longer than the grace period, so pages still running an earlier `navigator.js` keep loading what it names. It never touches host pages, static files or anything Mariner did not write. `--dry-run` lists what it would delete, `--json` prints the plan
- `sail doctor` checks the releases (an index that does not match the records, a live release without a record, a release whose files the dir lacks, a canary of a release the dir does not have)
- The adapters never take the page down: `createVueNavigator` and `createReactNavigator` catch the app's errors (Vue through `app.config.errorHandler`, still calling the one `setup` set; React through an error boundary around the component), and a failed first render (or `setup`) unmounts the app and puts back what the target held before `mount` (its fallback: a skeleton, server HTML). A React app whose render fails later is unmounted the same way; a Vue app keeps running, as Vue does. Each error is a `mariner:error` event on the target (it bubbles): `{ app, instance, phase, error, info }`, phase `mount`, `render`, `update` or `unmount`, typed in `GlobalEventHandlersEventMap` (`NavigatorErrorDetail` from `mariner-fe/navigator`). `mount` throws only when the target matches nothing. The adapters take a `name` (default: the `<mariner-island>`'s `name`, else `navigator`)
- `<mariner-island>` passes the adapters' errors on as `mariner-island:error` with their phase (new phase `render`), shows its fallback again after a failed first render, and takes `timeout="8000"`: a navigator module that has not loaded by then is an `import` error (`TimeoutError`)
- `mountIsland(target, { name | src, props, fallback, loading, timeout })` (`mariner-fe/island`): mounts an app from a script in a `<mariner-island>` it puts into `target`, and never throws: `{ element, ready, update, unmount }`, `ready` settling with `{ mounted: true }` or `{ mounted: false, phase, error }` (`phase: 'target'` when the target matches nothing); `unmount` puts back what the target held
- Performance measures: the adapters measure every `mount` (until Vue mounted, until React committed), `update` (until the new props rendered) and `unmount` as `mariner:{app}:mount`, `:update` and `:unmount` (`performance.measure`, detail `{ app, instance }`), and the island runtime measures loading a navigator, `mariner:{app}:import` (detail `{ app, src }`), so the Performance panel shows each app under Timings and a `PerformanceObserver` can report them. Measuring never throws
- Content Security Policy: everything Mariner adds to a page carries the page's nonce, read from `<meta property="csp-nonce" nonce="…">` (Vite's convention), else from the running script: the `<script type="importmap">` every `importmap.js` inserts (names-only, `--import-map`, `sail serve`'s, `sail dev`'s), the React refresh preamble of `sail dev`, the `<style>` each built app adds for its CSS (`vite-plugin-css-injected-by-js` with Mariner's `injectCode`, which also never throws), and the preview pages' scripts and panel style when the host template has the meta tag. Apps run under `script-src 'nonce-…' 'strict-dynamic'; style-src 'nonce-…'` with no violation (E2E: a linked build, an `--import-map` build, islands and `sail dev`)
- `sail check`: compares what each built app imports from the other apps' navigators with what they export, for every version a page may run (the live one and a canary), and exits 1 when an import is not exported (`app1 imports useCounter from navigator:shared, which shared does not export`). `--against <dir|url>` adds what is deployed (each app's `{url}/{app}/mariner-manifest.json`, the apps the deployed import map lists) and checks both ways, as the apps will be once the dist dir is deployed over them; `--json` for CI. An app imported that is not there and a manifest without recorded imports are warnings. In the guided setup, shell completion and `sail doctor` (an `exports` check)
- `mariner-manifest.json` records `imports`: the names each app imports from each other app's navigator (`{ "shared": ["pinia", "useCounter"] }`; `*` for a namespace import, `export *` or `import()`), read from the built code with Rolldown's parser
- `breaking-export` build warning: after the link step, an app the build made that no longer exports a name another app of the dist dir imports (or that imports a name another app does not export) is warned about, naming `sail check`
- `sail dev` keeps `.mariner/mariner.d.ts` current: a change to a TypeScript app's navigator, or to a script its relative imports reach, generates that app's declarations again 300 ms after the last change and puts them into the file, keeping the other apps' blocks (one generation at a time; changes made meanwhile go into the next; apps whose files are newer than the file come along). One labeled line per run (`navigator.ts changed → .mariner/mariner.d.ts updated in 182 ms`), and an app that fails keeps its last declarations. On by default (about 150 ms of a worker per change); `sail dev --no-types` turns it off. `sail generate`'s API takes `keep` (the apps whose blocks stay when they are not generated)
- A dev overlay on any page that loads `sail dev`'s `importmap.js`: <kbd>Alt</kbd>+<kbd>Shift</kbd>+<kbd>M</kbd>, or `?mariner-overlay` in the page's URL (kept for the tab until closed), shows the navigators on the page (version, release, its islands and their state, instances mounted, when `navigator.js` loaded, the last measure), each app's cargo, the errors since the page loaded (`mariner:error`, `mariner-island:error`) and the `mariner:*` measures, in a shadow root with the page's CSP nonce. Hidden by default and loaded only when opened (`/{rootBase}/mariner-overlay.js`); builds have none
- es-module-shims in shim mode: every `importmap.js` (names-only, `--import-map`, `sail serve`'s, `sail dev`'s) inserts its map as an `importmap-shim` when `window.esmsInitOptions.shimMode` is set or the page has a `module-shim`/`importmap-shim` script, so es-module-shims resolves `module-shim` scripts and `importShim()` with it (an `--import-map` build's integrity included). Documented in Import Maps, with polyfill mode, CSP and Safari's import map integrity (WebKit bug 326340); E2E in Chromium against both kinds of build
- The release in the measures and errors: `importmap.js` notes the release each app runs as `window.__MARINER__.releases` (`MarinerPage`; a build's live releases, the ones `sail serve` chose, an override's), and the `mariner:{app}:*` measures, `mariner:error` and the island events carry it as `release`, so monitoring can split numbers by release
- `ready` on a mounted navigator (contract v2, optional): a promise that settles once the first render is on the page. `createReactNavigator`'s settles at React's first commit and rejects when the first render fails; an island and `mountIsland` wait for it

### Changed

- `sideEffects` in mariner-fe's `package.json` lists `dist/island/index.mjs` (was `false`): `import 'mariner-fe/island'` defines the element, so bundlers must keep it; every other module stays free of side effects
- Type generation (`sail generate`) uses Rolldown with `rolldown-plugin-dts` instead of `vite-plugin-dts`, with your project's own TypeScript: 5.x and 6.x through `tsc`, TypeScript 7 through `tsgo`
- `.mariner/mariner.d.ts` references package types inline (`import("pinia").Pinia`) instead of through import statements
- `rolldown` and `rolldown-plugin-dts` are dependencies; `typescript` (`>=5`) is an optional peer dependency
- Updated dependencies: `glob` 15, `vite-plugin-css-injected-by-js` 5, and in the bundled CLI `commander` 15
- The CLI's output uses `@clack/prompts` (prompts, spinner, boxes) and Node's `util.styleText` (colors, honoring `NO_COLOR` and `FORCE_COLOR`) instead of `inquirer`, `ora`, `boxen` and `chalk`; the `--https` certificate comes from `selfsigned` instead of `node-forge`, loaded only when `--https` is passed. Dropping `node-forge` and `inquirer` takes about 0.6 MB out of the package's `dist/`
- Plain `sail` in an interactive terminal opens the guided setup instead of starting `sail dev`. Without a terminal (piped, `CI` set, `TERM=dumb`) it still runs `sail dev`
- Commands never prompt without an interactive terminal: `sail dev`, `build` and `generate` without `--all`, `--fleet` or `--navigator` select the only app, take the last selection with `--yes`, or else fail and name the flags to pass
- CLI errors (unknown app or fleet, nothing selected, no navigators found, no build to serve, a port in use) exit with code 1, printing the error and what to run next, without a stack trace; they exited with 0. A canceled prompt exits with 130
- `sail dev` and `sail serve` check the port before starting, instead of failing with `EADDRINUSE` once the Vite servers are up
- Without a terminal, the CLI prints plain lines: no logo, boxes or spinners
- Bundled with obuild (Rolldown) instead of unbuild; licenses of bundled dependencies ship in `dist/THIRD-PARTY-LICENSES.md`
- `sail serve` reads files from disk per request: a redeployed navigator or cargo is served without a restart. It reads the manifests again at most once a second instead of once at startup, so content-hashed files deployed later are `immutable` without a restart, and answers every file with an `ETag` (`304` when the browser has it); `navigator.js`, the import map and `cargo-data.js` say `Vary: Origin, Cookie, Mariner-Release`. A request with an `Origin` gets that origin back with `Access-Control-Allow-Credentials: true` instead of `*` (so cookies can choose a release); `_releases/` is never served
- A build or `sail link` keeps a module it renames when a page may have loaded it (the manifests listed it before) and it still loads, instead of deleting it: pages running the earlier `navigator.js` keep working through a deploy. `sail link --prune` deletes it once nothing needs it
- A linked build or `sail link` replaces an `--import-map` build's `importmap.json`/`importmap.js` with the names-only `importmap.js`, instead of removing them (the `IMPORT_MAP_REMOVED` warning says so)
- Cargo runs through Vite's module runner (`runnerImport`) in dev and build: it can import TypeScript without extensions and read `import.meta.env`, and in dev an edit to any file it imports re-runs it and reloads the page
- Mariner's Vite plugins use Rolldown hook filters, so modules they do not handle never reach their JavaScript hooks
- `--public-url` also sets the origin of asset URLs in CSS, so styles work on pages of another origin
- `sail dev --debug` logs each request with the app that answered it, the file it was routed to, the status and the time; it starts the request log that `l` toggles
- The Vite servers of `sail dev` no longer clear the screen (`clearScreen: false`)
- A build or type generation that fails in a worker thread rejects with its error, which the CLI reports (exit 1), and the worker is replaced; an uncaught error in a worker crashed the process
- An app that fails no longer stops `sail build`: every app is built and reported, then the shared dependencies, the link step and the import map are skipped (the dist dir keeps the last ones) and the build exits 1. Likewise `sail generate` runs every app and keeps the last `.mariner/mariner.d.ts` when one fails
- `sail build` starts no more worker threads than apps to build on their own (a shared fleet builds in the main thread)
- `sail build` sets the build options a navigator needs itself (its entry, `preserveEntrySignatures: 'exports-only'`, the Vite manifest), so a `mariner.config` that exports a plain object or uses Vite's `defineConfig()` builds like one with `defineMarinerConfig()`. An app whose entry exports nothing fails its build, naming the app and the file, instead of building an empty `navigator.js`
- After plain `sail` hands over to a command, the command continues the guided setup's frame (no second intro), and the command line that does the same (`↳ next time: …`) is printed once, with every answer, where the questions end (for `sail create`, after its own questions)
- `sail dev --https` reuses its cached certificate while the certificate itself is valid for more than two more days, and makes a new one otherwise (also for a file without a key or certificate); it went by the file's age. `sail doctor` says until when it is valid, or that the next start renews it
- `t` in `sail dev` waits for a generation already running and then generates every TypeScript app, instead of saying it is busy; its outcome is the same one line. `sail doctor`'s fix for old types names that `sail dev` keeps them current
- The E2E job of CI builds the package and the playground (linked, and `--import-map --rootBase live`) and runs every Playwright project in Chromium (it ran 6), with the browser cached by Playwright's version
- The E2E screenshots stay tracked in `packages/mariner/e2e/screenshots/`, and a run no longer rewrites them unless the page changes: they are taken once the fonts and images are loaded, with animations off and no caret, over a fixed background (still never compared: review a change in the git diff). They are attached to the HTML report too

### Fixed

- The CLI crashed on start with `ERR_PACKAGE_IMPORT_NOT_DEFINED` (`#ansi-styles`): the build left chalk's internal imports unresolved (affects 2.1.0)
- `dev --port` with a port above 3555 (e.g. 5173, 8080) or below 2901 failed to start: HMR WebSocket ports were computed outside the valid range. Ports 3000–3554 keep the HMR ports they had
- `--version` always printed `1.0.0`; it now reports the installed mariner-fe version
- A workspace with a single app selected nothing unless `--navigator` named it
- Picking a fleet interactively (`--fleet` without a name) ran a shared fleet's apps isolated; it now uses the fleet's mode, like `--fleet <name>`
- An unknown `--fleet <name>` crashed; it now lists the fleets and exits
- `--all`, `--navigator` and `--fleet` selected apps without a navigator, and the dev server or build then failed; they are skipped with a note
- An invalid `fleet.config.json` was ignored silently; it is ignored with a warning naming the schema errors, as documented
- `sail build` and `sail generate` hung on a machine with one CPU core: the worker pool started no workers
- In dev, an import of `navigator:app10` became `/app1/navigator.js0` when an app named `app1` existed
- In dev, an isolated app importing an app of a shared fleet (`sail dev --all --fleet shared-vue`) got a 404: the import pointed at `/{app}/navigator.js`, where the fleet app was not served
- In dev, `navigator:*` imports ignored `--rootBase` (`/shared/navigator.js` instead of `/mfe/shared/navigator.js`)
- In dev, a route matched the start of another app's name: an app `shared` took the requests of `/shared-vue/…`
- The interactive project picker pre-selected invalid projects, which were then returned even though they were shown as disabled
- Docs named the type generation command `generate-types`; it is `generate`
- `--rootBase` with slashes (`/mfe`, `mfe/`) produced `//mfe/…` URLs; the slashes are now ignored
- `sail build --navigator <app>` failed when the app imports another app (`navigator:shared`) that is not part of the same build: "failed to resolve import". Apps outside the build now resolve to their URL, so each app can be built and deployed on its own
- `sail serve` sent static files without a `Content-Type`, missed `navigator.js` requests that had a query string, and let a path with `..` read files outside the dist directory
- Assets referenced from CSS (`url(./bg.png)`) pointed at `/bg.png` instead of `/{app}/bg.png` in a build
- A shared fleet build failed on a root-relative `public/` file (`/vite.svg`)
- In a shared fleet, a `public/` file resolved to whichever app had one by that name; it is the importing app's own first
- In dev, editing a file that `cargo.ts` imports had no effect until the server restarted
- In dev, the cargo ran once and its data stayed until a cargo file changed. As documented, it now runs on every page load
- In dev and build, a cargo that threw failed its module (and the build). As documented, it is now a warning and `useCargo()` returns `null`
- In a shared fleet, `useCargo()` in an app named like the start of another (`app1`, `app10`) could get the other app's cargo
- The link step left a rewritten module's sourcemap as it was, so positions after a rewritten import on the same line (the whole module, when minified) mapped to the wrong source column; the mappings now move with the code, in `.map` files (also hidden ones) and inline `data:` maps, and an inline map is no longer replaced by a reference to a file that does not exist
- `sail build`'s rows showed each app's sizes before linking; `--json` reported the linked ones
- A shared fleet's build time was shown on each of its apps' rows, as if each took that long
- `sail dev --hostname 0.0.0.0` built dev URLs on `0.0.0.0`, which other devices cannot reach
- The library's and the build workers' bundled chunks could be overwritten by the CLI's when they had the same name (each bundle has its own chunk folder now)
- The link step took any URL starting with the dir's base for a file of the dir: with `--rootBase mfe`, `/mfe-old/…` was read as `-old/…`, and an import outside the base (code built for another `--rootBase`) was reported as a missing shared package. `sail link` now fails naming the URL and the `--rootBase` to build with, and `sail build` warns the same way
- A React island dispatched `mariner-island:mount` (and `mountIsland`'s `ready` settled `{ mounted: true }`) before React's first render, so a component that threw on it reported a mount and then an error. The mount event and `ready` now follow the first commit: a failed first render is only a `render` error, with the fallback back

## [2.1.0] - 2026-03-24

### Added

- Cargo HMR: editing `cargo.ts` / `cargo.js` re-runs the cargo function and reloads the page
- Cross-app HMR in isolated mode: when a navigator file changes in one app's Vite server, the other apps' dev servers reload so they pick up the updated cross-app imports

## [2.0.0] - 2026-03-23

### Added

- Cargo system: server-side data injection via `useCargo()` and `cargo.ts`
- Serve mode: production Node.js server with per-request cargo injection (`mariner serve`)
- `--ssr` flag for `mariner build` to support serve mode
- Virtual module `virtual:mariner-cargo` for singleton cargo data across app files
- Tailwind CSS 4 support via `@tailwindcss/vite` plugin
- VitePress documentation site with guides, API reference, and examples
- GitHub Actions CI/CD: CI checks, npm publish on release, docs deploy
- E2E test helpers (`e2e/helpers.ts`) to reduce duplication across test files

### Changed

- `resolveCargo` plugin now uses virtual module pattern instead of inline JSON replacement
- `resolveCargo` runs after Vue compiler (removed `enforce: 'pre'`) for `.vue` file support
- Moved CLI deps (`boxen`, `chalk`, `commander`, `inquirer`, `ora`, `node-forge`) to devDependencies
- Moved `vite-plugin-dts` and `vite-plugin-css-injected-by-js` to devDependencies
- Externalized `vite-plugin-dts` from bundle — dist size reduced from 22 MB to 1.9 MB
- Widened `vite` peer dependency to `^5 || ^6 || ^7 || ^8`
- Runtime dependencies reduced from 11 to 3 (`ajv`, `defu`, `glob`)
- Added `sideEffects: false` to package.json
- Removed bogus `require` conditions from package exports (ESM-only)
- Removed redundant `typesVersions` field
- Shared fleet now uses `tailwind-vue` instead of `app2`
- Shared fleet mode: apps share a single Vite dev server

## [1.0.1] - 2025-01-15

### Added

- Fleet config validation with AJV schema

## [1.0.0] - 2025-01-01

### Added

- Initial release
- Dev server with per-app Vite middleware
- Production build with worker pool
- Vue and React navigator adapters
- Virtual module resolution (`navigator:appname`)
- Type generation (`mariner generate-types`)
- Fleet configuration
- CSS injection via `vite-plugin-css-injected-by-js`
