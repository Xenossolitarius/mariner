import fs from 'node:fs'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type { ConfigEnv } from 'vite'
import type { FleetUserConfig, MarinerUserConfig } from '../../config'
import { FILES } from '../../constants'
import type { FleetConfig } from '../../setup/fleet'
import { scanApps } from '../../setup/names'
import type { PackageJson } from '../../setup/setup'
import { loadMarinerConfigFile, loadOwnConfig } from '../../setup/utils'
import { readWorkspace } from '../../setup/workspace'
import { readJsonSync } from '../../utils/json'
import { appName } from '../../utils/app-name'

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
  /** The loaded config, over the fleet config's defaults; missing when it failed to load */
  config?: MarinerUserConfig
  /** What the app's own file says, when there are defaults */
  own?: MarinerUserConfig
  /** Why the config did not load */
  configError?: string
}

export type DoctorWorkspace = {
  cwd: string
  apps: DoctorApp[]
  /** The fleet config there is (`fleet.config.ts`, `.js`, `.json`) */
  fleetFile?: string
  /** Its fleets; null without one, or when it is invalid */
  fleets: FleetConfig | null
  /** Why it is invalid */
  fleetProblem?: string
  /** What it holds beside the fleets */
  fleetConfig?: FleetUserConfig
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
  const { file, fleet, problem, config, stops } = await readWorkspace(cwd)
  // A fleet config no command runs with is one problem, not each app's
  const load = stops ? loadOwnConfig : loadMarinerConfigFile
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
        const loaded = await load(env, scanned.root, 'silent')
        if (!loaded) throw new Error(`${app.configFile} exports no config`)
        app.config = loaded.config
        if (loaded.own) app.own = loaded.own
        const packageName = readJsonSync<PackageJson>(path.join(scanned.root, 'package.json'))?.name
        app.name = appName(loaded.config.mariner, packageName)
      } catch (error) {
        app.configError = firstLine(error)
      }
      return app
    }),
  )
  return { cwd, apps, fleetFile: file, fleets: fleet, fleetProblem: problem, fleetConfig: config }
}
