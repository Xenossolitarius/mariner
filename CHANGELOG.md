# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [3.0.0] - Unreleased

### Breaking

- Requires Node.js `^22.18.0 || ^24.11.0 || >=26.0.0` (was `>=20.19`). Node 20 is end-of-life, and the bundled CLI libraries and `rolldown-plugin-dts` need Node 22.18+
- `vite` peer dependency narrowed to `^8.0.0` (was `^5 || ^6 || ^7 || ^8`): Mariner configures builds through Vite 8's `rolldownOptions`
- The CLI is `sail` (alias `sail-cli`), the name its `--help` always used; the `mariner` and `mariner-cli` executables are removed. Replace `mariner dev` with `sail dev`, and so on, in scripts

### Changed

- Type generation (`sail generate`) uses Rolldown with `rolldown-plugin-dts` instead of `vite-plugin-dts`, with your project's own TypeScript: 5.x and 6.x through `tsc`, TypeScript 7 through `tsgo`
- `.mariner/mariner.d.ts` references package types inline (`import("pinia").Pinia`) instead of through import statements
- `rolldown` and `rolldown-plugin-dts` are dependencies; `typescript` (`>=5`) is an optional peer dependency
- Updated dependencies: `glob` 15, `vite-plugin-css-injected-by-js` 5, and in the bundled CLI `chalk` 6, `ora` 10, `boxen` 9, `commander` 15, `inquirer` 14
- Bundled with obuild (Rolldown) instead of unbuild; licenses of bundled dependencies ship in `dist/THIRD-PARTY-LICENSES.md`

### Fixed

- The CLI crashed on start with `ERR_PACKAGE_IMPORT_NOT_DEFINED` (`#ansi-styles`): the build left chalk's internal imports unresolved (affects 2.1.0)
- `dev --port` with a port above 3555 (e.g. 5173, 8080) or below 2901 failed to start: HMR WebSocket ports were computed outside the valid range. Ports 3000–3554 keep the HMR ports they had
- `--version` always printed `1.0.0`; it now reports the installed mariner-fe version
- The interactive project picker pre-selected invalid projects, which were then returned even though they were shown as disabled
- Docs named the type generation command `generate-types`; it is `generate`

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
