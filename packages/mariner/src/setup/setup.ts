import path from 'node:path'
import { type Path, glob } from 'glob'
import type { ConfigEnv } from 'vite'
import { DISCOVERY, FILES, MARINER_PROJ_DEFAULT_NAME } from '../constants'
import { getJSON } from '../utils/json'
import { slugify } from '../utils/slugify'
import { type MarinerConfigFile, loadMarinerConfigFile, normalizeMode } from './utils'
import type { MarinerOptions } from './types'
import { type FleetConfig, readFleetConfig } from './fleet'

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
    mariner: slugify(configFile?.config.mariner || packageJson?.name) || MARINER_PROJ_DEFAULT_NAME,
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
}

/** The workspace-wide config; a fleet config problem is returned for the caller to report, not printed */
export const getMarinerGlobals = async (): Promise<MarinerGlobal> => {
  const { fleet, problem } = await readFleetConfig()
  return problem ? { fleet, fleetProblem: problem } : { fleet }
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
