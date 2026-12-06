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
- `defineNavigator` takes a navigator (`mount` and `unmount`) and returns its own type, so `mount(id)` gets `id: string` as documented; it took and returned `any`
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
- In `sail dev`, `navigator:*` and shared-dependency imports are full URLs on the dev server (`http://localhost:3000/shared/navigator.js`), as Vite's own dev asset URLs already were. They come from `--hostname` and `--port`: to test from another device, bind to the machine's network address rather than `0.0.0.0`
- Each command accepts only its own options: `--debug` belongs to `sail dev`, `--threads` to `sail build` and `sail generate`. Passing one elsewhere is an unknown option error; it was ignored

### Added

- `shared` config option: dependencies loaded from one URL (`/_shared/vue@3/index.js`) instead of bundled into every app, so all apps on a page use one copy. Each package is built once per compatibility line (major, `0.minor` below 1.0) from the highest version installed, with every entry point the apps import; shared packages import each other (`pinia` → `vue`) from `/_shared/` too. CommonJS packages such as React keep their named exports. The build warns when an app's declared range does not accept the version built for its line. Bundling stays the default, and `build.rolldownOptions.external` still works for dependencies the host page provides
- Shared dependencies in `sail dev`: the dev server serves development builds from the same `/_shared/` URLs, rebuilding a package (and reloading pages) when an app imports a new entry point of it
- `mariner-manifest.json` next to each navigator: entry, exports, immutable files, sha384 integrity, imported navigators, shared dependencies, cargo mode, and how its code reaches `_shared/` (`links`, with the `pins` the link step made)
- Linked builds, the default: `sail build` builds the apps importing shared packages by their stable URL (`/_shared/vue@3/index.js`), then links the whole dist dir: Rolldown's parser finds every import in every app module, shared fleet chunk and shared package, and each import of a shared package is rewritten to name its content-hashed module (`/_shared/vue@3/index-muxI2Ppv.js`), shared packages in dependency order (pinia after vue). A module that changes gets a new content-hashed name, and the files that name it (`.vite/manifest.json`, Vite's preload lists, sourcemaps) follow. `navigator.js` is the app's code at a stable URL, apps keep importing each other by `navigator.js`, and `_shared/` has no pointers, so one `<script type="module">` importing `/{app}/navigator.js` loads the app and everything it links, with no pointer requests and no import map. Linking a linked dir changes nothing. The trade-off: a new build of a shared package reaches the apps by relinking them (which `sail build` does for the whole dist dir), not by moving a pointer; see Building: What Linking Means for Deployments
- `sail link`: links a dist dir merged from separate builds (re-indexing `_shared/` first), so every app imports the shared packages the dir now has; it removes the `_shared` pointers and import map that linked code does not use, says `nothing to change` when the dir is linked, and fails, writing nothing, when an app imports a navigator or shared module the dir does not have
- `sail build --import-map`: the other layout, with stable pointers (`navigator.js` and `_shared/{name}@{line}/{entry}.js`, each re-exporting its content-hashed module) that the code imports, so a new build of a shared package reaches apps built earlier by moving its pointer. It writes an optional import map, `importmap.json` and `importmap.js`, mapping every pointer to its hashed module, with `navigator:<name>` names and integrity: pages that add it skip the pointer requests. `--public-url <origin>` makes its URLs absolute for pages on another origin; `sail map` writes it again for a dist directory merged from separate `--import-map` builds, re-indexing `_shared/` from each package's `mariner-package.json`, and refuses a linked directory
- `sail serve` cache headers: `immutable` for content-hashed files, `no-cache` for `navigator.js`, pointers, the import map and manifests, `no-store` for `cargo-data.js`. It serves `_shared/` and the import map, answers `HEAD`, and rejects other methods with `405`
- Guided setup: plain `sail` in a terminal asks what to do (dev server, build, serve, generate types, link a merged build, write the import map), which apps (a fleet, then an app picker that filters as you type), and only the options that command needs (port, HTTPS, SSR, import map, public URL, dist directory). It ends with the command line that does the same (`↳ next time: sail dev -f shared-vue -p 3001`), and remembers the answers per workspace in `node_modules/.mariner/sail-choices.json` to preselect them next time
- `-y, --yes` on `dev`, `build`, `generate` and `serve`: never prompt; take the last choices (or the defaults) and print the command line that ran
- `-n, --navigator` takes several apps: `-n app1,app2`, or the flag repeated
- `SAIL_*` environment variables set option defaults (`SAIL_PORT`, `SAIL_HOSTNAME`, `SAIL_FLEET`, `SAIL_MODE`, `SAIL_ROOT_BASE`, `SAIL_PUBLIC_URL`, `SAIL_DIST`, `SAIL_THREADS`); a flag wins, and `--help` names each one. Vite never exposes them to the apps, unlike `MARINER_*`
- Wrong values are caught before anything starts. In a terminal, an unknown app or fleet suggests the closest name and opens the picker, and a port in use offers the next free one. Without a terminal, the command fails and names the flag to pass (`Pass a free port: sail dev --port 3001`). Unknown commands and options suggest the one probably meant (`sail biuld` → `Did you mean build?`)
- `--help` is colored in a terminal and lists examples for every command
- An invalid `fleet.config.json` warning names the fleet and key (`"shared-vue.mode" must be one of: shared, isolated`), and a fleet that lists an app the workspace does not have is reported with the closest name. `MarinerGlobal.fleetProblem` (from `getMarinerSetup()`/`getMarinerGlobals()`) holds the warning instead of it being printed there
- `sail dev` prints, once ready, each app with its mode (`isolated` or its shared fleet) and navigator URL, and the shared packages served; a box in a terminal, plain stable lines otherwise
- `sail dev` labels every log line with a timestamp and the app it is about (`14:02:11 [app1] hmr update /src/App.vue`), in a color per app: each Vite server logs through Mariner, a shared fleet's lines go to the app whose file they name, and the shared dependency builder (`[_shared]`) and the dev server (`[mariner]`) have labels of their own. The cargo logs one line per run (`cargo ran in 3 ms`), and a failing cargo is a warning on its app. Warnings and errors go to stderr, in yellow and red, or with `warning:`/`error:` without colors
- `sail dev` keyboard shortcuts, in an interactive terminal only: `h` help, `o` open the browser, `u` show the URLs again, `r` restart the Vite servers (reloading every `mariner.config`, on the same port), `t` generate types, `l` toggle the request log, `c` clear, `q` quit. Without a terminal, stdin is never read
- `sail dev -o, --open [url]` (`SAIL_OPEN`): opens your host page, a path on the dev server, or the dev index page once the server is ready; `BROWSER` names the browser, `BROWSER=none` opens nothing
- The dev server's root (`/{rootBase}/`) answers a small page listing the apps, their mode and navigator URLs, and the shared packages
- `resolveCargo()` (`mariner-fe/plugins`) takes an optional `onRun({ app, ms, error })`, called after each cargo run instead of the failure warning
- `sail build` shows a live task list in a terminal: the running builds with their time and last lines of Vite output, the apps waiting for a thread, then a row per app as it ends with its entry module's size and gzip size and its build time (`✔` built, `▲` with its warnings listed under it, `✖` failed with its output kept), the shared dependencies with the link step (`linked: 9 imports pinned · 7 modules rewritten`) or the import map, and a summary (`└  Done in 4.8 s · 1 warning`). Warnings are attributed: a cargo that failed at build time, a Vite or plugin warning naming the app's files, a shared version outside the app's declared range, a navigator or shared package the link step or import map cannot find. Without a terminal it prints stable plain lines (one per app on stdout, warnings and failures on stderr)
- `sail build --json`: the build's report as one JSON document on stdout (apps with entry size, gzip size, files, time and warnings; shared dependencies; `links` mode, link step and import map; totals), the progress on stderr. Its TypeScript types (`BuildReport`, `AppBuildReport`, …) are exported from `mariner-fe`
- `sail generate` shows the same task list: a row per app, JavaScript apps listed as skipped, a failure with its output
- `sail completion <shell>` (zsh, bash, fish, PowerShell): Tab completes the commands and their options, app names after `-n` (one at a time in `app1,app2`), fleets after `-f` and modes after `-m` (from `.env.<mode>` files), read from the workspace without loading any config
- `sail create [name]`: a new app from a template, Vue, React or plain JavaScript, in TypeScript or JavaScript. In a terminal it asks the name, the folder (next to the other apps), the framework, the language, a fleet (one of `fleet.config.json`'s or a new one), dependencies to share and a sample cargo; flags answer each question (`--framework`, `--ts`/`--js`, `--fleet`, `--new-fleet` with `--fleet-mode`, `--shared`, `--cargo`, `--dir`, `--yes`), and without a terminal a missing name or framework fails naming the flag. It writes `package.json` (with the versions the workspace's apps already use), a `mariner.config` with `defineMarinerConfig()`, the navigator, a component, a `tsconfig.json` for TypeScript and the cargo, adds the app to `fleet.config.json` without reformatting it, and ends with the files, what to run next and the command line that does the same without prompts. It never overwrites a file, and removes what it wrote when it fails. First in the guided setup
- `sail doctor`: a checklist of the workspace with a fix for each problem, without starting a server or building: Node against `engines`, each TypeScript app's TypeScript, configs that fail to load, apps without a navigator, duplicate names, configs without `defineMarinerConfig()` (whose build drops the navigator's exports), `fleet.config.json` and the apps its fleets name, each app's Vite, shared packages not installed or outside an app's declared range, the dev port and HMR ports, the `--https` certificate cache, `.mariner/mariner.d.ts` against the navigators, and the build: its links (what `sail link` would change, modules it lacks, linked and `--import-map` apps mixed) and its import map. A live checklist in a terminal, plain lines otherwise, `--json` for CI (types `DoctorReport`, `DoctorCheck`… exported from `mariner-fe`); exit code 1 when a check fails. Last in the guided setup
- Shell completion for `sail create` (`--framework`, `--language`, `--fleet`, `--fleet-mode`, `--shared` values) and `sail doctor`

### Changed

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
- `sail serve` reads files from disk per request: a redeployed navigator or cargo is served without a restart
- Cargo runs through Vite's module runner (`runnerImport`) in dev and build: it can import TypeScript without extensions and read `import.meta.env`, and in dev an edit to any file it imports re-runs it and reloads the page
- Mariner's Vite plugins use Rolldown hook filters, so modules they do not handle never reach their JavaScript hooks
- `--public-url` also sets the origin of asset URLs in CSS, so styles work on pages of another origin
- `sail dev --debug` logs each request with the app that answered it, the file it was routed to, the status and the time; it starts the request log that `l` toggles
- The Vite servers of `sail dev` no longer clear the screen (`clearScreen: false`)
- A build or type generation that fails in a worker thread rejects with its error, which the CLI reports (exit 1), and the worker is replaced; an uncaught error in a worker crashed the process
- An app that fails no longer stops `sail build`: every app is built and reported, then the shared dependencies, the link step and the import map are skipped (the dist dir keeps the last ones) and the build exits 1. Likewise `sail generate` runs every app and keeps the last `.mariner/mariner.d.ts` when one fails
- `sail build` starts no more worker threads than apps to build on their own (a shared fleet builds in the main thread)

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
