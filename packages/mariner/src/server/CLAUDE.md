# Server

Dev server, build system, serve server, and type generation — the runtime core of Mariner.

## Structure

- `dev/` — Development server (raw `node:http` + Vite in middleware mode)
- `build/` — Production build orchestration with worker pool
- `serve/` — Production serve server (raw `node:http`, cache headers, per-request cargo)
- `shared/` — Shared dependencies: resolve plugin, package builds, dev serving
- `import-map/` — Optional import map composed from the build manifests
- `generate-types/` — Type definition generation with worker pool
- `plugins/` — Vite plugins for Mariner-specific behavior
- `options.ts` — what the server commands take: `AppSelection` (setup, projects, fleet groups: what `configure()` returns), `ServerOptions` (+ Vite `env`, `rootBase`), and per command `DevServerOptions` (port, hostname, https, `requestLog`, `onEvent`), `BuildServerOptions` (ssr, publicUrl, threads, `onEvent`), `GenerateTypesOptions` (threads, `onEvent`). `groupsOf()` (fleet groups, or one isolated group per app), `navigatorNames()` (every app `navigator:<name>` may name: the workspace's, not only the selection's)
- `cargo.ts` — `findCargoFile()`, `hasCargo()`; `loadCargo(path, root, mode)` runs a cargo source through Vite's `runnerImport` (dev/build plugin: fresh module graph each time, returns `{ data, files, error? }`: the files it ran, to watch; a cargo that throws or does not compile gives `data: null` and the error, which the plugin turns into a warning); `runCargo(path)` imports a built `cargo.js` with `?t=` (serve)
- `utils/` — `paths.ts` (`urlBase(rootBase)`, `buildDistRoot(rootBase)`, `servedBase(rootBase, app?, origin?)`), `http.ts` (CORS + preflight, `listen()`: resolves once listening, rejects on a listen error such as `EADDRINUSE`), `fleet.ts` (shared fleet config loading, plugin/external merging, PostCSS lookup), `vite.ts` (`devExternalUrl(config, path)`: `server.origin` + path, throws without an origin; `prefixFilter(...prefixes)`: a hook filter RegExp), `common-root.ts`
- `worker-pool.ts` — `WorkerPool(workerFile, size?, log = console.log, output?)`: thread pool for parallel builds and type generation; workers load from the package's built `dist/` (also when the CLI runs from source). `run(payload, hooks)`: `TaskHooks` `onStart` (a worker took it), `onEvent` (what the worker `emit`s), `onOutput` (its stdout/stderr lines while it runs, or right after: a worker's lines go to its running task, else its last one). Workers answer with `answerTask((emit) => …, post)`: events, then `{ done }`; a failed task rejects `run()` with the worker's error (`{ message, stack }`); a worker that dies (`error` event) rejects its task and is replaced. With `output`, the workers' lines no task takes go there (the dev console's `t`) instead of the process's. `poolSize(threads?)` (half the cores, at most 4, at least 1), `withoutConfigs(options)` (the apps without their loaded configs, for the JSON round trip)

## Dev Server (`dev/`)

- Raw `node:http` server (no Koa/Express) with Vite middleware for each microfrontend
- Each app gets its own isolated Vite dev server in middleware mode; a shared fleet gets one for all its apps (`fleet.ts`, `createFleetNavServers`). All are created in parallel, each with its own HMR port
- "Fleet" files (`dev/fleet.ts`, `build/fleet.ts`) are about shared fleets; "shared" files (`shared/`) are about shared dependencies
- Every app is at `/{rootBase}/{app}/` whatever its mode, as in a build, so `navigator:*` URLs are the same everywhere. A shared fleet's Vite server is mounted at `/{rootBase}/_fleet/{fleet}/` (`FLEET_DEV_DIR`, `fleetDevBase()`): a separate segment, so a fleet name never clashes with an app name
- `AppRoute` — `name` (the app), `fleet` (its shared fleet, if any), `base` (the app's URL prefix), `navigator`, `vite`, `viteBase` (prefix of the app's files on its Vite server: `''` isolated, `/{rootBase}/_fleet/{fleet}/{relative root}` in a fleet), `fleetBase` (fleet apps: where their server is mounted)
- `createHandler()` — extracted, testable request handler: CORS, shared deps, then the app whose `base` the URL is under (whole segments: `/shared` never takes `/shared-vue/…`), rewritten to `viteBase` + rest (`/navigator.js` → the navigator file), then the fleet mounts unchanged, else 404. `createHandler(routes, { sharedDev, index, onEvent, requestLog })`: `index` (`{ paths, render }`) answers the dev index page for GET/HEAD; with `onEvent` and `requestLog()` true, each response emits a `request` event (on `close`: method, url, target, status, ms; source = app, fleet, `_shared` or `mariner`)
- HMR WebSocket ports: `getHmrPortBase(port)` (in `dev/defaults.ts`, with `DEV_SERVER_DEFAULTS` and the certificate cache's `CERTIFICATE_DAYS`/`CERTIFICATE_PATH`: a module importing only `node:path`, so `sail doctor`'s chunk reads them without taking the dev server along) gives each server port a block of 100 ports (one per app) inside 10001–65535, wrapping around so any `--port` is valid; port 3000 → 10001
- `optimizeDeps.entries` pointed at navigator files for proper Vite 8 pre-bundling
- `createHandler()` routes `/{rootBase}/_shared/…` to `shared/dev-shared.ts` (one instance for all Vite servers) before the app routes; its rebuild reload sends `full-reload` over every Vite ws
- Supports HTTPS via auto-generated certs (`node:https`, `dev/https.ts`): `createCertificate()` is async, from `selfsigned` (dynamic import, so its X.509 libraries load only for `--https`): RSA 2048/SHA-256, 30 days, SANs localhost, localhost.localdomain, lvh.me, *.lvh.me, [::1], 127.0.0.1, fe80::1; key (PKCS#8) + cert cached in `node_modules/.mariner/_pem.key`
- `createDevServer()` resolves once listening with the `DevServer` handle: `url`, `indexUrl` (`/{rootBase}/`), `bases`, `apps` (`DevApp`: name, base, navigator, fleet), `sharedPackages()`, `requestLog`/`setRequestLog(on)`, `restart()` (reloads every app's `mariner.config` with `loadMarinerConfigFile(…, 'silent')`, closes the Vite servers and starts new ones, with a new shared dev builder, on the same HTTP server; requests wait meanwhile; a config that fails rejects `app: message` and keeps the running servers; a start that fails falls back to the previous configs), `close()`. The CLI's live console (`cli/live/`) uses it; the server never imports CLI code
- `events.ts` — `DevEvent` (`log`, `request`, `cargo`, `navigator-reload`, `shared-build`, `shared-error`; each with a `source`: an app, a fleet, `_shared` (`SHARED_SOURCE`) or `mariner` (`SERVER_SOURCE`)). Every Vite server has `clearScreen: false`; with `onEvent` it also gets a `customLogger`, without it Vite logs as usual
- `logger.ts` — `createDevLogger(source, emit, level)`: a Vite `Logger` on `createLogger` (no clear screen, no Vite timestamp: the CLI adds its own) that emits `log` events; `source` is a name or a function of the (ANSI-stripped) message. `fleetSource(fleet, fleetRoot, apps)`: a fleet line goes to the app whose folder it names (longest match first), else the fleet
- `index-page.ts` — `renderDevIndex({ url, apps, shared })`: the HTML of the dev index page (`tr[data-app]` per app, escaped)
- Cargo runs (`resolveCargo` `onRun`), the HMR bridge's reloads and the shared dev builder's builds/errors are events too

## Build System (`build/`)

- Worker pool for parallel app builds: every isolated app (across fleet groups) in parallel, no more threads than isolated apps (none for shared fleets only), then each shared fleet in one build (`build/fleet.ts`, `buildFleet`, in the main thread)
- `createBuildServer(options)` resolves with the `BuildReport` and reports `BuildEvent`s to `options.onEvent` (`events.ts`): `start` (threads, apps), `task-start`/`task-end` per task (an isolated app, a shared fleet's apps, `_shared`), `log` (a task's lines: Vite's through `createDevLogger`, what plugins `console.*` in the main thread, a worker's stdout), `shared-start`/`shared-end`, `import-map`. Without `onEvent` the lines are printed. An app that fails does not stop the others; then `_shared` and the import map are skipped (`status: 'skipped'`). With a listener every Vite build (isolated, fleet, SSR cargo) gets a custom logger and `logLevel: 'warn'` (`QUIET_REPORTER`): Rolldown's native reporter writes its progress lines to fd 1 itself (also from workers) unless Vite only logs warnings
- Warnings are attributed: a Vite `warn` line of a task is its app's (a fleet's: the app whose folder it names, `fleetSource`, else the fleet's `SourcedWarning`), a cargo run with an error (`resolveCargo` `onRun` → `cargoWarning`), the import map's findings by app (`importMapAppWarnings`: `missing-navigator`, `missing-shared`, `shared-range`; an app of the dist dir not in this build → `SourcedWarning` named after it). Plugin `console` output is a task's line, never a warning
- `report.ts` — `appOutputStats(appDir)` (from `mariner-manifest.json`: the entry's bytes and gzip size, level 9; its files' count and total), `gzipSize`, `errorMessage` (ANSI stripped), `viteWarning`, `cargoWarning`, `importMapAppWarnings`, `reportTotals`
- The build worker (`worker.ts`) runs `buildNavigator(options, project, emit)`: `BuildWorkerEvent`s (`log`, `cargo`) cross the thread as messages
- Each app built as ESM with Vite using `rolldownOptions`
- Generates manifests and processes assets
- `buildAssetUrls` plugin sets `base` (`servedBase(rootBase, app, publicUrl)`) and `renderBuiltUrl`: Vite emits, hashes (`[name]-[hash].[ext]`) and inlines assets; JS asset URLs are module-relative, CSS ones `base` + file
- `cssInjectedByJs` plugin inlines CSS into navigator.js
- `navigator-output.ts` (`navigatorOutput`, last plugin, `writeBundle`): finds each project's entry chunk by `facadeModuleId`, writes the final bytes as `navigator-[hash].js`, replaces `navigator.js` with a pointer (`export * from "./navigator-[hash].js"`), and writes `mariner-manifest.json` (entry, exports, files, sha384 integrity, navigators, shared, cargo mode). Takes the same `{ projects, ssr, rootBase }` as `resolveCargo` plus `sharedUsage`
- Output: `dist/{rootBase}/{appname}/` with pointer, hashed module, `mariner-manifest.json`, `.vite/manifest.json`
- After the app builds, `createBuildServer` runs `buildSharedDeps` (all valid workspace projects, so partial builds can source packages) and writes the import map (warning on missing navigators/shared packages)
- SSR mode (`--ssr`): builds `cargo.ts` files separately via `build-cargo.ts` for runtime execution by serve server

## Serve Server (`serve/`)

- Production `node:http` server for built navigators; `distDir` is `dist/{rootBase}` (the CLI joins them)
- `loadAppBundles()` — scans dist dir for app dirs with navigator.js, their cargo.js and `mariner-manifest.json`
- `createServeHandler()` — `/{app}/cargo-data.js` runs cargo per request (`export default …`, `no-store`; `null` on failure); everything else is a file read per request, `immutable` if listed in an app manifest or `_shared/mariner-shared.json`, else `no-cache`. GET/HEAD only (405), CORS, path-traversal guard
- `runCargo()` (`cargo.ts`) — dynamically imports and executes the built cargo.js with cache-busting (`?t=timestamp`)
- SSR navigators import their own `/{app}/cargo-data.js`, so the navigator module stays immutable and apps never share cargo data

## Shared Dependencies (`shared/`)

- `packages.ts` — specifier parsing, compatibility line (major / `0.minor` / `0.0.patch`), version compare, `/_shared/{name}@{line}/{entry}.js` URLs, `normalizeShared`/`mergeShared` for the `shared` config, installed-package lookup, required peers
- `resolve-shared.ts` — `resolveShared()` plugin: bare imports of shared packages (JS subpaths only) → external `/_shared/` URL; `require()` of one → `\0mariner-shared-require:` ESM proxy. Records usage per app (`usage(mariner)` → manifest `shared`). Warns on shared+external (external wins) and on bundled peers of shared packages. Serve mode: `optimizeDeps.exclude`, and the URLs are full (`devExternalUrl`: Vite's import analysis keeps them as they are). `resolveId`/`load` have hook filters (shared and peer names, the `_shared` base, the require prefix); unshared peers are computed when the plugin is created
- `build-shared.ts` — `buildSharedPackage()` (Vite build of one package, entries per specifier, CJS named exports via Node `require`, pointers + hashed files) and `buildSharedDeps()` (reads app manifests, rebuilds `_shared/` to a fixpoint as shared packages import each other, writes `mariner-shared.json`)
- `shared-dir.ts` — `readAppManifests()`, `readSharedPackageManifests()`, `indexSharedDir()`: each package's `_shared/{name}@{line}/mariner-package.json` is the source of truth; `_shared/mariner-shared.json` is an index rebuilt from them (by `buildSharedDeps`, and by `sail map` for a dist merged from separate builds)
- `ranges.ts` — `checkableRange()` (skips `workspace:*`, `catalog:`, URLs, tags) and `findRangeMismatches()`: apps whose declared range does not accept the shared version (warnings in `sail build` / `sail map`, via `importMapWarnings`). Uses `semver` (devDependency, bundled)
- `dev-shared.ts` — `createSharedDev()`: builds on first request into `node_modules/.mariner/shared/build`, rebuilds and reloads when a new specifier appears, persists specifiers in `specifiers.json`, `warm()` at startup. `onEvent` gets `shared-build` (package, specifiers added, ms, reload) and `shared-error`; `logger` is the builds' Vite `customLogger`; `packages()` lists `name@line` declared or built

## Import Map (`import-map/`)

- `composeImportMap()` — pointer URL → hashed URL, `navigator:<name>` → hashed URL, integrity, from the app manifests and the shared manifest; reports missing navigators/shared packages
- `normalizePublicUrl()` — `--public-url` must be an origin (paths go in `--rootBase`)
- `writeImportMap()` — `importmap.json` + `importmap.js` (classic script inserting `<script type=importmap>` after itself)

## Type Generation (`generate-types/`)

- Scans all navigator exports across apps
- Worker pool processes TS apps in parallel (JS apps skipped)
- Each worker calls `rolldown()` directly with `rolldown-plugin-dts` (`dtsOnly`), using the app's own TypeScript and tsconfig (tsc on TS 5/6, tsgo on TS 7). Bare imports (`vue`, `pinia`, `mariner-fe/navigator`, `navigator:*`) stay external so package types are referenced, not inlined
- Outputs combined `mariner.d.ts` in `.mariner/` directory
- `createTypeGeneratorServer(options, log?)` resolves with a `GenerateReport`. With `options.onEvent` (`GenerateEvent`s, `generate-types/events.ts`: `start` with the JavaScript apps `skipped`, `task-start`/`log`/`task-end` per app, `combined`) every app runs and the combined file is written only when all succeeded; without it (the dev console's `t`) it rejects with the first failure, as before. It sends the workers the apps without their loaded configs (`withoutConfigs`; the worker loads each config itself): a config a running Vite server used is circular (plugin-vue's options reach the server), which the pool's JSON round trip cannot send. `log` also gets the workers' own lines
- `combine.ts` — merges individual type files into `declare module 'navigator:appname'` blocks

## Plugins (`plugins/`)

Every hook that sees all modules (`resolveId`, `load`, `transform`) has a Rolldown hook filter (`prefixFilter`), so other modules never reach the JS handler. Plugin names are `mariner-*`.

- `resolve-virtual-navigators` — `resolveVirtualNavigators({ navigators, rootBase })`: `navigator:*` imports are external. Dev: the full URL `{server.origin}/{rootBase}/<name>/navigator.js` (Vite's import analysis leaves a full URL alone, so no `/@id/` rewrite or stub `load`). Build: `/{rootBase}/<name>/navigator.js`. `resolveVirtualNavigatorsFleet({ navigators, fleet, rootBase })`: same, except same-fleet navigators resolve to their files (bundled)
- `build-asset-urls` — `buildAssetUrls({ base })` (build only): sets `base` and `experimental.renderBuiltUrl` (`{ relative: true }` for JS hosts, so `new URL(file, import.meta.url)`; CSS gets `base` + file). Vite does the hashing, inlining and `public/` copying
- `resolve-fleet-public-assets` — `resolveFleetPublicAssets(projects)` (internal, dev and build of a shared fleet): a root-relative URL (`/vite.svg`) resolves to the file in the importer's own `public/`, else any app's (the fleet root has none)
- `resolve-cargo` — Resolves `useCargo()` calls via `virtual:mariner-cargo` virtual module. Finds `cargo.ts/js` in project root, runs it with `loadCargo()` (Vite's module runner), watches the files it ran, and exports data as default. `configureServer` (dev) adds a middleware that invalidates the cargo module when a browser requests code it already got, so every page load runs the cargo once (code Vite pre-transformed ahead of the browser is used as it is; a `WeakSet` of served `transformResult`s, marked on `finish`). `hotUpdate` (client environment): a change to any of those files invalidates the module and sends `full-reload`. Runs after Vue compiler (no `enforce`). In SSR mode, re-exports the default of the external `/{rootBase}/{app}/cargo-data.js` instead of data. Accepts `{ projects, ssr?, rootBase?, onRun? }` options; `onRun({ app, ms, error? })` reports each run (a failure as `error` instead of the plugin warning).
