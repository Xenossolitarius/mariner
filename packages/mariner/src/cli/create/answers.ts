import fs from 'node:fs'
import path from 'node:path'
import type { FleetConfig, FleetMode } from '../../setup/fleet'
import type { ScannedApp } from '../../setup/names'
import { slugify } from '../../utils/slugify'
import {
  APP_EXISTS,
  DIR_IN_APP,
  DIR_IN_NODE_MODULES,
  DIR_NOT_EMPTY,
  DIR_OUTSIDE,
  FLEET_EXISTS,
  INVALID_FLEET_NAME,
  INVALID_NAME,
  INVALID_PACKAGE,
} from '../messages/create'
import type { Framework, Language } from './choices'

export { FLEET_MODES, FRAMEWORKS, LANGUAGES, SHARED_OFFERS, type Framework, type Language } from './choices'

/** The fleet the app joins: none, one of fleet.config.json, or a new one */
export type FleetChoice =
  | { kind: 'none' }
  | { kind: 'join'; name: string }
  | { kind: 'new'; name: string; mode: FleetMode }

/** Everything `sail create` needs to know: each a question, and a flag */
export type CreateAnswers = {
  name: string
  /** The app's folder (absolute) */
  dir: string
  framework: Framework
  language: Language
  fleet: FleetChoice
  /** Packages to share by URL (`shared` in mariner.config) */
  shared: string[]
  /** A sample cargo file and its use */
  cargo: boolean
  /** `ssr: true` in its mariner.config (server rendering, experimental): any framework (a plain one with `render`) */
  ssr: boolean
}

/** What a question needs to know about the workspace */
export type CreateWorkspace = {
  cwd: string
  apps: ScannedApp[]
  /** The fleets of fleet.config.json; null without one, or when it is invalid */
  fleets: FleetConfig | null
  /** Why fleet.config.json cannot be used (not valid JSON, not a valid fleet config) */
  fleetProblem?: string
  /** Where a new app goes by default: next to most of the others */
  parent: string
}

// Lowercase letters, digits, - and _: a package name, a folder, a URL segment (`/{name}/navigator.js`) and a
// `navigator:{name}` import, all the same, and what discovery's slugify leaves as it is
const APP_NAME = /^[a-z0-9][a-z0-9_-]*$/

/** Why the name cannot be an app's name, if it cannot: its form, or an app that has it */
export const nameProblem = (name: string, apps: ScannedApp[]): string | undefined => {
  if (!APP_NAME.test(name) || slugify(name) !== name || name.length > 214 || name === 'node_modules') {
    return INVALID_NAME
  }
  const taken = apps.find((app) => app.name === name)
  return taken ? APP_EXISTS(name, taken.folder) : undefined
}

/** Why the name cannot be a new fleet's, if it cannot */
export const fleetNameProblem = (name: string, fleets: FleetConfig | null): string | undefined => {
  if (!APP_NAME.test(name)) return INVALID_FLEET_NAME
  return fleets?.[name] ? FLEET_EXISTS(name) : undefined
}

const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/

/** Why the names cannot be packages to share, if one cannot */
export const sharedProblem = (names: string[]): string | undefined => {
  const invalid = names.find((name) => !PACKAGE_NAME.test(name))
  return invalid === undefined ? undefined : INVALID_PACKAGE(invalid)
}

/** A path for messages: relative to the working directory, with `/` */
export const relativeDir = (cwd: string, dir: string) => path.relative(cwd, dir).split(path.sep).join('/') || '.'

/** The folder a new app gets by default: `{parent}/{name}` */
export const defaultDir = (workspace: CreateWorkspace, name: string) => path.join(workspace.parent, name)

/**
 * Why the folder cannot hold the new app, if it cannot. It must be inside the working directory (where
 * discovery looks), not in `node_modules` or `dist` (which it skips), not inside another app, and new or empty:
 * nothing is ever overwritten.
 */
export const dirProblem = (dir: string, workspace: CreateWorkspace): string | undefined => {
  const { cwd } = workspace
  const relative = path.relative(cwd, dir)
  if (relative.startsWith('..') || path.isAbsolute(relative)) return DIR_OUTSIDE(cwd)
  const segments = relative.split(path.sep)
  if (segments.includes('node_modules') || segments[0] === 'dist') return DIR_IN_NODE_MODULES
  const inside = workspace.apps.find((app) => dir === app.root || dir.startsWith(app.root + path.sep))
  if (inside) return DIR_IN_APP(inside.name, inside.folder)
  try {
    const stat = fs.statSync(dir)
    if (!stat.isDirectory() || fs.readdirSync(dir).length > 0) return DIR_NOT_EMPTY(relativeDir(cwd, dir))
  } catch {
    // A new folder
  }
  return undefined
}

/**
 * Where new apps go by default: the folder holding most apps (`playground` for `playground/app1`,
 * `playground/app2`, …), inside the working directory; the working directory itself without apps
 */
export const defaultParent = (cwd: string, apps: ScannedApp[]) => {
  const counts = new Map<string, number>()
  for (const app of apps) {
    const parent = path.dirname(app.root)
    if (path.relative(cwd, parent).startsWith('..')) continue
    counts.set(parent, (counts.get(parent) ?? 0) + 1)
  }
  const [best] = [...counts].sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b))
  return best?.[0] ?? cwd
}
