import fs from 'node:fs'
import path from 'node:path'
import { runnerImport } from 'vite'
import { FILES } from '../constants'

/** The app's `cargo.ts` or `cargo.js`, or null when it has none */
export const findCargoFile = (root: string): string | null => {
  for (const ext of ['.ts', '.js']) {
    const cargoPath = path.join(root, `${FILES.cargo}${ext}`)
    if (fs.existsSync(cargoPath)) return cargoPath
  }
  return null
}

export const hasCargo = (root: string) => findCargoFile(root) !== null

type CargoModule = { cargo?: unknown; default?: unknown }

/** Calls the module's `cargo` or default export; null when it exports no function */
const callCargo = async (mod: CargoModule): Promise<unknown> => {
  const cargoFn = mod.cargo ?? mod.default
  if (typeof cargoFn !== 'function') return null
  return (cargoFn as () => unknown)()
}

/**
 * Runs a built `cargo.js` (`sail serve`, per request). The build bundled what it imports, so a query
 * busting Node's module cache is enough for a redeployed file to run its new code.
 */
export const runCargo = async (cargoPath: string): Promise<unknown> =>
  callCargo((await import(`${cargoPath}?t=${Date.now()}`)) as CargoModule)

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
    const { module, dependencies } = await runnerImport<CargoModule>(cargoPath, { root, mode, logLevel: 'error' })
    files = [cargoPath, ...dependencies]
    return { data: await callCargo(module), files }
  } catch (error) {
    return { data: null, files, error }
  }
}
