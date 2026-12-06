import fs from 'node:fs'
import path from 'node:path'
import { globSync } from 'glob'
import { DISCOVERY, FILES, MARINER_PROJ_DEFAULT_NAME } from '../constants'
import { readJsonSync } from '../utils/json'
import { slugify } from '../utils/slugify'
import { normalizeFleetConfig, validateFleetSchema } from './fleet'
import type { PackageJson } from './setup'

/*
 * What the workspace names, read without loading any config or starting Vite: for shell completion,
 * which runs on every Tab. Discovery proper (`getMarinerSetup`) loads each `mariner.config` through
 * Vite; this reads the same files as text.
 */

/** An app as completion offers it: its name and folder (relative to the working directory) */
export type AppName = { name: string; folder: string }

/** The `mariner` name a config gives as a string literal (`mariner: 'app1'`), if it does */
export const configuredName = (source: string) => /\bmariner\s*:\s*(['"`])([^'"`\n]+)\1/.exec(source)?.[2]

const readText = (file: string) => {
  try {
    return fs.readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

/** An app found by its config file: name, folder, and whether it has a navigator (only then can a command select it) */
export type ScannedApp = AppName & { root: string; configPath: string; hasNavigator: boolean }

/**
 * Every app of the workspace (a folder with a `mariner.config.{js,ts}`), named as discovery names it:
 * the config's `mariner`, else the package.json name, else `mariner-fe`. A name the config computes
 * (not a string literal) falls back to the package.json name.
 */
export const scanApps = (cwd = process.cwd()): ScannedApp[] =>
  globSync(DISCOVERY.pattern, { cwd, ignore: DISCOVERY.ignore, absolute: true })
    .map((configPath) => {
      const root = path.dirname(configPath)
      const name =
        slugify(
          configuredName(readText(configPath)) || readJsonSync<PackageJson>(path.join(root, 'package.json'))?.name,
        ) || MARINER_PROJ_DEFAULT_NAME
      return {
        name,
        folder: path.relative(cwd, root).split(path.sep).join('/') || '.',
        root,
        configPath,
        hasNavigator: ['ts', 'js'].some((ext) => fs.existsSync(path.join(root, `${FILES.navigator}.${ext}`))),
      }
    })
    .sort((a, b) => a.folder.localeCompare(b.folder))

/** The apps of the workspace that have a navigator (the ones a command can select), each name once */
export const scanAppNames = (cwd = process.cwd()): AppName[] => {
  const apps = new Map<string, AppName>()
  for (const { name, folder, hasNavigator } of scanApps(cwd)) {
    if (hasNavigator) apps.set(name, { name, folder })
  }
  return [...apps.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** A fleet as completion offers it: its name, mode and apps */
export type FleetName = { name: string; mode: string; apps: string[] }

/** The fleets of `fleet.config.json` in `cwd`; none when it is missing or invalid */
export const scanFleetNames = (cwd = process.cwd()): FleetName[] => {
  const raw = readJsonSync<Parameters<typeof validateFleetSchema>[0]>(path.join(cwd, FILES.fleet))
  if (!raw || !validateFleetSchema(raw)) return []
  return Object.entries(normalizeFleetConfig(raw)).map(([name, entry]) => ({ name, ...entry }))
}

/** Vite's own modes: what `--mode` means without any `.env.<mode>` file */
export const DEFAULT_MODES = ['development', 'production']

/** The mode an env file is for: `.env.staging` and `.env.staging.local` → `staging` (`.env.local`: none) */
export const envFileMode = (file: string) => {
  const mode = /^\.env\.([^.]+)(?:\.local)?$/.exec(file)?.[1]
  return mode && mode !== 'local' ? mode : undefined
}

/** Vite's modes and every mode an `.env.<mode>` file names, in `cwd` or an app's folder */
export const scanModes = (folders: string[], cwd = process.cwd()): string[] => {
  const modes = new Set(DEFAULT_MODES)
  for (const folder of new Set(['.', ...folders])) {
    let files: string[]
    try {
      files = fs.readdirSync(path.resolve(cwd, folder))
    } catch {
      continue
    }
    for (const file of files) {
      const mode = envFileMode(file)
      if (mode) modes.add(mode)
    }
  }
  return [...modes]
}
