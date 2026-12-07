import fs from 'node:fs'
import path from 'node:path'
import { FILES, MARINER_DIR } from '../../constants'
import type { AppManifest } from '../build/navigator-output'
import { moduleBlocksOf } from '../generate-types/combine'
import { readCanary, readRecord, readRecords } from '../releases/records'
import { isReleaseIndex, type IndexedManifest } from '../serve/release-index'
import { readAppManifests } from '../shared/shared-dir'
import type { AppVersion, CheckOrigin } from './compare'
import type { VersionTypes } from './types'

const versionOf = (
  manifest: Pick<AppManifest, 'name' | 'exports' | 'imports' | 'lighthouse' | 'helm'>,
  version: string,
  origin: CheckOrigin,
  types?: VersionTypes | null,
): AppVersion => ({
  app: manifest.name,
  version,
  origin,
  exports: manifest.exports ?? [],
  ...(manifest.imports && { imports: manifest.imports }),
  ...(types && { types }),
  ...(manifest.lighthouse && { lighthouse: manifest.lighthouse }),
  ...(manifest.helm && { helm: manifest.helm }),
})

/** A version's declarations from the texts of its manifest's `types` files (null: it has none, or one is missing) */
export const typesOf = (declarations: string | null, against: string | null): VersionTypes | null =>
  declarations === null ? null : { declarations, against: Object.fromEntries(moduleBlocksOf(against ?? '')) }

/** The declarations a manifest names, read from the app's dir (null: none, or not there) */
const readTypes = (distRoot: string, manifest: AppManifest): VersionTypes | null => {
  if (!manifest.types) return null
  const read = (file: string) => {
    try {
      return fs.readFileSync(path.join(distRoot, manifest.name, file), 'utf8')
    } catch {
      return null
    }
  }
  const against = manifest.types.against ? read(manifest.types.against.file) : null
  return typesOf(read(manifest.types.file), against)
}

export type DistVersionsOptions = {
  /** Read each version's declarations (`sail build --types`), for `sail check --types` */
  types?: boolean
  /** Every release the dir keeps too (`release {id}`), not only the live one and a canary: `--all-releases` */
  releases?: boolean
}

/**
 * The versions of each app a dist dir serves: the live one (`{app}/mariner-manifest.json`), and its canary
 * (the release record's manifest, `_releases/{app}/{id}/`) while one runs; with `releases`, every other
 * release it keeps, which only an override runs
 */
export const distVersions = (
  distRoot: string,
  origin: CheckOrigin = 'dist',
  options: DistVersionsOptions = {},
): AppVersion[] => {
  const versions: AppVersion[] = []
  const types = (manifest: AppManifest) => (options.types ? readTypes(distRoot, manifest) : null)
  const records = options.releases ? readRecords(distRoot) : null
  for (const manifest of readAppManifests(distRoot)) {
    versions.push(versionOf(manifest, 'live', origin, types(manifest)))
    const canary = readCanary(distRoot, manifest.name)
    const canaryId = canary && canary.release !== manifest.release?.id ? canary.release : null
    if (canaryId) {
      const record = readRecord(distRoot, manifest.name, canaryId)
      if (record) versions.push(versionOf(record.manifest, `canary ${canaryId}`, origin, types(record.manifest)))
    }
    for (const record of records?.get(manifest.name) ?? []) {
      if (record.id === manifest.release?.id || record.id === canaryId) continue
      versions.push(versionOf(record.manifest, `release ${record.id}`, origin, types(record.manifest)))
    }
  }
  return versions
}

/** Why `--against` could not be read */
export class AgainstError extends Error {}

const isUrl = (value: string) => /^https?:\/\//i.test(value)

/** The names a deployed import map names: `navigator:{app}` keys (full maps), `var apps = […]` (names-only) */
export const appsOfImportMap = (text: string) => {
  const apps = new Set<string>()
  for (const [, name] of text.matchAll(/"navigator:([^"]+)"/g)) apps.add(name)
  const list = /var apps = (\[[^\]]*\])/.exec(text)?.[1]
  if (list) {
    try {
      for (const name of JSON.parse(list) as unknown[]) if (typeof name === 'string') apps.add(name)
    } catch {
      // Not the list a names-only map writes: the keys found are all there is
    }
  }
  return [...apps]
}

type Fetch = (
  url: string,
  init?: { signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>

/**
 * The versions deployed at `against`: a dist dir (its live apps and canaries, with `releases` every release),
 * or a URL. A server with `sail serve --release-index` tells them all (`{url}/_mariner/releases`: live,
 * canary, every release kept); elsewhere (a static host) each app's `{url}/{app}/mariner-manifest.json` is
 * fetched for the apps `apps` names and the ones its import map (`importmap.json`, else `importmap.js`)
 * lists: the live ones only. An app without a manifest there is not deployed. With `types`, each version's
 * declarations are read (fetched from the app's dir)
 */
export const deployedVersions = async (
  against: string,
  apps: string[],
  fetcher: Fetch = fetch as unknown as Fetch,
  options: DistVersionsOptions = {},
): Promise<AppVersion[]> => {
  if (!isUrl(against)) {
    if (!fs.existsSync(against)) throw new AgainstError(`${against} is neither a dist dir nor an http(s) URL`)
    return distVersions(against, 'deployed', options)
  }
  const base = against.replace(/\/+$/, '')
  const get = async (url: string) => {
    try {
      const response = await fetcher(url, { signal: AbortSignal.timeout(15_000) })
      return response.ok ? await response.text() : null
    } catch (error) {
      throw new AgainstError(`${url}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  const typesAt = async (app: string, manifest: Pick<AppManifest, 'types'>) => {
    if (!options.types || !manifest.types) return null
    // Content-hashed files of the app's dir, served as any other
    const dir = `${base}/${encodeURIComponent(app)}`
    const declarations = await get(`${dir}/${manifest.types.file}`)
    const imported = manifest.types.against ? await get(`${dir}/${manifest.types.against.file}`) : null
    return typesOf(declarations, imported)
  }

  const index = await get(`${base}/${MARINER_DIR}/releases`)
  if (index !== null) {
    let answer: unknown
    try {
      answer = JSON.parse(index)
    } catch {
      answer = null
    }
    if (isReleaseIndex(answer)) {
      const versions: AppVersion[] = []
      const add = async (app: string, manifest: IndexedManifest, version: string) =>
        versions.push(versionOf({ ...manifest, name: app }, version, 'deployed', await typesAt(app, manifest)))
      for (const [app, indexed] of Object.entries(answer.apps).sort(([a], [b]) => a.localeCompare(b))) {
        if (indexed.manifest) await add(app, indexed.manifest, 'live')
        const canary = indexed.canary && indexed.canary.release !== indexed.live ? indexed.canary.release : null
        for (const release of indexed.releases) {
          if (release.id === canary) await add(app, release.manifest, `canary ${release.id}`)
          else if (options.releases && release.id !== indexed.live)
            await add(app, release.manifest, `release ${release.id}`)
        }
      }
      return versions
    }
  }

  const names = new Set(apps)
  const map = (await get(`${base}/${FILES.importMap}.json`)) ?? (await get(`${base}/${FILES.importMap}.js`))
  if (map) for (const app of appsOfImportMap(map)) names.add(app)

  const versions: AppVersion[] = []
  for (const app of [...names].sort()) {
    const text = await get(`${base}/${encodeURIComponent(app)}/${FILES.manifest}`)
    if (text === null) continue
    let manifest: AppManifest
    try {
      manifest = JSON.parse(text) as AppManifest
    } catch {
      throw new AgainstError(`${base}/${app}/${FILES.manifest} is not JSON`)
    }
    if (!manifest?.name) continue
    versions.push(versionOf(manifest, 'live', 'deployed', await typesAt(app, manifest)))
  }
  return versions
}
