import fs from 'node:fs'
import path from 'node:path'
import { type ConfigEnv, type LogLevel, loadConfigFromFile, loadEnv } from 'vite'
import { FILES, MARINER_ENV_PREFIX } from '../constants'
import type { MarinerUserConfig } from '../config'

export const normalizeMode = (config: ConfigEnv) =>
  config.mode ?? (config.command === 'serve' ? 'development' : 'production')

export type MarinerConfigFile = {
  path: string
  config: MarinerUserConfig
  dependencies: string[]
}

/** Whether a dir's files are ES modules: what the nearest `package.json` says (`"type": "module"`), as Node reads it */
const holdsModules = (dir: string): boolean => {
  const file = path.join(dir, 'package.json')
  if (fs.existsSync(file)) return (JSON.parse(fs.readFileSync(file, 'utf8')) as { type?: string }).type === 'module'
  const parent = path.dirname(dir)
  return parent !== dir && holdsModules(parent)
}

/**
 * The app's `mariner.config.{js,ts}`, loaded by Vite (its result type knows only Vite's own config
 * fields). `logLevel: 'silent'` leaves a failure to the caller, which gets it thrown
 */
export const loadMarinerConfigFile = async (config: ConfigEnv, root: string, logLevel?: LogLevel) => {
  const file = `${root}/${FILES.config}`
  const loaded = holdsModules(root)
    ? await loadConfigFromFile(config, file, root, logLevel)
    : await (await import('./config-module')).loadConfigModule(config, file, root)
  return loaded as MarinerConfigFile | null
}

export const loadMarinerEnv = (mode: string, root: string) => loadEnv(mode, root, MARINER_ENV_PREFIX)
