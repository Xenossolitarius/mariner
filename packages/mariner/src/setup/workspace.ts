import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { FleetAppDefaults, FleetUserConfig } from '../config/fleet'
import { FILES, FLEET_FILES } from '../constants'
import { didYouMean } from '../utils/suggest'
import {
  describeFleetErrors,
  type FleetConfig,
  fleetValidator,
  normalizeFleetConfig,
  type RawFleetConfig,
} from './fleet'
import schema from './fleet.schema.json'
import { type Schema, schemaProblems } from './schema'

/*
 * The workspace's config file, read: `fleet.config.ts`, `.js` or `.json` in the working directory. It holds the
 * fleets, what the apps have in common (`defaults`) and the commands' options (`dev`, `build`, `serve`); a JSON file
 * may hold the fleets alone, as it did before the rest came (`{ "shop": ["cart"] }`).
 */

export type FleetConfigResult = {
  /** The normalized fleets; null without a config, or with an invalid one */
  fleet: FleetConfig | null
  /** Why the config is not used, naming the file and the failing keys */
  problem?: string
}

export type Workspace = FleetConfigResult & {
  /** The file there is (`fleet.config.ts`) */
  file?: string
  /** What the file holds beside its fleets: none for one that holds the fleets alone */
  config?: FleetUserConfig
  /**
   * The file's problem stops a command: its settings decide what the command does (a build without its `rootBase`
   * would write to another place). One that holds the fleets alone is ignored, with a warning
   */
  stops?: boolean
}

const SECTIONS = ['dev', 'build', 'serve'] as const

const KEYS = schema.properties as Record<string, Schema>

/** What a command's options cannot set here, and why */
const REFUSED: Record<string, string> = {
  overrideSecret: 'a secret stays out of the file: set SAIL_OVERRIDE_SECRET',
  renderSecret: 'a secret stays out of the file: set SAIL_RENDER_SECRET',
  navigator: 'it selects a fleet (fleet) or every app (all)',
}

/** Options of the apps someone may look for at the top, or in a command's options */
const APP_OPTIONS = ['shared', 'ssr', 'plugins', 'define', 'css', 'resolve', 'optimizeDeps']

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A value as the fleets' are: a list of apps, or an object with one */
const looksLikeFleet = (value: unknown) => Array.isArray(value) || (isObject(value) && 'apps' in value)

/**
 * The JSON holds the workspace's config, not its fleets alone: it names its schema, or one of its keys has a value no
 * fleet has (a fleet may be called `build`)
 */
export const holdsWorkspace = (raw: unknown): raw is Record<string, unknown> =>
  isObject(raw) && ('$schema' in raw || Object.keys(KEYS).some((key) => key in raw && !looksLikeFleet(raw[key])))

/** Where a key belongs that stands somewhere else: `dist` in `build`, `port` at the top */
const elsewhere = (key: string, within: string | undefined) => {
  if (within !== undefined && key in KEYS && !SECTIONS.includes(key as never)) return 'goes at the top of the file'
  const sections = SECTIONS.filter((section) => section !== within && key in KEYS[section]!.properties!)
  return sections.length > 0 ? `goes in ${sections.map((section) => `"${section}"`).join(' or ')}` : undefined
}

const unknownKey =
  (raw: Record<string, unknown>) =>
  (keys: string[], known: string[]): string => {
    const key = keys.at(-1)!
    const name = `"${keys.join('.')}"`
    const section = keys.length === 2 && SECTIONS.includes(keys[0] as never) ? keys[0] : undefined
    if (keys.length === 1 || section) {
      if (key in REFUSED) return `${name}: ${REFUSED[key]}`
      if (APP_OPTIONS.includes(key)) return `${name} is an option of the apps: it goes in "defaults"`
      const place = elsewhere(key, section)
      if (place) return `${name} ${place}`
      if (!section && looksLikeFleet(raw[key])) return `${name} is a fleet: it goes in "fleets"`
    }
    return `${name} is no setting${didYouMean(key, known)}`
  }

/** What is wrong with an app default the schema cannot say */
const defaultsProblems = (defaults: unknown, name: string): string[] => {
  if (!isObject(defaults)) return []
  return [
    ...['mariner', 'mountId']
      .filter((key) => defaults[key] !== undefined)
      .map((key) => `"${name}.${key}" is each app's own: it stays in its mariner.config`),
    ...(defaults.plugins !== undefined && typeof defaults.plugins !== 'function'
      ? [
          `"${name}.plugins" must be a function that makes them, called for each app: plugins: () => [vue()] (in fleet.config.ts or .js)`,
        ]
      : []),
  ]
}

/** What is wrong with a workspace's config, each problem naming its key */
export const workspaceProblems = (raw: unknown): string[] => {
  if (!isObject(raw)) return ['it must hold an object: { fleets, defaults, dev, build, serve }']
  return [
    ...schemaProblems(raw, schema as Schema, unknownKey(raw)),
    ...defaultsProblems(raw.defaults, 'defaults'),
    ...(isObject(raw.fleets)
      ? Object.entries(raw.fleets).flatMap(([fleet, entry]) =>
          isObject(entry) ? defaultsProblems(entry.defaults, `fleets.${fleet}.defaults`) : [],
        )
      : []),
  ]
}

/** The fleets of a workspace's config, as the commands take them */
const fleetsOf = ({ fleets = {} }: FleetUserConfig): FleetConfig =>
  Object.fromEntries(
    Object.entries(fleets).map(([name, entry]) => [
      name,
      Array.isArray(entry)
        ? { apps: entry, mode: 'isolated' as const }
        : { apps: entry.apps, mode: entry.mode ?? 'isolated' },
    ]),
  )

/** A config that is the workspace's, checked */
const checked = (raw: unknown, file: string): Workspace => {
  const problems = workspaceProblems(raw)
  if (problems.length > 0) return { file, fleet: null, problem: `${file}: ${problems.join('; ')}`, stops: true }
  const config = raw as FleetUserConfig
  return { file, fleet: fleetsOf(config), config }
}

/** `fleet.config.json`'s text: the workspace's config, or the fleets alone */
export const parseWorkspace = (text: string): Workspace => {
  const file = FILES.fleet
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    // Nobody can say which of the two it is: ignored, as one that holds the fleets alone, when no key of the
    // workspace's is in it
    const message = `it is not valid JSON (${(error as Error).message})`
    const stops = new RegExp(`"(?:\\$schema|${Object.keys(KEYS).slice(1).join('|')})"\\s*:`).test(text)
    return stops
      ? { file, fleet: null, problem: `${file}: ${message}`, stops }
      : { file, fleet: null, problem: `Ignoring ${file}: ${message}` }
  }
  if (holdsWorkspace(raw)) return checked(raw, file)

  const validate = fleetValidator()
  if (!validate(raw)) {
    return { file, fleet: null, problem: `Ignoring ${file}: ${describeFleetErrors(raw, validate.errors ?? [])}` }
  }
  return { file, fleet: normalizeFleetConfig(raw as RawFleetConfig) }
}

/** A fleet config's text, validated and normalized; a problem (naming the failing keys) when it is invalid */
export const parseFleetConfig = (text: string): FleetConfigResult => {
  const { fleet, problem } = parseWorkspace(text)
  return problem ? { fleet, problem } : { fleet }
}

/** The config a `fleet.config.ts` or `.js` exports, and the files it was made from */
const loadScript = async (file: string, cwd: string): Promise<{ config: unknown; dependencies: string[] }> => {
  let loader: typeof import('./load-config')
  try {
    loader = await import('./load-config')
  } catch (error) {
    // No Vite where a build is only served: Node reads the file itself (TypeScript whose types it can leave out)
    if ((error as { code?: string }).code !== 'ERR_MODULE_NOT_FOUND') throw error
    const module = (await import(`${pathToFileURL(file).href}?${fs.statSync(file).mtimeMs}`)) as { default?: unknown }
    return { config: module.default, dependencies: [] }
  }
  // Vite's command and mode are for a config that is a function: this one is not
  const env = { command: 'serve', mode: 'development' } as const
  const loaded = await loader.loadConfig(env, file, cwd, 'silent')
  return { config: loaded?.config, dependencies: loaded?.dependencies ?? [] }
}

const firstLine = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).split('\n').find((line) => line.trim()) ?? ''

const load = async (cwd: string, found: string[], onDependency: (file: string) => void): Promise<Workspace> => {
  const [name] = found
  if (name === undefined) return { fleet: null }
  if (found.length > 1) {
    return { file: name, fleet: null, problem: `There are ${found.join(' and ')}: keep one of them`, stops: true }
  }
  const file = path.join(cwd, name)
  if (name === FILES.fleet) return parseWorkspace(fs.readFileSync(file, 'utf8'))
  try {
    const { config, dependencies } = await loadScript(file, cwd)
    for (const dependency of dependencies) onDependency(path.resolve(cwd, dependency))
    return checked(config, name)
  } catch (error) {
    return { file: name, fleet: null, problem: `${name} did not load: ${firstLine(error)}`, stops: true }
  }
}

/** A file's version: none when there is no file */
const stampOf = (file: string) => {
  const stats = fs.statSync(file, { throwIfNoEntry: false })
  return stats?.isFile() ? `${stats.mtimeMs}:${stats.size}` : undefined
}

const known = new Map<string, { stamps: Map<string, string | undefined>; workspace: Promise<Workspace> }>()

/**
 * The workspace's config in `cwd`, read once and again when its file, or one it imports, has changed (every app's
 * config asks for it: `loadMarinerConfigFile`). Never throws: `problem` says what is wrong, `stops` whether a command
 * can go on without it
 */
export const readWorkspace = (cwd = process.cwd()): Promise<Workspace> => {
  const last = known.get(cwd)
  if (last && [...last.stamps].every(([file, stamp]) => stampOf(file) === stamp)) return last.workspace
  const stamps = new Map(FLEET_FILES.map((name) => [path.join(cwd, name), stampOf(path.join(cwd, name))]))
  const found = FLEET_FILES.filter((name) => stamps.get(path.join(cwd, name)) !== undefined)
  const workspace = load(cwd, found, (file) => stamps.set(file, stampOf(file)))
  known.set(cwd, { stamps, workspace })
  return workspace
}

/**
 * The fleets of the workspace's config in the working directory (or `cwd`), and its file's name. Throws when the file's
 * problem stops a command (`Workspace.stops`)
 */
export const readFleetConfig = async (cwd?: string): Promise<FleetConfigResult & { file?: string }> => {
  const { fleet, problem, file, stops } = await readWorkspace(cwd)
  if (stops) throw new Error(problem)
  return { fleet, ...(problem && { problem }), ...(file !== undefined && { file }) }
}

/** The fleets of the workspace's config; null when there is none, or (with a warning) when they are invalid */
export const getFleetConfig = async (): Promise<FleetConfig | null> => {
  const { fleet, problem } = await readFleetConfig()
  if (problem) console.warn(problem)
  return fleet
}

/** The defaults of the first fleet that lists the app and has any: the same whatever fleet runs */
export const fleetDefaultsOf = ({ fleets = {} }: FleetUserConfig, app: string): FleetAppDefaults | undefined => {
  for (const entry of Object.values(fleets)) {
    if (!Array.isArray(entry) && entry.defaults && entry.apps.includes(app)) return entry.defaults
  }
  return undefined
}
