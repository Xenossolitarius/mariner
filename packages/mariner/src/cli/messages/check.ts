import { type CheckOrigin, type CheckReport, type ImportProblem, versionName } from '../../server/check/compare'
import type { TypeProblem, TypeSkip } from '../../server/check/types'
import { plural } from '../progress/format'
import { style } from '../ui'

// sail check (sail build's breaking-export warning is the server's: server/check/compare.ts)

/** One problem, as `sail check` lists it */
export const IMPORT_PROBLEM = (problem: ImportProblem) =>
  `${versionName(problem.consumer, problem.consumerVersion, problem.consumerOrigin)} imports ${problem.missing.join(', ')} from navigator:${problem.provider}, which ${versionName(problem.provider, problem.providerVersion, problem.providerOrigin)} does not export`

/** A name kept with another type (`--types`), with TypeScript's message under it */
export const TYPE_PROBLEM = (problem: TypeProblem) => {
  const consumer = versionName(problem.consumer, problem.consumerVersion, problem.consumerOrigin)
  const provider = versionName(problem.provider, problem.providerVersion, problem.providerOrigin)
  const what = problem.lighthouse
    ? `${consumer} and ${provider} declare the Lighthouse ${problem.lighthouse === 'MarinerState' ? 'beacon' : 'event'} "${problem.name}" (${problem.lighthouse}) with types not assignable to each other`
    : problem.props
      ? `${consumer} mounts navigator:${problem.provider}'s navigator with props ${provider} does not take`
      : problem.methods
        ? `${consumer} imports ${problem.name} from navigator:${problem.provider}, whose methods in ${provider} take other parameters than it was built against (methods compared strictly)`
        : `${consumer} imports ${problem.name} from navigator:${problem.provider}, whose type in ${provider} is not the one it was built against`
  return `${what}:\n${elaboration(problem.message)
    .map((line) => `  ${line}`)
    .join('\n')}`
}

/** TypeScript's message, its long elaborations cut to the first lines and the last (where the types differ): `--json` has it whole */
const elaboration = (message: string) => {
  const lines = message.split('\n')
  return lines.length > 6 ? [...lines.slice(0, 2), '…', ...lines.slice(-3)] : lines
}

/** A comparison of types `--types` could not make */
export const TYPE_SKIP = (skip: TypeSkip) => {
  const version = versionName(skip.app, skip.version, skip.origin)
  switch (skip.reason) {
    case 'no-declarations':
      return `${version}: no declarations in its manifest (a JavaScript app, or built without sail build --types): its types are not compared`
    case 'not-built-against':
      return `${version} was built without navigator:${skip.provider}'s declarations (a JavaScript app, or its declarations failed): the types it imports from it are not compared`
    case 'not-followed':
      return `${version} was built without the declarations of navigator:${skip.provider}, which its types name (an older mariner-fe's build, or they failed): the types it takes from it are not compared`
    case 'not-declared':
      return `${version}: ${skip.name} is not in its declarations${skip.provider !== skip.app ? ` of navigator:${skip.provider}` : ''}: its type is not compared`
  }
}

export const NO_TYPESCRIPT = 'sail check --types needs TypeScript, and none is installed here'

export const NO_TYPESCRIPT_HINT =
  'Install typescript in the workspace (the one the apps build with), then run sail check --types again'

export const TYPE_CHECK_FAILED_HINT = 'Build the apps again with sail build --types, then run sail check --types again'

export const CHECK_INTRO = (dir: string, against?: string) => `Checking ${dir}${against ? ` against ${against}` : ''}`

export const CHECK_NOTHING = (dir: string) => `No built navigators in ${dir}: nothing to check`

export const CHECK_UNKNOWN = (consumer: string, version: string, provider: string) =>
  `${versionName(consumer, version, 'dist')} imports navigator:${provider}, which is not here (--against <url> checks a deployed one)`

export const CHECK_UNRECORDED = (app: string, version: string, origin: CheckOrigin) =>
  `${versionName(app, version, origin)}: its manifest records no imports (built before sail check could check them): build it again`

/** The Lighthouse part of the summary: what the apps name, every definition and action call in agreement */
const lighthouseSummary = (report: CheckReport) =>
  report.lighthouse
    ? `; Lighthouse: ${plural(report.lighthouse.beacons, 'beacon')} and ${plural(report.lighthouse.events, 'event')} of ${plural(new Set(report.lighthouse.apps.map((app) => app.app)).size, 'app')}, their definitions and action calls in agreement${report.types?.lighthouse ? ` (types: ${plural(report.types.lighthouse.keys, 'key')} of ${plural(report.types.lighthouse.checked, 'pair')})` : ''}`
    : ''

/** Helm's part of the summary: the routes and links the apps declare, no URL two apps claim */
const helmSummary = (report: CheckReport) =>
  report.helm
    ? `; Helm: ${plural(report.helm.routes, 'route')} of ${plural(new Set(report.helm.apps.map((app) => app.app)).size, 'app')}${report.helm.queryKeys > 0 ? ` and ${plural(report.helm.queryKeys, 'query key')}` : ''}, no URL two apps claim, ${plural(report.helm.links, 'link')} by name to routes there with their params`
    : ''

export const CHECK_OK = (report: CheckReport) =>
  (report.types
    ? `${style('green', '✓')} Every import is exported, with the type it was built against: ${plural(report.checked, 'pair')} of ${plural(new Set(report.apps.map((app) => app.app)).size, 'app')} checked (types: ${plural(report.types.names, 'name')} of ${plural(report.types.checked, 'pair')}, TypeScript ${report.types.typescript})`
    : `${style('green', '✓')} Every import is exported: ${plural(report.checked, 'pair')} of ${plural(new Set(report.apps.map((app) => app.app)).size, 'app')} checked`) +
  lighthouseSummary(report) +
  helmSummary(report)

export const CHECK_FAILED = (report: CheckReport) => {
  const types = report.types?.problems ?? []
  const lighthouseTypes = types.filter((problem) => problem.lighthouse).length
  const actions = report.lighthouse?.problems.filter((problem) => problem.kind === 'unknown-action').length ?? 0
  const definitions = (report.lighthouse?.problems.length ?? 0) - actions
  const conflicts = report.helm?.problems.filter((problem) => problem.kind === 'conflict').length ?? 0
  const keys = report.helm?.problems.filter((problem) => problem.kind === 'query-keys').length ?? 0
  const links = (report.helm?.problems.length ?? 0) - conflicts - keys
  return (
    [
      report.problems.length > 0 && `${plural(report.problems.length, 'import')} not exported`,
      types.length > lighthouseTypes && `${plural(types.length - lighthouseTypes, 'type')} changed`,
      definitions > 0 && `${plural(definitions, 'Lighthouse beacon definition')} refused`,
      actions > 0 && `${plural(actions, 'Lighthouse action call')} not defined`,
      lighthouseTypes > 0 && `${plural(lighthouseTypes, 'Lighthouse key')} typed differently`,
      conflicts > 0 && `${plural(conflicts, 'route conflict')} (two apps on one URL)`,
      keys > 0 && `${plural(keys, 'query key conflict')} (two apps on one key)`,
      links > 0 && `${plural(links, 'broken route link')}`,
    ]
      .filter(Boolean)
      .join(', ') + ` (${plural(report.checked, 'pair')} checked)`
  )
}

export const CHECK_FAILED_HINT =
  'Export the names again (with their types), or build and deploy the importing apps without them first; define each Lighthouse beacon in its owners only, with one owner list, and the actions the apps call; give each URL one app (a base per app) and each query key one, and link to routes that exist, with their params; then run sail check again'

export const AGAINST_FAILED_HINT =
  'Pass a dist dir, or the URL the apps are served from (its {app}/mariner-manifest.json)'
