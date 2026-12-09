# Config

Configuration schema, defaults, and validation for Mariner.

## Overview

- `defineMarinerConfig()` — Type-safe config helper used in `mariner.config.ts` files
- Merges Mariner defaults with user config using `defu` (first argument wins)
- Returns a Vite `defineConfig()` function

## Mariner Defaults

`build-options.ts`: `marinerBuildOptions()` and `withMarinerBuildOptions(build)`, applied via `defu` (won't be overwritten by user config). `sail build` applies them to every app's loaded config itself (`build.ts`), so a plain object or Vite's `defineConfig()` builds like `defineMarinerConfig()`, which sets them too:

- `build.manifest: true`
- `build.modulePreload.polyfill: false`
- `build.rolldownOptions.input: 'navigator'`
- `build.rolldownOptions.preserveEntrySignatures: 'exports-only'`

## Config Files

Each microfrontend defines a `mariner.config.ts` (or `.js`) exporting its configuration, usually via `defineMarinerConfig()` (not required: the build sets what a navigator needs). An entry that exports nothing fails its build (`NO_EXPORTS` in `server/build/navigator-output.ts`). The core package discovers these by scanning workspace directories.

## Cargo Mode (`cargo.ts`)

`cargo: { mode }` in a `mariner.config` (`CargoConfig`, `MarinerUserConfig.cargo`): how `sail build` delivers the app's cargo, `build` | `runtime` | `inline` | `page` (`page`, server rendering, experimental: the page gives it, a render call's or the backend's script; no `cargo.mjs`, `servesCargo` false) (`CargoMode`, `CARGO_MODES`, `DEFAULT_CARGO_MODE` `build`). Imports nothing (the CLI's option parser uses it at startup). `appCargoMode(cargo, fallback)`: the config's mode, else the build's (`--cargo`/`SAIL_CARGO`), else `build`; throws `TypeError` with `cargoConfigProblem`'s message (`cargo.mode must be one of build, runtime, inline, got "…"`) on an invalid field, so that app's build fails (`sail doctor`'s `cargo` check reports it first). `CargoModes` (one mode, or app → mode) and `cargoModeOf` are what `resolveCargo`/`navigatorOutput` take. `SSR_OPTION_RENAMED(where)`: the message `createBuildServer`/`resolveCargo` throw for 2.x's `ssr` option. `CargoConfig`, `CargoMode` and `CARGO_MODES` are exported from `mariner-fe`

## Server Rendering (`ssr.ts`)

`ssr: true` in a `mariner.config` (`SsrConfig`, a boolean; experimental): `sail build` also builds the app's server module and CSS file (`server/build/server-module.ts`, `server/plugins/css-file.ts`). Imports nothing. `ssrConfigProblem(ssr)` (another value: `ssr must be true or false (server rendering), got …. Vite's ssr options go in environments.ssr`), `rendersOnServer(config)` (throws `TypeError` with that message, so the app's build fails), `withoutSsrFlag(config)` (the config without the flag, for every Vite config made from it: the browser build, the dev servers; any other `ssr` value is left for the check). `MarinerUserConfig` is `Omit<UserConfig, 'ssr'>` plus `ssr?: SsrConfig`. 2.x's `createBuildServer({ ssr })` still throws `SSR_OPTION_RENAMED`

## Fleet Config

`fleet.config.json` at root level groups apps into fleets for coordinated dev/build operations. Validated with AJV schema.
