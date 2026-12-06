import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readRecords } from '../releases/records'
import { readAppManifests } from '../shared/shared-dir'
import { urlBase } from '../utils/paths'
import {
  cargoModes,
  createNamesOnlyImportMapScript,
  releaseEntriesOf,
  type ReleaseEntries,
  takesOverrides,
} from './scripts'

export * from './scripts'

/**
 * The releases the dist dir keeps, as the import maps carry them (entry module, and its integrity with
 * `integrity`; an inline cargo release: `navigator.js` with the override in its URL)
 */
export const releaseEntries = (distRoot: string, integrity = false): ReleaseEntries =>
  releaseEntriesOf(readRecords(distRoot), integrity)

/** Whether the dir's `importmap.js` takes overrides (false without one) */
export const importMapOverrides = (distRoot: string) => {
  try {
    return takesOverrides(fs.readFileSync(path.join(distRoot, `${FILES.importMap}.js`), 'utf8'))
  } catch {
    return false
  }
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
    cargo: cargoModes(readAppManifests(distRoot).filter((manifest) => manifest.entry)),
    fallback: `${urlBase(rootBase)}/`,
  })
  const file = path.join(distRoot, `${FILES.importMap}.js`)
  await fsp.mkdir(distRoot, { recursive: true })
  if ((await fsp.readFile(file, 'utf8').catch(() => null)) !== source) await fsp.writeFile(file, source)
  await fsp.rm(path.join(distRoot, `${FILES.importMap}.json`), { force: true })
  return file
}
