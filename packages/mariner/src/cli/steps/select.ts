import inquirer from 'inquirer'
import type { FleetConfig, MarinerOptions, MarinerProject } from '../../setup'
import type { SelectionOptions } from '../commands/options'
import { exit } from './exit'
import {
  USING_ALL_IGNORING_SELECTION,
  IGNORING_FLEET_NO_CONFIG,
  INVALID_NAVIGATOR_REASON,
  NO_SELECTED_NAVIGATORS,
  SELECT_FLEET,
  RUN_SINGLE_NAVIGATOR,
  SELECT_MARINERS,
  SKIPPING_INVALID_NAVIGATORS,
  UNKNOWN_FLEET,
} from '../messages'

export type Selection = {
  projects: MarinerProject[]
  /** The fleet whose grouping (shared or isolated) the selected apps run with */
  fleet?: string
}

/** The apps that can run: an app without a navigator is left out, with a note */
const runnable = (projects: MarinerProject[]) => {
  const invalid = projects.filter((project) => !project.isValid)
  if (invalid.length > 0) console.log(SKIPPING_INVALID_NAVIGATORS(invalid))
  return projects.filter((project) => project.isValid)
}

const promptFleet = async (fleets: FleetConfig) => {
  const { fleet } = (await inquirer.prompt([
    {
      type: 'select',
      message: SELECT_FLEET,
      name: 'fleet',
      choices: Object.entries(fleets).map(([name, entry]) => ({
        name: `${name} (${entry.mode}) - ${entry.apps.join(', ')}`,
        value: name,
      })),
    },
  ])) as { fleet: string }
  return fleet
}

const promptProjects = async (projects: MarinerProject[]) => {
  const { projects: roots } = (await inquirer.prompt([
    {
      type: 'checkbox',
      message: SELECT_MARINERS,
      name: 'projects',
      choices: projects.map((project) => ({
        name: `${project.mariner} - ${project.root}`,
        // inquirer returns checked choices even when they are disabled, so never pre-check invalid ones
        checked: project.isValid,
        value: project.root,
        disabled: !project.isValid && INVALID_NAVIGATOR_REASON,
      })),
    },
  ])) as { projects: string[] }
  return projects.filter((project) => roots.includes(project.root))
}

const pick = async ({ projects, global }: MarinerOptions, options: SelectionOptions): Promise<Selection> => {
  const namedFleet = typeof options.fleet === 'string' ? options.fleet : undefined

  if (options.all) {
    if (options.navigator || options.fleet) console.log(USING_ALL_IGNORING_SELECTION)
    // --all --fleet <name>: every app, grouped by the named fleet
    return { projects: runnable(projects), fleet: namedFleet }
  }

  if (options.navigator) {
    console.log(RUN_SINGLE_NAVIGATOR)
    return {
      projects: runnable(projects.filter((project) => project.mariner === options.navigator)),
      fleet: namedFleet,
    }
  }

  if (projects.length === 1) {
    console.log(RUN_SINGLE_NAVIGATOR)
    return { projects: runnable(projects) }
  }

  if (options.fleet) {
    if (!global.fleet) {
      console.log(IGNORING_FLEET_NO_CONFIG)
    } else {
      const fleet = namedFleet ?? (await promptFleet(global.fleet))
      const entry = global.fleet[fleet]
      if (!entry) {
        console.log(UNKNOWN_FLEET(fleet, Object.keys(global.fleet)))
        return { projects: [] }
      }
      const apps = projects.filter((project) => project.mariner && entry.apps.includes(project.mariner))
      return { projects: runnable(apps), fleet }
    }
  }

  return { projects: await promptProjects(projects) }
}

/** The apps to run, from the command's flags or by asking; exits when none is selected */
export const select = async (setup: MarinerOptions, options: SelectionOptions): Promise<Selection> => {
  const selection = await pick(setup, options)
  if (selection.projects.length === 0) {
    console.log(NO_SELECTED_NAVIGATORS)
    exit()
  }
  return selection
}
