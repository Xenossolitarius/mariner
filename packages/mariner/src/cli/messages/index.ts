import path from 'node:path'
import type { SharedPackageReport, TypesReport } from '../../server/build/events'
import type { DevApp } from '../../server/dev/index-page'
import type { AppChanges } from '../live/reselect'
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

export const CARGO_QUESTION = 'How do the apps get their cargo? (an app whose mariner.config sets cargo.mode keeps it)'

/** The guided flow's cargo modes */
export const CARGO_OPTIONS = [
  { value: 'build', label: 'build', hint: 'runs once in the build, in the code (any static host)' },
  { value: 'runtime', label: 'runtime', hint: 'cargo-data.js per request on sail serve' },
  { value: 'inline', label: 'inline', hint: 'in navigator.js per request on sail serve' },
]

/** After a build: the apps whose cargo `sail serve` runs per request (`app1 (inline)`) */
export const CARGO_PER_REQUEST = (apps: string[]) =>
  `cargo per request on sail serve: ${apps.join(', ')} (a static host gives inline cargo null, and has no cargo-data.js)`

/** `sail build --ssr`: the old name of runtime cargo */
export const SSR_RENAMED = 'sail build --ssr is now sail build --cargo runtime.'

export const SSR_RENAMED_HINT =
  "--cargo runtime: sail serve runs the cargo per request for cargo-data.js (--cargo inline puts the data in navigator.js). An app's mariner.config can set cargo: { mode: 'runtime' }. The name --ssr is kept for server rendering."

export const PREVIEW_QUESTION = 'Also serve preview pages of the apps (/_preview)?'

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

const readyBox = (
  title: string,
  color: 'green' | 'cyan',
  url: string,
  navigators: string[],
  preview?: string,
  note?: string,
) => {
  if (!isInteractive()) {
    return [
      `${title}: ${url}`,
      ...navigators.map((navigator) => `  ${navigator}`),
      ...(preview ? [`  preview: ${preview}`] : []),
      ...(note ? [`  ${note}`] : []),
    ].join('\n')
  }
  const apps = navigators.map((navigator) => `  ${style('green', '➜')} ${style('bold', navigator)}`).join('\n')
  const previews = preview ? `\n\n${style('dim', 'Preview pages:')}\n  ${style('green', '➜')} ${preview}` : ''
  const notes = note ? `\n\n${style('yellow', note)}` : ''
  return renderBox(
    `${style(['green', 'bold'], url)}\n\n${style('dim', 'Navigators:')}\n${apps}${previews}${notes}`,
    ` ${title} `,
    {
      titleAlign: 'center',
      rounded: true,
      contentPadding: 2,
      formatBorder: (text) => style(color, text),
    },
  )
}

/** `preview`: the preview pages' URL (`sail serve --preview`); `overrides`: `--overrides`, signed with a secret or not */
export const SERVE_READY = (url: string, navigators: string[], preview?: string, overrides?: 'on' | 'signed') =>
  readyBox('Mariner Serve', 'cyan', url, navigators, preview, overrides && OVERRIDES_ON(overrides))

/** `sail serve --overrides`: what testers can do */
export const OVERRIDES_ON = (kind: 'on' | 'signed') =>
  kind === 'signed'
    ? 'overrides: signed only (Mariner-Release header, /_mariner/override; sail releases sign)'
    : 'overrides: on (Mariner-Release header, /_mariner/override, ?mariner=): anyone can pick any release here'

/** `SAIL_OVERRIDE_SECRET` without `--overrides` */
export const OVERRIDE_SECRET_UNUSED =
  'SAIL_OVERRIDE_SECRET is set, but overrides are off: pass --overrides to take signed overrides'

// Build and type generation progress

export const BUILDING = (apps: number, threads: number) =>
  `Building ${plural(apps, 'app')}${threads > 0 ? ` on ${plural(threads, 'thread')}` : ''}`

export const GENERATING = (apps: number, threads: number) =>
  `Generating types for ${plural(apps, 'app')}${apps > 0 ? ` on ${plural(threads, 'thread')}` : ''}`

/** The apps no thread took yet */
export const WAITING = (apps: string[]) => `waiting: ${apps.join(', ')}`

/** The apps that built, whose rows (with their linked sizes) print once the dist dir is linked */
export const BUILT_UNLINKED = (apps: string[]) => `built: ${apps.join(', ')}`

export const FAILED_IN = (ms: number) => `failed in ${formatDuration(ms)}`

/** Under a shared fleet's rows: its apps are one Vite build, so the time is the fleet's */
export const FLEET_BUILT = (fleet: string, apps: number, ms: number) =>
  `${fleet}: one Vite build for ${apps} apps · ${formatDuration(ms)}`

/** The row of the shared dependencies while they build */
export const SHARED_BUILDING = '_shared  building the shared dependencies'

/** `--types`: the declarations step's running line */
export const BUILD_TYPES_BUILDING = 'types    writing the declarations (sail check --types)'

/** `--types`: the apps that got declarations, and the apps generated only for what they import */
export const BUILD_TYPES_WRITTEN = (types: TypesReport) =>
  joinParts([
    `declarations: ${types.apps.length > 0 ? types.apps.map((app) => app.name).join(', ') : 'no TypeScript app'}`,
    types.providers.length > 0 && `built against ${types.providers.join(', ')}`,
    formatDuration(types.ms),
  ])

export const BUILD_TYPES_FAILED = (error: string) => `declarations failed: ${error}`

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

export const TYPES_WRITTEN = (file: string, apps: number, routes = 0) =>
  `${file}: ${plural(apps, 'app')}${routes > 0 ? `, ${plural(routes, 'route')} in MarinerRoutes` : ''}`

/** What wrote an app's declarations, when its navigator has `.vue` components (`.vue: golar`) */
export const VUE_DECLARATIONS = (tool: string) => `.vue: ${tool}`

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
  "For the import-map mode, build with sail build --import-map (it writes the map). A linked dir's importmap.js is the names-only map: sail link writes it"

// Link

/** The apps a link left as they are: live with the shared packages of their build (`--with-shared`) */
const leftWithShared = (ownPins: string[]) =>
  ownPins.length === 0 ? '' : `; left on the shared packages of its build: ${ownPins.join(', ')}`

export const LINKED_DIST = (
  dir: string,
  result: { apps: string[]; ownPins: string[]; packages: string[]; pinned: number; changed: string[] },
) =>
  `Linked ${dir}: ${plural(result.pinned, 'import')} pinned, ${plural(result.changed.length, 'module')} rewritten` +
  style(
    'dim',
    ` (${plural(result.apps.length, 'app')}, ${plural(result.packages.length, 'shared package')}${leftWithShared(result.ownPins)})`,
  )

export const ALREADY_LINKED = (
  dir: string,
  result: { apps: string[]; ownPins: string[]; packages: string[]; pinned: number },
) =>
  `${dir} is linked: nothing to change` +
  style(
    'dim',
    ` (${plural(result.pinned, 'import')} pinned, ${plural(result.apps.length, 'app')}, ${plural(result.packages.length, 'shared package')}${leftWithShared(result.ownPins)})`,
  )

/**
 * `sail link`/`sail map` wrote the island runtime (`previous`: the version the dir had, null: none or one
 * without a version)
 */
export const ISLAND_WRITTEN = (dir: string, version: string, file: string, previous: string | null) =>
  `Wrote ${dir}/mariner-island.js (mariner-fe ${version}${previous && previous !== version ? `, was ${previous}` : ''})` +
  style('dim', ` and ${file}: the <mariner-island> runtime`)

/** The dir kept a newer runtime than this sail's */
export const ISLAND_KEPT_NEWER = (dir: string, version: string, own: string) =>
  `Kept ${dir}/mariner-island.js from mariner-fe ${version}` + style('dim', ` (newer than this sail's ${own})`)

export const ISLAND_NOT_WRITTEN = (dir: string, reason: string) =>
  `${dir}/mariner-island.js (the <mariner-island> runtime) could not be written: ${reason}`

/** Apps of the dir built by a newer mariner-fe than its island runtime (`newest`: the newest of those) */
export const ISLAND_OLDER_THAN_APPS = (
  dir: string,
  runtime: string,
  apps: { app: string; mariner: string }[],
  newest: string,
) =>
  `${dir}/mariner-island.js is mariner-fe ${runtime}, older than what built ${apps.map(({ app, mariner }) => `${app} (${mariner})`).join(', ')}: ` +
  `run sail link with mariner-fe ${newest} or later`

/** `sail link`/`sail map --overlay`, or kept: the build's overlay */
export const OVERLAY_WRITTEN = (dir: string) =>
  `Wrote ${dir}/mariner-overlay.js` + style('dim', ' (the overlay: Alt+Shift+M or ?mariner-overlay on a page)')

/** `--no-overlay`: the overlay went */
export const OVERLAY_REMOVED = (dir: string) =>
  `Removed ${dir}/mariner-overlay.js` + style('dim', ' (the overlay is off)')

export const OVERLAY_NOT_WRITTEN = (dir: string, reason: string) =>
  `${dir}/mariner-overlay.js (the overlay) could not be written or removed: ${reason}`

export const LINK_PROBLEMS = (problems: string[]) =>
  `Nothing linked:\n${problems.map((problem) => `  ✗ ${problem}`).join('\n')}`

export const LINK_PROBLEMS_HINT =
  'Build the missing apps into the same dist directory (or fix their imports), then run sail link again'

export const LINK_WARNINGS = (warnings: string[]) =>
  `Link warnings:\n${warnings.map((warning) => `  ! ${warning}`).join('\n')}`

// Dev console

/** Shared dependencies, in the ready box (the label of their lines) */
export const SHARED_LABEL = '_shared'

/** The preview pages, in the ready box */
export const PREVIEW_LABEL = '_preview'

const modeOf = (app: Pick<DevApp, 'fleet'>) => (app.fleet ? `fleet ${app.fleet}` : 'isolated')

/** Every cell but a row's last padded to its column's width (a row's last cell may span the rest) */
const aligned = (rows: string[][]) => {
  const widths: number[] = []
  for (const row of rows) row.slice(0, -1).forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)))
  return rows.map((row) => row.map((cell, i) => (i < row.length - 1 ? cell.padEnd(widths[i]) : cell)))
}

/**
 * `sail dev` is ready. In a terminal, a box titled with the dev server's URL: per app its name (in its
 * label color), mode (isolated, or its shared fleet) and navigator URL, then the shared packages served
 * and the preview pages' path. Otherwise plain lines: `Mariner Dev: url`, an aligned line per app, the
 * shared packages and the previews.
 */
export const DEV_READY = (url: string, apps: DevApp[], shared: string[] = [], preview?: string) => {
  const interactive = isInteractive()
  const previewPath = preview?.startsWith(url) ? preview.slice(url.length) : preview
  const rows = aligned([
    ...apps.map((app) => [app.name, modeOf(app), app.navigator]),
    ...(shared.length > 0 ? [[SHARED_LABEL, shared.join(interactive ? style('dim', ' · ') : ', ')]] : []),
    ...(previewPath && apps.length > 0
      ? [[PREVIEW_LABEL, `${previewPath}${interactive ? style('dim', '/{app}') : ''}`]]
      : []),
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
        ['r', 'restart: find the apps again (new, removed, fleet.config.json) and reload their configs'],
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

/** What a restart changed in the apps it runs: one line each */
export const APP_CHANGES = ({ added, removed, moved }: AppChanges) => [
  ...added.map((app) => `added ${app.name} (${modeOf(app)}) ${app.navigator}`),
  ...removed.map((app) => `removed ${app.name}`),
  ...moved.map(({ name, from, to }) => `${name}: ${modeOf({ fleet: from })} → ${modeOf({ fleet: to })}`),
]

export const RESTART_APPS_GONE = (names: string[]) =>
  `${list(names)} ${names.length === 1 ? 'is' : 'are'} no longer in the workspace: not run`

export const RESTART_NO_FLEET = (fleet: string, fleets: string[]) =>
  `fleet.config.json has no fleet ${fleet} now (fleets: ${list(fleets)}): quit and start sail dev with another`

export const RESTART_NO_APPS =
  'none of the apps sail dev runs is left in the workspace: quit and start sail dev with others'

export const BUSY = (what: string) => `${what} is still running`

export const GENERATING_TYPES_FOR = (apps: string[]) => `generating types: ${apps.join(', ')}`

export const NO_TYPESCRIPT_APPS = 'no TypeScript apps to generate types for'

export const TYPES_FAILED = (message: string) => `type generation failed: ${message}`

/** The line that says what went wrong (Rolldown's `Build failed with 1 error:` comes first; its code frame after) */
const firstErrorLine = (error: string) =>
  error
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line && !/^Build failed with \d+ errors?:?$/.test(line)) ?? error

/** `sail dev` generated types: the file, and the apps when the line is not labeled with the one app */
export const TYPES_UPDATED = (file: string, ms: number, apps?: string[]) =>
  `${file} updated in ${ms} ms${apps && apps.length > 0 ? `: ${apps.join(', ')}` : ''}`

/** An app whose types could not be generated: its block in the file stays as it was */
export const TYPES_KEPT = (error: string, app?: string) =>
  `${app ? `${app}: ` : ''}types not generated, the last ones kept: ${firstErrorLine(error)}`

export const TYPES_CHANGED = (file: string) => `${file} changed → `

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

// Release options (sail promote --canary, sail link --prune): the rest of the releases' messages are in releases.ts

export const INVALID_SHARE = 'A canary share is a percentage from 0 to 100 (0 stops the canary).'

export const INVALID_KEEP = 'Keep is a whole number of releases per app, from 1.'

export const INVALID_GRACE = 'A grace period is a duration such as 7d, 12h, 30m or 0.'

export const PRUNE_OPTIONS_WITHOUT_PRUNE = '--keep, --grace, --dry-run and --json go with --prune'

export const PRUNE_OPTIONS_HINT = 'sail link --prune --dry-run lists what a prune would delete'
