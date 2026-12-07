import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readIslandRecord } from '../island'
import { readCanary, readRecords } from '../releases/records'
import { pageRoutesOf } from '../helm/tables'
import { pageBeaconsOf } from '../lighthouse/page-beacons'
import { readAppManifests, readSharedPackageManifests } from '../shared/shared-dir'
import { urlBase } from '../utils/paths'
import { type AppHistory, hasOverlay, overlayHistory } from './overlay'
import {
  cargoModes,
  createNamesOnlyImportMapScript,
  islandNoteOf,
  lighthouseEntryOf,
  type MapPageOptions,
  releaseEntriesOf,
  type ReleaseEntries,
  helmEntryOf,
  takesOverrides,
} from './scripts'

export * from './scripts'

/**
 * The releases the dist dir keeps, as the import maps carry them (entry module, and its integrity with
 * `integrity`; an inline cargo release: `navigator.js` with the override in its URL)
 */
export const releaseEntries = (distRoot: string, integrity = false): ReleaseEntries =>
  releaseEntriesOf(readRecords(distRoot), integrity)

const readMapScript = (distRoot: string) => {
  try {
    return fs.readFileSync(path.join(distRoot, `${FILES.importMap}.js`), 'utf8')
  } catch {
    return null
  }
}

/** Whether the dir's `importmap.js` takes overrides (false without one) */
export const importMapOverrides = (distRoot: string) => {
  const source = readMapScript(distRoot)
  return source !== null && takesOverrides(source)
}

/** Whether the dir's `importmap.js` has the overlay (`sail build --overlay`; false without one) */
export const importMapOverlay = (distRoot: string) => {
  const source = readMapScript(distRoot)
  return source !== null && hasOverlay(source)
}

/** What the import maps of a dir carry for the page and how (`sail build --overrides`, `--overlay`) */
export type MapWriteOptions = {
  /** The releases the dir keeps, for `?mariner=` */
  overrides?: boolean
  /** The overlay, with what the dir knows of each app's releases */
  overlay?: boolean
}

/** Each app's releases as the overlay of a build lists them: the live one, a canary, the newest */
export const overlayHistoryOf = (distRoot: string) => {
  const apps = new Map<string, AppHistory>()
  for (const manifest of readAppManifests(distRoot)) {
    if (manifest.entry) apps.set(manifest.name, { live: manifest.release?.id ?? null, canary: null, releases: [] })
  }
  for (const [app, list] of readRecords(distRoot)) {
    apps.set(app, {
      live: apps.get(app)?.live ?? null,
      canary: readCanary(distRoot, app),
      releases: list.map(({ id, at }) => ({ id, at })),
    })
  }
  return overlayHistory(new Map([...apps].sort(([a], [b]) => a.localeCompare(b))))
}

/**
 * What both maps of a dir add for the page: its island runtime (its record), the live apps' route tables
 * (`window.__MARINER__.helm.routes`) and beacons (`window.__MARINER__.lighthouse`), and the overlay when on
 */
export const mapPageOptions = (distRoot: string, overlay: boolean): MapPageOptions => {
  const live = readAppManifests(distRoot).filter((manifest) => manifest.entry)
  const beacons = pageBeaconsOf(live)
  return {
    island: islandNoteOf(readIslandRecord(distRoot)),
    routes: pageRoutesOf(live),
    ...(beacons && { beacons }),
    ...(overlay && { overlay: overlayHistoryOf(distRoot) }),
  }
}

/** The live release of each app of the dir that has one recorded (its manifest's `release`): app → id */
export const liveReleaseIds = (distRoot: string) =>
  Object.fromEntries(
    readAppManifests(distRoot)
      .filter((manifest) => manifest.entry && manifest.release?.id)
      .map((manifest) => [manifest.name, manifest.release!.id]),
  )

/**
 * Lighthouse's core in the dir, relative to it (`_shared/mariner-fe@2/lighthouse-[hash].js`), from the shared
 * packages' own manifests; null when no app of the dir loads it
 */
export const lighthouseMapPath = (distRoot: string) => {
  const entry = lighthouseEntryOf(readSharedPackageManifests(path.join(distRoot, FILES.sharedDir)))
  return entry && `${FILES.sharedDir}/${entry}`
}

/** Helm's core in the dir, relative to it (`_shared/mariner-fe@2/helm-[hash].js`), as {@link lighthouseMapPath} */
export const helmMapPath = (distRoot: string) => {
  const entry = helmEntryOf(readSharedPackageManifests(path.join(distRoot, FILES.sharedDir)))
  return entry && `${FILES.sharedDir}/${entry}`
}

/** The apps a linked dir's names-only map names: those with a live release (a manifest) */
export const namesOnlyImportMapApps = (distRoot: string) =>
  readAppManifests(distRoot)
    .filter((manifest) => manifest.entry)
    .map((manifest) => manifest.name)

/**
 * Writes the names-only `importmap.js` of a linked dir (and removes an `importmap.json` left beside it). With
 * `overrides` (`sail build --overrides`) it carries the releases the dir keeps, for `?mariner=`; without, none.
 * With `overlay` (`sail build --overlay`) it sets up the overlay. It notes the dir's island runtime (its record) and
 * the live apps' route tables, and maps `mariner-fe/lighthouse` and `mariner-fe/helm` to the cores the apps pin when
 * the dir has them
 */
export const writeNamesOnlyImportMap = async (
  distRoot: string,
  rootBase?: string,
  { overrides = false, overlay = false }: MapWriteOptions = {},
) => {
  const source = createNamesOnlyImportMapScript({
    ...mapPageOptions(distRoot, overlay),
    apps: namesOnlyImportMapApps(distRoot),
    ...(overrides && { releases: releaseEntries(distRoot) }),
    running: liveReleaseIds(distRoot),
    cargo: cargoModes(readAppManifests(distRoot).filter((manifest) => manifest.entry)),
    lighthouse: lighthouseMapPath(distRoot),
    helm: helmMapPath(distRoot),
    fallback: `${urlBase(rootBase)}/`,
  })
  const file = path.join(distRoot, `${FILES.importMap}.js`)
  await fsp.mkdir(distRoot, { recursive: true })
  if ((await fsp.readFile(file, 'utf8').catch(() => null)) !== source) await fsp.writeFile(file, source)
  await fsp.rm(path.join(distRoot, `${FILES.importMap}.json`), { force: true })
  return file
}
