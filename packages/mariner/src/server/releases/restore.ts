import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import { type AppManifest, codeAtNavigator, createPointerSource } from '../build/navigator-output'
import { composeImportMap, writeImportMap } from '../import-map/import-map'
import { importMapOverrides, writeNamesOnlyImportMap } from '../import-map/names-only'
import { fullImportMapFiles, linkModes } from '../link/link'
import { listedFiles, releaseMissingFiles, touchUnlisted } from './files'
import {
  currentRelease,
  indexReleases,
  readAppManifest,
  readCanary,
  readRecord,
  readRecords,
  releaseDir,
  writeCanary,
  writeRecord,
} from './records'
import type { ReleaseRecord } from './types'

const NAVIGATOR = `${FILES.navigator}.js`

/**
 * The app's manifest with a release live: `navigator.js` is its code (linked, and inline cargo in either mode)
 * or a pointer to its entry module (`--import-map`), and `release` names it
 */
export const liveManifest = (record: ReleaseRecord): AppManifest => {
  const { manifest } = record
  const release = { id: record.id, at: record.at }
  if (codeAtNavigator(manifest)) {
    const { [manifest.entry]: hash, ...integrity } = manifest.integrity
    return {
      ...manifest,
      entry: NAVIGATOR,
      files: manifest.files.filter((file) => file !== manifest.entry),
      // Inline cargo: no integrity for a module sail serve changes per request
      integrity: hash ? { [NAVIGATOR]: hash, ...integrity } : integrity,
      release,
    }
  }
  return { ...manifest, pointer: NAVIGATOR, release }
}

/**
 * `navigator.js` with a release live: its entry module's code (linked, and inline cargo: with its data `null`,
 * which `sail serve` fills in), or a pointer to it
 */
export const liveNavigatorSource = async (distRoot: string, record: ReleaseRecord) =>
  codeAtNavigator(record.manifest)
    ? await fsp.readFile(path.join(distRoot, record.app, record.manifest.entry))
    : createPointerSource(record.manifest.entry, record.manifest.exports)

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

/**
 * Writes the app's own files from a release: `navigator.js`, `mariner-manifest.json` and (runtime and inline
 * cargo) `cargo.js`.
 * Nothing else changes: every module the release loads is in the dir already (check with
 * `releaseMissingFiles` first)
 */
export const writeLiveFiles = async (distRoot: string, record: ReleaseRecord) => {
  const appDir = path.join(distRoot, record.app)
  await fsp.mkdir(appDir, { recursive: true })
  await fsp.writeFile(path.join(appDir, NAVIGATOR), await liveNavigatorSource(distRoot, record))
  await fsp.writeFile(path.join(appDir, FILES.manifest), json(liveManifest(record)))
  const cargo = path.join(appDir, `${FILES.cargo}.js`)
  if (record.cargo)
    await fsp.copyFile(path.join(releaseDir(distRoot, record.app, record.id), `${FILES.cargo}.js`), cargo)
  else await fsp.rm(cargo, { force: true })
}

/**
 * An app without a live release (`--no-promote` into a dir that had none): its own files go, its content-hashed
 * modules stay for the releases
 */
export const removeLiveFiles = async (distRoot: string, app: string) => {
  for (const file of [NAVIGATOR, `${NAVIGATOR}.map`, FILES.manifest, `${FILES.cargo}.js`]) {
    await fsp.rm(path.join(distRoot, app, file), { force: true })
  }
}

/**
 * Marks a release live (`live` the first time) and the one it replaces as replaced, then writes the app's
 * files from it. The caller checked its files
 */
export const goLive = async (distRoot: string, record: ReleaseRecord, now: Date) => {
  const previous = currentRelease(distRoot, record.app)
  if (previous !== null && previous !== record.id) {
    const replaced = readRecord(distRoot, record.app, previous)
    if (replaced) await writeRecord(distRoot, { ...replaced, replaced: now.toISOString() })
  }
  const live = record.live ? record : { ...record, live: now.toISOString() }
  if (live !== record) await writeRecord(distRoot, live)
  await writeLiveFiles(distRoot, live)
  return live
}

/** The origin a full import map's URLs carry (`--public-url`), read from the map the dir has */
const importMapOrigin = (distRoot: string) => {
  const map = readJsonSync<{ imports?: Record<string, string> }>(path.join(distRoot, `${FILES.importMap}.json`))
  for (const url of Object.values(map?.imports ?? {})) {
    if (/^https?:\/\//.test(url)) return new URL(url).origin
  }
  return undefined
}

/**
 * After the releases changed: the index, and the import map the dir has (linked: the names-only
 * `importmap.js`; `--import-map`: the full map, composed again with the same origin). `overrides`: whether the
 * map carries the releases for `?mariner=`; by default what the map there now does (`sail build --overrides`)
 */
export const refreshAfterReleases = async (
  distRoot: string,
  rootBase: string | undefined,
  overrides = importMapOverrides(distRoot),
) => {
  await indexReleases(distRoot)
  if (fullImportMapFiles(distRoot).length > 0) {
    const result = composeImportMap({ distRoot, rootBase, publicUrl: importMapOrigin(distRoot) })
    await writeImportMap(distRoot, result.map, { overrides })
  } else if (linkModes(distRoot).pinned.length > 0 || readRecords(distRoot).size > 0) {
    await writeNamesOnlyImportMap(distRoot, rootBase, { overrides })
  }
}

export type GoLiveResult = {
  app: string
  /** The release live now */
  id: string
  /** The release that was live before (null: none) */
  previous: string | null
  /** The canary that ended (null: there was none) */
  canaryStopped: string | null
  /** Files no manifest lists any more, marked for `sail link --prune`'s grace period */
  touched: string[]
}

export class ReleaseError extends Error {
  constructor(
    message: string,
    /** The files the release needs that the dir lacks */
    readonly missing: string[] = [],
  ) {
    super(message)
  }
}

/**
 * `sail rollback`/`sail promote`: makes a release of an app live by rewriting the app's own files from it,
 * ends the app's canary, indexes the releases and writes the import map again. Throws a {@link ReleaseError},
 * having changed nothing, when the release is not in the dir or a file it needs is missing
 */
export const promoteRelease = async (options: {
  distRoot: string
  rootBase?: string
  app: string
  id: string
  now?: Date
}): Promise<GoLiveResult> => {
  const { distRoot, app, id } = options
  const now = options.now ?? new Date()
  const record = readRecord(distRoot, app, id)
  if (!record) throw new ReleaseError(`${app} has no release "${id}" in ${distRoot}`)
  const missing = releaseMissingFiles(distRoot, record, options.rootBase)
  if (missing.length > 0)
    throw new ReleaseError(`${app}@${id} cannot go live: files it needs are not in the dir`, missing)

  const before = listedFiles(distRoot)
  const previous = currentRelease(distRoot, app)
  const canary = readCanary(distRoot, app)
  await goLive(distRoot, record, now)
  await writeCanary(distRoot, app, null)
  await refreshAfterReleases(distRoot, options.rootBase)
  return {
    app,
    id,
    previous,
    canaryStopped: canary?.release ?? null,
    touched: await touchUnlisted(distRoot, before, now),
  }
}

/** Starts, changes or (share 0) stops an app's canary: `share` percent of users get the release (`sail serve`) */
export const setCanary = async (options: {
  distRoot: string
  rootBase?: string
  app: string
  id: string
  share: number
}) => {
  const { distRoot, app, id, share } = options
  if (!(share >= 0 && share <= 100))
    throw new ReleaseError(`A canary share is a percentage from 0 to 100: got ${share}`)
  const record = readRecord(distRoot, app, id)
  if (share > 0) {
    if (!record) throw new ReleaseError(`${app} has no release "${id}" in ${distRoot}`)
    if (currentRelease(distRoot, app) === id)
      throw new ReleaseError(`${app}@${id} is live already: a canary of it changes nothing`)
    const missing = releaseMissingFiles(distRoot, record, options.rootBase)
    if (missing.length > 0)
      throw new ReleaseError(`${app}@${id} cannot be a canary: files it needs are not in the dir`, missing)
  }
  const before = readCanary(distRoot, app)
  await writeCanary(distRoot, app, share > 0 ? { release: id, share } : null)
  await indexReleases(distRoot)
  return { app, id, share, previous: before }
}

/** The app has a dir with releases or a manifest: a name `sail rollback`/`sail promote` can act on */
export const knownApp = (distRoot: string, app: string) =>
  readAppManifest(distRoot, app) !== null || fs.existsSync(path.join(distRoot, FILES.releasesDir, app))
