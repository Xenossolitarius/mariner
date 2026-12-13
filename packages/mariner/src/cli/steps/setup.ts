import type { ConfigEnv } from 'vite'
import { CliError } from '../errors'
import {
  ENLISTING_NAVIGATORS,
  FLEET_UNKNOWN_APP,
  NAVIGATORS_FOUND,
  NO_NAVIGATORS_FOUND,
  NO_NAVIGATORS_HINT,
} from '../messages'
import { didYouMean } from '../../utils/suggest'
import { createSpinner, ui } from '../ui'
import type { FleetConfig, MarinerOptions } from '../../setup'

/** Fleets naming apps that are not among `names`: a typo in the fleet config, or a removed app */
export const fleetAppProblems = (fleets: FleetConfig | null, names: string[], file?: string) =>
  Object.entries(fleets ?? {}).flatMap(([fleet, entry]) =>
    entry.apps
      .filter((app) => !names.includes(app))
      .map((app) => FLEET_UNKNOWN_APP(fleet, app, didYouMean(app, names), file)),
  )

/** Fleets naming apps the workspace does not have: a typo in the fleet config, or a removed app */
export const unknownFleetApps = ({ projects, global }: MarinerOptions) =>
  fleetAppProblems(
    global.fleet,
    projects.map((project) => project.mariner).filter((name): name is string => !!name),
    global.fleetFile,
  )

// One discovery per command and mode in a run: the guided flow lists the apps, then the command it runs reuses them
const discovered = new Map<string, MarinerOptions>()

/** Forgets earlier discoveries (tests) */
export const resetDiscovery = () => discovered.clear()

/** Discovers the apps with a spinner, and reports problems in the fleet config */
export const setup = async ({ mode, command }: ConfigEnv): Promise<MarinerOptions> => {
  const key = `${command}:${mode}`
  const known = discovered.get(key)
  if (known) return known

  const spinner = createSpinner()
  spinner.start(ENLISTING_NAVIGATORS)
  let config: MarinerOptions
  try {
    // Discovery loads each mariner.config with Vite: imported here, so the CLI starts without Vite
    const { getMarinerSetup } = await import('../../setup')
    config = await getMarinerSetup({ mode, command })
  } catch (error) {
    spinner.clear()
    throw error
  }

  if (config.projects.length === 0) {
    spinner.clear()
    throw new CliError(NO_NAVIGATORS_FOUND, NO_NAVIGATORS_HINT)
  }
  spinner.stop(NAVIGATORS_FOUND(config.projects, Object.keys(config.global.fleet ?? {})))
  if (config.global.fleetProblem) ui.warn(config.global.fleetProblem)
  for (const warning of unknownFleetApps(config)) ui.warn(warning)

  discovered.set(key, config)
  return config
}
