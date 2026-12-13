import path from 'node:path'
import { type Path, glob } from 'glob'
import type { ConfigEnv } from 'vite'
import { DISCOVERY, FILES } from '../constants'
import { getJSON } from '../utils/json'
import { appName } from '../utils/app-name'
import { type MarinerConfigFile, loadMarinerConfigFile, normalizeMode } from './utils'
import type { MarinerOptions } from './types'
import type { FleetConfig } from './fleet'
import { readFleetConfig } from './workspace'

/** Every `mariner.config.{js,ts}` in the workspace: each one marks an app's root */
export const getMarinerConfigPaths = () => glob(DISCOVERY.pattern, { ignore: DISCOVERY.ignore, withFileTypes: true })

export type PackageJson = { name?: string; [key: string]: unknown }

export type MarinerProject = {
  root: string
  configFile: MarinerConfigFile | null
  /** Slugified app name: the `mariner` config field, else the package.json name, else `mariner-fe` */
  mariner: string | null
  packageJson: PackageJson | null
  /** `navigator.ts` or `navigator.js`, when the app has one */
  navigator?: string
  isJs: boolean
  /** An app without a navigator is listed but cannot be selected */
  isValid: boolean
}

const getMarinerProject = async (configPath: Path, configEnv: ConfigEnv): Promise<MarinerProject> => {
  const root = configPath.parent?.fullpath() ?? '/'

  const [configFile, files, packageJson] = await Promise.all([
    loadMarinerConfigFile(configEnv, root),
    configPath.parent?.readdir() ?? Promise.resolve([]),
    getJSON<PackageJson>(path.resolve(root, 'package.json')),
  ])

  let navigator: string | undefined
  let isJs = false
  for (const { name } of files) {
    if (name === `${FILES.navigator}.ts`) {
      navigator = name
    } else if (name === `${FILES.navigator}.js`) {
      navigator = name
      isJs = true
    }
  }

  return {
    root,
    configFile,
    mariner: appName(configFile?.config.mariner, packageJson?.name),
    packageJson,
    navigator,
    isJs,
    isValid: !!navigator,
  }
}

export const getMarinerProjects = async (config: ConfigEnv): Promise<MarinerProject[]> => {
  const configPaths = await getMarinerConfigPaths()
  return Promise.all(configPaths.map((configPath) => getMarinerProject(configPath, config)))
}

export type MarinerGlobal = {
  fleet: FleetConfig | null
  /** Why `fleet.config.json` is ignored (not valid JSON, or not a valid fleet config), naming the failing keys */
  fleetProblem?: string
  /** The fleet config there is: `fleet.config.ts`, `.js` or `.json` */
  fleetFile?: string
}

/**
 * The workspace-wide config; a problem of a `fleet.config.json` that holds the fleets alone is returned for the caller
 * to report, not printed. One that holds the commands' options throws when it is invalid
 */
export const getMarinerGlobals = async (): Promise<MarinerGlobal> => {
  const { fleet, problem, file } = await readFleetConfig()
  return { fleet, ...(problem && { fleetProblem: problem }), ...(file !== undefined && { fleetFile: file }) }
}

export const getMarinerSetup = async (config: ConfigEnv): Promise<MarinerOptions> => {
  // Callers outside the CLI may leave the mode out
  const mode = normalizeMode(config)
  const [global, projects] = await Promise.all([
    getMarinerGlobals(),
    getMarinerProjects({ command: config.command, mode }),
  ])
  return { projects, global }
}
