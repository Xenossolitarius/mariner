import fs from 'node:fs'
import { FILES } from '../../constants'
import type { AppManifest } from '../build/navigator-output'
import { readCanary, readRecord } from '../releases/records'
import { readAppManifests } from '../shared/shared-dir'
import type { AppVersion, CheckOrigin } from './compare'

const versionOf = (manifest: AppManifest, version: string, origin: CheckOrigin): AppVersion => ({
  app: manifest.name,
  version,
  origin,
  exports: manifest.exports ?? [],
  ...(manifest.imports && { imports: manifest.imports }),
})

/**
 * The versions of each app a dist dir serves: the live one (`{app}/mariner-manifest.json`), and its canary
 * (the release record's manifest, `_releases/{app}/{id}/`) while one runs
 */
export const distVersions = (distRoot: string, origin: CheckOrigin = 'dist'): AppVersion[] => {
  const versions: AppVersion[] = []
  for (const manifest of readAppManifests(distRoot)) {
    versions.push(versionOf(manifest, 'live', origin))
    const canary = readCanary(distRoot, manifest.name)
    if (!canary || canary.release === manifest.release?.id) continue
    const record = readRecord(distRoot, manifest.name, canary.release)
    if (record) versions.push(versionOf(record.manifest, `canary ${canary.release}`, origin))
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
 * The versions deployed at `against`: a dist dir (its live apps and canaries), or a URL, where each app's
 * `{url}/{app}/mariner-manifest.json` is fetched for the apps `apps` names and the ones its import map
 * (`importmap.json`, else `importmap.js`) lists. An app without a manifest there is not deployed
 */
export const deployedVersions = async (
  against: string,
  apps: string[],
  fetcher: Fetch = fetch as unknown as Fetch,
): Promise<AppVersion[]> => {
  if (!isUrl(against)) {
    if (!fs.existsSync(against)) throw new AgainstError(`${against} is neither a dist dir nor an http(s) URL`)
    return distVersions(against, 'deployed')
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
    if (manifest?.name) versions.push(versionOf(manifest, 'live', 'deployed'))
  }
  return versions
}
