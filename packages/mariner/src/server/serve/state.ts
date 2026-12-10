import { FILES, HASHED_ISLAND } from '../../constants'
import type { OverlayReleases } from '../../preview/shared'
import { type AppManifest, serverOnlyFiles } from '../build/manifest'
import type { ImportMap } from '../import-map/import-map'
import { hasOverlay, overlayHistory } from '../import-map/overlay'
import {
  appDirsOf,
  type IslandNote,
  islandNoteOf,
  islandRecordOf,
  isNamesOnlyImportMap,
  lighthouseEntryOf,
  releaseEntriesOf,
  type ReleaseEntries,
  helmEntryOf,
} from '../import-map/scripts'
import { byTime, canaryOf, isRecordOf, withOwnModules } from '../releases/record-shape'
import type { CanaryConfig, ReleaseRecord } from '../releases/types'
import type { SharedManifest } from '../shared/types'
import { builtCargoPath, findBuiltCargo } from './cargo-file'
import { insideDist, type MarinerFiles, readJson } from './files'

/** One app as the handler gives it out: its live manifest and release, the releases it has, a canary */
export type ServedApp = {
  /** Its `mariner-manifest.json` (null: the app has only release records) */
  manifest: AppManifest | null
  live: string | null
  records: Map<string, ReleaseRecord>
  canary: CanaryConfig | null
  /**
   * Its releases' built cargo (those whose record says `cargo`), by id: its path in the dist dir
   * (`_releases/{app}/{id}/cargo.mjs`, or `cargo.js` in a release an earlier mariner-fe recorded)
   */
  cargo: Map<string, string>
}

/** What the handler knows of the dist dir: read again when it may have changed (rollback, a canary, a deploy) */
export type ServeState = {
  apps: Map<string, ServedApp>
  /** The dirs with a `navigator.js` (the apps the preview pages list) */
  navigators: string[]
  /**
   * The apps whose dir has a built cargo: its path in the dist dir (`{app}/cargo.mjs`, or `cargo.js` in a dir an
   * earlier mariner-fe built)
   */
  cargo: Map<string, string>
  /** Paths (in the dist dir) of the content-hashed files: the live apps', every release's, the shared packages' */
  immutable: Set<string>
  /**
   * Paths of the server modules (`ssr`: `{app}/server-[hash].mjs`) and their maps the live apps and the releases list:
   * no browser gets them (404), and they are not among `immutable`
   */
  serverOnly: Set<string>
  /**
   * An inline cargo release's copy of its `navigator.js` (`{app}/navigator-[hash].js`), by path: the releases
   * that have it (the same code may be released more than once). Never immutable: the handler fills its data in
   */
  inlineCopies: Map<string, ReleaseRecord[]>
  /** The dir has an `importmap.js` (of any kind) */
  importMapScript: boolean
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
  /** The dir's island runtime (`mariner-island.json`), as the maps note it for the page */
  island?: IslandNote
  /** The dir's `importmap.js` has the overlay (`sail build --overlay`): what it lists of each app's releases */
  overlay?: Record<string, OverlayReleases>
  /**
   * Lighthouse's core, relative to the dir (`_shared/mariner-fe@2/lighthouse-[hash].js`): the names-only map
   * names it `mariner-fe/lighthouse` (the full map has it in `importmap.json`). Null: no app loads it
   */
  lighthouse: string | null
  /** Helm's core, relative to the dir (`_shared/mariner-fe@2/helm-[hash].js`), as `lighthouse` */
  helm: string | null
}

const NAVIGATOR = `${FILES.navigator}.js`

/** Every release record of the dir, by app (each app's oldest first) */
const readRecords = async (files: MarinerFiles) => {
  const records = new Map<string, ReleaseRecord[]>()
  for (const app of await files.list(FILES.releasesDir)) {
    // The shared packages' releases: their files only (readSharedFiles)
    if (app === FILES.sharedDir) continue
    const ids = await files.list(`${FILES.releasesDir}/${app}`)
    const list = await Promise.all(
      ids.map(async (id) => {
        const record = await readJson<ReleaseRecord>(files, `${FILES.releasesDir}/${app}/${id}/${FILES.releaseRecord}`)
        return isRecordOf(record, app, id) ? record : null
      }),
    )
    const found = list.filter((record): record is ReleaseRecord => record !== null)
    if (found.length > 0) records.set(app, found.sort(byTime))
  }
  return records
}

/**
 * The files of the shared packages' releases (`_releases/_shared/{name}@{line}/{id}/release.json`), relative to
 * the shared dir: content-hashed like the live ones (a page may run an earlier build: a rollback, an app on
 * its own pins)
 */
const readSharedFiles = async (files: MarinerFiles) => {
  const dir = `${FILES.releasesDir}/${FILES.sharedDir}`
  const found: string[] = []
  const packages: string[] = []
  for (const name of await files.list(dir)) {
    // A scope (`@vue`): its packages one level down
    if (!name.startsWith('@')) packages.push(name)
    else for (const scoped of await files.list(`${dir}/${name}`)) packages.push(`${name}/${scoped}`)
  }
  for (const pkg of packages) {
    for (const id of await files.list(`${dir}/${pkg}`)) {
      const record = await readJson<{ manifest?: { files?: string[] } }>(
        files,
        `${dir}/${pkg}/${id}/${FILES.releaseRecord}`,
      )
      found.push(...(record?.manifest?.files ?? []))
    }
  }
  return found
}

/**
 * Reads the dist dir: the app manifests, the release records and canaries, the import map, the shared index.
 * `canary`: canaries the handler was given (app → one, or null for none), in place of the app's `canary.json`
 */
export const loadServeState = async (
  files: MarinerFiles,
  canary: Record<string, CanaryConfig | null> = {},
): Promise<ServeState> => {
  const names = await files.list('')
  const dirs = names.filter((name) => name !== FILES.sharedDir && name !== FILES.releasesDir)
  const found = await Promise.all(
    dirs.map(async (app) => ({
      app,
      manifest: await readJson<AppManifest>(files, `${app}/${FILES.manifest}`),
      navigator: (await files.stat(`${app}/${NAVIGATOR}`)) !== null,
      cargo: await findBuiltCargo(files, app),
    })),
  )
  const manifests = found.filter((one): one is typeof one & { manifest: AppManifest } => !!one.manifest)
  const records = await readRecords(files)
  const apps = new Map<string, ServedApp>()
  const immutable = new Set<string>()
  const serverOnly = new Set<string>()
  const addFiles = (app: string, manifest: Partial<Pick<AppManifest, 'entry' | 'files' | 'ssr'>>) => {
    // The entry and the files, none copied into a list
    const entry = manifest.entry ? insideDist(app, manifest.entry) : null
    if (entry) immutable.add(entry)
    for (const file of manifest.files ?? []) {
      const inside = file ? insideDist(app, file) : null
      if (inside) immutable.add(inside)
    }
    for (const file of serverOnlyFiles(manifest)) {
      const inside = insideDist(app, file)
      if (inside) serverOnly.add(inside)
    }
  }
  for (const { app, manifest } of manifests) {
    addFiles(app, manifest)
    apps.set(app, { manifest, live: manifest.release?.id ?? null, records: new Map(), canary: null, cargo: new Map() })
  }
  for (const [app, list] of records) {
    const served = apps.get(app) ?? { manifest: null, live: null, records: new Map(), canary: null, cargo: new Map() }
    for (const record of list) {
      // Live with the shared packages of its build (`--with-shared`): its own modules are what it runs
      const runs = record.id === served.live && served.manifest?.ownPins ? withOwnModules(record) : record
      served.records.set(record.id, runs)
      const cargo = record.cargo ? await findBuiltCargo(files, `${FILES.releasesDir}/${app}/${record.id}`) : null
      if (cargo) served.cargo.set(record.id, cargo)
      addFiles(app, record.manifest)
      if (record.own) addFiles(app, record.own)
    }
    served.canary = Object.hasOwn(canary, app)
      ? canaryOf(canary[app])
      : canaryOf(await readJson<CanaryConfig>(files, `${FILES.releasesDir}/${app}/${FILES.canary}`))
    apps.set(app, served)
  }
  // navigator.js is never immutable: its URL stays the same from release to release
  for (const app of apps.keys()) immutable.delete(`${app}/${NAVIGATOR}`)
  // Nor a server module: it is never served
  for (const file of serverOnly) immutable.delete(file)
  // Nor an inline cargo release's copy of it: a request for it gets that release's data
  const inlineCopies = new Map<string, ReleaseRecord[]>()
  for (const [app, served] of apps) {
    for (const record of served.records.values()) {
      const copy = record.manifest.cargo === 'inline' ? insideDist(app, record.manifest.entry) : null
      if (!copy) continue
      immutable.delete(copy)
      const holders = inlineCopies.get(copy)
      if (holders) holders.push(record)
      else inlineCopies.set(copy, [record])
    }
  }
  // Each app's releases as they run (an app live with its own shared modules: those)
  const running = new Map([...records.keys()].map((app) => [app, [...apps.get(app)!.records.values()]]))
  const shared = await readJson<SharedManifest>(files, `${FILES.sharedDir}/${FILES.sharedManifest}`)
  for (const file of [...(shared?.files ?? []), ...(await readSharedFiles(files))]) {
    const inside = insideDist(FILES.sharedDir, file)
    if (inside) immutable.add(inside)
  }

  // The island runtime's content-hashed copies (a page may hold an earlier one's URL): immutable
  for (const name of names) if (HASHED_ISLAND.test(name)) immutable.add(name)
  const island = islandNoteOf(islandRecordOf(await readJson<unknown>(files, FILES.islandRecord)))

  const script = await files.read(`${FILES.importMap}.js`)
  const source = script ? new TextDecoder().decode(script.subarray(0, 256)) : null
  const fullMap = await readJson<ImportMap>(files, `${FILES.importMap}.json`)
  const map = source === null ? null : isNamesOnlyImportMap(source) ? 'names-only' : fullMap ? 'full' : null
  const overlay =
    map && source !== null && hasOverlay(source)
      ? overlayHistory(
          new Map(
            [...apps]
              .sort(([a], [b]) => a.localeCompare(b))
              .map(([app, served]) => [
                app,
                {
                  live: served.live,
                  canary: served.canary,
                  releases: [...served.records.values()].map(({ id, at }) => ({ id, at })),
                },
              ]),
          ),
        )
      : undefined
  const cargoOf = new Map<string, string>()
  for (const one of found) if (one.cargo) cargoOf.set(one.app, one.cargo)
  const lighthouse = lighthouseEntryOf(shared?.packages ?? [])
  const helm = helmEntryOf(shared?.packages ?? [])
  return {
    ...(island && { island }),
    ...(overlay && { overlay }),
    apps,
    navigators: found.filter((one) => one.navigator).map((one) => one.app),
    cargo: cargoOf,
    immutable,
    serverOnly,
    inlineCopies,
    importMapScript: script !== null,
    map,
    fullMap: map === 'full' ? fullMap : null,
    dirs: map === 'full' && fullMap ? appDirsOf(fullMap.imports, [...apps.keys()]) : {},
    namesOnlyApps: manifests.filter(({ manifest }) => manifest.entry).map(({ app }) => app),
    entries: map === 'names-only' ? releaseEntriesOf(running) : {},
    fullEntries: map === 'full' ? releaseEntriesOf(running, true) : {},
    lighthouse: lighthouse && `${FILES.sharedDir}/${lighthouse}`,
    helm: helm && `${FILES.sharedDir}/${helm}`,
  }
}

/**
 * The cargo modules the dir has: the live apps' (`{app}/cargo.mjs`) and the releases' (what the cargo caches keep),
 * by the name each has
 */
export const servedCargoFiles = (read: ServeState) => {
  const releases = new Set<string>()
  for (const served of read.apps.values()) for (const file of served.cargo.values()) releases.add(file)
  return { live: new Set(read.cargo.values()), releases }
}

/**
 * The built cargo the live app runs: the one its dir has, else where a build writes it (a run of a file that is not
 * there fails, and the data is `null`)
 */
export const liveCargoFile = (read: Pick<ServeState, 'cargo'>, app: string) =>
  read.cargo.get(app) ?? builtCargoPath(app)

/** A release's built cargo, as {@link liveCargoFile} */
export const releaseCargoFile = (served: Pick<ServedApp, 'cargo'> | undefined, app: string, id: string) =>
  served?.cargo.get(id) ?? builtCargoPath(`${FILES.releasesDir}/${app}/${id}`)

const withAll = (into: Set<string>, more: Iterable<string>) => {
  for (const one of more) into.add(one)
  return into
}

/**
 * The files of the dir whose bytes never change, for `MarinerFiles.immutable`: the immutable ones, and the server
 * modules with their maps (content-hashed too, though no browser gets them: the render service stats them per call)
 */
export const unchangingFiles = (state: Pick<ServeState, 'immutable' | 'serverOnly'>): ReadonlySet<string> =>
  state.serverOnly.size === 0 ? state.immutable : withAll(new Set(state.immutable), state.serverOnly)

/**
 * The state, read again at most once per `ttl` ms (a rollback or a canary change shows within it). Requests
 * that come while it is read wait for that read. `latest()`: the last one read (null before the first)
 */
export const createStateCache = (read: () => Promise<ServeState>, ttl = 1000) => {
  let state: Promise<ServeState> | undefined
  let latest: ServeState | null = null
  let readAt = 0
  const get = () => {
    const now = Date.now()
    if (!state || now - readAt >= ttl) {
      readAt = now
      const reading = read()
      state = reading
      reading.then(
        (value) => {
          latest = value
        },
        () => {
          // A read that failed is tried again by the next request
          if (state === reading) state = undefined
        },
      )
    }
    return state
  }
  return { get, latest: () => latest }
}
