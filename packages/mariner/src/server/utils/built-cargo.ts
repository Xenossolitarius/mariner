import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { BUILT_CARGO_FILES } from '../../constants/built-cargo'

// An app's built cargo on disk, by either name: `cargo.mjs` (what a build writes) or `cargo.js` (a dir built by an
// earlier mariner-fe). The build, the releases and the doctor's.

/** The built cargo of a dir on disk (an app's, or a release's): its path, `cargo.mjs` first; null for neither */
export const builtCargoIn = (dir: string) => {
  for (const name of BUILT_CARGO_FILES) {
    const file = path.join(dir, name)
    if (fs.existsSync(file)) return file
  }
  return null
}

/** Removes a dir's built cargo, both names: before one is written, and for an app that has none */
export const removeBuiltCargo = (dir: string) =>
  Promise.all(BUILT_CARGO_FILES.map((name) => fsp.rm(path.join(dir, name), { force: true })))
