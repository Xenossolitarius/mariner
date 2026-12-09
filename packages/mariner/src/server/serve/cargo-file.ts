import { BUILT_CARGO, BUILT_CARGO_FILES } from '../../constants/built-cargo'
import type { MarinerFiles } from './files'

// An app's built cargo in a dist dir, by either name (no Node: the handler's, the render service's, the Nitro
// module's). A build writes `cargo.mjs`; a dir built by an earlier mariner-fe has `cargo.js`, still run.

/** The name is a built cargo's (`cargo.mjs`, or `cargo.js` of an earlier build) */
export const isBuiltCargoName = (name: string) => (BUILT_CARGO_FILES as readonly string[]).includes(name)

/** Where a build writes the built cargo of a dir (an app's, or a release's `_releases/{app}/{id}`) */
export const builtCargoPath = (dir: string) => `${dir}/${BUILT_CARGO}`

/**
 * The built cargo of a dir of the dist dir (an app's, or a release's `_releases/{app}/{id}`): its path, `cargo.mjs`
 * first, else `cargo.js` (a dir built by an earlier mariner-fe); null when it has neither
 */
export const findBuiltCargo = async (files: Pick<MarinerFiles, 'stat'>, dir: string) => {
  for (const name of BUILT_CARGO_FILES) {
    const file = `${dir}/${name}`
    if ((await files.stat(file)) !== null) return file
  }
  return null
}
