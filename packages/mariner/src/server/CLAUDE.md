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
- `server.ts` — Factory routing to dev or build server
- `worker-pool.ts` — Thread pool manager for parallel builds

## Dev Server (`dev/`)

- Raw `node:http` server (no Koa/Express) with Vite middleware for each microfrontend
- Each app gets its own isolated Vite dev server in middleware mode
- Mounted at `/{appname}/` base path
- `createHandler()` — extracted, testable request handler (CORS, routing, URL rewriting)
- HMR WebSocket ports: `getHmrPortBase(port)` gives each server port a block of 100 ports (one per app) inside 10001–65535, wrapping around so any `--port` is valid; port 3000 → 10001
- `optimizeDeps.entries` pointed at navigator files for proper Vite 8 pre-bundling
- `createHandler()` routes `/{rootBase}/_shared/…` to `shared/dev-shared.ts` (one instance for all Vite servers) before the app routes; its rebuild reload sends `full-reload` over every Vite ws
- Supports HTTPS via auto-generated certs (`node:https`)
- `SERVER_READY` message from CLI messages layer (boxed URL + navigator list)

## Build System (`build/`)

- Worker pool for parallel app builds
- Each app built as ESM with Vite using `rolldownOptions`
- Generates manifests and processes assets
- `transformBuildAssets` plugin rewrites asset paths with content hashes
- `cssInjectedByJs` plugin inlines CSS into navigator.js
- `navigator-output.ts` (`navigatorOutput`, last plugin, `writeBundle`): finds each project's entry chunk by `facadeModuleId`, writes the final bytes as `navigator-[hash].js`, replaces `navigator.js` with a pointer (`export * from "./navigator-[hash].js"`), and writes `mariner-manifest.json` (entry, exports, files, sha384 integrity, navigators, shared, cargo mode). Takes the same `{ projects, ssr, rootBase }` as `resolveCargo` plus `sharedUsage`
- Output: `dist/{rootBase}/{appname}/` with pointer, hashed module, `mariner-manifest.json`, `.vite/manifest.json`
- After the app builds, `createBuildServer` runs `buildSharedDeps` (all valid workspace projects, so partial builds can source packages) and writes the import map (warning on missing navigators/shared packages)
- SSR mode (`--ssr`): builds `cargo.ts` files separately via `build-cargo.ts` for runtime execution by serve server

## Serve Server (`serve/`)

- Production `node:http` server for built navigators; `distDir` is `dist/{rootBase}` (the CLI joins them)
- `loadAppBundles()` — scans dist dir for app dirs with navigator.js, their cargo.js and `mariner-manifest.json`
- `createServeHandler()` — `/{app}/cargo-data.js` runs cargo per request (`export default …`, `no-store`; `null` on failure); everything else is a file read per request, `immutable` if listed in an app manifest or `_shared/mariner-shared.json`, else `no-cache`. GET/HEAD only (405), CORS, path-traversal guard
- `runCargo()` — dynamically imports and executes cargo.js with cache-busting (`?t=timestamp`)
- SSR navigators import their own `/{app}/cargo-data.js`, so the navigator module stays immutable and apps never share cargo data

## Shared Dependencies (`shared/`)

- `packages.ts` — specifier parsing, compatibility line (major / `0.minor` / `0.0.patch`), version compare, `/_shared/{name}@{line}/{entry}.js` URLs, `normalizeShared`/`mergeShared` for the `shared` config, installed-package lookup, required peers
- `resolve-shared.ts` — `resolveShared()` plugin: bare imports of shared packages (JS subpaths only) → external `/_shared/` URL; `require()` of one → `\0mariner-shared-require:` ESM proxy. Records usage per app (`usage(mariner)` → manifest `shared`). Warns on shared+external (external wins) and on bundled peers of shared packages. Serve mode: `optimizeDeps.exclude`, a post transform undoing Vite's base prefix, a stub `load` for `/_shared/` URLs
- `build-shared.ts` — `buildSharedPackage()` (Vite build of one package, entries per specifier, CJS named exports via Node `require`, pointers + hashed files) and `buildSharedDeps()` (reads app manifests, rebuilds `_shared/` to a fixpoint as shared packages import each other, writes `mariner-shared.json`)
- `shared-dir.ts` — `readAppManifests()`, `readSharedPackageManifests()`, `indexSharedDir()`: each package's `_shared/{name}@{line}/mariner-package.json` is the source of truth; `_shared/mariner-shared.json` is an index rebuilt from them (by `buildSharedDeps`, and by `sail map` for a dist merged from separate builds)
- `ranges.ts` — `checkableRange()` (skips `workspace:*`, `catalog:`, URLs, tags) and `findRangeMismatches()`: apps whose declared range does not accept the shared version (warnings in `sail build` / `sail map`, via `importMapWarnings`). Uses `semver` (devDependency, bundled)
- `dev-shared.ts` — `createSharedDev()`: builds on first request into `node_modules/.mariner/shared/build`, rebuilds and reloads when a new specifier appears, persists specifiers in `specifiers.json`, `warm()` at startup

## Import Map (`import-map/`)

- `composeImportMap()` — pointer URL → hashed URL, `navigator:<name>` → hashed URL, integrity, from the app manifests and the shared manifest; reports missing navigators/shared packages
- `normalizePublicUrl()` — `--public-url` must be an origin (paths go in `--rootBase`)
- `writeImportMap()` — `importmap.json` + `importmap.js` (classic script inserting `<script type=importmap>` after itself)

## Type Generation (`generate-types/`)

- Scans all navigator exports across apps
- Worker pool processes TS apps in parallel (JS apps skipped)
- Each worker calls `rolldown()` directly with `rolldown-plugin-dts` (`dtsOnly`), using the app's own TypeScript and tsconfig (tsc on TS 5/6, tsgo on TS 7). Bare imports (`vue`, `pinia`, `mariner-fe/navigator`, `navigator:*`) stay external so package types are referenced, not inlined
- Outputs combined `mariner.d.ts` in `.mariner/` directory
- `combine.ts` — merges individual type files into `declare module 'navigator:appname'` blocks

## Plugins (`plugins/`)

- `resolve-virtual-navigators` — Resolves `navigator:*` virtual imports to actual app navigator files. Dev: marks as external. Build: rewrites to `/appname/navigator.js`.
- `transform-build-assets` — Post-build asset path transformation with SHA1 content hashing. Handles Vite 8 public dir fallback.
- `resolve-cargo` — Resolves `useCargo()` calls via `virtual:mariner-cargo` virtual module. Finds `cargo.ts/js` in project root, runs it, and exports data as default. Runs after Vue compiler (no `enforce`). In SSR mode, re-exports the default of the external `/{rootBase}/{app}/cargo-data.js` instead of data. Accepts `{ projects, ssr?, rootBase? }` options.
