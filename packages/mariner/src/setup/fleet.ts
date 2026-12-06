import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../constants'
import type { MarinerProject } from './setup'
import type { ResolvedFleetGroup } from './types'

export type FleetMode = 'shared' | 'isolated'

export type FleetEntry = {
  apps: string[]
  mode: FleetMode
}

export type FleetConfig = Record<string, FleetEntry>

/**
 * Accepts both legacy format (string[]) and new format ({ apps, mode }).
 * Legacy entries are normalized to { apps: [...], mode: 'isolated' }.
 */
type RawFleetConfig = Record<string, string[] | FleetEntry>

const schema = {
  type: 'object',
  additionalProperties: {
    oneOf: [
      {
        type: 'array',
        items: { type: 'string' },
      },
      {
        type: 'object',
        properties: {
          apps: { type: 'array', items: { type: 'string' } },
          mode: { type: 'string', enum: ['shared', 'isolated'] },
        },
        required: ['apps', 'mode'],
        additionalProperties: false,
      },
    ],
  },
  required: [],
}

let validator: ValidateFunction | undefined

const fleetValidator = () => (validator ??= new Ajv({ allErrors: true }).compile(schema))

export const validateFleetSchema = (fleet: RawFleetConfig) => fleetValidator()(fleet)

export const normalizeFleetConfig = (raw: RawFleetConfig): FleetConfig =>
  Object.fromEntries(
    Object.entries(raw).map(([name, entry]) => [
      name,
      Array.isArray(entry) ? { apps: entry, mode: 'isolated' } : entry,
    ]),
  )

const ENTRY_SHAPE = 'a list of app names, or { "apps": [...], "mode": "shared" | "isolated" }'

/** One schema error, naming the failing key: `"shared-vue.mode" must be one of: shared, isolated` */
const describeError = (error: ErrorObject) => {
  const key = error.instancePath.split('/').slice(1).join('.')
  switch (error.keyword) {
    case 'enum':
      return `"${key}" must be one of: ${(error.params as { allowedValues: unknown[] }).allowedValues.join(', ')}`
    case 'required':
      return `"${key}" needs "${(error.params as { missingProperty: string }).missingProperty}"`
    case 'additionalProperties':
      return `"${key}" has an unknown key "${(error.params as { additionalProperty: string }).additionalProperty}"`
    default:
      return `"${key}" ${error.message ?? 'is invalid'}`
  }
}

/**
 * What is wrong with an invalid fleet config, by fleet: each entry is either of two shapes, so only the
 * errors of the shape it has are reported (not the other shape's, nor `oneOf`'s own)
 */
export const describeFleetErrors = (raw: unknown, errors: ErrorObject[]): string => {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return `it must be an object of fleets, each ${ENTRY_SHAPE}`
  }
  const problems = new Set<string>()
  for (const error of errors) {
    const fleet = error.instancePath.split('/')[1]
    if (fleet === undefined || error.keyword === 'oneOf') continue
    const entry: unknown = (raw as Record<string, unknown>)[fleet.replaceAll('~1', '/').replaceAll('~0', '~')]
    const branch = Array.isArray(entry) ? '/oneOf/0/' : typeof entry === 'object' && entry !== null ? '/oneOf/1/' : null
    if (branch === null) problems.add(`"${fleet}" must be ${ENTRY_SHAPE}`)
    else if (error.schemaPath.includes(branch)) problems.add(describeError(error))
  }
  return [...problems].join('; ') || 'it does not match the fleet config schema'
}

export type FleetConfigResult = {
  /** The normalized fleets; null without a config, or with an invalid one */
  fleet: FleetConfig | null
  /** Why the config is ignored, naming the file and the failing keys */
  problem?: string
}

/** `fleet.config.json` from the working directory (or `cwd`), read and validated */
export const readFleetConfig = async (cwd?: string): Promise<FleetConfigResult> => {
  let text: string
  try {
    text = await fsp.readFile(cwd === undefined ? FILES.fleet : path.join(cwd, FILES.fleet), 'utf8')
  } catch {
    return { fleet: null }
  }
  return parseFleetConfig(text)
}

/** A fleet config's text, validated and normalized; a problem (naming the failing keys) when it is invalid */
export const parseFleetConfig = (text: string): FleetConfigResult => {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    return { fleet: null, problem: `Ignoring ${FILES.fleet}: it is not valid JSON (${(error as Error).message})` }
  }

  const validate = fleetValidator()
  if (!validate(raw)) {
    return { fleet: null, problem: `Ignoring ${FILES.fleet}: ${describeFleetErrors(raw, validate.errors ?? [])}` }
  }
  return { fleet: normalizeFleetConfig(raw as RawFleetConfig) }
}

/** `fleet.config.json` from the working directory; null when there is none, or (with a warning) when it is invalid */
export const getFleetConfig = async (): Promise<FleetConfig | null> => {
  const { fleet, problem } = await readFleetConfig()
  if (problem) console.warn(problem)
  return fleet
}

/**
 * Groups the selected apps by fleet: the apps of each fleet (only `fleetName`'s, when given) form one
 * group with the fleet's mode, every other app is an isolated group of its own.
 */
export const resolveFleetGroups = (
  fleetConfig: FleetConfig | null,
  projects: MarinerProject[],
  fleetName?: string,
): ResolvedFleetGroup[] => {
  const groups: ResolvedFleetGroup[] = []
  const assigned = new Set<string>()

  const fleets = Object.entries(fleetConfig ?? {}).filter(([name]) => fleetName === undefined || name === fleetName)
  for (const [name, entry] of fleets) {
    const fleetProjects = projects.filter(
      (project) => project.mariner && !assigned.has(project.mariner) && entry.apps.includes(project.mariner),
    )
    if (fleetProjects.length === 0) continue

    groups.push({ name, mode: entry.mode, projects: fleetProjects })
    for (const project of fleetProjects) assigned.add(project.mariner!)
  }

  for (const project of projects) {
    if (project.mariner && !assigned.has(project.mariner)) {
      groups.push({ name: project.mariner, mode: 'isolated', projects: [project] })
    }
  }

  return groups
}
