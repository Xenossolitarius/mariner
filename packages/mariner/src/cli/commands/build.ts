import { Option, program, type Command } from 'commander'
import { CARGO_MODES, type CargoMode, DEFAULT_CARGO_MODE } from '../../config/cargo'
import type { BuildReport } from '../../server/build/events'
import { normalizePublicUrl } from '../../server/import-map/public-url'
import { CliError } from '../errors'
import { INVALID_PUBLIC_URL_HINT, SSR_RENAMED, SSR_RENAMED_HINT } from '../messages'
import { createSession, wrapUp } from '../prompt/session'
import { addOpposites, fromConfig } from '../settings'
import { configure } from '../steps/configure'
import { onExit } from '../steps/exit'
import { isInteractive, writeStdout } from '../ui'
import { addExamples } from './help'
import {
  commandEnv,
  distOption,
  ENV,
  jsonOption,
  prerenderBaseOption,
  parseReleaseId,
  publicUrlOption,
  selectionOptions,
  threadsOption,
  yesOption,
  type SelectionOptions,
} from './options'

export type BuildCommandOptions = SelectionOptions & {
  /** `--dist <dir>` (`SAIL_DIST`): the directory the build writes, `{dist}/{rootBase}` */
  dist: string
  /** `--cargo <mode>` (`SAIL_CARGO`): the mode of the apps whose config names none */
  cargo?: CargoMode
  importMap?: true
  /** `--release <id>`; `--no-release`: false */
  release?: string | false
  /** `--no-promote`: false */
  promote?: boolean
  publicUrl?: string
  /** `--overrides`: the built import map takes `?mariner=` */
  overrides?: true
  /** `--overlay`: the build writes `mariner-overlay.js`, its import map opens it */
  overlay?: true
  /** `--types`: each TypeScript app's declarations next to its code, for `sail check --types` */
  types?: true
  /** `--prerender`: the HTML of each app built with `ssr: true`, next to its code (server rendering, experimental) */
  prerender?: true
  /** `--prerender-base <path>`: the path the pages including it are under */
  prerenderBase?: string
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

/** What the build records: nothing (`--no-release`), or a release per app (its id, whether it goes live) */
export const buildRelease = (options: Pick<BuildCommandOptions, 'release' | 'promote'>) =>
  options.release === false
    ? (false as const)
    : { ...(typeof options.release === 'string' && { id: options.release }), promote: options.promote !== false }

/** `--json`: the report as one JSON document on stdout (the only thing there), with a newline */
export const jsonReport = (report: BuildReport) => `${JSON.stringify(report, null, 2)}\n`

/** The exit code of a build: 1 when anything failed */
export const buildExitCode = (report: BuildReport) => (report.ok ? 0 : 1)

export const build = async (options: BuildCommandOptions, command: Command) => {
  checkPublicUrl(options.publicUrl)
  if (options.prerenderBase !== undefined && !options.prerender && !fromConfig(command, 'prerenderBase')) {
    throw new CliError('--prerender-base is for --prerender.', 'Pass --prerender too, or leave --prerender-base out.')
  }

  const session = createSession(command, options)
  const env = commandEnv('build', options.mode)
  const apps = await configure(env, options, session)
  wrapUp(session, command)

  // A live task list in a terminal; plain lines otherwise, and on stderr with --json (stdout is reserved).
  // A chunk of its own: the other commands do not load it
  const [{ createBuildPrinter }, { createBuildServer }] = await Promise.all([
    import('../progress/build'),
    // Vite and the build load only now: the CLI starts without them (shell completion runs on every Tab)
    import('../../server/build'),
  ])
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
      dist: options.dist,
      cargo: options.cargo,
      importMap: options.importMap,
      publicUrl: options.publicUrl,
      overrides: options.overrides === true,
      overlay: options.overlay === true,
      types: options.types === true,
      prerender: options.prerender === true && { base: options.prerenderBase },
      release: buildRelease(options),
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
distOption(command, 'Directory to write to: {dist}/{rootBase}')
threadsOption(command)
command.addOption(
  new Option(
    '--cargo <mode>',
    "How each app gets its cargo: build (run once, in the code), runtime (cargo-data.js per request on sail serve), inline (in navigator.js per request on sail serve) or page (from the page: a render call or the backend embeds it); an app's cargo.mode in its mariner.config wins",
  )
    .choices(CARGO_MODES)
    .default(DEFAULT_CARGO_MODE)
    .env(ENV.cargo),
)
// --ssr was the runtime mode: it fails, naming --cargo runtime (the name stays free for server rendering)
command.addOption(new Option('--ssr').hideHelp())
command.on('option:ssr', () => {
  throw new CliError(SSR_RENAMED, SSR_RENAMED_HINT)
})
// No SAIL_IMPORT_MAP: it changes what the build writes, which belongs on the command line
command.option(
  '--import-map',
  'Stable navigator.js and _shared pointers to content-hashed modules, and an import map (importmap.json, importmap.js) for them',
)
publicUrlOption(
  command,
  'Origin the files are served from (https://cdn.example.com), for the import map and CSS asset URLs',
)
command.addOption(
  new Option('--release <id>', 'Record each app built as this release (default: the time and a hash of its code)')
    .env(ENV.release)
    .argParser(parseReleaseId),
)
command.option('--no-release', 'Record no release (sail rollback cannot come back to this build)')
// No env var: whether a build goes live belongs on the command line
command.option('--no-promote', 'Record the releases without making them live (an override or sail promote does)')
// No env var either: who may pick a release belongs on the command line
command.option(
  '--overrides',
  'Let ?mariner=app1@<release> on a page pick any release the dir keeps: importmap.js carries them (off by default; for a staging dir)',
)
// No env var: what pages can open belongs on the command line
command.option(
  '--overlay',
  'Write mariner-overlay.js: importmap.js opens it on Alt+Shift+M or ?mariner-overlay (errors, measures, releases; off by default)',
)
// No env var: what the build writes belongs on the command line
command.option(
  '--types',
  "Write each TypeScript app's declarations next to its code, and the other apps' it was built against, for sail check --types",
)
// No env vars: what the build writes belongs on the command line
command.option(
  '--prerender',
  'Render each app built with ssr: true and write its HTML next to its code ({app}/prerendered/{name}.html and .json), for any page to include (experimental)',
)
prerenderBaseOption(
  command,
  "With --prerender: the path the pages are under (/shop), which the apps' routes match below and link with",
)
jsonOption(command, 'Print the build report as JSON on stdout (the progress goes to stderr), for CI')
yesOption(command)
addOpposites(command)
addExamples(command, [
  ['sail build', 'pick the fleet and apps (in a terminal)'],
  ['sail build --all', 'every app, into dist/: navigator.js is the code, linked to _shared'],
  ['sail build --all --dist ../site/assets', 'into another directory'],
  ['sail build -n app1 --cargo runtime', 'one app, its cargo-data.js per request on sail serve'],
  ['sail build --all --cargo inline', 'cargo in each navigator.js, per request on sail serve'],
  ['sail build --all --import-map', 'pointers and an import map instead of linked code'],
  ['sail build --all --public-url https://cdn.example.com', 'absolute URLs in CSS (and the import map)'],
  ['sail build --all --json > build.json', 'the report for CI: apps, sizes, warnings, shared, link'],
  ['sail build -n app1 --release pr-123 --no-promote', 'record pr-123 of app1 for testers; the live one stays'],
  ['sail build --all --overrides', 'importmap.js takes ?mariner=<app>@<release> (a staging dir)'],
  ['sail build --all --overlay', 'the overlay on built pages: Alt+Shift+M (a staging dir)'],
  ['sail build --all --prerender', "each ssr app's HTML as files, for a static site or a template to include"],
  ['sail build --all --types', 'declarations next to each app, so sail check --types compares types'],
]).action(build)
