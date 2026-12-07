// What the server (the build, `sail dev`, the usage map) and the overlay know of Lighthouse without loading it.
// Imports nothing: the CLI's chunks and the overlay bundle it as it is

/** The package Lighthouse is in */
export const LIGHTHOUSE_PACKAGE = 'mariner-fe'

/** The subpath of the core: the one part of mariner-fe every app loads from `/_shared/`, without listing it */
export const LIGHTHOUSE_SUBPATH = 'lighthouse'

/** The core's specifier: `mariner-fe/lighthouse` */
export const LIGHTHOUSE_SPECIFIER = `${LIGHTHOUSE_PACKAGE}/${LIGHTHOUSE_SUBPATH}`

/** The bindings' specifiers (each imports the core by its bare name) */
export const LIGHTHOUSE_BINDINGS = [`${LIGHTHOUSE_SPECIFIER}/vue`, `${LIGHTHOUSE_SPECIFIER}/react`] as const

/**
 * The core's run-time exports, sorted (`index.test.ts` checks them against the module): an app's facade
 * re-exports `forApp` and binds every other one to the app
 */
export const LIGHTHOUSE_EXPORTS = [
  'batch',
  'computed',
  'defineBeacon',
  'effect',
  'emit',
  'forApp',
  'inspect',
  'lighthouse',
  'on',
  'untracked',
] as const

/** A beacon's own members (`Beacon`'s keys): an action may not take one of these names, a call of one is no action */
export const BEACON_MEMBERS = ['key', 'owners', 'get', 'peek', 'set', 'update', 'subscribe'] as const

/** Where the page's runtime is: `globalThis[Symbol.for(LIGHTHOUSE_GLOBAL)]` */
export const LIGHTHOUSE_GLOBAL = 'mariner.lighthouse'

/** The runtime object's protocol the overlay reads (`runtime.ts` `PROTOCOL`) */
export const LIGHTHOUSE_PROTOCOL = 1
