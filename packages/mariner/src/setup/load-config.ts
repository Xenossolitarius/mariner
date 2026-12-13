import fs from 'node:fs'
import path from 'node:path'
import { type ConfigEnv, loadConfigFromFile, type LogLevel } from 'vite'

/** Whether a dir's files are ES modules: what the nearest `package.json` says (`"type": "module"`), as Node reads it */
const holdsModules = (dir: string): boolean => {
  const file = path.join(dir, 'package.json')
  if (fs.existsSync(file)) return (JSON.parse(fs.readFileSync(file, 'utf8')) as { type?: string }).type === 'module'
  const parent = path.dirname(dir)
  return parent !== dir && holdsModules(parent)
}

/**
 * A config file in JavaScript or TypeScript (`file`: absolute; without its extension, the one there is), loaded by Vite
 * with what it imports. `logLevel: 'silent'` leaves a failure to the caller, which gets it thrown
 */
export const loadConfig = async (env: ConfigEnv, file: string, root: string, logLevel?: LogLevel) =>
  holdsModules(root)
    ? await loadConfigFromFile(env, file, root, logLevel)
    : await (await import('./config-module')).loadConfigModule(env, file, root)
