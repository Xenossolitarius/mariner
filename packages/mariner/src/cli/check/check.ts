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
} from '../messages/check'
import { ui, writeStdout } from '../ui'

// What sail check does: a chunk of its own, loaded when it runs (the command is in commands/check.ts)

export type CheckOptions = { rootBase: string; dist: string; against?: string; json?: true }

/**
 * `sail check`: what each app of the dist dir (and its canary) imports from other apps' navigators against
 * what they export; with `--against`, the deployed apps too, both ways. Exit code 1 when an import is not
 * exported
 */
export const check = async (options: CheckOptions) => {
  const distRoot = path.resolve(options.dist, options.rootBase)
  const dir = path.relative(process.cwd(), distRoot) || '.'
  if (!fs.existsSync(distRoot)) throw new CliError(NO_BUILD(dir), NO_BUILD_HINT)
  const { compareImports, deployedOver } = await import('../../server/check/compare')
  const { AgainstError, deployedVersions, distVersions } = await import('../../server/check/sources')

  const dist = distVersions(distRoot)
  if (dist.length === 0) throw new CliError(CHECK_NOTHING(dir), NO_BUILD_HINT)
  let versions = dist
  if (options.against) {
    // The apps of the dist dir and those they import, and what the deployed import map lists
    const apps = [...new Set(dist.flatMap((version) => [version.app, ...Object.keys(version.imports ?? {})]))]
    try {
      versions = deployedOver(dist, await deployedVersions(options.against, apps))
    } catch (error) {
      if (error instanceof AgainstError) throw new CliError(error.message, AGAINST_FAILED_HINT)
      throw error
    }
  }
  const report = compareImports(versions)

  const problems = report.problems.map(IMPORT_PROBLEM)
  const warnings = [
    ...report.unknown.map(({ consumer, version, provider }) => CHECK_UNKNOWN(consumer, version, provider)),
    ...report.unrecorded.map(({ app, version, origin }) => CHECK_UNRECORDED(app, version, origin)),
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
