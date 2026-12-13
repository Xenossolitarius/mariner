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
 * watch. A cargo that fails gives `null` data and the error, as `sail serve` answers `null`.
 * `env`: the resolved `env` of the app's Vite config, whose `MARINER_` variables its code gets as `import.meta.env`
 * (from the `.env` files of the folder its Vite reads them in, the app's or a shared fleet's common root, and from the
 * process). The runner turns `envDir` off, so without them a cargo would have only the process's
 */
export const loadCargo = async (
  cargoPath: string,
  root: string,
  mode: string,
  env: Record<string, unknown> = {},
): Promise<LoadedCargo> => {
  let files = [cargoPath]
  try {
    const { module, dependencies } = await runnerImport<CargoModule>(cargoPath, {
      root,
      mode,
      logLevel: 'error',
      // The process's `MARINER_` variables, as the cargo.mjs a runtime or inline build bundles sees them, then the app's
      envPrefix: MARINER_ENV_PREFIX,
      define: Object.fromEntries(
        Object.entries(env)
          .filter(([name]) => name.startsWith(MARINER_ENV_PREFIX))
          .map(([name, value]) => [`import.meta.env.${name}`, JSON.stringify(value)]),
      ),
    })
    files = [cargoPath, ...dependencies]
    return { data: await callCargo(module), files }
  } catch (error) {
    return { data: null, files, error }
  }
}
