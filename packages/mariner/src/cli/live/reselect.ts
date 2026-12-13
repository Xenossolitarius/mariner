import type { ConfigEnv } from 'vite'
import type { DevApp } from '../../server/dev/index-page'
import type { AppSelection } from '../../server/options'
import { getMarinerSetup, type MarinerOptions, resolveFleetGroups } from '../../setup'
import { FILES } from '../../constants'
import { RESTART_APPS_GONE, RESTART_NO_APPS, RESTART_NO_FLEET, RESTART_SETTINGS } from '../messages'
import type { SelectionOptions } from '../commands/options'
import type { Values } from '../prompt/command-line'
import type { SelectionFlags } from '../prompt/selection'
import { settingsFor, workspaceConfig } from '../settings'
import { unknownFleetApps } from '../steps/setup'

const SELECTION_KEYS = ['fleet', 'all', 'navigator'] as const

/**
 * The selection `sail dev` started with, as flags, for `r` to select again: what a prompt (or `--yes`)
 * chose wins over the typed flags, key by key. `fleetResolved` says whether the start grouped the apps by
 * a fleet (a `--fleet` without a fleet config was ignored). A start that named no selection (the only
 * app of the workspace) keeps those apps
 */
export const startedSelection = (
  options: Pick<SelectionOptions, 'fleet' | 'all' | 'navigator'>,
  answers: Record<string, unknown>,
  started: string[],
  fleetResolved: boolean,
): SelectionFlags => {
  const value = (key: (typeof SELECTION_KEYS)[number]) => (key in answers ? answers[key] : options[key])
  const fleet = value('fleet')
  const navigator = value('navigator')
  const flags: SelectionFlags = {
    ...(fleetResolved && typeof fleet === 'string' ? { fleet } : {}),
    ...(value('all') === true ? { all: true as const } : {}),
    ...(Array.isArray(navigator) && navigator.length > 0 ? { navigator: navigator as string[] } : {}),
  }
  return flags.all || flags.navigator || flags.fleet ? flags : { navigator: started }
}

/** The apps the selection runs now, with what discovery found that the console should say */
export type Reselection = { selection: AppSelection; notes: string[] }

/**
 * The started selection applied to a new discovery: `--all` runs every app there is now, `--fleet` the
 * fleet's apps as the fleet config lists them now, `--navigator` the named apps that are still there
 * (one that is gone is a note). Throws, so the running servers stay, when the fleet is gone (or
 * the fleet config broken) or no app is left.
 */
export const selectAgain = (setup: MarinerOptions, flags: SelectionFlags): Reselection => {
  const notes: string[] = []
  if (setup.global.fleetProblem && flags.fleet === undefined) notes.push(setup.global.fleetProblem)
  notes.push(...unknownFleetApps(setup))

  const { fleet } = flags
  const fleets = setup.global.fleet ?? {}
  if (fleet !== undefined && !fleets[fleet]) {
    throw new Error(setup.global.fleetProblem ?? RESTART_NO_FLEET(fleet, Object.keys(fleets), setup.global.fleetFile))
  }

  const runnable = setup.projects.filter((project) => project.isValid && project.mariner)
  const named = (names: string[]) => runnable.filter((project) => names.includes(project.mariner!))
  let projects = runnable
  if (!flags.all && flags.navigator?.length) {
    const gone = flags.navigator.filter((name) => !runnable.some((project) => project.mariner === name))
    if (gone.length > 0) notes.push(RESTART_APPS_GONE(gone))
    projects = named(flags.navigator)
  } else if (!flags.all && fleet) {
    projects = named(fleets[fleet]!.apps)
  }
  if (projects.length === 0) throw new Error(RESTART_NO_APPS)

  const fleetGroups = fleet ? resolveFleetGroups(setup.global.fleet, projects, fleet) : undefined
  return { selection: { setup, projects, fleetGroups }, notes }
}

/** The keys whose values differ, by name */
const changedKeys = (before: Values, after: Values) =>
  [...new Set([...Object.keys(before), ...Object.keys(after)])]
    .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]))
    .sort()

/**
 * Discovers the apps again (every `mariner.config` loaded anew, the fleet config read again: its fleets and the apps'
 * defaults) and selects. The options it has for `sail dev` (`settings`: those of the start) are the start's: a note
 * says when they changed
 */
export const reselect = async (env: ConfigEnv, flags: SelectionFlags, settings: Values = {}): Promise<Reselection> => {
  const { selection, notes } = selectAgain(await getMarinerSetup(env), flags)
  const workspace = await workspaceConfig()
  const changed = changedKeys(settings, workspace?.config ? settingsFor('dev', workspace.config) : {})
  return {
    selection,
    notes: changed.length > 0 ? [...notes, RESTART_SETTINGS(workspace?.file ?? FILES.fleet, changed)] : notes,
  }
}

/** What a restart changed in the apps the dev server runs */
export type AppChanges = {
  added: DevApp[]
  removed: DevApp[]
  /** Apps whose Vite server changed: isolated, or a shared fleet's (`undefined`: isolated) */
  moved: { name: string; from?: string; to?: string }[]
  /** Apps whose config gained or lost `ssr: true` (server rendering): `ssr` is what they do now */
  rendered?: { name: string; ssr: boolean }[]
}

export const appChanges = (before: DevApp[], after: DevApp[]): AppChanges => {
  const find = (apps: DevApp[], name: string) => apps.find((app) => app.name === name)
  return {
    added: after.filter((app) => !find(before, app.name)),
    removed: before.filter((app) => !find(after, app.name)),
    moved: after.flatMap((app) => {
      const old = find(before, app.name)
      return old && old.fleet !== app.fleet ? [{ name: app.name, from: old.fleet, to: app.fleet }] : []
    }),
    rendered: after.flatMap((app) => {
      const old = find(before, app.name)
      return old && !old.ssr !== !app.ssr ? [{ name: app.name, ssr: !!app.ssr }] : []
    }),
  }
}
