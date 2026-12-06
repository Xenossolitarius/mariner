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

## Fleet Config

`fleet.config.json` at root level groups apps into fleets for coordinated dev/build operations. Validated with AJV schema.
