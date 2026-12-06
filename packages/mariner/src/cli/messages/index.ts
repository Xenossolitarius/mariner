import path from 'node:path'
import type { SharedPackageReport } from '../../server/build/events'
import type { DevApp } from '../../server/dev/index-page'
import type { MarinerProject } from '../../setup'
import { formatDuration, joinParts, plural } from '../progress/format'
import { isInteractive, labelColor, renderBox, style } from '../ui'

export const MARINER_DESCRIPTION = 'Sail - Mariner CLI tool for building Micro Frontends'

export const TAGLINE = '~~~ Safe voyage in rough waters ~~~'

export const WORKING_IN = (dir: string) => `Working in: ${dir}`

export const SELECTED_MODE_MESSAGE = (mode: string) => `Selected mode: ${style('cyan', mode)}`

export const EXITING = 'Mariner exiting...'

export const CANCELED = 'Canceled'

/** The command line that does what the prompts chose */
export const NEXT_TIME = (line: string) => `↳ next time: ${style('cyan', line)}`

/** The command line `--yes` ran, from the remembered choices */
export const YES_TOOK = (line: string) => `↳ --yes ran: ${style('cyan', line)}`

const list = (items: string[]) => items.join(', ') || 'none'

// Guided flow

export const WHAT_TO_DO = 'What do you want to do?'

export const PORT_QUESTION = 'Port?'

export const PORT_QUESTION_BUSY = (port: number) => `Port? (${port} is in use)`

export const PORT_INVALID = 'A port is a whole number from 1 to 65535'

export const HTTPS_QUESTION = 'Serve over HTTPS (self-signed certificate)?'

export const SSR_QUESTION = 'Build for SSR (cargo runs per request on sail serve)?'

export const IMPORT_MAP_QUESTION = 'Write an import map (stable pointers instead of linked code)?'

export const PUBLIC_URL_QUESTION = 'Public URL the files are served from? (empty: the page origin)'

export const DIST_QUESTION = 'Dist directory?'

// Discovery and selection

export const ENLISTING_NAVIGATORS = 'Enlisting navigators...'

export const NAVIGATORS_FOUND = (navigators: unknown[], fleets: string[] = []) =>
  `Found ${navigators.length} ${navigators.length === 1 ? 'navigator' : 'navigators'}` +
  (fleets.length > 0 ? style('dim', ` · fleets: ${fleets.join(', ')}`) : '')

export const NO_NAVIGATORS_FOUND = 'No navigators found'

export const NO_NAVIGATORS_HINT =
  'Run sail in the workspace root: an app is a folder with a mariner.config.ts (or .js) and a navigator.ts (or .js)'

/** Why an app cannot be selected: an app is valid exactly when it has a navigator */
export const INVALID_NAVIGATOR_REASON = 'Missing navigator'

const folderOf = (project: MarinerProject) => path.relative(process.cwd(), project.root) || '.'

export const SKIPPING_INVALID_NAVIGATORS = (projects: MarinerProject[]) =>
  `Skipping ${projects.map((project) => project.mariner).join(', ')}: ${INVALID_NAVIGATOR_REASON} ` +
  `(add navigator.ts or navigator.js to ${projects.map(folderOf).join(', ')})`

/** A fleet in fleet.config.json lists an app the workspace does not have */
export const FLEET_UNKNOWN_APP = (fleet: string, app: string, didYouMean: string) =>
  `fleet.config.json: "${fleet}.apps" lists "${app}", which is no app in this workspace${didYouMean}`

export const SELECT_MARINERS = 'Which apps?'

export const APPS_PLACEHOLDER = 'type to filter by app, fleet or folder'

export const SELECT_FLEET = 'Which fleet?'

export const NO_FLEET = 'No fleet'

export const NO_FLEET_HINT = 'pick the apps; each runs on its own'

export const NO_SELECTED_NAVIGATORS = 'No selected navigators'

export const NO_SELECTION = 'No apps selected'

export const SELECTION_HINT = (command: string) =>
  `Pick them with sail ${command} --all, --fleet <name> or --navigator <app1,app2>, or reuse the last choice with --yes`

export const USING_ALL_IGNORING_SELECTION = '--all selects every app: ignoring --navigator'

export const IGNORING_FLEET_NO_CONFIG = 'Ignoring --fleet: there is no fleet.config.json in this directory'

export const UNKNOWN_FLEET = (fleet: string, fleets: string[], didYouMean = '') =>
  `No fleet named "${fleet}" in fleet.config.json${didYouMean} (fleets: ${list(fleets)})`

export const FLEET_HINT = (command: string, fleets: string[]) =>
  `Pick one with sail ${command} --fleet <name>: ${list(fleets)}`

export const FLEET_NEEDS_NAME = '--fleet needs a fleet name (no prompt to pick one here)'

export const UNKNOWN_APPS = (apps: { name: string; didYouMean: string }[]) =>
  apps.map(({ name, didYouMean }) => `No app "${name}"${didYouMean}`).join('\n')

export const NAVIGATOR_HINT = (command: string, apps: string[]) =>
  `Name apps with sail ${command} --navigator <app1,app2>: ${list(apps)}`

export const RUN_SINGLE_NAVIGATOR = 'Selecting the only navigator'

// Ports

export const PORT_IN_USE = (port: number, hostname: string) => `Port ${port} is in use on ${hostname}`

export const USE_NEXT_PORT = (port: number, next: number) => `Port ${port} is in use. Use ${next} instead?`

export const USING_NEXT_PORT = (port: number, next: number) => `Port ${port} is in use: using ${next} (--yes)`

export const PORT_HINT = (command: string, next?: number) =>
  `Pass a free port: sail ${command} --port ${next ?? '<port>'}`

export const NO_FREE_PORT = (port: number) => `Port ${port} and the ports after it are in use`

// Commands

export const STARTING_DEV_SERVER = 'Starting dev server...'

export const STARTING_SERVE = 'Starting production server...'

export const INVALID_PUBLIC_URL_HINT =
  'Pass an origin: --public-url https://cdn.example.com (a path goes in --rootBase)'

export const NO_BUILD = (dir: string) => `No build in ${dir}`

export const NO_BUILD_HINT = 'Run sail build first, or pass --dist (and --rootBase) where the build is'

export const NO_BUILT_NAVIGATORS = (dir: string) => `No built navigators in ${dir}`

const readyBox = (title: string, color: 'green' | 'cyan', url: string, navigators: string[]) => {
  if (!isInteractive()) return [`${title}: ${url}`, ...navigators.map((navigator) => `  ${navigator}`)].join('\n')
  const apps = navigators.map((navigator) => `  ${style('green', '➜')} ${style('bold', navigator)}`).join('\n')
  return renderBox(`${style(['green', 'bold'], url)}\n\n${style('dim', 'Navigators:')}\n${apps}`, ` ${title} `, {
    titleAlign: 'center',
    rounded: true,
    contentPadding: 2,
    formatBorder: (text) => style(color, text),
  })
}

export const SERVE_READY = (url: string, navigators: string[]) => readyBox('Mariner Serve', 'cyan', url, navigators)

// Build and type generation progress

export const BUILDING = (apps: number, threads: number) =>
  `Building ${plural(apps, 'app')}${threads > 0 ? ` on ${plural(threads, 'thread')}` : ''}`

export const GENERATING = (apps: number, threads: number) =>
  `Generating types for ${plural(apps, 'app')}${apps > 0 ? ` on ${plural(threads, 'thread')}` : ''}`

/** The apps no thread took yet */
export const WAITING = (apps: string[]) => `waiting: ${apps.join(', ')}`

export const FAILED_IN = (ms: number) => `failed in ${formatDuration(ms)}`

/** The row of the shared dependencies while they build */
export const SHARED_BUILDING = '_shared  building the shared dependencies'

/** The packages built into `_shared/` (`vue@3 · pinia@4`) */
export const SHARED_BUILT_PACKAGES = (packages: SharedPackageReport[]) =>
  `_shared: ${packages.map((pkg) => `${pkg.name}@${pkg.line}`).join(' · ') || 'none'}`

/** Plain output: the packages with their versions */
export const SHARED_BUILT_VERSIONS = (packages: SharedPackageReport[], ms: number) =>
  `_shared: ${packages.map((pkg) => `${pkg.name}@${pkg.line} (${pkg.version})`).join(' · ') || 'none'} · ${formatDuration(ms)}`

export const IMPORT_MAP_ENTRIES = (entries: number) => `import map: ${plural(entries, 'entry', 'entries')}`

export const IMPORT_MAP_AT = (file: string, entries: number) =>
  `import map: ${file} · ${plural(entries, 'entry', 'entries')}`

export const SHARED_SKIPPED = 'Skipped _shared and the import map: an app failed (dist/ keeps the last ones)'

/** A pinned build whose app failed: the apps that built are linked to the `_shared` the dir keeps */
export const SHARED_SKIPPED_LINKED =
  'Skipped _shared: an app failed (dist/ keeps the last one, and the apps that built are linked to it)'

/** The link step of a pinned build: imports of shared packages pointed at their hashed modules */
export const LINK_PINNED = (pinned: number, rewritten: number) =>
  joinParts([`linked: ${plural(pinned, 'import')} pinned`, rewritten > 0 && `${plural(rewritten, 'module')} rewritten`])

/** Plain output: the link step with its time */
export const LINK_PINNED_IN = (pinned: number, rewritten: number, ms: number) =>
  joinParts([LINK_PINNED(pinned, rewritten), formatDuration(ms)])

/** An --import-map build pointed what a pinned build left at the pointers again */
export const LINK_UNPINNED = (rewritten: number) =>
  `unpinned: ${plural(rewritten, 'module')} a pinned build left import the pointers again`

export const LINK_FAILED = (error: string) => `link failed: ${error}`

export const SHARED_BUILD_FAILED = (error: string) => `_shared failed: ${error}`

export const IMPORT_MAP_SKIPPED = 'Skipped the import map: the shared dependencies failed'

export const IMPORT_MAP_FAILED = (error: string) => `import map failed: ${error}`

export const BUILD_DONE = (ms: number, warnings: number) =>
  joinParts([`Done in ${formatDuration(ms)}`, warnings > 0 && plural(warnings, 'warning')])

export const BUILD_FAILED = (failed: number, apps: number, ms: number, warnings: number) =>
  joinParts([
    failed > 0 ? `Build failed: ${failed} of ${plural(apps, 'app')}` : 'Build failed',
    formatDuration(ms),
    warnings > 0 && plural(warnings, 'warning'),
  ])

/** `sail generate` skips JavaScript apps */
export const NO_TYPES_FOR_JS = 'JavaScript: no types'

export const TYPES_WRITTEN = (file: string, apps: number) => `${file}: ${plural(apps, 'app')}`

export const TYPES_NOT_WRITTEN = 'Kept the last .mariner/mariner.d.ts: an app failed'

export const GENERATE_DONE = (ms: number) => `Done in ${formatDuration(ms)}`

export const GENERATE_FAILED = (failed: number, apps: number, ms: number) =>
  `Type generation failed: ${failed} of ${plural(apps, 'app')} · ${formatDuration(ms)}`

// Import map

export const IMPORT_MAP_WRITTEN = (dir: string, result: { apps: string[]; map: { imports: Record<string, string> } }) =>
  `Import map written to ${dir}/importmap.json and importmap.js` +
  style('dim', ` (${result.apps.length} apps, ${Object.keys(result.map.imports).length} entries)`)

export const IMPORT_MAP_PROBLEMS = (problems: string[]) =>
  `Import map not written:\n${problems.map((problem) => `  ✗ ${problem}`).join('\n')}`

export const IMPORT_MAP_PROBLEMS_HINT =
  'Build the missing apps into the same dist directory (or fix their imports), then run sail map again'

export const IMPORT_MAP_WARNINGS = (warnings: string[]) =>
  `Import map warnings:\n${warnings.map((warning) => `  ! ${warning}`).join('\n')}`

/** `sail map` on a pinned dist dir: its code names hashed URLs, so a map has nothing to redirect */
export const MAP_PINNED = (dir: string, pinned: string[]) =>
  `${dir} is linked (${plural(pinned.length, 'app or shared package', 'apps and shared packages')}): its code imports the shared packages by their hashed URLs, so an import map would change nothing it loads`

export const MAP_PINNED_HINT =
  'For the import-map mode, build with sail build --import-map (it writes the map); for a merged pinned dir, run sail link'

// Link

export const LINKED_DIST = (
  dir: string,
  result: { apps: string[]; packages: string[]; pinned: number; changed: string[] },
) =>
  `Linked ${dir}: ${plural(result.pinned, 'import')} pinned, ${plural(result.changed.length, 'module')} rewritten` +
  style('dim', ` (${plural(result.apps.length, 'app')}, ${plural(result.packages.length, 'shared package')})`)

export const ALREADY_LINKED = (dir: string, result: { apps: string[]; packages: string[]; pinned: number }) =>
  `${dir} is linked: nothing to change` +
  style(
    'dim',
    ` (${plural(result.pinned, 'import')} pinned, ${plural(result.apps.length, 'app')}, ${plural(result.packages.length, 'shared package')})`,
  )

export const LINK_PROBLEMS = (problems: string[]) =>
  `Nothing linked:\n${problems.map((problem) => `  ✗ ${problem}`).join('\n')}`

export const LINK_PROBLEMS_HINT =
  'Build the missing apps into the same dist directory (or fix their imports), then run sail link again'

export const LINK_WARNINGS = (warnings: string[]) =>
  `Link warnings:\n${warnings.map((warning) => `  ! ${warning}`).join('\n')}`

// Dev console

/** Shared dependencies, in the ready box (the label of their lines) */
export const SHARED_LABEL = '_shared'

const modeOf = (app: DevApp) => (app.fleet ? `fleet ${app.fleet}` : 'isolated')

/** Every cell but a row's last padded to its column's width (a row's last cell may span the rest) */
const aligned = (rows: string[][]) => {
  const widths: number[] = []
  for (const row of rows) row.slice(0, -1).forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)))
  return rows.map((row) => row.map((cell, i) => (i < row.length - 1 ? cell.padEnd(widths[i]) : cell)))
}

/**
 * `sail dev` is ready. In a terminal, a box titled with the dev server's URL: per app its name (in its
 * label color), mode (isolated, or its shared fleet) and navigator URL, then the shared packages served.
 * Otherwise plain lines: `Mariner Dev: url`, an aligned line per app, and the shared packages.
 */
export const DEV_READY = (url: string, apps: DevApp[], shared: string[] = []) => {
  const interactive = isInteractive()
  const rows = aligned([
    ...apps.map((app) => [app.name, modeOf(app), app.navigator]),
    ...(shared.length > 0 ? [[SHARED_LABEL, shared.join(interactive ? style('dim', ' · ') : ', ')]] : []),
  ])
  if (!interactive) return [`Mariner Dev: ${url}`, ...rows.map((row) => `  ${row.join('  ')}`)].join('\n')

  const lines = rows.map(([name, ...rest]) => {
    const label = style([labelColor(name.trim()), 'bold'], name)
    return rest.length === 2 ? [label, style('dim', rest[0]), rest[1]].join('   ') : [label, ...rest].join('   ')
  })
  return renderBox(lines.join('\n'), ` Mariner dev · ${url} `, {
    rounded: true,
    contentPadding: 2,
    formatBorder: (text) => style('green', text),
  })
}

/** The dev console's keys, in the order the hint lists them */
export const SHORTCUT_KEYS = [
  { key: 'o', name: 'open' },
  { key: 'u', name: 'urls' },
  { key: 'r', name: 'restart' },
  { key: 't', name: 'types' },
  { key: 'l', name: 'request log' },
  { key: 'c', name: 'clear' },
  { key: 'q', name: 'quit' },
] as const

/** The line under the ready box: every key and what it does, in a word */
export const SHORTCUTS_HINT =
  '  ' +
  SHORTCUT_KEYS.map(({ key, name }) => `${style('bold', key)} ${style('dim', name)}`).join(style('dim', ' · ')) +
  style('dim', '   (h shows this)')

/** `h`: what each key does */
export const SHORTCUTS_HELP = (openUrl: string, requestLog: boolean) =>
  [
    style('bold', '  Shortcuts'),
    ...(
      [
        ['o', `open ${openUrl} in the browser`],
        ['u', 'show the apps and URLs again'],
        ['r', 'restart the Vite servers (picks up mariner.config changes)'],
        ['t', 'generate types (.mariner/mariner.d.ts)'],
        ['l', `turn the request log ${requestLog ? 'off' : 'on'}`],
        ['c', 'clear the screen'],
        ['q', 'quit (also Ctrl+C)'],
      ] as const
    ).map(([key, description]) => `  ${style('bold', key)}  ${style('dim', description)}`),
  ].join('\n')

export const OPENING = (url: string) => `opening ${url}`

export const OPEN_HINT = 'the dev index page; open your host page instead with --open <url> (or SAIL_OPEN)'

export const OPEN_FAILED = (url: string) => `could not open a browser (BROWSER=none?): open ${url} yourself`

export const RESTARTING = 'restarting the Vite servers...'

export const RESTARTED = (ms: number) => `restarted in ${ms} ms`

export const RESTART_FAILED = (message: string) => `restart failed: ${message}`

export const BUSY = (what: string) => `${what} is still running`

export const GENERATING_TYPES_FOR = (apps: string[]) => `generating types: ${apps.join(', ')}`

export const NO_TYPESCRIPT_APPS = 'no TypeScript apps to generate types for'

export const TYPES_FAILED = (message: string) => `type generation failed: ${message}`

export const REQUEST_LOG = (on: boolean) => `request log ${on ? 'on' : 'off'}`

export const CARGO_RAN = (ms: number) => `cargo ran in ${ms} ms`

export const CARGO_FAILED = (ms: number, reason: string) =>
  `cargo failed in ${ms} ms, useCargo() returns null: ${reason}`

export const NAVIGATOR_RELOADED = (file: string) => `${file} changed → reloading the other apps' pages`

export const SHARED_BUILT = (pkg: string, added: string[], ms: number, reload: boolean) =>
  `built ${pkg}${added.length > 0 ? ` (${added.join(', ')})` : ''} in ${ms} ms${reload ? ' → reloading pages' : ''}`

export const SHARED_FAILED = (pkg: string, message: string) => `could not build ${pkg}: ${message}`

const statusColor = (status: number) =>
  status >= 500 ? 'red' : status >= 400 ? 'yellow' : status >= 300 ? 'cyan' : 'green'

export const REQUEST_LINE = (request: { method: string; url: string; target?: string; status: number; ms: number }) =>
  `${request.method} ${request.url}${request.target ? style('dim', ` → ${request.target}`) : ''} ` +
  `${style(statusColor(request.status), String(request.status))} ${style('dim', `${request.ms} ms`)}`
