# Constants

The names Mariner uses for its files, imports and variables. They are internal and not exported from `mariner-fe`: this page is for looking up a name you meet in a build, a manifest or an error message.

| Constant                                                  | What it names                                      |
| --------------------------------------------------------- | -------------------------------------------------- |
| [`FILES`](#files)                                         | The files and directories of an app and of a build |
| [`FLEET_FILES`](#fleet-files)                             | The fleet config's file names                      |
| [`NAVIGATOR_MODULE_PREFIX`](#navigator-module-prefix)     | Imports from another app                           |
| [`CARGO_VIRTUAL_MODULE`](#cargo-virtual-module)           | The module `useCargo()` reads                      |
| [`CARGO_INLINE_LINE`](#cargo-inline-line)                 | Where inline cargo goes in `navigator.js`          |
| [`RESERVED_APP_NAMES`](#reserved-app-names)               | Names an app cannot have                           |
| [`MARINER_ENV_PREFIX`](#mariner-env-prefix)               | Mariner's environment variables in app configs     |
| [`MARINER_PROJ_DEFAULT_NAME`](#mariner-proj-default-name) | The name of an app that gives none                 |
| [`TEMPLATES`](#templates)                                 | Template strings                                   |

## FILES

```ts
const FILES = {
  // In an app, and in the directory sail runs from
  config: 'mariner.config', // Config file name (without extension)
  navigator: 'navigator', // Navigator entry file name
  cargo: 'cargo', // Cargo data file name (without extension)
  fleet: 'fleet.config.json', // The fleet config, as JSON (see FLEET_FILES)
  hostTemplate: 'mariner.host.html', // The preview pages' host page
  typeDir: '.mariner', // Generated types directory
  typeFile: 'mariner.d.ts', // Generated type definitions file

  // In a build
  manifest: 'mariner-manifest.json', // Per-app build manifest
  cargoData: 'cargo-data', // Per-request cargo module served by `sail serve` (runtime cargo)
  prerenderedDir: 'prerendered', // An app's prerendered HTML (`sail build --prerender`)
  importMap: 'importmap', // Import map, written as importmap.json and importmap.js
  sharedDir: '_shared', // Directory of dependencies shared by URL
  sharedManifest: 'mariner-shared.json', // Manifest of the shared dependency builds
  sharedPackageManifest: 'mariner-package.json', // Manifest of one shared package build, in its own dir
  island: 'mariner-island.js', // The <mariner-island> runtime, at /{rootBase}/mariner-island.js
  islandRecord: 'mariner-island.json', // Its record: the version and the content-hashed copy
  overlay: 'mariner-overlay.js', // The overlay: in `sail dev`, and in a build with `--overlay`

  // Its release history
  releasesDir: '_releases', // One dir per app, with one per release
  releasesIndex: 'mariner-releases.json', // The index of all releases
  releaseRecord: 'release.json', // One release's record, in its own dir
  canary: 'canary.json', // An app's canary, next to its releases
}
```

## FLEET_FILES

The names the [fleet config](./fleet-config) may have. A workspace has one of them.

```ts
const FLEET_FILES = ['fleet.config.ts', 'fleet.config.js', 'fleet.config.json']
```

## NAVIGATOR_MODULE_PREFIX

The prefix of an import from [another app](../guide/virtual-modules).

```ts
const NAVIGATOR_MODULE_PREFIX = 'navigator:'
```

```ts
import { pinia } from 'navigator:shared'
```

## CARGO_VIRTUAL_MODULE

The virtual module that holds an app's [cargo](../guide/cargo) data.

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

## RESERVED_APP_NAMES

The directories and routes Mariner keeps for itself under `/{rootBase}/`. An app by one of these names would hide them, or be hidden. `sail doctor` fails it.

```ts
const RESERVED_APP_NAMES = ['_shared', '_fleet', '_preview', '_releases', '_mariner']
```

## MARINER_ENV_PREFIX

The prefix of Mariner's own environment variables.

```ts
const MARINER_ENV_PREFIX = 'MARINER_'
```

## MARINER_PROJ_DEFAULT_NAME

The name of an app whose config has no `mariner` and whose `package.json` has no `name`.

```ts
const MARINER_PROJ_DEFAULT_NAME = 'mariner-fe'
```

## TEMPLATES

Template strings for mounting in the DOM.

```ts
const TEMPLATES = {
  navigator_mount: '<-m@unt->', // Mount target placeholder
}
```
