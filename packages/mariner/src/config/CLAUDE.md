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

## Server Rendering (`ssr.ts`, `ssr-cache.ts`, `ssr-prerender.ts`)

`ssr` in a `mariner.config` (`SsrConfig`, experimental): `true` makes `sail build` also build the app's server module and CSS file (`server/build/server-module.ts`, `server/plugins/css-file.ts`, a shared fleet's `fleet-css.ts`); `{ cache: true | SsrCacheConfig }` does the same and lets the render service keep its islands' renders (caching per microfrontend: `SsrCacheConfig` `{ maxAge?, vary?: { headers?, cookies? } }`, `maxAge` in seconds, `SSR_CACHE_MAX_AGE` 60 by default); `{ prerender: SsrPrerender }` (a boolean, `SsrPrerenderEntry[]` or a function giving the list, async or not) lists what `sail build --prerender` renders. Three modules, so the build worker holds only what every build reads:

- `ssr.ts` (imports nothing; the build worker's static graph): the types (`SsrConfig`, `SsrCacheConfig`, `SsrCachePolicy`: the manifest's `ssr.cache`, `maxAge` set), `isPlainObject`, `ssrFieldProblem(ssr)` (the field but what is in `cache` and `prerender`: `ssr must be true, false or { cache?, prerender? } (server rendering), got …`, `ssr has no option noExternal: true, false or { cache?, prerender? } (server rendering). Vite's ssr options go in environments.ssr`), `rendersOnServer(config)` (`true` or any plain object; throws `TypeError` with that message, so the app's build fails; its `cache` is `ssr-cache.ts`'s to check), `withoutSsrFlag(config)` (the config without a valid-shaped field, for every Vite config made from it: the browser build, the dev servers; any other `ssr` value is left for the check)
- `ssr-cache.ts` (a lazy chunk of the build worker, `ssr-cache.mjs`: `build.ts` loads it only for an `ssr: { … }` app): `ssrConfigProblem(ssr)` (the field, its `cache` and its `prerender` (`prerenderProblem`): `ssr.cache must be true or { maxAge?, vary? } …`, `ssr.cache has no option …`, `ssr.cache.maxAge must be a number of seconds above 0, got …`, `ssr.cache.vary must be { headers?, cookies? }`, names as tokens), `serverRendered(ssr)` (`true` or a valid `{ cache, prerender }`; never throws: `sail dev` and its fleet servers, `sail doctor`), `ssrCachePolicy(config)` (the policy as the manifest records it: `maxAge` set, header names lower case, names sorted and once each; undefined without `cache`; throws `TypeError` on a problem: the isolated and the shared fleet builds, `sail doctor`'s `ssr` check, `sail dev`'s `dev.ts` `devCachePolicy`, which gives undefined for a field with a problem)
- `ssr-prerender.ts` (with `ssr-cache.ts`, and loaded by the prerender step): `prerenderProblem(prerender)` (a boolean, a function, never called here, or a list of `{ name, props?, url?, cargo?, id?, loading? }`: names as file names, unique whatever the case; `url` a path on the page's site), `prerenderEntries(config)` (async: what `--prerender` renders of an app: its list, the one its function gives (checked as a list, its problems named `ssr.prerender()`), one `PRERENDER_DEFAULT` (`default`) for `true` or no list, undefined for `false` or an app without `ssr`). Only `sail build --prerender` and `sail dev`, asked for a file, call it; the checks (`sail doctor`, the builds, the guided `sail`) never call the function

`MarinerUserConfig` is `Omit<UserConfig, 'ssr'>` plus `ssr?: SsrConfig`. 2.x's `createBuildServer({ ssr })` still throws `SSR_OPTION_RENAMED`

## Fleet Config

`fleet.ts`: the types of the workspace's config (`FleetUserConfig`: `fleets`, `defaults`, `rootBase`, `dist`, `publicUrl`, `prerenderBase`, `threads`, `dev`, `build`, `serve`) and `defineFleetConfig()`, which returns its argument. `defaults.plugins` is a function: a plugin object belongs to one Vite. Read and checked in `setup/workspace.ts` against `setup/fleet.schema.json`.
