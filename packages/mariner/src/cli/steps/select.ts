import type { FleetConfig, MarinerOptions, MarinerProject } from '../../setup'
import type { SelectionOptions } from '../commands/options'
import { CliError } from '../errors'
import {
  FLEET_HINT,
  FLEET_NEEDS_NAME,
  IGNORING_FLEET_NO_CONFIG,
  NAVIGATOR_HINT,
  NO_SELECTED_NAVIGATORS,
  NO_SELECTION,
  RUN_SINGLE_NAVIGATOR,
  SELECTION_HINT,
  SKIPPING_INVALID_NAVIGATORS,
  UNKNOWN_APPS,
  UNKNOWN_FLEET,
  USING_ALL_IGNORING_SELECTION,
} from '../messages'
import {
  answerOf,
  askApps,
  askFleet,
  askSelection,
  rememberedSelection,
  runnableNames,
  type SelectionFlags,
} from '../prompt/selection'
import type { Session } from '../prompt/session'
import { didYouMean, suggest } from '../../utils/suggest'
import { ui } from '../ui'

export type Selection = {
  projects: MarinerProject[]
  /** The fleet whose grouping (shared or isolated) the selected apps run with */
  fleet?: string
}

/** The apps that can run: an app without a navigator is left out, with a note */
const runnable = (projects: MarinerProject[]) => {
  const invalid = projects.filter((project) => !project.isValid)
  if (invalid.length > 0) ui.warn(SKIPPING_INVALID_NAVIGATORS(invalid))
  return projects.filter((project) => project.isValid)
}

const named = (projects: MarinerProject[], names: string[]) =>
  projects.filter((project) => project.mariner && names.includes(project.mariner))

const pickFleet = async (session: Session, fleets: FleetConfig, initial?: string) => {
  const fleet = (await askFleet(session, fleets, initial)) ?? Object.keys(fleets)[0]
  session.answer({ fleet })
  return fleet
}

/**
 * The fleet the apps are grouped by: `--fleet <name>` when the config has it (a wrong name is asked
 * again in a terminal), or one picked for a bare `--fleet`
 */
const resolveFleet = async ({ global }: MarinerOptions, fleet: string | true | undefined, session: Session) => {
  if (fleet === undefined) return undefined
  if (!global.fleet || Object.keys(global.fleet).length === 0) {
    ui.warn(IGNORING_FLEET_NO_CONFIG)
    return undefined
  }
  const fleets = Object.keys(global.fleet)

  if (typeof fleet === 'string') {
    if (global.fleet[fleet]) return fleet
    const message = UNKNOWN_FLEET(fleet, fleets, didYouMean(fleet, fleets), global.fleetFile)
    if (!session.canPrompt) throw new CliError(message, FLEET_HINT(session.command, fleets))
    ui.warn(message)
    return pickFleet(session, global.fleet, suggest(fleet, fleets)[0])
  }

  const remembered = typeof session.remembered.fleet === 'string' ? session.remembered.fleet : undefined
  if (session.canPrompt) return pickFleet(session, global.fleet, remembered)
  if (session.yes && remembered && global.fleet[remembered]) {
    session.assume({ fleet: remembered })
    return remembered
  }
  throw new CliError(FLEET_NEEDS_NAME, FLEET_HINT(session.command, fleets))
}

/** The apps `--navigator` names; unknown names are asked again in a terminal (with the closest preselected) */
const resolveNames = async (setup: MarinerOptions, names: string[], session: Session) => {
  const known = setup.projects.map((project) => project.mariner).filter((name): name is string => !!name)
  const unknown = names.filter((name) => !known.includes(name))
  if (unknown.length === 0) return names

  const message = UNKNOWN_APPS(unknown.map((name) => ({ name, didYouMean: didYouMean(name, known) })))
  const apps = runnableNames(setup.projects)
  if (!session.canPrompt) throw new CliError(message, NAVIGATOR_HINT(session.command, apps))
  ui.warn(message)

  const closest = unknown.flatMap((name) => suggest(name, apps).slice(0, 1))
  const picked = await askApps(session, setup, [...names.filter((name) => known.includes(name)), ...closest])
  session.answer({ navigator: picked })
  return picked
}

/** No selection flags: ask, or with `--yes` take the last choice (every app when there is none) */
const chooseSelection = async (setup: MarinerOptions, session: Session): Promise<SelectionFlags> => {
  const remembered = rememberedSelection(setup, session.remembered)
  if (session.canPrompt) return askSelection(session, setup, remembered)
  if (!session.yes) throw new CliError(NO_SELECTION, SELECTION_HINT(session.command))

  const flags: SelectionFlags = remembered.all || remembered.navigator || remembered.fleet ? remembered : { all: true }
  session.assume(answerOf(flags))
  return flags
}

const pick = async (
  setup: MarinerOptions,
  options: SelectionOptions,
  fleet: string | undefined,
  session: Session,
): Promise<Selection> => {
  const { projects } = setup

  if (options.all) {
    if (options.navigator?.length) ui.warn(USING_ALL_IGNORING_SELECTION)
    // --all --fleet <name>: every app, grouped by the named fleet
    return { projects: runnable(projects), fleet }
  }

  if (options.navigator?.length) {
    return { projects: runnable(named(projects, await resolveNames(setup, options.navigator, session))), fleet }
  }

  if (projects.length === 1) {
    ui.info(RUN_SINGLE_NAVIGATOR)
    return { projects: runnable(projects), fleet }
  }

  if (fleet) return { projects: runnable(named(projects, setup.global.fleet?.[fleet]?.apps ?? [])), fleet }

  const flags = await chooseSelection(setup, session)
  return pick(setup, flags, flags.fleet, session)
}

/**
 * The apps to run, from the flags (`--all`, `--navigator app1,app2`, `--fleet`), or asked. A wrong
 * value, or no selection, is asked in an interactive terminal and an error naming the flag otherwise.
 */
export const select = async (
  setup: MarinerOptions,
  options: SelectionOptions,
  session: Session,
): Promise<Selection> => {
  const fleet = await resolveFleet(setup, options.fleet, session)
  const selection = await pick(setup, options, fleet, session)
  if (selection.projects.length === 0) throw new CliError(NO_SELECTED_NAVIGATORS, SELECTION_HINT(session.command))
  return selection
}
