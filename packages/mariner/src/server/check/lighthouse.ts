import type { BuildWarning } from '../build/events'
import { type AppVersion, type CheckOrigin, type CheckReport, together, versionName } from './compare'

/**
 * `sail check`'s Lighthouse section and `sail build`'s `lighthouse-owner`/`lighthouse-action` warnings: what the apps
 * do with the page's beacons, from each version's manifest (`lighthouse`), over the versions `sail check` compares.
 * Problems: definitions a page refuses (two apps listing other owners, or none; a definer its own owners leave out)
 * and an action or a task called that a definer's version a page may run with the caller does not have. Warnings: a
 * beacon used that no app defines, an event listened to that no app emits (the host page may), definers with other
 * actions or tasks
 */

/** A version of an app, as the section names it */
export type LighthouseVersion = { app: string; version: string; origin: CheckOrigin }

/** A version that defines a beacon, with the owners, the actions and the tasks (when there is one) of its definition */
export type LighthouseDefiner = LighthouseVersion & { owners: string[] | null; actions: string[]; tasks?: string[] }

/**
 * Two versions of different apps a page may run together define a beacon with other owner lists (`owners-differ`), or
 * both without one (`unowned`): on a page with both, the second definition is refused
 */
export type LighthouseOwnerProblem = {
  kind: 'owners-differ' | 'unowned'
  key: string
  definers: [LighthouseDefiner, LighthouseDefiner]
}

/**
 * A version defines a beacon whose owners leave its app out (its definition is refused): `outside-owners` when an app
 * it lists defines the beacon, `owners-absent` when none does (the beacon is never defined on a page)
 */
export type LighthouseDefinerProblem = LighthouseDefiner & { kind: 'outside-owners' | 'owners-absent'; key: string }

/** A version calls an action (or a task) that a definer's version a page may run with it lacks (the call does nothing) */
export type LighthouseActionProblem = {
  kind: 'unknown-action'
  key: string
  action: string
  caller: LighthouseVersion
  definer: LighthouseDefiner
}

export type LighthouseProblem = LighthouseOwnerProblem | LighthouseDefinerProblem | LighthouseActionProblem

/**
 * A beacon read or called (`actions`: the actions called) that no app defines (`not-defined`), an event listened to
 * that no app emits (`not-emitted`): fine when the host page does; two definers a page may run together with other
 * actions or tasks (`actions-differ`: a call runs the definition loaded first)
 */
export type LighthouseWarning =
  | (LighthouseVersion & { kind: 'not-defined'; key: string; actions: string[] })
  | (LighthouseVersion & { kind: 'not-emitted'; key: string })
  | { kind: 'actions-differ'; key: string; definers: [LighthouseDefiner, LighthouseDefiner] }

export type LighthouseReport = {
  /** The versions whose manifest records what they do with Lighthouse */
  apps: LighthouseVersion[]
  /** The beacons (defined, read or called) and events they name */
  beacons: number
  events: number
  problems: LighthouseProblem[]
  warnings: LighthouseWarning[]
  /**
   * Versions with keys or names the build could not read: they may define or emit any, so no `not-defined` or
   * `not-emitted` warning is given while one is there
   */
  dynamic: LighthouseVersion[]
}

const named = ({ app, version, origin }: LighthouseVersion): LighthouseVersion => ({ app, version, origin })

const byVersion = (a: LighthouseVersion, b: LighthouseVersion) =>
  a.app.localeCompare(b.app) || a.version.localeCompare(b.version) || a.origin.localeCompare(b.origin)

const sameList = (a: readonly string[] | null, b: readonly string[] | null) =>
  a === b || (!!a && !!b && a.length === b.length && a.every((item, index) => item === b[index]))

/** Two versions a page may run together: one version of an app with itself, or {@link together} */
const onOnePage = (a: AppVersion, b: AppVersion) => a === b || together(a, b)

/** Both definitions give a page the same methods: their actions, and their tasks (whose calls give a promise) */
const sameMethods = (a: LighthouseDefiner, b: LighthouseDefiner) =>
  sameList(a.actions, b.actions) && sameList(a.tasks ?? [], b.tasks ?? [])

/** What a definition gives each handle to call */
const methodsOf = ({ actions, tasks = [] }: LighthouseDefiner) => [...actions, ...tasks]

const pair = (a: LighthouseDefiner, b: LighthouseDefiner) =>
  [a, b].sort(byVersion) as [LighthouseDefiner, LighthouseDefiner]

const kindOrder: Record<LighthouseProblem['kind'] | LighthouseWarning['kind'], number> = {
  'owners-differ': 0,
  unowned: 1,
  'outside-owners': 2,
  'owners-absent': 3,
  'unknown-action': 4,
  'not-defined': 0,
  'not-emitted': 1,
  'actions-differ': 2,
}

/** The versions an entry names first, for sorting */
const firstVersion = (entry: LighthouseProblem | LighthouseWarning): LighthouseVersion =>
  'definers' in entry ? entry.definers[0] : 'caller' in entry ? entry.caller : entry

const byEntry = (a: LighthouseProblem | LighthouseWarning, b: LighthouseProblem | LighthouseWarning) =>
  kindOrder[a.kind] - kindOrder[b.kind] ||
  a.key.localeCompare(b.key) ||
  byVersion(firstVersion(a), firstVersion(b)) ||
  ('action' in a && 'action' in b ? a.action.localeCompare(b.action) : 0) ||
  ('definer' in a && 'definer' in b ? byVersion(a.definer, b.definer) : 0)

/** The Lighthouse section of the versions' check; null when none of them uses Lighthouse */
export const checkLighthouse = (versions: AppVersion[]): LighthouseReport | null => {
  const using = versions.filter((version) => version.lighthouse)
  if (using.length === 0) return null

  // Each key's definitions, by version
  const definitions = new Map<string, { version: AppVersion; definer: LighthouseDefiner; dynamic: boolean }[]>()
  for (const version of using) {
    for (const definition of version.lighthouse!.defines) {
      const { owners, actions, tasks } = definition
      const definer = { ...named(version), owners, actions, ...(tasks?.length && { tasks }) }
      const list = definitions.get(definition.key) ?? []
      list.push({ version, definer, dynamic: !!definition.dynamic })
      definitions.set(definition.key, list)
    }
  }

  const problems: LighthouseProblem[] = []
  const warnings: LighthouseWarning[] = []
  for (const [key, list] of definitions) {
    const definingApps = new Set(list.map(({ version }) => version.app))
    for (const { definer, dynamic } of list) {
      // A definer its own owners leave out: refused on every page
      if (dynamic || !definer.owners || definer.owners.includes(definer.app)) continue
      const listedDefines = definer.owners.some((owner) => definingApps.has(owner))
      problems.push({ kind: listedDefines ? 'outside-owners' : 'owners-absent', key, ...definer })
    }
    list.forEach((a, i) => {
      for (const b of list.slice(i + 1)) {
        if (!together(a.version, b.version) || a.dynamic || b.dynamic) continue
        if (!sameList(a.definer.owners, b.definer.owners)) {
          problems.push({ kind: 'owners-differ', key, definers: pair(a.definer, b.definer) })
        } else if (!a.definer.owners) {
          problems.push({ kind: 'unowned', key, definers: pair(a.definer, b.definer) })
        } else if (!sameMethods(a.definer, b.definer)) {
          warnings.push({ kind: 'actions-differ', key, definers: pair(a.definer, b.definer) })
        }
      }
    })
  }

  // Each action or task called, against every definer's version a page may run with the caller
  for (const caller of using) {
    for (const { key, action } of caller.lighthouse!.calls) {
      for (const { version, definer, dynamic } of definitions.get(key) ?? []) {
        if (dynamic || !onOnePage(caller, version) || methodsOf(definer).includes(action)) continue
        problems.push({ kind: 'unknown-action', key, action, caller: named(caller), definer })
      }
    }
  }

  const emitted = new Set(using.flatMap((version) => version.lighthouse!.emits))
  const dynamic = using.filter((version) => version.lighthouse!.dynamic).map(named)
  if (dynamic.length === 0) {
    for (const version of using) {
      const { reads, calls, listens } = version.lighthouse!
      for (const key of new Set([...reads, ...calls.map((call) => call.key)])) {
        if (definitions.has(key)) continue
        const actions = calls.filter((call) => call.key === key).map((call) => call.action)
        warnings.push({ kind: 'not-defined', key, actions: reads.includes(key) ? [] : actions, ...named(version) })
      }
      for (const name of listens) {
        if (!emitted.has(name)) warnings.push({ kind: 'not-emitted', key: name, ...named(version) })
      }
    }
  }

  const beacons = new Set(
    using.flatMap(({ lighthouse }) => [
      ...lighthouse!.defines.map((definition) => definition.key),
      ...lighthouse!.reads,
      ...lighthouse!.calls.map((call) => call.key),
    ]),
  )
  const events = new Set(using.flatMap(({ lighthouse }) => [...lighthouse!.emits, ...lighthouse!.listens]))
  return {
    apps: using.map(named),
    beacons: beacons.size,
    events: events.size,
    problems: problems.sort(byEntry),
    warnings: warnings.sort(byEntry),
    dynamic,
  }
}

/** With the Lighthouse section: not ok with a problem */
export const withLighthouse = (report: CheckReport, lighthouse: LighthouseReport | null): CheckReport =>
  lighthouse ? { ...report, ok: report.ok && lighthouse.problems.length === 0, lighthouse } : report

const versionOf = ({ app, version, origin }: LighthouseVersion) => versionName(app, version, origin)

/** An owner list as the messages say it: `the owners (app1, app2)`, `no owners` */
const ownersOf = (owners: string[] | null) => (owners ? `the owners (${owners.join(', ')})` : 'no owners')

/** A definition's actions as the messages say them, its tasks as `async`: `add(), clear(), async addById()` */
const actionsOf = ({ actions, tasks = [] }: Pick<LighthouseDefiner, 'actions' | 'tasks'>) =>
  [...actions.map((action) => `${action}()`), ...tasks.map((task) => `async ${task}()`)].join(', ') || 'none'

/** `sail check`: a problem */
export const LIGHTHOUSE_PROBLEM = (problem: LighthouseProblem) => {
  const beacon = `the Lighthouse beacon "${problem.key}"`
  switch (problem.kind) {
    case 'owners-differ': {
      const [a, b] = problem.definers
      return `${versionOf(a)} defines ${beacon} with ${ownersOf(a.owners)}, ${versionOf(b)} with ${ownersOf(b.owners)}: on a page with both, the second definition is refused (every app defining a beacon lists the same owners)`
    }
    case 'unowned': {
      const [a, b] = problem.definers
      return `${versionOf(a)} and ${versionOf(b)} both define ${beacon} without owners: on a page with both, the second definition is refused (apps define a beacon together only as its listed owners)`
    }
    case 'outside-owners':
      return `${versionOf(problem)} defines ${beacon} with ${ownersOf(problem.owners)}, which leave ${problem.app} out: its definition is refused (an app defining a beacon is one of its owners)`
    case 'owners-absent':
      return `${versionOf(problem)} defines ${beacon} with ${ownersOf(problem.owners)}, which leave ${problem.app} out, and none of them defines it: no page ever has it defined`
    case 'unknown-action':
      return `${versionOf(problem.caller)} calls ${problem.action}() of ${beacon}, which ${versionOf(problem.definer)} defines without it (its actions: ${actionsOf(problem.definer)}): on a page with both the call does nothing`
  }
}

/** `sail check`: a warning (the host page may define the beacon or emit the event) */
export const LIGHTHOUSE_WARNING = (warning: LighthouseWarning) => {
  if (warning.kind === 'actions-differ') {
    const [a, b] = warning.definers
    return `${versionOf(a)} and ${versionOf(b)} define the Lighthouse beacon "${warning.key}" with other actions (${actionsOf(a)}; ${actionsOf(b)}): an action runs the definition loaded first, so a call one of them lacks may do nothing`
  }
  if (warning.kind === 'not-emitted') {
    return `${versionOf(warning)} listens to the Lighthouse event "${warning.key}", which no app emits (fine if the host page emits it)`
  }
  const uses = warning.actions.length ? `calls ${actionsOf(warning)} of` : 'reads'
  return `${versionOf(warning)} ${uses} the Lighthouse beacon "${warning.key}", which no app defines (fine if the host page defines it)`
}

/** `sail build`'s `lighthouse-owner`: an app built now whose definition a page refuses */
export const DEFINED_TOO = (problem: LighthouseOwnerProblem | LighthouseDefinerProblem, other?: LighthouseVersion) => {
  const beacon = `the Lighthouse beacon "${problem.key}"`
  if (!('definers' in problem)) {
    return `defines ${beacon} with ${ownersOf(problem.owners)}, which leave it out: its definition is refused (sail check)`
  }
  return problem.kind === 'owners-differ'
    ? `defines ${beacon} with other owners than ${versionOf(other!)}: on a page with both, the second definition is refused (sail check)`
    : `defines ${beacon} without owners, as ${versionOf(other!)} does: on a page with both, the second definition is refused (sail check)`
}

/** `sail build`'s `lighthouse-action`: the definer built now lacks an action, or the caller built now calls one */
export const ACTION_GONE = (problem: LighthouseActionProblem, side: 'definer' | 'caller') =>
  side === 'definer'
    ? `defines the Lighthouse beacon "${problem.key}" without the action ${problem.action}(), which ${versionOf(problem.caller)} calls: on a page with both the call does nothing (sail check)`
    : `calls ${problem.action}() of the Lighthouse beacon "${problem.key}", which ${versionOf(problem.definer)} defines without it: on a page with both the call does nothing (sail check)`

const builtLive = (built: ReadonlySet<string>, version: LighthouseVersion) =>
  built.has(version.app) && version.version === 'live'

/**
 * `sail build`'s Lighthouse warnings, one per problem the apps built now take part in. `lighthouse-owner`: on the
 * first definer (by name) built now and live; `lighthouse-action`: on the definer when it was built now and is live,
 * else on the caller
 */
export const lighthouseWarnings = (lighthouse: LighthouseReport | null, built: ReadonlySet<string>) => {
  const warnings: { app: string; warning: BuildWarning }[] = []
  for (const problem of lighthouse?.problems ?? []) {
    if (problem.kind === 'unknown-action') {
      const side = builtLive(built, problem.definer) ? 'definer' : builtLive(built, problem.caller) ? 'caller' : null
      if (!side) continue
      warnings.push({
        app: problem[side].app,
        warning: { code: 'lighthouse-action', message: ACTION_GONE(problem, side) },
      })
    } else if ('definers' in problem) {
      const index = problem.definers.findIndex((definer) => builtLive(built, definer))
      if (index === -1) continue
      warnings.push({
        app: problem.definers[index].app,
        warning: { code: 'lighthouse-owner', message: DEFINED_TOO(problem, problem.definers[1 - index]) },
      })
    } else if (builtLive(built, problem)) {
      warnings.push({ app: problem.app, warning: { code: 'lighthouse-owner', message: DEFINED_TOO(problem) } })
    }
  }
  return warnings
}
