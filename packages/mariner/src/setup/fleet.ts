import Ajv, { type ValidateFunction } from 'ajv'
import { FILES } from '../constants'
import { getJSON } from '../utils/json'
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

/** `fleet.config.json` from the working directory; null when there is none, or (with a warning) when it is invalid */
export const getFleetConfig = async (): Promise<FleetConfig | null> => {
  const fleet = await getJSON<RawFleetConfig>(FILES.fleet)
  if (!fleet) return null

  const validate = fleetValidator()
  if (!validate(fleet)) {
    const errors = (validate.errors ?? []).map((error) => `${error.instancePath || '/'} ${error.message ?? ''}`.trim())
    console.warn(`Ignoring ${FILES.fleet}: ${errors.join('; ')}`)
    return null
  }

  return normalizeFleetConfig(fleet)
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
