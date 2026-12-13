export const FILES = {
  config: 'mariner.config',
  navigator: 'navigator',
  fleet: 'fleet.config.json',
  typeDir: '.mariner',
  typeFile: 'mariner.d.ts',
  cargo: 'cargo',
  /** Per-request cargo data module `sail serve` answers for apps built with `--cargo runtime` */
  cargoData: 'cargo-data',
  /** Per-app build manifest (entry, integrity, imported navigators, shared deps) */
  manifest: 'mariner-manifest.json',
  /** Composed import map, written as importmap.json and importmap.js */
  importMap: 'importmap',
  /** Directory (inside dist, under rootBase) holding dependencies shared by URL */
  sharedDir: '_shared',
  /** Manifest of the shared dependency builds, inside the shared dir */
  sharedManifest: 'mariner-shared.json',
  /** Manifest of one shared package build, inside its own dir in the shared dir */
  sharedPackageManifest: 'mariner-package.json',
  /**
   * The `<mariner-island>` runtime, at the root of the dev server and of a build (`/{rootBase}/mariner-island.js`):
   * a file name, so it never takes an app's URL (app names have no dots)
   */
  island: 'mariner-island.js',
  /**
   * The record of a build's island runtime, next to it (`/{rootBase}/mariner-island.json`): the mariner-fe
   * version that wrote it and its content-hashed copy (`mariner-island-[hash].js`), with integrity
   */
  islandRecord: 'mariner-island.json',
  /**
   * The dev overlay's module, at the root of the dev server (`/{rootBase}/mariner-overlay.js`), and of a build
   * with `sail build --overlay`: the `importmap.js` loads it when the overlay opens
   */
  overlay: 'mariner-overlay.js',
  /**
   * The preview pages' shell: the host site's layout (header, footer, global CSS) the apps render in,
   * next to `fleet.config.json` in the directory `sail` runs from
   */
  hostTemplate: 'mariner.host.html',
  /**
   * Directory (inside dist, under rootBase) holding the release history: a dir per app with a dir per
   * release (`_releases/{app}/{id}/release.json`), each app's `canary.json`, and the index
   */
  releasesDir: '_releases',
  /** The index of the release history, rebuilt from the records (`_releases/mariner-releases.json`) */
  releasesIndex: 'mariner-releases.json',
  /** One release's record, in its own dir (`_releases/{app}/{id}/release.json`) */
  releaseRecord: 'release.json',
  /** An app's canary, next to its releases (`_releases/{app}/canary.json`): which release, for what share */
  canary: 'canary.json',
  /**
   * An app's prerendered HTML (`sail build --prerender`), in its dir (the live release's:
   * `{app}/prerendered/{name}.html` and `.json`) and in each release's (`_releases/{app}/{id}/prerendered/`)
   */
  prerenderedDir: 'prerendered',
}

/** A content-hashed copy of the island runtime at the root of a build (`mariner-island-[hash].js`), or its map */
export const HASHED_ISLAND = /^mariner-island-[\w-]{8}\.js(\.map)?$/

/** The workspace's config, beside which `sail` runs: one of these files */
export const FLEET_FILES = ['fleet.config.ts', 'fleet.config.js', FILES.fleet]

/** The files that mark an app's root (`mariner.config.{js,ts}`), and what discovery skips */
export const DISCOVERY = {
  pattern: `**/${FILES.config}.{js,ts}`,
  ignore: ['node_modules/**', 'dist'],
}

export const CARGO_VIRTUAL_MODULE = 'virtual:mariner-cargo'
export const CARGO_RESOLVED_ID = '\0virtual:mariner-cargo'
/**
 * Runtime cargo (`--cargo runtime`): an app imports its data from this specifier, kept external as
 * `/{app}/cargo-data.js`
 */
export const CARGO_DATA_PREFIX = 'mariner-cargo-data:'

/**
 * Inline cargo (`--cargo inline`): the constant an app's code reads its data from. The build declares it on the
 * first line of `navigator.js` ({@link CARGO_INLINE_LINE}); its cargo module exports it
 */
export const CARGO_INLINE_NAME = '__MARINER_CARGO__'
/** Where the data goes in that line: `sail serve` replaces this with the request's data (as JSON) */
export const CARGO_INLINE_MARKER = '/*mariner:cargo*/null'
/**
 * The first line of an inline app's `navigator.js`: as built, the data is `null` (static hosting: `useCargo()`
 * returns null); `sail serve` replaces the marker. Its own line, so the sourcemap's other lines stay exact
 */
export const CARGO_INLINE_LINE = `const ${CARGO_INLINE_NAME}=${CARGO_INLINE_MARKER};\n`

export const TEMPLATES = {
  // special characters are not allowed on ids which acts as a light safety measure
  navigator_mount: '<-m@unt->',
}

export const MARINER_ENV_PREFIX = 'MARINER_'

export const NAVIGATOR_MODULE_PREFIX = 'navigator:'

/**
 * Dev only: the URL segment a shared fleet's Vite server serves its modules under
 * (`/{rootBase}/_fleet/{fleet}/…`); the fleet's apps keep their own `/{rootBase}/{app}/` URLs
 */
export const FLEET_DEV_DIR = '_fleet'

/**
 * The preview pages' URL segment (`/{rootBase}/_preview/{app}`, `/{rootBase}/_preview?apps=…`), in
 * `sail dev` and `sail serve --preview`. Its own files are below it, under `@` segments (`@panel.js`,
 * `@host/…`): `@` is never in an app's name
 */
export const PREVIEW_DIR = '_preview'

/**
 * `sail serve`'s own endpoints, at `/{rootBase}/_mariner/…`: the override endpoint
 * (`/_mariner/override?app1=pr-123`)
 */
export const MARINER_DIR = '_mariner'

/**
 * The URL segments Mariner's own routes and files take at `/{rootBase}/`: an app by one of these names would
 * shadow them, or be shadowed (`sail doctor` fails it)
 */
export const RESERVED_APP_NAMES = [FILES.sharedDir, FLEET_DEV_DIR, PREVIEW_DIR, FILES.releasesDir, MARINER_DIR]

export const MARINER_PROJ_DEFAULT_NAME = 'mariner-fe'
