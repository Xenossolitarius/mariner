# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - Unreleased

### Breaking

- Requires Node.js `^22.18.0 || ^24.11.0 || >=26.0.0` (was `>=20.19`). Node 20 is end-of-life, and the bundled CLI libraries and `rolldown-plugin-dts` need Node 22.18+
- `vite` peer dependency narrowed to `^8.0.0` (was `^5 || ^6 || ^7 || ^8`): Mariner configures builds through Vite 8's `rolldownOptions`
- The CLI is `sail` (alias `sail-cli`), the name its `--help` always used; the `mariner` and `mariner-cli` executables are removed. Replace `mariner dev` with `sail dev`, and so on, in scripts
- A built navigator is two files: `navigator.js`, a stable pointer (`export * from "./navigator-[hash].js"`), and `navigator-[hash].js`, the code. Importing `/{app}/navigator.js` by URL works as before; tools that read `dist/{app}/navigator.js` as the code (to inline it into a template, say) must read the file named by `entry` in `mariner-manifest.json` instead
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
- `mariner-manifest.json` next to each navigator: entry, exports, immutable files, sha384 integrity, imported navigators, shared dependencies and cargo mode
- Optional import map: `sail build` writes `importmap.json` and `importmap.js`, mapping every stable URL to its hashed module, with `navigator:<name>` names and integrity. `--public-url <origin>` makes its URLs absolute for pages on another origin; `sail map` writes it again for a dist directory merged from separate builds, re-indexing `_shared/` from each package's `mariner-package.json`
- `sail serve` cache headers: `immutable` for content-hashed files, `no-cache` for pointers, the import map and manifests, `no-store` for `cargo-data.js`. It serves `_shared/` and the import map, answers `HEAD`, and rejects other methods with `405`

### Changed

- Type generation (`sail generate`) uses Rolldown with `rolldown-plugin-dts` instead of `vite-plugin-dts`, with your project's own TypeScript: 5.x and 6.x through `tsc`, TypeScript 7 through `tsgo`
- `.mariner/mariner.d.ts` references package types inline (`import("pinia").Pinia`) instead of through import statements
- `rolldown` and `rolldown-plugin-dts` are dependencies; `typescript` (`>=5`) is an optional peer dependency
- Updated dependencies: `glob` 15, `vite-plugin-css-injected-by-js` 5, and in the bundled CLI `chalk` 6, `ora` 10, `boxen` 9, `commander` 15, `inquirer` 14
- Bundled with obuild (Rolldown) instead of unbuild; licenses of bundled dependencies ship in `dist/THIRD-PARTY-LICENSES.md`
- `sail serve` reads files from disk per request: a redeployed navigator or cargo is served without a restart
- Cargo runs through Vite's module runner (`runnerImport`) in dev and build: it can import TypeScript without extensions and read `import.meta.env`, and in dev an edit to any file it imports re-runs it and reloads the page
- Mariner's Vite plugins use Rolldown hook filters, so modules they do not handle never reach their JavaScript hooks
- `--public-url` also sets the origin of asset URLs in CSS, so styles work on pages of another origin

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
