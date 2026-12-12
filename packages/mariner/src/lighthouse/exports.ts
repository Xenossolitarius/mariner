// What the server (the build, `sail dev`, the usage map) and the overlay know of Lighthouse without loading it.
// Imports nothing: the CLI's chunks and the overlay bundle it as it is

/** The package Lighthouse is in */
export const LIGHTHOUSE_PACKAGE = 'mariner-fe'

/** The subpath of the core: the one part of mariner-fe every app loads from `/_shared/`, without listing it */
export const LIGHTHOUSE_SUBPATH = 'lighthouse'

/** The core's specifier: `mariner-fe/lighthouse` */
export const LIGHTHOUSE_SPECIFIER = `${LIGHTHOUSE_PACKAGE}/${LIGHTHOUSE_SUBPATH}`

/** The bindings' specifiers (each imports the core by its bare name) */
export const LIGHTHOUSE_BINDINGS = [
  `${LIGHTHOUSE_SPECIFIER}/vue`,
  `${LIGHTHOUSE_SPECIFIER}/react`,
  `${LIGHTHOUSE_SPECIFIER}/preact`,
  `${LIGHTHOUSE_SPECIFIER}/svelte`,
  `${LIGHTHOUSE_SPECIFIER}/solid`,
  `${LIGHTHOUSE_SPECIFIER}/lit`,
] as const

/**
 * The core's run-time exports, sorted (`exports.test.ts` checks them against the module): an app's facade
 * re-exports those of {@link LIGHTHOUSE_PASSED} as they are, leaves out {@link LIGHTHOUSE_INTERNAL} and binds every
 * other one to the app
 */
export const LIGHTHOUSE_EXPORTS = [
  'batch',
  'computed',
  'createRuntime',
  'defineBeacon',
  'effect',
  'emit',
  'forApp',
  'inspect',
  'lighthouse',
  'on',
  'serverValue',
  'untracked',
] as const

/**
 * The exports an app's facade passes through as the core has them (not `forApp(app)`'s methods): `forApp` itself and
 * `serverValue` (the page's, whoever asks)
 */
export const LIGHTHOUSE_PASSED: readonly string[] = ['forApp', 'serverValue']

/** The exports an app's facade leaves out: Mariner's server renderer's (`createRuntime`: a graph of its own) */
export const LIGHTHOUSE_INTERNAL: readonly string[] = ['createRuntime']

/**
 * A beacon's own members (`Beacon`'s keys): an action or a task may not take one of these names, a call of one is no
 * action
 */
export const BEACON_MEMBERS = ['key', 'owners', 'get', 'peek', 'set', 'update', 'subscribe', 'pending'] as const

/** Where the page's runtime is: `globalThis[Symbol.for(LIGHTHOUSE_GLOBAL)]` */
export const LIGHTHOUSE_GLOBAL = 'mariner.lighthouse'

/** The runtime object's protocol the overlay reads (`runtime.ts` `PROTOCOL`) */
export const LIGHTHOUSE_PROTOCOL = 1

/**
 * The script of the state a page's server rendered with (server rendering: `mariner-fe/server`'s head part,
 * `<script type="application/json" data-mariner="lighthouse">`), which the core reads as it creates the page's runtime
 * (`index.ts` writes the selector out: `exports.test.ts` checks they agree)
 */
export const LIGHTHOUSE_STATE_SCRIPT = 'script[data-mariner="lighthouse"]'
