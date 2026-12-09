import fs from 'node:fs'
import path from 'node:path'
import { runnerImport } from 'vite'
import { FILES, MARINER_ENV_PREFIX } from '../constants'
import { callCargo, type CargoModule } from './serve/cargo-cache'

/** The app's `cargo.ts` or `cargo.js`, or null when it has none */
export const findCargoFile = (root: string): string | null => {
  for (const ext of ['.ts', '.js']) {
    const cargoPath = path.join(root, `${FILES.cargo}${ext}`)
    if (fs.existsSync(cargoPath)) return cargoPath
  }
  return null
}

export const hasCargo = (root: string) => findCargoFile(root) !== null

type LoadedCargo = { data: unknown; files: string[]; error?: unknown }

/**
 * Runs an app's `cargo.ts`/`cargo.js` source (dev and build) through Vite's module runner: a fresh
 * module graph each time, so an edit to any file it imports counts, with Vite's resolution
 * (extensionless and TypeScript imports) and `import.meta.env`. Also returns the files it ran, to
 * watch. A cargo that fails gives `null` data and the error, as `sail serve` answers `null`
 */
export const loadCargo = async (cargoPath: string, root: string, mode: string): Promise<LoadedCargo> => {
  let files = [cargoPath]
  try {
    // The apps' env prefix, as the cargo.mjs a runtime or inline build bundles sees it
    const { module, dependencies } = await runnerImport<CargoModule>(cargoPath, {
      root,
      mode,
      logLevel: 'error',
      envPrefix: MARINER_ENV_PREFIX,
    })
    files = [cargoPath, ...dependencies]
    return { data: await callCargo(module), files }
  } catch (error) {
    return { data: null, files, error }
  }
}
