import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readRecords } from '../releases/records'
import { readAppManifests } from '../shared/shared-dir'
import { NONCE_LINES } from '../utils/csp'
import { MAP_TYPE_LINES } from '../utils/import-map-type'
import { urlBase } from '../utils/paths'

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

/** The releases the dist dir keeps, as the import maps carry them (entry module, and its integrity with `integrity`) */
export const releaseEntries = (distRoot: string, integrity = false): ReleaseEntries => {
  const entries: ReleaseEntries = {}
  for (const [app, records] of readRecords(distRoot)) {
    entries[app] = Object.fromEntries(
      records.map(({ id, manifest }) => {
        const hash = manifest.integrity[manifest.entry]
        return [id, integrity && hash ? [manifest.entry, hash] : manifest.entry]
      }),
    )
  }
  return entries
}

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

/** Whether the dir's `importmap.js` takes overrides (false without one) */
export const importMapOverrides = (distRoot: string) => {
  try {
    return takesOverrides(fs.readFileSync(path.join(distRoot, `${FILES.importMap}.js`), 'utf8'))
  } catch {
    return false
  }
}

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
 * Overrides (only in a map that takes them): the tester's own choice, `?mariner=app1@pr-123` on the page's
 * URL, kept for the tab in `sessionStorage` (`app1@current` drops one, an empty value or `off` all), among
 * `releases`. Without them the script never reads `?mariner=` or `sessionStorage`
 */
const OVERRIDE_CLIENT = [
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
 * app runs noted for the page (`running`: what the map knows before any override)
 */
const releaseClient = (releases: ReleaseEntries | undefined, running: Record<string, string>) => [
  `  var running = ${JSON.stringify(running)}`,
  ...CHOSEN_RELEASES,
  ...(releases ? [`  var releases = ${JSON.stringify(releases)}`, ...OVERRIDE_CLIENT] : []),
  ...NOTE_RELEASES,
]

/**
 * The shared end of both scripts: the map goes in after the script itself, with the page's CSP nonce (an
 * import map is inline code: a strict policy runs it only with the nonce, `'strict-dynamic'` or not), as an
 * `importmap-shim` on a page that runs es-module-shims in shim mode
 */
const INSERT_MAP = [
  ...NONCE_LINES,
  ...MAP_TYPE_LINES,
  "  var map = document.createElement('script')",
  '  map.type = mapType',
  "  if (nonce) map.setAttribute('nonce', nonce)",
  '  map.textContent = JSON.stringify(integrity ? { imports: imports, integrity: integrity } : { imports: imports })',
  '  if (current && current.parentNode) current.after(map)',
  '  else document.head.appendChild(map)',
]

export type NamesOnlyImportMapOptions = {
  /** The apps with a live release: `navigator:{app}` → `{dir}/{app}/navigator.js` */
  apps: string[]
  /**
   * Each app's releases, for `?mariner=`: given, the map takes overrides (`sail build --overrides`, `sail serve
   * --overrides` without a secret). None: the script has no release list and never reads `?mariner=`
   */
  releases?: ReleaseEntries
  /** `sail serve`: the release each app runs for this request (app → its entry module), when not the live one */
  chosen?: Record<string, string>
  /**
   * The id of the release each app runs (a build: the live ones; `sail serve`: the request's), noted for the
   * page as `window.__MARINER__.releases` (an override on the page replaces its app's)
   */
  running?: Record<string, string>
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
  fallback,
}: NamesOnlyImportMapOptions) =>
  [
    NAMES_ONLY_MARKER,
    ...(releases ? [OVERRIDES_MARKER] : []),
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
    ...releaseClient(releases, running),
    ...INSERT_MAP,
    '})()',
    '',
  ].join('\n')

/**
 * The full map's script (`--import-map`): the map (with the releases `sail serve` chose for the request
 * already in it), and with `releases` the releases an override can pick, with their entry's integrity (none:
 * no `?mariner=`). `dirs`: each app's dir URL as the map writes it (root-relative, or with `--public-url`'s
 * origin); `running`: the id of the release each app runs, for the page (as the names-only map's)
 */
export const createFullImportMapScript = (
  map: { imports: Record<string, string>; integrity: Record<string, string> },
  releases?: ReleaseEntries,
  dirs: Record<string, string> = {},
  running: Record<string, string> = {},
) =>
  [
    ...(releases ? [OVERRIDES_MARKER] : []),
    '// Generated by Mariner: adds the import map to this page. Load it with a classic (not module)',
    '// script, before any module script: <script src=".../importmap.js"></script>',
    '(function () {',
    '  var current = document.currentScript',
    `  var data = ${JSON.stringify(map)}`,
    '  var imports = data.imports',
    '  var integrity = data.integrity',
    `  var dirs = ${JSON.stringify(dirs)}`,
    '  function appDir(app) { return dirs[app] }',
    '  var chosen = {}',
    ...releaseClient(releases, running),
    ...INSERT_MAP,
    '})()',
    '',
  ].join('\n')

/**
 * A full map with releases `sail serve` chose for a request: `navigator:{app}` and the app's stable
 * `navigator.js` URL name the release's entry module, with its integrity. A new map; `map` stays as it is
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
    const key = Object.keys(imports).find((url) => url.endsWith(suffix))
    if (key) dirs[app] = key.slice(0, -`${FILES.navigator}.js`.length)
  }
  return dirs
}

/** The live release of each app of the dir that has one recorded (its manifest's `release`): app → id */
export const liveReleaseIds = (distRoot: string) =>
  Object.fromEntries(
    readAppManifests(distRoot)
      .filter((manifest) => manifest.entry && manifest.release?.id)
      .map((manifest) => [manifest.name, manifest.release!.id]),
  )

/** The apps a linked dir's names-only map names: those with a live release (a manifest) */
export const namesOnlyImportMapApps = (distRoot: string) =>
  readAppManifests(distRoot)
    .filter((manifest) => manifest.entry)
    .map((manifest) => manifest.name)

/**
 * Writes the names-only `importmap.js` of a linked dir (and removes an `importmap.json` left beside it). With
 * `overrides` (`sail build --overrides`) it carries the releases the dir keeps, for `?mariner=`; without, none
 */
export const writeNamesOnlyImportMap = async (
  distRoot: string,
  rootBase?: string,
  { overrides = false }: { overrides?: boolean } = {},
) => {
  const source = createNamesOnlyImportMapScript({
    apps: namesOnlyImportMapApps(distRoot),
    ...(overrides && { releases: releaseEntries(distRoot) }),
    running: liveReleaseIds(distRoot),
    fallback: `${urlBase(rootBase)}/`,
  })
  const file = path.join(distRoot, `${FILES.importMap}.js`)
  await fsp.mkdir(distRoot, { recursive: true })
  if ((await fsp.readFile(file, 'utf8').catch(() => null)) !== source) await fsp.writeFile(file, source)
  await fsp.rm(path.join(distRoot, `${FILES.importMap}.json`), { force: true })
  return file
}
