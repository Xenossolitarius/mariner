import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import { findRangeMismatches, rangeMismatchMessage, type RangeMismatch } from '../shared/ranges'
import { readAppManifests } from '../shared/shared-dir'
import type { SharedManifest } from '../shared/types'
import { urlBase } from '../utils/paths'
import type { CargoMode } from '../../config/cargo'
import { LIGHTHOUSE_SPECIFIER } from '../../lighthouse/exports'
import { HELM_SPECIFIER } from '../../helm/exports'
import {
  appDirsOf,
  cargoModes,
  createFullImportMapScript,
  lighthouseEntryOf,
  liveReleaseIds,
  mapPageOptions,
  type MapPageOptions,
  mapRoot,
  type MapWriteOptions,
  releaseEntries,
  type ReleaseEntries,
  helmEntryOf,
} from './names-only'
import { normalizePublicUrl } from './public-url'

export { normalizePublicUrl } from './public-url'

/**
 * The optional import map. Built apps never need it: they import each other and shared
 * dependencies by URL (`/app1/navigator.js`, `/_shared/vue@3/index.js`). A page that adds the map
 * gets every stable URL mapped straight to its content-hashed module (one request less per
 * module, and the map alone decides which build a page runs: `sail serve`'s canaries and overrides,
 * `?mariner=`), integrity checks for every module, and `navigator:<name>` names for its own imports
 * (and `mariner-fe/lighthouse`, Lighthouse's core, when an app loads it).
 */
export type ImportMap = {
  imports: Record<string, string>
  integrity: Record<string, string>
}

export type ImportMapOptions = {
  /** `dist/{rootBase}` */
  distRoot: string
  rootBase?: string
  /**
   * Origin the files are served from (`https://cdn.example.com`). Without it the map's URLs are
   * root-relative, so it only works on pages served from the same origin as the files.
   */
  publicUrl?: string
  /** Also map `navigator:<name>` to each app's module, for host pages. Default true. */
  navigatorNames?: boolean
}

export type ImportMapResult = {
  map: ImportMap
  /** Apps in the map */
  apps: string[]
  /** Navigators an app imports that the dist dir does not have → the apps importing them */
  missingNavigators: Record<string, string[]>
  /** Shared packages an app loads that the shared dir does not have (`vue@3`) → the apps loading them */
  missingShared: Record<string, string[]>
  /** Apps that load a shared build their declared range does not accept */
  rangeMismatches: RangeMismatch[]
}

const sortKeys = (record: Record<string, string>) =>
  Object.fromEntries(Object.entries(record).sort(([a], [b]) => a.localeCompare(b)))

/** Composes the import map from the app manifests and the shared manifest in `distRoot` */
export const composeImportMap = (options: ImportMapOptions): ImportMapResult => {
  const origin = normalizePublicUrl(options.publicUrl)
  const rootBasePath = urlBase(options.rootBase)
  /** URL of a file listed relative to a dir of distRoot (`../chunks/x.js` from an app dir included) */
  const url = (dir: string, file: string) => origin + path.posix.normalize(`${rootBasePath}/${dir}/${file}`)

  const manifests = readAppManifests(options.distRoot).filter((manifest) => manifest.entry)
  const shared = readJsonSync<SharedManifest>(path.join(options.distRoot, FILES.sharedDir, FILES.sharedManifest))

  const imports: Record<string, string> = {}
  const integrity: Record<string, string> = {}
  const apps = new Set(manifests.map((manifest) => manifest.name))
  const sharedBuilt = new Set(shared?.packages.map((pkg) => `${pkg.name}@${pkg.line}`))
  const missingNavigators: Record<string, string[]> = {}
  const missingShared: Record<string, string[]> = {}

  for (const manifest of manifests) {
    const entry = url(manifest.name, manifest.entry)
    // Without a pointer (a pinned build, inline cargo), navigator.js is the entry itself: nothing to map, and
    // inline cargo's manifest has no integrity for it (sail serve fills in its data per request)
    if (manifest.pointer) imports[url(manifest.name, manifest.pointer)] = entry
    if (options.navigatorNames !== false) imports[`navigator:${manifest.name}`] = entry
    for (const [file, hash] of Object.entries(manifest.integrity)) integrity[url(manifest.name, file)] = hash

    for (const navigator of manifest.navigators) {
      if (!apps.has(navigator)) (missingNavigators[navigator] ??= []).push(manifest.name)
    }
    for (const key of Object.keys(manifest.shared ?? {})) {
      if (!sharedBuilt.has(key)) (missingShared[key] ??= []).push(manifest.name)
    }
  }

  for (const pkg of shared?.packages ?? []) {
    for (const [specifier, pointer] of Object.entries(pkg.pointers)) {
      imports[url(FILES.sharedDir, pointer)] = url(FILES.sharedDir, pkg.entries[specifier])
    }
  }
  for (const [file, hash] of Object.entries(shared?.integrity ?? {})) integrity[url(FILES.sharedDir, file)] = hash
  // Lighthouse's core by its package name, for a host page's own imports: the hashed module the apps' pointer
  // maps to (one module, one request; its integrity is the module's)
  const lighthouse = lighthouseEntryOf(shared?.packages ?? [])
  if (lighthouse) imports[LIGHTHOUSE_SPECIFIER] = url(FILES.sharedDir, lighthouse)
  // Helm's core alike
  const helm = helmEntryOf(shared?.packages ?? [])
  if (helm) imports[HELM_SPECIFIER] = url(FILES.sharedDir, helm)

  return {
    map: { imports: sortKeys(imports), integrity: sortKeys(integrity) },
    apps: [...apps],
    missingNavigators,
    missingShared,
    rangeMismatches: findRangeMismatches(manifests, shared),
  }
}

/**
 * A classic script that adds the map to the page it runs in: load it before any module script. With
 * `releases` (overrides on), a tester picks a release of an app on the page's URL (`?mariner=app1@pr-123`)
 */
export const createImportMapScript = (
  map: ImportMap,
  releases?: ReleaseEntries,
  running?: Record<string, string>,
  cargo?: Record<string, CargoMode>,
  page?: MapPageOptions & { root?: string },
) => createFullImportMapScript(map, releases, appDirsOf(map.imports, Object.keys(releases ?? {})), running, cargo, page)

/**
 * Writes `importmap.json` and `importmap.js` into distRoot. With `overrides` (`sail build --import-map
 * --overrides`) the script carries the releases the dir keeps, for `?mariner=`; without, none. With `overlay`
 * (`sail build --overlay`) it sets up the overlay. It notes the dir's island runtime (its record) and the live apps'
 * route tables
 */
export const writeImportMap = async (
  distRoot: string,
  map: ImportMap,
  { overrides = false, overlay = false, rootBase }: MapWriteOptions & { rootBase?: string } = {},
) => {
  await fsp.mkdir(distRoot, { recursive: true })
  await fsp.writeFile(path.join(distRoot, `${FILES.importMap}.json`), JSON.stringify(map, null, 2) + '\n')
  const apps = readAppManifests(distRoot).filter((manifest) => manifest.entry)
  // The dir's URL where the script has no `currentScript`: from an app's dir in the map (its origin kept)
  const root = mapRoot(
    appDirsOf(
      map.imports,
      apps.map((manifest) => manifest.name),
    ),
    `${urlBase(rootBase)}/`,
  )
  await fsp.writeFile(
    path.join(distRoot, `${FILES.importMap}.js`),
    createImportMapScript(
      map,
      overrides ? releaseEntries(distRoot, true) : undefined,
      liveReleaseIds(distRoot),
      cargoModes(apps),
      { ...mapPageOptions(distRoot, overlay), root },
    ),
  )
}

/** Human-readable problems the result has (empty when the map is complete): the map would break pages */
export const importMapProblems = (result: ImportMapResult) => [
  ...Object.entries(result.missingNavigators).map(
    ([navigator, importers]) =>
      `navigator "${navigator}" is imported by ${importers.join(', ')} but is not in the dist dir`,
  ),
  ...Object.entries(result.missingShared).map(
    ([key, importers]) => `shared "${key}" is loaded by ${importers.join(', ')} but is not in the shared dir`,
  ),
]

/** Human-readable warnings: pages work, but an app may run a version it was not built for */
export const importMapWarnings = (result: ImportMapResult) => result.rangeMismatches.map(rangeMismatchMessage)
