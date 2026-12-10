import { LRUCache } from 'lru-cache'
import { FILES } from '../../constants'
import { BUILT_CARGO_PATTERN } from '../../constants/built-cargo'
import { SERVER_MODULE_FILE } from '../build/manifest'
import { namesOnlyMapApps } from '../import-map/scripts'
import type { ReleaseIndex } from '../releases/types'
import { contentTag } from '../utils/sha256'
import type { CargoLoader } from './cargo-cache'
import type { MarinerFileInfo, MarinerFiles } from './files'

// The dist dir on another server: a static host, a bucket, a CDN (`createMarinerHandler({ origin })`, the Nitro
// module's `origin`), read over fetch. So the handler runs at the edge in front of the host it reads: the
// release choice, canaries and overrides there, the files from the host. No imports of Node

export type RemoteFilesOptions = {
  /**
   * Headers for every request to the origin: an `Authorization` for a private bucket. A function is called for
   * each request (a token that rotates)
   */
  headers?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>)
  /** The fetch to use; default the global one */
  fetch?: (input: URL, init: RequestInit) => Promise<Response>
  /**
   * How long a file that may change (a manifest, a release record, `navigator.js`, the import map) is used
   * before the origin is asked again (with `If-None-Match`), in ms. Default 1000. The content-hashed files the
   * handler names are kept without asking again
   */
  ttl?: number
  /** How many bytes of files it keeps in memory (the least recently used go first). Default 32 MiB */
  maxBytes?: number
  /**
   * The apps' dirs, when the origin has no release index (`_releases/mariner-releases.json`) and no import map
   * to find them by: a static host lists no directories
   */
  apps?: string[]
}

/** A file as the origin last answered it: its bytes (null: none), and what to revalidate it with */
type Entry = {
  bytes: Uint8Array | null
  info: MarinerFileInfo | null
  etag?: string
  lastModified?: string
}

/** A file the origin does not have (or refuses) */
const MISSING: Entry = { bytes: null, info: null }

/** The cache's clock: `Date.now`, as a test's fake timers move it (`performance` may be another object then) */
const DATE_CLOCK = { now: () => Date.now() }
/** Asked of the origin each time (a `ttl` of 0) */
const REVALIDATE = { forceRefresh: true } as const

const decoder = new TextDecoder()

/** A path as a URL path: each segment encoded, `@` kept (`_shared/vue@3/…`) */
const urlPath = (file: string) =>
  file
    .split('/')
    .map((segment) => encodeURIComponent(segment).replace(/%40/g, '@'))
    .join('/')

/**
 * The dist dir at `origin` (`https://static.example.com/cdn/`: what `sail build` wrote to `{dist}/{rootBase}`,
 * uploaded as it is), read over fetch: a missing file is a `404` (or `410`), a refused one (`401`, `403`)
 * counts as missing and is said once. Each file is fetched when first asked for and kept: the content-hashed
 * ones the handler names (`immutable`) until memory runs short, the others for `ttl`, then revalidated. While
 * the origin cannot be reached (or answers `5xx`), the copy it has is used. `list` reads what the dir says
 * of itself: the release index, the import map, the island runtime's record (a static host lists nothing)
 */
export const remoteFiles = (origin: string | URL, options: RemoteFilesOptions = {}): MarinerFiles => {
  const base = new URL(origin)
  if (!base.pathname.endsWith('/')) base.pathname += '/'
  const request = options.fetch ?? ((input: URL, init: RequestInit) => fetch(input, init))
  const ttl = options.ttl ?? 1000
  const maxBytes = options.maxBytes ?? 32 * 1024 * 1024
  let immutable: ReadonlySet<string> = new Set()
  const refused = new Set<number>()
  const ask = async (file: string, known: Entry | undefined): Promise<Entry> => {
    const url = new URL(urlPath(file), base)
    const given = typeof options.headers === 'function' ? await options.headers() : options.headers
    const headers = new Headers(given)
    if (known?.bytes && known.etag) headers.set('If-None-Match', known.etag)
    else if (known?.bytes && known.lastModified) headers.set('If-Modified-Since', known.lastModified)
    let response: Response
    try {
      response = await request(url, { headers })
    } catch (error) {
      // Unreachable: the copy it has, else the failure
      if (known) return known
      throw error
    }
    if (response.status === 304 && known) return known
    if (response.ok) {
      const bytes = new Uint8Array(await response.arrayBuffer())
      return {
        bytes,
        info: { size: bytes.length, etag: contentTag(bytes) },
        ...(response.headers.get('etag') && { etag: response.headers.get('etag')! }),
        ...(response.headers.get('last-modified') && { lastModified: response.headers.get('last-modified')! }),
      }
    }
    await response.body?.cancel()
    if (response.status === 404 || response.status === 410) return MISSING
    if (response.status === 401 || response.status === 403) {
      if (!refused.has(response.status)) {
        refused.add(response.status)
        console.warn(
          `[mariner] The origin refused ${url.href} (${response.status}): a private bucket needs its credentials in the origin's headers`,
        )
      }
      return MISSING
    }
    if (known) return known
    throw new Error(`[mariner] The origin answered ${url.href} with ${response.status}`)
  }

  // Each file as the origin last answered it, the least recently used dropped past `maxBytes` (a file larger
  // than that is never kept). A file asked for while stale is asked of the origin once, however many requests
  // want it at the time, with the copy to revalidate; a content-hashed file the handler names, with bytes, is
  // kept without asking again (no `ttl`)
  const files = new LRUCache<string, Entry>({
    // lru-cache takes a positive integer: none at all is one byte (only what is asked for now is kept)
    maxSize: Math.max(1, Math.floor(maxBytes)),
    sizeCalculation: (entry) => Math.max(1, entry.bytes?.length ?? 0),
    ...(ttl > 0 && Number.isFinite(ttl) && { ttl: Math.ceil(ttl) }),
    ttlResolution: 0,
    perf: DATE_CLOCK,
    // A file dropped while asked for is still given to whoever waits for it
    ignoreFetchAbort: true,
    fetchMethod: async (file, known, { options }) => {
      const entry = known?.bytes && immutable.has(file) ? known : await ask(file, known)
      if (entry.bytes && immutable.has(file)) options.ttl = 0
      return entry
    },
  })
  const entryOf = async (file: string): Promise<Entry> =>
    (await (ttl > 0 ? files.fetch(file) : files.fetch(file, REVALIDATE))) ?? MISSING

  const text = async (file: string) => {
    const { bytes } = await entryOf(file)
    return bytes ? decoder.decode(bytes) : null
  }
  const json = async <T>(file: string): Promise<T | null> => {
    const source = await text(file)
    try {
      return source === null ? null : (JSON.parse(source) as T)
    } catch {
      return null
    }
  }
  const index = () =>
    json<ReleaseIndex & { shared?: Record<string, { releases?: { id: string }[] }> }>(
      `${FILES.releasesDir}/${FILES.releasesIndex}`,
    )

  /** The dir's top level: the apps the index, the maps and the options name; the shared and release dirs; the island runtime */
  const topLevel = async () => {
    const [releases, script, map, island] = await Promise.all([
      index(),
      text(`${FILES.importMap}.js`),
      json<{ imports?: Record<string, string> }>(`${FILES.importMap}.json`),
      json<{ file?: unknown; map?: unknown }>(FILES.islandRecord),
    ])
    const names = new Set<string>([FILES.sharedDir, FILES.releasesDir, ...(options.apps ?? [])])
    for (const app of Object.keys(releases?.apps ?? {})) names.add(app)
    for (const app of (script !== null && namesOnlyMapApps(script)) || []) names.add(app)
    for (const key of Object.keys(map?.imports ?? {})) {
      if (key.startsWith('navigator:')) names.add(key.slice('navigator:'.length))
    }
    for (const file of [island?.file, island?.map]) {
      if (typeof file === 'string' && !file.includes('/')) names.add(file)
    }
    return [...names]
  }

  return {
    read: async (file) => (await entryOf(file)).bytes,
    stat: async (file) => (await entryOf(file)).info,
    list: async (dir) => {
      if (dir === '') return topLevel()
      // Under _releases: the apps and the shared packages the index has, and their releases
      const [top, owner, ...rest] = dir.split('/')
      if (top !== FILES.releasesDir) return []
      const releases = await index()
      const ids = (history: { releases?: { id: string }[] } | undefined) =>
        (history?.releases ?? []).map((release) => release.id)
      if (owner === undefined) {
        return [...Object.keys(releases?.apps ?? {}), ...(releases?.shared ? [FILES.sharedDir] : [])]
      }
      if (owner !== FILES.sharedDir) return rest.length === 0 ? ids(releases?.apps[owner]) : []
      // The packages as a dir holds them: a scope (`@vue`) with its packages below it
      const shared = releases?.shared ?? {}
      const below = rest.join('/')
      if (Object.hasOwn(shared, below)) return ids(shared[below])
      const prefix = below ? `${below}/` : ''
      return [
        ...new Set(
          Object.keys(shared)
            .filter((pkg) => pkg.startsWith(prefix))
            .map((pkg) => pkg.slice(prefix.length).split('/')[0]),
        ),
      ]
    },
    immutable: (paths) => {
      immutable = paths
    },
  }
}

/**
 * A built cargo of the dir, either name (`cargo.mjs`, `cargo.js` of an earlier build): an app's (`app1/cargo.mjs`) or
 * a release's (`_releases/app1/v1/cargo.mjs`)
 */
const CARGO_FILE = new RegExp(`^(?:${FILES.releasesDir}/[^/]+/[^/]+|[^/]+)/${BUILT_CARGO_PATTERN}$`)

/** A cargo module of the server's own: it never changes while the server runs */
const SERVER_CARGO: MarinerFileInfo = { size: 0, etag: 'server' }

/** `createMarinerHandler`'s `origin`: the dir's URL, or it with how to read it */
export type MarinerOrigin = string | ({ url: string } & RemoteFilesOptions)

/**
 * The files of an origin for the handler, the code it runs aside: a built cargo is never read from the origin
 * (the handler would import code a static host serves), only from the cargo modules the server has (`cargo`,
 * the Nitro module bundles them), each there for as long as the server runs. Nor an `ssr` app's server module
 * (`{app}/server-[hash].mjs`) or its map: with `serverModules` (the server's own, which the Nitro module bundles) one
 * is there (`SERVER_CARGO`'s tag; its import fails when the server lacks it), without none is
 */
export const originFiles = (
  origin: MarinerOrigin,
  cargo: CargoLoader | undefined,
  serverModules = false,
): MarinerFiles => {
  const { url, ...options } = typeof origin === 'string' ? { url: origin } : origin
  const remote = remoteFiles(url, options)
  const ownCode = (file: string) => CARGO_FILE.test(file) || SERVER_MODULE_FILE.test(file)
  return {
    ...remote,
    read: (file) => (ownCode(file) ? Promise.resolve(null) : remote.read(file)),
    stat: async (file) => {
      if (SERVER_MODULE_FILE.test(file)) return serverModules && !file.endsWith('.map') ? SERVER_CARGO : null
      if (!CARGO_FILE.test(file)) return remote.stat(file)
      if (!cargo) return null
      try {
        await cargo(file, SERVER_CARGO)
        return SERVER_CARGO
      } catch {
        return null
      }
    },
  }
}
