export const FILES = {
  config: 'mariner.config',
  navigator: 'navigator',
  fleet: 'fleet.config.json',
  typeDir: '.mariner',
  typeFile: 'mariner.d.ts',
  cargo: 'cargo',
  /** Per-request cargo data module served by `sail serve` for SSR builds */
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
}

/** The files that mark an app's root (`mariner.config.{js,ts}`), and what discovery skips */
export const DISCOVERY = {
  pattern: `**/${FILES.config}.{js,ts}`,
  ignore: ['node_modules/**', 'dist'],
}

export const CARGO_VIRTUAL_MODULE = 'virtual:mariner-cargo'
export const CARGO_RESOLVED_ID = '\0virtual:mariner-cargo'
/** SSR builds import cargo data from this per-app specifier, kept external as `/{app}/cargo-data.js` */
export const CARGO_DATA_PREFIX = 'mariner-cargo-data:'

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

export const MARINER_PROJ_DEFAULT_NAME = 'mariner-fe'
