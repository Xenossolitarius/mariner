import fs from 'node:fs'
import path from 'node:path'
import { CliError } from '../errors'
import { NO_BUILD, NO_BUILD_HINT } from '../messages'
import {
  AGAINST_FAILED_HINT,
  CHECK_FAILED,
  CHECK_FAILED_HINT,
  CHECK_INTRO,
  CHECK_NOTHING,
  CHECK_OK,
  CHECK_UNKNOWN,
  CHECK_UNRECORDED,
  IMPORT_PROBLEM,
  NO_TYPESCRIPT,
  NO_TYPESCRIPT_HINT,
  TYPE_CHECK_FAILED_HINT,
  TYPE_PROBLEM,
  TYPE_SKIP,
} from '../messages/check'
import { ui, writeStdout } from '../ui'

// What sail check does: a chunk of its own, loaded when it runs (the command is in commands/check.ts)

export type CheckOptions = {
  rootBase: string
  dist: string
  against?: string
  json?: true
  /** Compare the types of what is imported too (`sail build --types`' declarations) */
  types?: true
  /** Every release the dir keeps, not only the live one and a canary (an override runs any) */
  allReleases?: true
}

/**
 * `sail check`: what each app of the dist dir (and its canary; with `--all-releases` every release)
 * imports from other apps' navigators against what they export, what the apps do with Lighthouse (a beacon
 * definition a page refuses, an action called that a definer lacks; a beacon no app defines, an event no app emits:
 * warnings) and with Helm (two apps' routes matching the same URLs, two apps owning one query key, a link by name to a
 * route that is not there, without a required param, or built when a param held something else; routes that only overlap, a param no pattern has: warnings); with `--against`, the deployed apps too, both
 * ways; with `--types`, the type of each name imported against the one the importer was built against, and the
 * Lighthouse beacons and events two apps both declare. Exit code 1 when an import is not exported, its type
 * changed, a beacon's definitions clash or an action called is not defined, two apps type a beacon or event
 * differently, two apps claim one URL or query key or a link by name breaks
 */
export const check = async (options: CheckOptions) => {
  const distRoot = path.resolve(options.dist, options.rootBase)
  const dir = path.relative(process.cwd(), distRoot) || '.'
  if (!fs.existsSync(distRoot)) throw new CliError(NO_BUILD(dir), NO_BUILD_HINT)
  const { compareImports, deployedOver, withTypes } = await import('../../server/check/compare')
  const { checkLighthouse, LIGHTHOUSE_PROBLEM, LIGHTHOUSE_WARNING, withLighthouse } =
    await import('../../server/check/lighthouse')
  const { checkHelm, ROUTE_PROBLEM, ROUTE_WARNING, withHelm } = await import('../../server/check/helm')
  const { AgainstError, deployedVersions, distVersions } = await import('../../server/check/sources')

  const read = { types: options.types, releases: options.allReleases }
  const dist = distVersions(distRoot, 'dist', read)
  if (dist.length === 0) throw new CliError(CHECK_NOTHING(dir), NO_BUILD_HINT)
  let versions = dist
  if (options.against) {
    // The apps of the dist dir, those they import and link to, and what the deployed import map lists
    const apps = [
      ...new Set(
        dist.flatMap((version) => [
          version.app,
          ...Object.keys(version.imports ?? {}),
          ...(version.helm?.links?.targets ?? []).map(({ to }) => to.slice(0, to.indexOf(':'))),
        ]),
      ),
    ]
    try {
      versions = deployedOver(dist, await deployedVersions(options.against, apps, undefined, read))
    } catch (error) {
      if (error instanceof AgainstError) throw new CliError(error.message, AGAINST_FAILED_HINT)
      throw error
    }
  }
  let report = withHelm(withLighthouse(compareImports(versions), checkLighthouse(versions)), checkHelm(versions))
  if (options.types) report = withTypes(report, await compareTypes(versions))

  const problems = [
    ...report.problems.map(IMPORT_PROBLEM),
    ...(report.lighthouse?.problems ?? []).map(LIGHTHOUSE_PROBLEM),
    ...(report.helm?.problems ?? []).map(ROUTE_PROBLEM),
    ...(report.types?.problems ?? []).map(TYPE_PROBLEM),
  ]
  const warnings = [
    ...report.unknown.map(({ consumer, version, provider }) => CHECK_UNKNOWN(consumer, version, provider)),
    ...report.unrecorded.map(({ app, version, origin }) => CHECK_UNRECORDED(app, version, origin)),
    ...(report.lighthouse?.warnings ?? []).map(LIGHTHOUSE_WARNING),
    ...(report.helm?.warnings ?? []).map(ROUTE_WARNING),
    ...(report.types?.skipped ?? []).map(TYPE_SKIP),
  ]
  if (options.json) {
    // The lines on stderr: stdout is the report's
    for (const text of [...problems, ...warnings]) process.stderr.write(`${text}\n`)
    writeStdout(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    ui.step(CHECK_INTRO(dir, options.against))
    for (const text of problems) ui.error(text)
    for (const text of warnings) ui.warn(text)
    ui.outro(report.ok ? CHECK_OK(report) : `${CHECK_FAILED(report)}. ${CHECK_FAILED_HINT}`)
  }
  process.exitCode = report.ok ? 0 : 1
  return report
}

/**
 * `--types`: the workspace's TypeScript compares each name's type (its own `tsc`: tsgo on TypeScript 7), with
 * each provider's declarations resolving packages from its app's install when the workspace has the app
 */
const compareTypes = async (versions: import('../../server/check/compare').AppVersion[]) => {
  const { installedTool } = await import('../../server/generate-types/emitter')
  const { checkTypes, TypeCheckError } = await import('../../server/check/types')
  const { scanApps } = await import('../../setup/names')
  const cwd = process.cwd()
  const typescript = installedTool('typescript', cwd, 'tsc')
  if (!typescript?.bin) throw new CliError(NO_TYPESCRIPT, NO_TYPESCRIPT_HINT)
  const roots = new Map(scanApps(cwd).map((app) => [app.name, app.root]))
  try {
    return await checkTypes(versions, {
      typescript: { bin: typescript.bin, version: typescript.version },
      appRoot: (app) => roots.get(app),
      cwd,
    })
  } catch (error) {
    if (error instanceof TypeCheckError) throw new CliError(error.message, TYPE_CHECK_FAILED_HINT)
    throw error
  }
}
