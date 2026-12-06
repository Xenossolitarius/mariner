import fs from 'node:fs'
import path from 'node:path'
import { FILES } from '../../constants'
import { readJsonSync } from '../../utils/json'
import type { AppManifest } from '../build/navigator-output'
import type { ImportMap } from '../import-map/import-map'
import { appDirsOf, isNamesOnlyImportMap, releaseEntries, type ReleaseEntries } from '../import-map/names-only'
import { readCanary, readRecords } from '../releases/records'
import type { CanaryConfig, ReleaseRecord } from '../releases/types'
import type { SharedManifest } from '../shared/types'

/** One app as `sail serve` gives it out: its live release, the releases it has, a canary */
export type ServedApp = {
  live: string | null
  records: Map<string, ReleaseRecord>
  canary: CanaryConfig | null
}

/** What `sail serve` knows of the dist dir: read again when it may have changed (rollback, a canary, a deploy) */
export type ServeState = {
  apps: Map<string, ServedApp>
  /** Absolute paths of the content-hashed files: the live apps', every release's, the shared packages' */
  immutable: Set<string>
  /** The kind of `importmap.js` the dir has: a linked dir's names-only map, an `--import-map` build's, or none */
  map: 'names-only' | 'full' | null
  /** `importmap.json` (`--import-map`) */
  fullMap: ImportMap | null
  /** Each app's dir URL in the full map */
  dirs: Record<string, string>
  /** The apps the names-only map names (those with a live release) */
  namesOnlyApps: string[]
  /** The releases the maps carry for `?mariner=` (with their entry's integrity in the full map) */
  entries: ReleaseEntries
  fullEntries: ReleaseEntries
}

/** Each app dir's manifest, by the dir's name (the URL it is served at) */
const readServedManifests = (distRoot: string) => {
  if (!fs.existsSync(distRoot)) return []
  return fs
    .readdirSync(distRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== FILES.sharedDir && entry.name !== FILES.releasesDir)
    .map((entry) => ({
      app: entry.name,
      manifest: readJsonSync<AppManifest>(path.join(distRoot, entry.name, FILES.manifest)),
    }))
    .filter((found): found is { app: string; manifest: AppManifest } => !!found.manifest)
}

/** Reads the dist dir: the app manifests, the release records and canaries, the import map, the shared index */
export const loadServeState = (distRoot: string): ServeState => {
  const manifests = readServedManifests(distRoot)
  const records = readRecords(distRoot)
  const apps = new Map<string, ServedApp>()
  const immutable = new Set<string>()
  const addFiles = (app: string, manifest: Partial<Pick<AppManifest, 'entry' | 'files'>>) => {
    for (const file of [manifest.entry ?? '', ...(manifest.files ?? [])]) {
      if (file) immutable.add(path.resolve(distRoot, app, file))
    }
  }
  for (const { app, manifest } of manifests) {
    addFiles(app, manifest)
    apps.set(app, { live: manifest.release?.id ?? null, records: new Map(), canary: null })
  }
  for (const [app, list] of records) {
    const served = apps.get(app) ?? { live: null, records: new Map(), canary: null }
    for (const record of list) {
      served.records.set(record.id, record)
      addFiles(app, record.manifest)
    }
    served.canary = readCanary(distRoot, app)
    apps.set(app, served)
  }
  // navigator.js is never immutable: its URL stays the same from release to release
  for (const app of apps.keys()) immutable.delete(path.resolve(distRoot, app, `${FILES.navigator}.js`))
  const sharedDir = path.join(distRoot, FILES.sharedDir)
  const shared = readJsonSync<SharedManifest>(path.join(sharedDir, FILES.sharedManifest))
  for (const file of shared?.files ?? []) immutable.add(path.resolve(sharedDir, file))

  const script = path.join(distRoot, `${FILES.importMap}.js`)
  const source = fs.existsSync(script) ? fs.readFileSync(script, 'utf8') : null
  const fullMap = readJsonSync<ImportMap>(path.join(distRoot, `${FILES.importMap}.json`))
  const map = source === null ? null : isNamesOnlyImportMap(source) ? 'names-only' : fullMap ? 'full' : null
  return {
    apps,
    immutable,
    map,
    fullMap: map === 'full' ? fullMap : null,
    dirs: map === 'full' && fullMap ? appDirsOf(fullMap.imports, [...apps.keys()]) : {},
    namesOnlyApps: manifests.filter(({ manifest }) => manifest.entry).map(({ app }) => app),
    entries: map === 'names-only' ? releaseEntries(distRoot) : {},
    fullEntries: map === 'full' ? releaseEntries(distRoot, true) : {},
  }
}

/** The state, read again at most once per `ttl` ms (a rollback or a canary change shows within it) */
export const cachedServeState = (distRoot: string, ttl = 1000) => {
  let state: ServeState | undefined
  let readAt = 0
  return () => {
    const now = Date.now()
    if (!state || now - readAt >= ttl) {
      state = loadServeState(distRoot)
      readAt = now
    }
    return state
  }
}
