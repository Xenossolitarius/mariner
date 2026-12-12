import type { CargoMode } from '../../config/cargo'
import { FILES } from '../../constants'
import { LIGHTHOUSE_PACKAGE, LIGHTHOUSE_SPECIFIER } from '../../lighthouse/exports'
import { HELM_SPECIFIER } from '../../helm/exports'
import type { AppManifest } from '../build/manifest'
import { routeNotes } from '../helm/tables'
import type { HelmRoutes } from '../helm/types'
import type { OverlayReleases } from '../../preview/shared'
import type { ReleaseRecord } from '../releases/types'
import type { SharedPackageBuild } from '../shared/types'
import { NONCE_LINES, trustedScriptLines } from '../utils/csp'
import { MAP_TYPE_LINES } from '../utils/import-map-type'
import type { IslandNote } from '../island-record'
import type { PageBeacons } from '../lighthouse/page-beacons'
import { OVERLAY_MARKER, overlaySetup } from './overlay'

export { type IslandNote, islandNoteOf, type IslandRecord, islandRecordOf } from '../island-record'

// The import map scripts and what reads them, with no runtime imports of Node: the serve handler (which
// runs outside Node too) writes them per request, the build and the release commands write them to dist

/**
 * The first line of the names-only `importmap.js` a linked build writes: how `sail link`, `sail build`, `sail
 * doctor` and `sail map` tell it from the full map of an `--import-map` build
 */
export const NAMES_ONLY_MARKER = '// mariner-import-map: names-only'

/** The source is the names-only import map of a linked dir (its first line says so) */
export const isNamesOnlyImportMap = (source: string) => source.split('\n', 1)[0].trim() === NAMES_ONLY_MARKER

/**
 * Each app's releases, for an override on the page (`?mariner=app1@pr-123`): app → id → the release's entry
 * module (relative to the app's dir), with its integrity when the map checks integrity
 */
export type ReleaseEntries = Record<string, Record<string, string | [entry: string, integrity: string]>>

/**
 * What `?mariner=` maps an inline cargo release to: its stable `navigator.js` (where `sail serve` puts the
 * request's data, never in a hashed module) with the override in the URL, which `sail serve` takes as it takes
 * the `Mariner-Release` header. No integrity: the module changes per request
 */
export const inlineReleaseEntry = (app: string, id: string) =>
  `${FILES.navigator}.js?${OVERRIDE_PARAMETER}=${encodeURIComponent(app)}@${encodeURIComponent(id)}`

/**
 * The releases there are, as the import maps carry them (entry module, and its integrity with `integrity`; an
 * inline cargo release: `navigator.js` with the override in its URL, {@link inlineReleaseEntry})
 */
export const releaseEntriesOf = (records: Map<string, ReleaseRecord[]>, integrity = false): ReleaseEntries => {
  const entries: ReleaseEntries = {}
  for (const [app, list] of records) {
    entries[app] = Object.fromEntries(
      list.map(({ id, manifest }) => {
        if (manifest.cargo === 'inline') return [id, inlineReleaseEntry(app, id)]
        const hash = manifest.integrity[manifest.entry]
        return [id, integrity && hash ? [manifest.entry, hash] : manifest.entry]
      }),
    )
  }
  return entries
}

/**
 * Lighthouse's core as the dir has it: its content-hashed module, relative to the shared dir
 * (`mariner-fe@2/lighthouse-[hash].js`), from the shared packages' builds (the newest line when a merged dir has
 * more than one); null when no app of the dir loads it. Every map Mariner writes names it `mariner-fe/lighthouse`,
 * so a host page (a server template, no bundler) imports the apps' own copy by name
 */
export const lighthouseEntryOf = (packages: Pick<SharedPackageBuild, 'name' | 'line' | 'entries'>[]) =>
  coreEntryOf(packages, LIGHTHOUSE_SPECIFIER)

/**
 * Helm's core as the dir has it (`mariner-fe@2/helm-[hash].js`), as {@link lighthouseEntryOf}: every map
 * Mariner writes names it `mariner-fe/helm`; null when no app of the dir loads it
 */
export const helmEntryOf = (packages: Pick<SharedPackageBuild, 'name' | 'line' | 'entries'>[]) =>
  coreEntryOf(packages, HELM_SPECIFIER)

/** One of mariner-fe's cores (`specifier`) as the dir has it: the newest line's entry, relative to the shared dir */
const coreEntryOf = (packages: Pick<SharedPackageBuild, 'name' | 'line' | 'entries'>[], specifier: string) =>
  packages
    .filter((pkg) => pkg.name === LIGHTHOUSE_PACKAGE && pkg.entries[specifier])
    .sort((a, b) => b.line.localeCompare(a.line, 'en', { numeric: true }))[0]?.entries[specifier] ?? null

/** The line of a names-only or dev map script that maps `specifier` to `path` (relative to the script's dir) */
const coreImportLines = (specifier: string, path: string | null | undefined) =>
  path ? [`  imports[${JSON.stringify(specifier)}] = new URL(${JSON.stringify(path)}, dir).href`] : []

/**
 * The line of a names-only or dev map script that maps `mariner-fe/lighthouse` to the core (`path`: relative to
 * the script's dir, `dir` in the script); none without one
 */
export const lighthouseImportLines = (path: string | null | undefined) => coreImportLines(LIGHTHOUSE_SPECIFIER, path)

/** The line that maps `mariner-fe/helm` to Helm's core, as {@link lighthouseImportLines} */
export const helmImportLines = (path: string | null | undefined) => coreImportLines(HELM_SPECIFIER, path)

/** Each app's cargo mode, for the page (`window.__MARINER__.cargo`): the apps with a cargo */
export const cargoModes = (manifests: Pick<AppManifest, 'name' | 'cargo'>[]): Record<string, CargoMode> =>
  Object.fromEntries(
    manifests
      .filter((manifest): manifest is typeof manifest & { cargo: CargoMode } => !!manifest.cargo)
      .map((manifest) => [manifest.name, manifest.cargo]),
  )

/** The `sessionStorage` key a tab keeps its overrides under */
export const OVERRIDE_STORAGE_KEY = 'mariner-releases'

/** The query parameter a host page's URL names overrides with (`?mariner=app1@pr-123`) */
export const OVERRIDE_PARAMETER = 'mariner'

/**
 * The line both import map scripts carry when they take overrides (`?mariner=`, with the releases it picks
 * from): `sail build --overrides` writes it, and `sail link`, `sail map`, `sail rollback`, `sail promote` and
 * `sail link --prune` keep what the map they write again had
 */
export const OVERRIDES_MARKER = '// mariner-overrides: on'

/** The import map script takes overrides (`?mariner=`): one of its first lines is {@link OVERRIDES_MARKER} */
export const takesOverrides = (source: string) => source.split('\n', 4).some((line) => line.trim() === OVERRIDES_MARKER)

/** The page global Mariner's scripts keep what they know in (`MarinerPage` in `navigator/types.ts`) */
export const PAGE_GLOBAL = '__MARINER__'

/**
 * The part of both import map scripts that applies the releases `sail serve` chose for the request (ES5,
 * inside their IIFE; `chosen`: app → entry; a static map chooses none). A release maps both `navigator:{app}`
 * and the app's stable `navigator.js` URL, so other apps' imports of it load the same module. Expects
 * `imports`, `integrity` (or null), `chosen`, `running` (app → the id of the release it runs, as far as the
 * map knows) and `appDir(app)` (the URL of the app's dir, ending in `/`)
 */
const CHOSEN_RELEASES = [
  '  function use(app, entry, why, id) {',
  '    var base = appDir(app)',
  '    if (!base) return',
  "    var url = base + (typeof entry === 'string' ? entry : entry[0])",
  "    imports['navigator:' + app] = url",
  "    imports[base + 'navigator.js'] = url",
  "    if (integrity && typeof entry !== 'string') integrity[url] = entry[1]",
  '    if (id) running[app] = id',
  "    if (why) console.info('Mariner: ' + app + ' runs release ' + why)",
  '  }',
  '  Object.keys(chosen).forEach(function (app) { use(app, chosen[app]) })',
]

/**
 * The release each app runs, for the page (`window.__MARINER__.releases`): the adapters and the island put
 * it in their `mariner:*` measures and errors. Expects `running`
 */
const NOTE_RELEASES = [
  `  var page = window.${PAGE_GLOBAL} = window.${PAGE_GLOBAL} || {}`,
  '  page.releases = page.releases || {}',
  '  Object.keys(running).forEach(function (app) { page.releases[app] = running[app] })',
]

/**
 * Each app's cargo mode, for the page (`window.__MARINER__.cargo`): the island starts loading a runtime app's
 * `cargo-data.js` with its `navigator.js`. Written only when an app has a cargo
 */
const noteCargo = (cargo: Record<string, CargoMode>) =>
  Object.keys(cargo).length === 0
    ? []
    : [
        `  var cargo = ${JSON.stringify(cargo)}`,
        '  page.cargo = page.cargo || {}',
        '  Object.keys(cargo).forEach(function (app) { page.cargo[app] = cargo[app] })',
      ]

/**
 * The apps' route tables, for Helm (`window.__MARINER__.helm.routes`, and `.params`, their params' types, when a route
 * has some; merged into what the page has): it reads them when it starts, so `href('app:name')` works for an app not on
 * the page. `page`: the variable holding `window.__MARINER__`. Written only when an app has routes
 */
export const noteRoutes = (routes: HelmRoutes | undefined, page = 'page') => {
  if (!routes || Object.keys(routes).length === 0) return []
  const notes = routeNotes(routes)
  return [
    `  var routes = ${JSON.stringify(notes.routes)}`,
    `  var helm = ${page}.helm = ${page}.helm || {}`,
    '  helm.routes = helm.routes || {}',
    '  Object.keys(routes).forEach(function (app) { helm.routes[app] = routes[app] })',
    ...(notes.params
      ? [
          `  var routeParams = ${JSON.stringify(notes.params)}`,
          '  helm.params = helm.params || {}',
          '  Object.keys(routeParams).forEach(function (app) { helm.params[app] = routeParams[app] })',
        ]
      : []),
  ]
}

/**
 * The apps' beacons, for Lighthouse (`window.__MARINER__.lighthouse.initial`, `.actions` and, when there is a task,
 * `.tasks`, merged into what the page has, a key the page set kept): what `lighthouse(key)` reads, and the actions
 * and tasks its handle has, before the definer loads. `page`: the variable holding `window.__MARINER__`. Written only
 * when an app defines a beacon
 */
export const noteBeacons = (beacons: PageBeacons | undefined, page = 'page') =>
  !beacons
    ? []
    : [
        `  var beacons = ${JSON.stringify({ initial: beacons.initial, actions: beacons.actions, tasks: beacons.tasks })}`,
        `  var lighthouse = ${page}.lighthouse = ${page}.lighthouse || {}`,
        '  Object.keys(beacons).forEach(function (part) {',
        '    var notes = lighthouse[part] = lighthouse[part] || {}',
        '    Object.keys(beacons[part]).forEach(function (key) {',
        '      if (!Object.prototype.hasOwnProperty.call(notes, key)) notes[key] = beacons[part][key]',
        '    })',
        '  })',
      ]

/**
 * Overrides (only in a map that takes them): the tester's own choice, `?mariner=app1@pr-123` on the page's
 * URL, kept for the tab in `sessionStorage` (`app1@current` drops one, an empty value or `off` all), among
 * `releases`. Without them the script never reads `?mariner=` or `sessionStorage`
 */
const overrideClient = () => [
  '  var wanted = {}',
  `  var key = ${JSON.stringify(OVERRIDE_STORAGE_KEY)}`,
  '  try { wanted = JSON.parse(sessionStorage.getItem(key) || "{}") || {} } catch (e) {}',
  '  var params = new URLSearchParams(location.search)',
  `  if (params.has(${JSON.stringify(OVERRIDE_PARAMETER)})) {`,
  `    params.getAll(${JSON.stringify(OVERRIDE_PARAMETER)}).join(',').split(',').forEach(function (item) {`,
  '    item = item.trim()',
  "    if (item === '' || item === 'off') { wanted = {}; return }",
  "    var at = item.indexOf('@')",
  '    if (at < 1) return',
  '    var app = item.slice(0, at)',
  '    var id = item.slice(at + 1)',
  "    if (id === 'current') delete wanted[app]",
  '    else wanted[app] = id',
  '    })',
  '    try {',
  '      if (Object.keys(wanted).length > 0) sessionStorage.setItem(key, JSON.stringify(wanted))',
  '      else sessionStorage.removeItem(key)',
  '    } catch (e) {}',
  '  }',
  '  Object.keys(wanted).forEach(function (app) {',
  '    var entry = releases[app] && releases[app][wanted[app]]',
  "    if (entry) use(app, entry, wanted[app] + ' (?mariner=' + app + '@' + wanted[app] + '; ?mariner=' + app + '@current drops it)', wanted[app])",
  "    else console.warn('Mariner: ' + app + ' has no release ' + wanted[app] + ' here (?mariner=' + app + '@current drops it)')",
  '  })',
]

/**
 * The releases part of a script: the server's choice, with `releases` the overrides, then the release each
 * app runs noted for the page (`running`: what the map knows before any override), the cargo modes, the routes and
 * the beacons
 */
const releaseClient = (
  releases: ReleaseEntries | undefined,
  running: Record<string, string>,
  cargo: Record<string, CargoMode>,
  { routes, beacons }: Pick<MapPageOptions, 'routes' | 'beacons'>,
) => [
  `  var running = ${JSON.stringify(running)}`,
  ...CHOSEN_RELEASES,
  ...(releases ? [`  var releases = ${JSON.stringify(releases)}`, ...overrideClient()] : []),
  ...NOTE_RELEASES,
  ...noteCargo(cargo),
  ...noteRoutes(routes),
  ...noteBeacons(beacons),
]

/**
 * The shared end of both scripts: the map goes in after the script itself, with the page's CSP nonce (an
 * import map is inline code: a strict policy runs it only with the nonce, `'strict-dynamic'` or not) and, under
 * Trusted Types, through the `mariner` policy, as an `importmap-shim` on a page that runs es-module-shims in
 * shim mode
 */
const insertMap = () => [
  ...NONCE_LINES,
  ...trustedScriptLines(),
  ...MAP_TYPE_LINES,
  "  var map = document.createElement('script')",
  '  map.type = mapType',
  "  if (nonce) map.setAttribute('nonce', nonce)",
  '  map.textContent = trustedScript(JSON.stringify(integrity ? { imports: imports, integrity: integrity } : { imports: imports }))',
  '  if (current && current.parentNode) current.after(map)',
  '  else document.head.appendChild(map)',
]

/** The island note's lines (ES5, after `page` and `dir` are there) */
const noteIsland = (island: IslandNote | undefined) =>
  island
    ? [
        `  var island = ${JSON.stringify(island)}`,
        '  page.island = { url: new URL(island.file, dir).href, integrity: island.integrity, version: island.version }',
      ]
    : []

/** The overlay's lines of a build's script (`sail build --overlay`): after the map, with each app's releases */
const buildOverlay = (overlay: Record<string, OverlayReleases> | undefined) =>
  overlay ? overlaySetup({ mode: 'build', history: overlay }) : []

/** What both scripts may add for the page besides the map */
export type MapPageOptions = {
  /** The dir's island runtime (its record): `window.__MARINER__.island`. None: not noted */
  island?: IslandNote
  /**
   * The overlay (`sail build --overlay`, kept by the commands that write the map again): what it lists of each
   * app's releases. None: no overlay, the script never reads `?mariner-overlay` or the shortcut
   */
  overlay?: Record<string, OverlayReleases>
  /**
   * The apps' route tables (`pageRoutesOf` of their manifests, `sail serve`: of the releases the request runs):
   * `window.__MARINER__.helm.routes` and `.params`. None or empty: not noted
   */
  routes?: HelmRoutes
  /**
   * The beacons the apps define (`pageBeaconsOf` of their manifests, `sail serve`: of the releases the request runs):
   * `window.__MARINER__.lighthouse.initial`, `.actions` and `.tasks`. None: not noted
   */
  beacons?: PageBeacons
}

export type NamesOnlyImportMapOptions = MapPageOptions & {
  /** The apps with a live release: `navigator:{app}` → `{dir}/{app}/navigator.js` */
  apps: string[]
  /**
   * Each app's releases, for `?mariner=`: given, the map takes overrides (`sail build --overrides`, `sail serve
   * --overrides` without a secret). None: the script has no release list and never reads `?mariner=`
   */
  releases?: ReleaseEntries
  /**
   * `sail serve`: the release each app runs for this request (app → its entry module; an inline cargo
   * release: `navigator.js`, which `sail serve` answers per request)
   */
  chosen?: Record<string, string>
  /**
   * The id of the release each app runs (a build: the live ones; `sail serve`: the request's), noted for the
   * page as `window.__MARINER__.releases` (an override on the page replaces its app's)
   */
  running?: Record<string, string>
  /** Each app's cargo mode (the apps with a cargo), noted for the page as `window.__MARINER__.cargo` */
  cargo?: Record<string, CargoMode>
  /**
   * Lighthouse's core, relative to the dir (`_shared/mariner-fe@2/lighthouse-[hash].js`): mapped as
   * `mariner-fe/lighthouse`, the module the apps' code pins, for a host page's own imports. None: not mapped
   */
  lighthouse?: string | null
  /** Helm's core, relative to the dir (`_shared/mariner-fe@2/helm-[hash].js`): mapped as `mariner-fe/helm` */
  helm?: string | null
  /** The dir's URL path (`/{rootBase}/`), used only where `document.currentScript` is not there */
  fallback: string
}

/**
 * The names-only `importmap.js` of a linked build: `navigator:{app}` → `{dir}/{app}/navigator.js`, every URL
 * from the script's own `src` (no pointers, no integrity: linked code needs no map), and the releases an
 * override can pick. A classic script, so it loads first in `<head>` on any origin
 */
export const createNamesOnlyImportMapScript = ({
  apps,
  releases,
  chosen = {},
  running = {},
  cargo = {},
  lighthouse,
  helm,
  fallback,
  island,
  overlay,
  routes,
  beacons,
}: NamesOnlyImportMapOptions) =>
  [
    NAMES_ONLY_MARKER,
    ...(releases ? [OVERRIDES_MARKER] : []),
    ...(overlay ? [OVERLAY_MARKER] : []),
    `// Generated by Mariner: the names-only import map of a linked build (navigator:<app> for host pages${releases ? ', and' : ').'}`,
    ...(releases ? ['// ?mariner=<app>@<release> overrides).'] : []),
    '// Load it with a classic (not module) script, before any module script: <script src=".../importmap.js"></script>',
    '(function () {',
    '  var current = document.currentScript',
    `  var dir = new URL('./', current && current.src ? current.src : new URL(${JSON.stringify(fallback)}, location.href)).href`,
    '  function appDir(app) { return new URL(encodeURIComponent(app) + "/", dir).href }',
    `  var apps = ${JSON.stringify(apps)}`,
    `  var chosen = ${JSON.stringify(chosen)}`,
    '  var imports = {}',
    '  var integrity = null',
    "  apps.forEach(function (app) { imports['navigator:' + app] = appDir(app) + 'navigator.js' })",
    ...lighthouseImportLines(lighthouse),
    ...helmImportLines(helm),
    ...releaseClient(releases, running, cargo, { routes, beacons }),
    ...noteIsland(island),
    ...insertMap(),
    ...buildOverlay(overlay),
    '})()',
    '',
  ].join('\n')

/**
 * The dir's URL in a full map (`/{rootBase}/`, with `--public-url`'s origin when it has one), from an app's dir
 * (`/live/app1/` → `/live/`); `fallback` without one
 */
export const mapRoot = (dirs: Record<string, string>, fallback: string) => {
  for (const [app, dir] of Object.entries(dirs)) {
    if (dir.endsWith(`/${app}/`)) return dir.slice(0, -app.length - 1)
  }
  return fallback
}

/**
 * The full map's script (`--import-map`): the map (with the releases `sail serve` chose for the request
 * already in it), and with `releases` the releases an override can pick, with their entry's integrity (none:
 * no `?mariner=`). `dirs`: each app's dir URL as the map writes it (root-relative, or with `--public-url`'s
 * origin); `running`: the id of the release each app runs, for the page (as the names-only map's); `cargo`:
 * each app's cargo mode, for the page; `page`: the island runtime and the overlay, and `root`, the dir's URL
 * where `document.currentScript` is not there (default: from `dirs`, else `/`)
 */
export const createFullImportMapScript = (
  map: { imports: Record<string, string>; integrity: Record<string, string> },
  releases?: ReleaseEntries,
  dirs: Record<string, string> = {},
  running: Record<string, string> = {},
  cargo: Record<string, CargoMode> = {},
  { island, overlay, routes, beacons, root = mapRoot(dirs, '/') }: MapPageOptions & { root?: string } = {},
) =>
  [
    ...(releases ? [OVERRIDES_MARKER] : []),
    ...(overlay ? [OVERLAY_MARKER] : []),
    '// Generated by Mariner: adds the import map to this page. Load it with a classic (not module)',
    '// script, before any module script: <script src=".../importmap.js"></script>',
    '(function () {',
    '  var current = document.currentScript',
    // The dir's URL: what the island note and the overlay resolve their files against
    ...(island || overlay
      ? [
          `  var dir = new URL('./', current && current.src ? current.src : new URL(${JSON.stringify(root)}, location.href)).href`,
        ]
      : []),
    `  var data = ${JSON.stringify(map)}`,
    '  var imports = data.imports',
    '  var integrity = data.integrity',
    `  var dirs = ${JSON.stringify(dirs)}`,
    '  function appDir(app) { return dirs[app] }',
    '  var chosen = {}',
    ...releaseClient(releases, running, cargo, { routes, beacons }),
    ...noteIsland(island),
    ...insertMap(),
    ...buildOverlay(overlay),
    '})()',
    '',
  ].join('\n')

/**
 * A full map with releases `sail serve` chose for a request: `navigator:{app}` and the app's stable
 * `navigator.js` URL name the release's entry module, with its integrity (an inline cargo release: `navigator.js`
 * itself, without, as `sail serve` answers it per request). A new map; `map` stays as it is
 */
export const withChosenReleases = (
  map: { imports: Record<string, string>; integrity: Record<string, string> },
  dirs: Record<string, string>,
  chosen: Record<string, { entry: string; integrity?: string }>,
) => {
  const imports = { ...map.imports }
  const integrity = { ...map.integrity }
  for (const [app, { entry, integrity: hash }] of Object.entries(chosen)) {
    const dir = dirs[app]
    if (dir === undefined) continue
    const url = dir + entry
    imports[`navigator:${app}`] = url
    imports[`${dir}${FILES.navigator}.js`] = url
    if (hash) integrity[url] = hash
  }
  return { imports: sortKeys(imports), integrity: sortKeys(integrity) }
}

const sortKeys = (record: Record<string, string>) =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))

/** The apps a names-only `importmap.js` names (null: it is not one, or names none Mariner can read) */
export const namesOnlyMapApps = (source: string): string[] | null => {
  if (!isNamesOnlyImportMap(source)) return null
  const line = /^\s*var apps = (.*)$/m.exec(source)?.[1]
  try {
    const apps = line ? (JSON.parse(line) as unknown) : null
    return Array.isArray(apps) ? apps.filter((app): app is string => typeof app === 'string') : null
  } catch {
    return null
  }
}

/** Each app's dir URL in a full map: from the stable `navigator.js` URL it maps (`/{rootBase}/app1/navigator.js`) */
export const appDirsOf = (imports: Record<string, string>, apps: string[]) => {
  const dirs: Record<string, string> = {}
  for (const app of apps) {
    const suffix = `/${app}/${FILES.navigator}.js`
    // Its pointer's URL; an app without a pointer (inline cargo): where navigator:{app} goes
    const url = Object.keys(imports).find((key) => key.endsWith(suffix)) ?? imports[`navigator:${app}`]
    if (url?.endsWith(suffix)) dirs[app] = url.slice(0, -`${FILES.navigator}.js`.length)
  }
  return dirs
}
