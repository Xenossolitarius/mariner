import fs from 'node:fs'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type { ConfigEnv } from 'vite'
import type { MarinerUserConfig } from '../../config'
import { FILES, MARINER_PROJ_DEFAULT_NAME } from '../../constants'
import { type FleetConfig, parseFleetConfig } from '../../setup/fleet'
import { scanApps } from '../../setup/names'
import type { PackageJson } from '../../setup/setup'
import { loadMarinerConfigFile } from '../../setup/utils'
import { readJsonSync } from '../../utils/json'
import { slugify } from '../../utils/slugify'

/** An app as the doctor sees it: found like discovery finds it, its config loaded on its own (a failure is the app's) */
export type DoctorApp = {
  /** As discovery names it: the config's `mariner`, else the package.json name, else `mariner-fe` */
  name: string
  /** Relative to the working directory, with `/` */
  folder: string
  root: string
  /** `mariner.config.ts` or `.js` */
  configFile: string
  /** `navigator.ts` or `navigator.js` (TypeScript wins, as in discovery); none: commands skip the app */
  navigator?: string
  /** The loaded config; missing when it failed to load */
  config?: MarinerUserConfig
  /** Why the config did not load */
  configError?: string
}

export type DoctorWorkspace = {
  cwd: string
  apps: DoctorApp[]
  /** fleet.config.json's text; null without one */
  fleetText: string | null
  /** Its fleets; null without one, or when it is invalid */
  fleets: FleetConfig | null
  /** Why it is invalid */
  fleetProblem?: string
}

const readText = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

const firstLine = (error: unknown) =>
  stripVTControlCharacters(error instanceof Error ? error.message : String(error))
    .split('\n')
    .find((line) => line.trim())
    ?.trim() ?? 'it failed to load'

/**
 * The workspace in `cwd`: every app (`mariner.config.{js,ts}`, as discovery finds them) with its config
 * loaded through Vite as `sail dev` loads it (`env`), each on its own and silently, so one that fails is
 * reported instead of stopping the rest. No Vite server starts and nothing is built.
 */
export const readDoctorWorkspace = async (cwd: string, env: ConfigEnv): Promise<DoctorWorkspace> => {
  const apps = await Promise.all(
    scanApps(cwd).map(async (scanned): Promise<DoctorApp> => {
      const navigator = ['ts', 'js']
        .map((ext) => `${FILES.navigator}.${ext}`)
        .find((file) => fs.existsSync(path.join(scanned.root, file)))
      const app: DoctorApp = {
        name: scanned.name,
        folder: scanned.folder,
        root: scanned.root,
        configFile: path.basename(scanned.configPath),
        navigator,
      }
      try {
        const loaded = await loadMarinerConfigFile(env, scanned.root, 'silent')
        if (!loaded) throw new Error(`${app.configFile} exports no config`)
        app.config = loaded.config
        const packageName = readJsonSync<PackageJson>(path.join(scanned.root, 'package.json'))?.name
        app.name = slugify(loaded.config.mariner || packageName) || MARINER_PROJ_DEFAULT_NAME
      } catch (error) {
        app.configError = firstLine(error)
      }
      return app
    }),
  )
  const fleetText = readText(path.join(cwd, FILES.fleet))
  const { fleet, problem } = fleetText === null ? { fleet: null, problem: undefined } : parseFleetConfig(fleetText)
  return { cwd, apps, fleetText, fleets: fleet, fleetProblem: problem }
}
