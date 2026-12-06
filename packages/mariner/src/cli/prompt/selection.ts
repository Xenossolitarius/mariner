import path from 'node:path'
import type { FleetConfig, MarinerOptions, MarinerProject } from '../../setup'
import {
  NO_FLEET,
  NO_FLEET_HINT,
  SELECT_FLEET,
  SELECT_MARINERS,
  APPS_PLACEHOLDER,
  INVALID_NAVIGATOR_REASON,
} from '../messages'
import type { Session } from './session'

/** The selection flags of dev, build and generate */
export type SelectionFlags = { fleet?: string; all?: true; navigator?: string[] }

const isName = (name: string | null): name is string => !!name

/** The names of the apps that can run (they have a navigator), sorted */
export const runnableNames = (projects: MarinerProject[]) =>
  projects
    .filter((project) => project.isValid)
    .map((project) => project.mariner)
    .filter(isName)
    .sort()

/** A fleet's apps that can run */
export const fleetApps = ({ projects, global }: MarinerOptions, fleet: string) => {
  const apps = global.fleet?.[fleet]?.apps ?? []
  return runnableNames(projects).filter((name) => apps.includes(name))
}

/** The apps a selection stands for (every app when it names none, as the prompt preselects them) */
export const selectedApps = (setup: MarinerOptions, flags: SelectionFlags): string[] => {
  const runnable = runnableNames(setup.projects)
  if (flags.all) return runnable
  if (flags.navigator) return flags.navigator.filter((name) => runnable.includes(name))
  if (flags.fleet) return fleetApps(setup, flags.fleet)
  return runnable
}

const sameApps = (a: string[], b: string[]) => a.length === b.length && a.every((name) => b.includes(name))

/**
 * The shortest flags for a selection: `--fleet` alone when the apps are the fleet's, `--all` when
 * they are every app, `--navigator` with their names otherwise (with `--fleet` to group them by it)
 */
export const selectionFlags = (setup: MarinerOptions, apps: string[], fleet?: string): SelectionFlags => {
  if (fleet && sameApps(apps, fleetApps(setup, fleet))) return { fleet }
  if (sameApps(apps, runnableNames(setup.projects))) return fleet ? { all: true, fleet } : { all: true }
  return fleet ? { fleet, navigator: apps } : { navigator: apps }
}

/** Selection flags from remembered choices, when they are still valid in this workspace */
export const rememberedSelection = (setup: MarinerOptions, remembered: Record<string, unknown>) => {
  const flags: SelectionFlags = {}
  if (typeof remembered.fleet === 'string' && setup.global.fleet?.[remembered.fleet]) flags.fleet = remembered.fleet
  if (remembered.all === true) flags.all = true
  if (Array.isArray(remembered.navigator)) {
    const runnable = runnableNames(setup.projects)
    const names = remembered.navigator.filter(
      (name): name is string => typeof name === 'string' && runnable.includes(name),
    )
    if (names.length > 0) flags.navigator = names
  }
  return flags
}

/** Every selection key, so a new selection replaces the remembered one instead of merging into it */
export const answerOf = (flags: SelectionFlags) => ({
  fleet: flags.fleet,
  all: flags.all,
  navigator: flags.navigator,
})

const fleetsOf = (fleets: FleetConfig, app: string) =>
  Object.entries(fleets)
    .filter(([, entry]) => entry.apps.includes(app))
    .map(([name]) => name)

/** Picks a fleet; `withNone` adds "No fleet" (returned as undefined) */
export const askFleet = async (session: Session, fleets: FleetConfig, initial?: string, withNone = false) => {
  const options = Object.entries(fleets).map(([name, entry]) => ({
    value: name,
    label: name,
    hint: `${entry.mode}: ${entry.apps.join(', ')}`,
  }))
  if (withNone) options.push({ value: '', label: NO_FLEET, hint: NO_FLEET_HINT })
  const picked = await session.select({
    message: SELECT_FLEET,
    options,
    // Without a remembered fleet: "No fleet" when offered (each app on its own), else the first fleet
    initialValue: initial && fleets[initial] ? initial : withNone ? '' : (options[0]?.value ?? ''),
  })
  return picked || undefined
}

/** Picks apps, typing filters them by name, fleet or folder; apps without a navigator are shown, disabled */
export const askApps = (session: Session, { projects, global }: MarinerOptions, preselected: string[]) => {
  const runnable = runnableNames(projects)
  const options = [...projects]
    .filter((project) => isName(project.mariner))
    .sort((a, b) => Number(b.isValid) - Number(a.isValid) || a.mariner!.localeCompare(b.mariner!))
    .map((project) => {
      const name = project.mariner!
      const fleets = global.fleet ? fleetsOf(global.fleet, name) : []
      const folder = path.relative(process.cwd(), project.root) || '.'
      return project.isValid
        ? { value: name, label: name, hint: [fleets.join(', '), folder].filter(Boolean).join(' · ') }
        : { value: name, label: `${name} (${INVALID_NAVIGATOR_REASON.toLowerCase()})`, disabled: true }
    })
  return session.autocompleteMultiselect({
    message: SELECT_MARINERS,
    placeholder: APPS_PLACEHOLDER,
    options,
    initialValues: preselected.filter((name) => runnable.includes(name)),
    required: true,
  })
}

/**
 * Asks which apps to run: the fleet (when there is a fleet config), then the apps, preselected from
 * the fleet or the initial selection. Records and returns the selection as flags.
 */
export const askSelection = async (
  session: Session,
  setup: MarinerOptions,
  initial: SelectionFlags = {},
): Promise<SelectionFlags> => {
  const fleets = setup.global.fleet
  const fleet =
    fleets && Object.keys(fleets).length > 0 ? await askFleet(session, fleets, initial.fleet, true) : undefined
  const preselected = fleet && fleet !== initial.fleet ? fleetApps(setup, fleet) : selectedApps(setup, initial)
  const apps = await askApps(session, setup, preselected)
  const flags = selectionFlags(setup, apps, fleet)
  session.answer(answerOf(flags))
  return flags
}
