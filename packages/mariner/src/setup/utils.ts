import { type ConfigEnv, loadConfigFromFile, loadEnv } from 'vite'
import { FILES, MARINER_ENV_PREFIX } from '../constants'
import type { MarinerUserConfig } from '../config'

export const normalizeMode = (config: ConfigEnv) =>
  config.mode ?? (config.command === 'serve' ? 'development' : 'production')

export type MarinerConfigFile = {
  path: string
  config: MarinerUserConfig
  dependencies: string[]
}

/** The app's `mariner.config.{js,ts}`, loaded by Vite (its result type knows only Vite's own config fields) */
export const loadMarinerConfigFile = (config: ConfigEnv, root: string) =>
  loadConfigFromFile(config, `${root}/${FILES.config}`, root) as Promise<MarinerConfigFile | null>

export const loadMarinerEnv = (mode: string, root: string) => loadEnv(mode, root, MARINER_ENV_PREFIX)
