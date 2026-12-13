import path from 'node:path'
import { type ConfigEnv, type LogLevel, loadEnv } from 'vite'
import { FILES, MARINER_ENV_PREFIX } from '../constants'
import type { MarinerUserConfig } from '../config'
import { readJsonSync } from '../utils/json'
import { appName } from '../utils/app-name'
import { loadConfig } from './load-config'
import { fleetDefaultsOf, readWorkspace } from './workspace'

export const normalizeMode = (config: ConfigEnv) =>
  config.mode ?? (config.command === 'serve' ? 'development' : 'production')

export type MarinerConfigFile = {
  path: string
  /** The app's config, over the defaults the workspace's fleet config gives it */
  config: MarinerUserConfig
  dependencies: string[]
  /** What the file itself says, when there are defaults */
  own?: MarinerUserConfig
}

/**
 * The app's `mariner.config.{js,ts}` alone, loaded by Vite (its result type knows only Vite's own config fields).
 * `logLevel: 'silent'` leaves a failure to the caller, which gets it thrown
 */
export const loadOwnConfig = (config: ConfigEnv, root: string, logLevel?: LogLevel) =>
  loadConfig(config, `${root}/${FILES.config}`, root, logLevel) as Promise<MarinerConfigFile | null>

/**
 * The app's config ({@link loadOwnConfig}) over the defaults the workspace's fleet config has for it. Throws when the
 * fleet config has a problem that stops a command
 */
export const loadMarinerConfigFile = async (
  config: ConfigEnv,
  root: string,
  logLevel?: LogLevel,
): Promise<MarinerConfigFile | null> => {
  const [loaded, workspace] = await Promise.all([loadOwnConfig(config, root, logLevel), readWorkspace()])
  if (workspace.stops) throw new Error(workspace.problem)
  if (!loaded || !workspace.config) return loaded
  const own = loaded.config
  const app = appName(own.mariner, readJsonSync<{ name?: string }>(path.join(root, 'package.json'))?.name)
  const layers = [workspace.config.defaults, fleetDefaultsOf(workspace.config, app)].filter((layer) => !!layer)
  if (layers.length === 0) return loaded
  return { ...loaded, config: await (await import('./defaults')).withDefaults(own, layers), own }
}

export const loadMarinerEnv = (mode: string, root: string) => loadEnv(mode, root, MARINER_ENV_PREFIX)
