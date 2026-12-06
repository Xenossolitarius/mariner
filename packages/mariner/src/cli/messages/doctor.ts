import { joinParts, plural } from '../progress/format'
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

export const DEFINE_OK = 'Every mariner.config uses defineMarinerConfig()'

export const DEFINE_FAIL =
  "mariner.config without defineMarinerConfig(): a build drops the navigator's exports (an empty entry)"

export const NO_DEFINE = (app: string, folder: string, file: string) => `${app}: ${folder}/${file}`

export const DEFINE_FIX = "Wrap the config: export default defineMarinerConfig({ … }), imported from 'mariner-fe'"

export const FLEET_NONE = 'No fleet.config.json: every app runs on its own'

export const FLEET_OK = (fleets: string[]) =>
  `fleet.config.json: ${plural(fleets.length, 'fleet')} (${fleets.join(', ')})`

export const FLEET_FIX =
  'Each fleet is { "apps": [...], "mode": "shared" | "isolated" }, or a list of app names; until then sail ignores the file'

export const FLEET_APPS_OK = 'Every fleet names apps of the workspace'

export const FLEET_APPS_WARN = 'Fleets that name apps the workspace does not have'

export const FLEET_APPS_FIX = 'Correct the names in fleet.config.json, or remove the apps that are gone'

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

export const HMR_FIX =
  'Stop what listens there, or move the whole block with another dev port (each port has its own 100 HMR ports)'

export const CERT_NONE = 'No HTTPS certificate yet (sail dev --https makes one)'

export const CERT_OK = (date: string) => `HTTPS certificate valid until ${date}`

export const CERT_RENEWS = (date: string) => `HTTPS certificate expired on ${date}: sail dev --https makes a new one`

export const CERT_STUCK = (date: string) => `HTTPS certificate expired on ${date}, and sail dev --https still uses it`

export const CERT_BROKEN = (file: string) => `${file} holds no certificate`

export const CERT_FIX = (file: string) => `Delete ${file}: sail dev --https makes a new one`

// Types

export const TYPES_NONE = 'No TypeScript navigators: no types to generate'

export const TYPES_MISSING = (file: string) => `No ${file}: navigator: imports have no types`

export const TYPES_STALE = (file: string) => `${file} is out of date`

export const TYPES_NEWER = (app: string, file: string) => `${app}: ${file} changed after it`

export const TYPES_NOT_IN = (app: string) => `${app}: not in it`

export const TYPES_GONE = (app: string) => `${app}: no such app any more`

export const TYPES_OK = (file: string, apps: number) => `${file}: ${plural(apps, 'app')}, up to date`

export const TYPES_FIX = 'sail generate --all (in sail dev, press t)'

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

export const MAP_NOT_NEEDED = (dir: string) => `${dir}: linked, no import map needed`

export const MAP_UNUSED = (file: string) => `${file}: linked code does not read it`

export const MAP_UNUSED_FIX = 'Remove it (sail link does), or build with sail build --all --import-map'

export const MAP_STALE = (file: string) => `${file} is out of date`

export const MAP_LACKS = (app: string) => `${app}: not in it`

export const MAP_OLDER = (app: string) => `${app}: built after it`

export const MAP_OK = (dir: string, apps: number) => `${dir}: ${plural(apps, 'built app')}, import map up to date`

export const MAP_FIX = 'sail map (sail build --import-map writes it too)'
