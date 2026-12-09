// An app's built cargo: the names the server, the releases and the doctor look for. A module of its own, not
// re-exported by `constants/index.ts`: the CLI's startup code never loads it (its size is checked)

/**
 * An app's cargo as `sail build` writes it for the server to run per request (runtime, inline cargo): in the app's dir,
 * and next to each release's record. `.mjs`, so Node imports it as ES module code whatever the nearest `package.json`
 * says (a `.js` file there is CommonJS unless it says `"type": "module"`)
 */
export const BUILT_CARGO = 'cargo.mjs'

/** Its name in a dir an earlier mariner-fe (3.0) built: still read and run (its own and its releases'), never written */
export const LEGACY_BUILT_CARGO = 'cargo.js'

/** Both names, the current one first */
export const BUILT_CARGO_FILES = [BUILT_CARGO, LEGACY_BUILT_CARGO] as const

/** A built cargo's name, in a regular expression's source: both names */
export const BUILT_CARGO_PATTERN = 'cargo\\.m?js'
