import { type CheckOrigin, type CheckReport, type ImportProblem, versionName } from '../../server/check/compare'
import { plural } from '../progress/format'
import { style } from '../ui'

// sail check (sail build's breaking-export warning is the server's: server/check/compare.ts)

/** One problem, as `sail check` lists it */
export const IMPORT_PROBLEM = (problem: ImportProblem) =>
  `${versionName(problem.consumer, problem.consumerVersion, problem.consumerOrigin)} imports ${problem.missing.join(', ')} from navigator:${problem.provider}, which ${versionName(problem.provider, problem.providerVersion, problem.providerOrigin)} does not export`

export const CHECK_INTRO = (dir: string, against?: string) => `Checking ${dir}${against ? ` against ${against}` : ''}`

export const CHECK_NOTHING = (dir: string) => `No built navigators in ${dir}: nothing to check`

export const CHECK_UNKNOWN = (consumer: string, version: string, provider: string) =>
  `${versionName(consumer, version, 'dist')} imports navigator:${provider}, which is not here (--against <url> checks a deployed one)`

export const CHECK_UNRECORDED = (app: string, version: string, origin: CheckOrigin) =>
  `${versionName(app, version, origin)}: its manifest records no imports (built before sail check could check them): build it again`

export const CHECK_OK = (report: CheckReport) =>
  `${style('green', '✓')} Every import is exported: ${plural(report.checked, 'pair')} of ${plural(new Set(report.apps.map((app) => app.app)).size, 'app')} checked`

export const CHECK_FAILED = (report: CheckReport) =>
  `${plural(report.problems.length, 'import')} not exported (${plural(report.checked, 'pair')} checked)`

export const CHECK_FAILED_HINT =
  'Export the names again, or build and deploy the importing apps without them first; then run sail check again'

export const AGAINST_FAILED_HINT =
  'Pass a dist dir, or the URL the apps are served from (its {app}/mariner-manifest.json)'
