# Constants

Internal constants, listed for reference: they are not exported from `mariner-fe`.

## FILES

File naming conventions used by Mariner for project discovery and output.

```ts
const FILES = {
  config: 'mariner.config', // Config file name (without extension)
  navigator: 'navigator', // Navigator entry file name
  fleet: 'fleet.config.json', // The fleet config, as JSON (see FLEET_FILES)
  typeDir: '.mariner', // Generated types directory
  typeFile: 'mariner.d.ts', // Generated type definitions file
  cargo: 'cargo', // Cargo data file name (without extension)
  cargoData: 'cargo-data', // Per-request cargo module served by `sail serve` (runtime cargo)
  manifest: 'mariner-manifest.json', // Per-app build manifest
  importMap: 'importmap', // Import map, written as importmap.json and importmap.js
  sharedDir: '_shared', // Directory of dependencies shared by URL
  sharedManifest: 'mariner-shared.json', // Manifest of the shared dependency builds
  sharedPackageManifest: 'mariner-package.json', // Manifest of one shared package build, in its own dir
  island: 'mariner-island.js', // The <mariner-island> runtime, at /{rootBase}/mariner-island.js
  overlay: 'mariner-overlay.js', // The dev overlay, at /{rootBase}/mariner-overlay.js of sail dev (never in a build)
}
```

## FLEET_FILES

The names the [fleet config](./fleet-config) may have. A workspace has one of them.

```ts
const FLEET_FILES = ['fleet.config.ts', 'fleet.config.js', 'fleet.config.json']
```

## NAVIGATOR_MODULE_PREFIX

The prefix used for cross-app virtual module imports.

```ts
const NAVIGATOR_MODULE_PREFIX = 'navigator:'
```

Apps import from each other using this prefix:

```ts
import { pinia } from 'navigator:shared'
```

## MARINER_ENV_PREFIX

The prefix for framework-level environment variables.

```ts
const MARINER_ENV_PREFIX = 'MARINER_'
```

## CARGO_VIRTUAL_MODULE

The virtual module identifier for cargo data.

```ts
const CARGO_VIRTUAL_MODULE = 'virtual:mariner-cargo'
```

## CARGO_INLINE_LINE

The first line of an `inline` cargo app's `navigator.js` as built. `sail serve` replaces `CARGO_INLINE_MARKER` on it (and only there) with the request's data, as a JavaScript literal.

```ts
const CARGO_INLINE_NAME = '__MARINER_CARGO__'
const CARGO_INLINE_MARKER = '/*mariner:cargo*/null'
const CARGO_INLINE_LINE = 'const __MARINER_CARGO__=/*mariner:cargo*/null;\n'
```

## TEMPLATES

Internal template strings used for DOM mounting.

```ts
const TEMPLATES = {
  navigator_mount: '<-m@unt->', // Mount target placeholder
}
```

## MARINER_PROJ_DEFAULT_NAME

Fallback project name when no `mariner` field or `package.json` name is found.

```ts
const MARINER_PROJ_DEFAULT_NAME = 'mariner-fe'
```
