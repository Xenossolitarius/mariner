import { joinParts, plural } from '../progress/format'
import type { SsrCachePolicy } from '../../config/ssr'
import type { DoctorGroup, DoctorStatus } from '../doctor/types'

/*
 * What `sail doctor` prints: each check's title (what it found), details and fix. A module of its own
 * (not ../messages/index.ts): only the doctor's lazy chunk loads it.
 */

export const GROUP_TITLES: Record<DoctorGroup, string> = {
  environment: 'Environment',
  workspace: 'Workspace',
  shared: 'Shared dependencies',
  dev: 'Dev server',
  types: 'Types',
  build: 'Build',
}

/** Plain output: a check's status as a word */
export const STATUS_WORDS: Record<DoctorStatus, string> = { ok: 'ok', warn: 'warn', fail: 'fail', skip: 'skip' }

export const FIX = (fix: string) => `fix: ${fix}`

export const DOCTOR_DONE = (totals: Record<DoctorStatus, number>) =>
  totals.fail > 0
    ? joinParts([plural(totals.fail, 'problem'), totals.warn > 0 && plural(totals.warn, 'warning')])
    : joinParts(['No problems', totals.warn > 0 && plural(totals.warn, 'warning')])

// Environment

export const NODE_OK = (version: string, range: string) => `Node ${version} (mariner-fe needs ${range})`

export const NODE_FAIL = (version: string, range: string) => `Node ${version}: mariner-fe needs ${range}`

export const NODE_FIX = 'Switch to a Node.js version in that range (with nvm: nvm install 24)'

export const NODE_UNKNOWN = (version: string) => `Node ${version}`

export const TS_NONE = 'No TypeScript navigators: nothing for sail generate'

export const TS_OK = (versions: string[], apps: number) =>
  `TypeScript ${versions.join(', ')} for ${plural(apps, 'TypeScript app')}`

export const TS_PROBLEMS = 'TypeScript apps that sail generate cannot make types for'

export const TS_MISSING = (app: string, folder: string) => `${app}: no TypeScript installed (${folder})`

export const TS_OLD = (app: string, version: string, range: string) =>
  `${app}: TypeScript ${version}, sail generate needs ${range}`

export const TS_FIX = (add: string) =>
  `Install TypeScript in those apps (${add}): sail generate runs each app's own; dev and build do not need it`

// Workspace

export const NO_APPS = (cwd: string) => `No apps: no mariner.config.ts (or .js) under ${cwd}`

export const NO_APPS_FIX = 'Run sail doctor in the workspace root, or create an app: sail create <name>'

export const APPS_OK = (names: string[]) => `${plural(names.length, 'app')}: ${names.join(', ')}`

export const CONFIGS_OK = 'Every mariner.config loads'

export const CONFIGS_FAIL = 'mariner.config files that fail to load'

export const CONFIG_ERROR = (folder: string, file: string, error: string) => `${folder}/${file}: ${error}`

export const CONFIGS_FIX = 'Fix them: sail dev, build and generate load every config and stop at one that fails'

export const NAVIGATORS_OK = 'Every app has a navigator'

export const NAVIGATORS_WARN = 'Apps without a navigator (every command skips them)'

export const NO_NAVIGATOR = (app: string, folder: string) => `${app}: no navigator.ts or navigator.js in ${folder}`

export const NAVIGATORS_FIX = 'Add a navigator.ts (or .js) that exports the app, or remove the mariner.config'

export const NAMES_OK = 'Every app has its own name'

export const NAMES_FAIL = 'Apps with the same name (one URL, /{name}/navigator.js, for both)'

export const SAME_NAME = (name: string, folders: string[]) => `${name}: ${folders.join(', ')}`

export const NAMES_FIX = 'Give each app its own mariner name in its mariner.config'

export const NAMES_RESERVED = (names: string[]) =>
  `Apps named like a URL segment of Mariner's own (${names.map((name) => `/${name}/`).join(', ')})`

export const RESERVED_NAME = (name: string, folder: string) => `${name}: ${folder}`

export const NAMES_RESERVED_FIX = (names: string[]) =>
  `Rename them in their mariner.config: ${names.join(', ')} are the URLs of shared packages, shared fleets and preview pages`

export const FLEET_NONE = 'No fleet.config.ts, .js or .json: every app runs on its own'

export const FLEET_OK = (fleets: string[], file: string) =>
  `${file}: ${plural(fleets.length, 'fleet')}${fleets.length > 0 ? ` (${fleets.join(', ')})` : ''}`

export const FLEET_FIX =
  'Each fleet is { "apps": [...], "mode": "shared" | "isolated" }, or a list of app names; until then sail ignores the file'

export const FLEET_STOPS_FIX = 'Correct the file: until then sail stops, since its settings say what a command does'

/** An option the config sets; `variable`: the one that wins over it */
export const SETTING_FROM_FILE = (name: string, value: string, variable?: { name: string; value: string }) =>
  variable ? `${name}: ${variable.value} (${variable.name}; the file says ${value})` : `${name}: ${value}`

/** A variable set for an option the config leaves out; a secret without its value */
export const SETTING_FROM_ENV = (name: string, value?: string) =>
  value === undefined ? `${name} is set` : `${name}: ${value}`

export const DEFAULTS_OF_APPS = (options: string[]) => `defaults of every app: ${options.join(', ')}`

export const DEFAULTS_OF_FLEET = (fleet: string, apps: string[], options: string[]) =>
  `defaults of ${fleet} (${apps.join(', ')}): ${options.join(', ')}`

export const SETTINGS_NONE = "No settings: each option's default"

export const SETTINGS_OK = (fromFile: number, file: string | undefined, fromEnv: number) =>
  `Settings: ${[
    ...(file === undefined ? [] : [`${fromFile} from ${file}`]),
    ...(fromEnv > 0 || file === undefined ? [`${fromEnv} from the environment`] : []),
  ].join(', ')} (a flag wins over both)`

export const FLEET_OPTIONS_OK = 'No app option or fleet default goes unused'

export const FLEET_OPTIONS_WARN = 'Options that have no effect'

export const FLEET_IGNORES = (app: string, fleet: string, options: string[]) =>
  `${app}: ${options.join(', ')} in its mariner.config, while the shared fleet ${fleet} runs it`

export const FLEET_SECOND_DEFAULTS = (app: string, first: string, others: string[]) =>
  `${app}: the defaults of ${others.join(', ')} (it takes those of ${first}, the first fleet that lists it)`

export const FLEET_OPTIONS_FIX =
  "A shared fleet's one Vite takes such options from the fleet's defaults in the fleet config; an app takes one fleet's defaults"

export const FLEET_APPS_OK = 'Every fleet names apps of the workspace'

export const FLEET_APPS_WARN = 'Fleets that name apps the workspace does not have'

export const FLEET_APPS_FIX = 'Correct the names in the fleet config, or remove the apps that are gone'

export const VITE_OK = (versions: string[], range: string) => `Vite ${versions.join(', ')} (mariner-fe needs ${range})`

export const VITE_FAIL = (range: string) => `Apps without a Vite that mariner-fe takes (${range})`

export const VITE_MISSING = (app: string) => `${app}: no vite installed`

export const VITE_WRONG = (app: string, version: string) => `${app}: vite ${version}`

export const VITE_FIX = (add: string) => `Install a Vite the range takes in each (${add})`

// Shared dependencies

export const SHARED_NONE = 'No app shares a dependency (each bundles its own)'

export const SHARED_INSTALLED_OK = (packages: string[]) => `Shared and installed: ${packages.join(', ')}`

export const SHARED_INSTALLED_WARN = 'Shared packages that are not installed for their app'

export const SHARED_MISSING = (app: string, name: string) => `${app} shares ${name}, which is not installed for it`

export const SHARED_INSTALLED_FIX = (add: string) =>
  `Add it to the app's dependencies and install (${add}), or take it out of shared`

export const RANGES_OK = (packages: string[]) => `Every app accepts the version shared: ${packages.join(', ')}`

export const RANGES_WARN = 'Apps whose declared range does not accept the version shared (sail build warns too)'

export const RANGES_FIX = 'Install one version every range accepts, or widen the ranges'

// Dev server

export const PORT_OK = (port: number, hostname: string) => `Port ${port} on ${hostname} is free`

export const PORT_BUSY = (port: number, hostname: string) => `Port ${port} on ${hostname} is in use`

export const PORT_FIX =
  'Stop what listens there, or pass another: sail dev --port <port> (SAIL_PORT); in a terminal sail dev offers the next free one'

export const NO_HMR = 'No apps: no HMR ports to check'

export const HMR_OK = (first: number, last: number) =>
  first === last ? `HMR port ${first} is free` : `HMR ports ${first}–${last} are free`

export const HMR_BUSY = (ports: number[]) => `HMR ports in use: ${ports.join(', ')}`

/** What the HMR ports were counted for: one per Vite server */
export const HMR_SERVERS = (servers: number, remembered: boolean, fleet?: string) =>
  `${plural(servers, 'Vite server')} ${remembered ? "for sail dev's last selection" : 'for every app (sail dev --all)'}${fleet ? `, fleet ${fleet}'s apps on one` : ''}`

export const HMR_FIX =
  'Stop what listens there, or move the whole block with another dev port (each port has its own 100 HMR ports)'

export const CERT_NONE = 'No HTTPS certificate yet (sail dev --https makes one)'

export const CERT_OK = (date: string) => `HTTPS certificate valid until ${date}`

export const CERT_RENEWS = (date: string, expired: boolean) =>
  `HTTPS certificate ${expired ? 'expired' : 'expires'} on ${date}: sail dev --https makes a new one`

export const CERT_BROKEN = (file: string) => `${file} holds no certificate: sail dev --https makes a new one`

export const HOST_NONE = (file: string) => `No ${file}: preview pages show the apps on a plain page`

export const HOST_OK = (file: string) => `${file}: preview pages show the apps in it, at <!-- mariner -->`

export const HOST_NO_PLACEHOLDER = (file: string) =>
  `${file} has no <!-- mariner --> placeholder: preview pages put the apps at the end of <body>`

export const HOST_FIX = "Put <!-- mariner --> where the apps go, in the page's main content"

// Types

export const TYPES_NONE = 'No TypeScript navigators: no types to generate'

export const TYPES_MISSING = (file: string) => `No ${file}: navigator: imports have no types`

export const TYPES_STALE = (file: string) => `${file} is out of date`

export const TYPES_NEWER = (app: string, file: string) => `${app}: ${file} changed after it`

export const TYPES_NOT_IN = (app: string) => `${app}: not in it`

export const TYPES_GONE = (app: string) => `${app}: no such app any more`

export const TYPES_OK = (file: string, apps: number) => `${file}: ${plural(apps, 'app')}, up to date`

export const TYPES_FIX = 'sail generate --all (sail dev keeps them current as navigators change; t generates them all)'

// Build

export const BUILD_NONE = (dir: string) => `No build in ${dir}`

export const BUILD_NO_APPS = (dir: string) => `No built apps in ${dir}`

export const LINKS_OK = (dir: string, apps: number, pinned: number) =>
  `${dir}: ${plural(apps, 'built app')}, linked to _shared (${plural(pinned, 'import')} pinned)`

export const LINKS_STALE = (dir: string) => `${dir} is not linked: these files would change`

export const LINKS_FIX = 'sail link (after copying builds into one dist dir; sail build links what it builds)'

export const LINKS_POINTER_OK = (dir: string, apps: number) =>
  `${dir}: ${plural(apps, 'built app')}, import-map mode (pointers)`

export const LINKS_POINTER_PINNED = (dir: string) => `${dir}: an --import-map build with linked code in it`

export const LINKS_POINTER_FIX = 'sail build --all --import-map, into a clean dist dir'

export const LINKS_MIXED = (dir: string) => `${dir} mixes linked builds and --import-map builds`

export const LINKS_MIXED_PINNED = (names: string[]) => `linked: ${names.join(', ')}`

export const LINKS_MIXED_POINTER = (names: string[]) => `--import-map: ${names.join(', ')}`

export const LINKS_MIXED_FIX = 'sail link (to link them all), or build them all with --import-map'

export const LINKS_MISSING = (dir: string) => `${dir}: pages would load modules it does not have`

export const LINKS_MISSING_FIX = 'Build the missing apps into the same dist dir (sail build links them)'

export const LINKS_UNREADABLE = (dir: string) => `${dir}: cannot read its built code`

export const LINKS_REBUILD_FIX = 'sail build --all'

export const MAP_MISSING = (dir: string, apps: number) =>
  `${dir}: ${plural(apps, 'built app')}, no import map (optional: pages load the pointers)`

export const MAP_NOT_NEEDED = (dir: string) =>
  `${dir}: linked, no importmap.js (optional: sail link writes the names-only one)`

export const MAP_UNUSED = (file: string) => `${file}: an --import-map build's map, which linked code does not read`

export const MAP_UNUSED_FIX =
  'sail link (it replaces it with the names-only importmap.js), or build with sail build --all --import-map'

export const MAP_NAMES_OK = (file: string, apps: number) => `${file}: the names-only map, naming ${plural(apps, 'app')}`

/** The map was built with `--overrides`: said under its line */
export const MAP_TAKES_OVERRIDES =
  'it takes ?mariner= overrides (built with --overrides): anyone can pick any release the dir keeps; sail link --no-overrides turns them off'

/** The map was built with `--overlay`: said under its line */
export const MAP_HAS_OVERLAY =
  'it has the overlay (built with --overlay): Alt+Shift+M or ?mariner-overlay on any page shows errors, measures and releases; sail link --no-overlay takes it off'

/** The dir's island runtime: its version and content-hashed copy */
export const ISLAND_OK = (file: string, version: string, hashed: string) =>
  `${file}: mariner-fe ${version} (${hashed}, immutable)`

/** A dir with no island runtime, or one before 3.0 (no record) */
export const ISLAND_MISSING = (file: string) => `${file} (the <mariner-island> runtime) is missing or has no record`

/** The record names a copy the dir lacks */
export const ISLAND_COPY_MISSING = (file: string, hashed: string) => `${file} names ${hashed}, which is not there`

/** Apps built by a newer mariner-fe than the dir's runtime */
export const ISLAND_OLDER = (file: string, version: string) =>
  `${file} is mariner-fe ${version}, older than what built some apps`

export const ISLAND_NEWER_APP = (app: string, version: string) => `${app}: built by mariner-fe ${version}`

export const ISLAND_FIX = 'sail link (with the newest mariner-fe the apps were built by) writes the newest runtime'

export const MAP_NAMES_STALE = (file: string) => `${file} (the names-only map) is out of date`

export const MAP_NAMES_FIX = 'sail link (sail build writes it too)'

export const MAP_NAMES_IN_POINTER_DIR = (file: string) =>
  `${file} is a linked build's names-only map, in an --import-map dir`

// Cargo

export const CARGO_NONE = (dir: string) => `${dir}: no app gets its cargo per request (cargo mode build: in its code)`

export const CARGO_PER_REQUEST = (dir: string, apps: string[]) =>
  `${dir}: sail serve runs the cargo of ${apps.join(', ')} per request (on a static host inline cargo is null and there is no cargo-data.js)`

export const CARGO_PROBLEMS = 'Cargo that cannot be delivered as configured or built'

export const CARGO_CONFIG_PROBLEM = (folder: string, configFile: string, problem: string) =>
  `${folder}/${configFile}: ${problem}`

export const CARGO_FILE_MISSING = (app: string, mode: string) =>
  `${app}: built with ${mode} cargo, but its built cargo (cargo.mjs) is missing (sail serve has nothing to run)`

export const CARGO_LINE_MISSING = (app: string) =>
  `${app}: built with inline cargo, but its navigator.js does not start with the cargo line (changed after the build?)`

export const CARGO_FIX = "cargo: { mode: 'build' | 'runtime' | 'inline' | 'page' } in mariner.config, then sail build"

export const CARGO_FROM_PAGE = (apps: string[]) =>
  `cargo from the page: ${apps.join(', ')} (a render call's cargo, or the script the backend embeds; else null)`

export const CARGO_ONLY_FROM_PAGE = (dir: string, apps: string[]) => `${dir}: ${CARGO_FROM_PAGE(apps)}`

export const CARGO_PAGE_SAMPLE = (app: string) =>
  `${app}: its cargo.ts is sample data for sail dev only (cargo mode page: never built)`

// Server rendering

export const SSR_NONE = 'No app renders on the server (ssr: true in its mariner.config)'

export const SSR_OK = (apps: string[], dir: string, built: number) =>
  `${apps.join(', ')} ${apps.length === 1 ? 'renders' : 'render'} on the server (ssr: true, experimental)${built > 0 ? `: ${dir} has ${built === apps.length ? (built === 1 ? 'its' : 'their') : `${built} of their`} server ${apps.length === 1 ? 'module' : 'modules'}` : ''}`

export const SSR_PROBLEMS = 'Apps with ssr: true whose server module cannot be built'

export const SSR_CONFIG_PROBLEM = (folder: string, configFile: string, problem: string) =>
  `${folder}/${configFile}: ${problem}`

export const SSR_IMPORT_NOT_SSR = (app: string, file: string, other: string) =>
  `${app}: ${file} imports "navigator:${other}", and ${other} has no ssr: true: its renders load ${other}'s server module, which is not built (they fail, the islands mount in the browser)`

export const SSR_IMPORT_EXPORT_ALL = (app: string, file: string, other: string) =>
  `${app}: ${file} has export * from "navigator:${other}", which a server module cannot have (sail build fails it): re-export the names one by one`

export const SSR_IMPORT_FIX = (apps: string[]) =>
  `give ${apps.join(', ')} ssr: true, or drop ${apps.length === 1 ? 'its import' : 'their imports'} from the apps with ssr: true`

export const SSR_EXPORT_ALL_FIX = 'export { a, b } from "navigator:…" in place of export * from it'

/** An app with `ssr: true` importing another: what its renders load (`bundled`: its shared fleet's, in its code) */
export const SSR_IMPORTS = (app: string, loaded: string[], bundled: string[]) =>
  `${app} imports ${[
    ...(loaded.length > 0
      ? [`${loaded.join(', ')} (${loaded.length === 1 ? 'its server module' : 'their server modules'} loaded with it)`]
      : []),
    ...(bundled.length > 0 ? [`${bundled.join(', ')} (in its shared fleet: bundled into its server module)`] : []),
  ].join(' and ')}`

/** An app with `ssr: true` importing an app this workspace does not have */
export const SSR_IMPORT_ELSEWHERE = (app: string, others: string[]) =>
  `${app} imports ${others.map((other) => `navigator:${other}`).join(', ')}, not in this workspace: the dist dir the render service reads needs ${others.length === 1 ? 'its' : 'their'} server ${others.length === 1 ? 'module' : 'modules'}`

export const SSR_CONFIG_FIX = 'set ssr to true, false or { cache, prerender }'

/** An app with `ssr: true` whose framework renders on the server with a package it has not installed */
export const SSR_RENDERER_MISSING = (app: string, folder: string, framework: string, renderer: string) =>
  `${app} (${folder}): a ${framework} app with ssr: true, and ${renderer} is not installed: its server module renders with it (sail build cannot resolve it)`

export const SSR_RENDERER_FIX = (renderer: string, folders: string[], install: string) =>
  `install ${renderer} in ${folders.join(', ')} (${install})`

export const SSR_SVELTE_OLD = (app: string, folder: string, version: string, needed: string) =>
  `${app} (${folder}): a Svelte app with ssr: true on svelte ${version}: its server render and hydration need ${needed} or later ($props.id() and render()'s idPrefix: the ids hydration finds)`

export const SSR_SVELTE_FIX = (folders: string[], install: string) =>
  `upgrade svelte in ${folders.join(', ')} (${install})`

export const SSR_SOLID_OLD = (app: string, folder: string, version: string) =>
  `${app} (${folder}): a Solid app with ssr: true on solid-js ${version}: mariner-fe/navigator/solid is for Solid 2 (solid-js and @solidjs/web 2)`

export const SSR_SOLID_FIX = (folders: string[], install: string) =>
  `upgrade Solid in ${folders.join(', ')} (${install})`

export const SSR_SOLID_PLUGIN = (app: string, folder: string) =>
  `${app} (${folder}): a Solid app with ssr: true whose @solidjs/vite-plugin is made without { ssr: true }: its components compile without hydration keys, so every island is rendered again in the browser`

export const SSR_SOLID_PLUGIN_FIX = 'solid({ ssr: true }) in its mariner.config'

export const SSR_UNBUILT = (dir: string, apps: string[]) =>
  `${dir} has ${apps.join(', ')} built without ${apps.length === 1 ? 'its' : 'their'} server ${apps.length === 1 ? 'module' : 'modules'}: built before ssr: true (sail serve --render cannot render ${apps.length === 1 ? 'it' : 'them'})`

export const SSR_UNBUILT_FIX = (apps: string[]) => `sail build -n ${apps.join(',')}`

/** An app whose islands' renders the render service keeps (`ssr: { cache }`), with what they vary on */
export const SSR_CACHED = (app: string, policy: SsrCachePolicy) => {
  const headers = policy.vary?.headers ?? []
  const cookies = policy.vary?.cookies ?? []
  const per = [
    ...(headers.length > 0 ? [`the ${headers.length === 1 ? 'header' : 'headers'} ${headers.join(', ')}`] : []),
    ...(cookies.length > 0 ? [`the ${cookies.length === 1 ? 'cookie' : 'cookies'} ${cookies.join(', ')}`] : []),
  ]
  return `${app}: its islands' renders kept ${policy.maxAge} s by the render service (ssr.cache)${per.length > 0 ? `, per ${per.join(' and ')}` : ''}`
}

export const SSR_CACHE_STALE = (dir: string, apps: string[]) =>
  `${dir} has ${apps.join(', ')} built with another ssr.cache than ${apps.length === 1 ? 'its config says' : 'their configs say'} (the render service keeps ${apps.length === 1 ? 'its' : 'their'} renders as built)`

// The cache store (sail serve --cache-store, SAIL_CACHE_STORE)

export const CACHE_STORE_NONE = (keeping: string[]) =>
  keeping.length > 0
    ? `No cache store (serve.cacheStore, SAIL_CACHE_STORE): each sail serve process keeps ${keeping.join(', ')}'s renders apart`
    : 'No cache store (serve.cacheStore, SAIL_CACHE_STORE)'

export const CACHE_STORE_BAD = 'The cache store (serve.cacheStore, SAIL_CACHE_STORE) cannot be used'

export const CACHE_STORE_BAD_FIX =
  'set SAIL_CACHE_STORE to redis://host:port (Redis), or fs:<dir> or a path (a directory)'

export const CACHE_STORE_MISSING = (spec: string, packages: string[]) =>
  `Cache store ${spec}: ${packages.join(' and ')} ${packages.length === 1 ? 'is' : 'are'} not installed next to mariner-fe (sail serve --cache-store fails at start)`

export const CACHE_STORE_INSTALL = (packages: string[], install: string) =>
  `install ${packages.join(' and ')} next to mariner-fe (${install})`

export const CACHE_STORE_RANGE = (version: string, range: string) =>
  `unstorage ${version} is outside mariner-fe's range ${range}`

export const CACHE_STORE_UNREACHABLE = (spec: string) =>
  `Cache store ${spec}: nothing answers there (sail serve renders without it until it does)`

export const CACHE_STORE_UNREACHABLE_FIX = 'start Redis, or point SAIL_CACHE_STORE at the one that runs'

export const CACHE_STORE_UNUSED = (spec: string) =>
  `Cache store ${spec}: no app keeps its renders (ssr: { cache } in its mariner.config), so the store gets nothing`

export const CACHE_STORE_UNUSED_FIX = 'give the apps whose renders may be kept ssr: { cache: { maxAge, vary } }'

export const CACHE_STORE_OK = (spec: string, version: string, keeping: string[]) =>
  `Cache store ${spec} (unstorage ${version}): ${keeping.join(', ')}'s renders shared between processes`

// Releases

export const RELEASES_NONE = (dir: string) => `${dir}: no releases (sail build records one per app)`

export const RELEASES_OK = (
  dir: string,
  releases: number,
  apps: number,
  canaries: string[],
  shared: { releases: number; packages: number } = { releases: 0, packages: 0 },
) =>
  `${dir}: ${plural(releases, 'release')} of ${plural(apps, 'app')}` +
  (shared.packages > 0
    ? `, ${plural(shared.releases, 'release')} of ${plural(shared.packages, 'shared package')}`
    : '') +
  (canaries.length > 0 ? `, canary ${canaries.join(', ')}` : '')

export const RELEASES_PROBLEMS = (dir: string) => `${dir}: releases that cannot go live, or an index out of date`

export const RELEASES_INDEX_STALE = '_releases/mariner-releases.json does not match the records (a merged dir)'

export const RELEASES_LIVE_UNRECORDED = (app: string, id: string) => `${app}: live release ${id} has no record`

export const RELEASES_FILES_MISSING = (app: string, id: string, files: string[]) =>
  `${app}@${id}: ${plural(files.length, 'file')} missing (${files.slice(0, 2).join(', ')}${files.length > 2 ? ', …' : ''})`

export const RELEASES_SHARED_FILES_MISSING = (pkg: string, id: string, files: string[]) =>
  `${pkg} ${id}: ${plural(files.length, 'file')} missing (${files.slice(0, 2).join(', ')}${files.length > 2 ? ', …' : ''})`

export const RELEASES_OWN_PINS = (app: string, id: string, shared: string[]) =>
  `${app}: ${id} runs with the shared packages of its build${shared.length > 0 ? ` (${shared.join(', ')})` : ''}, its own copy of each on a page`

export const RELEASES_OWN_PINS_TITLE = (dir: string) =>
  `${dir}: an app runs its own shared packages (sail rollback --with-shared)`

export const RELEASES_OWN_PINS_FIX =
  'When that is no longer needed: sail promote <app> <id> (without --with-shared) links it to the shared packages of the dir'

export const RELEASES_CANARY_MISSING = (app: string, id: string) =>
  `${app}: its canary names ${id}, which it does not have`

export const RELEASES_FIX =
  'sail link (indexes a merged dir); copy missing files back, or let sail link --prune remove releases nothing keeps'

export const EXPORTS_UNRECORDED = (dir: string) =>
  `${dir}: no app records its imports of the others (built before sail check: build again)`

export const EXPORTS_OK = (dir: string, pairs: number) =>
  `${dir}: every import of another app's navigator is exported (${plural(pairs, 'pair')})`

export const EXPORTS_PROBLEMS = (dir: string, count: number) =>
  `${dir}: ${plural(count, 'import')} of another app's navigator not exported`

export const EXPORTS_PROBLEM = (consumer: string, missing: string[], provider: string, target: string) =>
  `${consumer} imports ${missing.join(', ')} from navigator:${provider}, which ${target} does not export`

export const EXPORTS_FIX = 'sail check lists them; export the names again, or rebuild the importing apps without them'

export const MAP_STALE = (file: string) => `${file} is out of date`

export const MAP_LACKS = (app: string) => `${app}: not in it`

export const MAP_OLDER = (app: string) => `${app}: built after it`

export const MAP_OK = (dir: string, apps: number) => `${dir}: ${plural(apps, 'built app')}, import map up to date`

export const MAP_FIX = 'sail map (sail build --import-map writes it too)'
