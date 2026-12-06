import { program, type Command } from 'commander'
import { createBuildServer } from '../../server/build'
import type { BuildReport } from '../../server/build/events'
import { normalizePublicUrl } from '../../server/import-map/import-map'
import { CliError } from '../errors'
import { INVALID_PUBLIC_URL_HINT } from '../messages'
import { createSession, wrapUp } from '../prompt/session'
import { configure } from '../steps/configure'
import { onExit } from '../steps/exit'
import { isInteractive, writeStdout } from '../ui'
import { addExamples } from './help'
import {
  commandEnv,
  jsonOption,
  publicUrlOption,
  selectionOptions,
  threadsOption,
  yesOption,
  type SelectionOptions,
} from './options'

export type BuildCommandOptions = SelectionOptions & {
  ssr?: true
  importMap?: true
  publicUrl?: string
  threads?: number
  json?: true
}

/** `--public-url` must be an origin: a bad one fails before anything is built or written */
export const checkPublicUrl = (publicUrl?: string) => {
  try {
    normalizePublicUrl(publicUrl)
  } catch (error) {
    throw new CliError((error as Error).message, INVALID_PUBLIC_URL_HINT, { cause: error })
  }
}

/** `--json`: the report as one JSON document on stdout (the only thing there), with a newline */
export const jsonReport = (report: BuildReport) => `${JSON.stringify(report, null, 2)}\n`

/** The exit code of a build: 1 when anything failed */
export const buildExitCode = (report: BuildReport) => (report.ok ? 0 : 1)

export const build = async (options: BuildCommandOptions, command: Command) => {
  checkPublicUrl(options.publicUrl)

  const session = createSession(command, options)
  const env = commandEnv('build', options.mode)
  const apps = await configure(env, options, session)
  wrapUp(session, command)

  // A live task list in a terminal; plain lines otherwise, and on stderr with --json (stdout is reserved).
  // A chunk of its own: the other commands do not load it
  const { createBuildPrinter } = await import('../progress/build')
  const printer = createBuildPrinter({
    live: !options.json && isInteractive(),
    stdout: options.json ? process.stderr : process.stdout,
  })
  const stopOnExit = onExit(() => printer.stop())
  let report: BuildReport
  try {
    report = await createBuildServer({
      ...apps,
      env,
      rootBase: options.rootBase,
      ssr: options.ssr,
      importMap: options.importMap,
      publicUrl: options.publicUrl,
      threads: options.threads,
      onEvent: printer.event,
    })
  } catch (error) {
    printer.stop()
    throw error
  } finally {
    stopOnExit()
  }

  printer.finish(report)
  if (options.json) writeStdout(jsonReport(report))
  process.exitCode = buildExitCode(report)
}

const command = program.command('build').description('Build Micro Frontends')
selectionOptions(command)
threadsOption(command)
command.option('--ssr', 'Build for SSR mode (cargo runs per-request on the serve server)')
// No SAIL_IMPORT_MAP: it changes what the build writes, which belongs on the command line
command.option(
  '--import-map',
  'Stable navigator.js and _shared pointers to content-hashed modules, and an import map (importmap.json, importmap.js) for them',
)
publicUrlOption(
  command,
  'Origin the files are served from (https://cdn.example.com), for the import map and CSS asset URLs',
)
jsonOption(command, 'Print the build report as JSON on stdout (the progress goes to stderr), for CI')
yesOption(command)
addExamples(command, [
  ['sail build', 'pick the fleet and apps (in a terminal)'],
  ['sail build --all', 'every app, into dist/: navigator.js is the code, linked to _shared'],
  ['sail build -n app1 --ssr', 'one app, cargo per request on sail serve'],
  ['sail build --all --import-map', 'pointers and an import map instead of linked code'],
  ['sail build --all --public-url https://cdn.example.com', 'absolute URLs in CSS (and the import map)'],
  ['sail build --all --json > build.json', 'the report for CI: apps, sizes, warnings, shared, link'],
]).action(build)
