import { FILES, MARINER_DIR, PREVIEW_DIR } from '../../constants'
import type { PanelCargo, PanelCargoRun } from '../../preview/shared'
import { type AppManifest, codeAtNavigator, createPointerSource } from '../build/manifest'
import { pageRoutesOf } from '../helm/tables'
import { pageBeaconsOf } from '../lighthouse/page-beacons'
import {
  cargoModes,
  createFullImportMapScript,
  createNamesOnlyImportMapScript,
  mapRoot,
  OVERRIDE_PARAMETER,
  withChosenReleases,
} from '../import-map/scripts'
import {
  chooseRelease,
  newSeed,
  parseCookies,
  parseReleaseList,
  RELEASE_COOKIE,
  RELEASE_HEADER,
  type ReleaseChoice,
  SEED_COOKIE,
  SEED_MAX_AGE,
} from '../releases/choice'
import { plainRelease, signedRelease } from '../releases/signing'
import type { CanaryConfig, ReleaseRecord } from '../releases/types'
import { JS, MIME_TYPES } from '../utils/mime'
import { bytesOf, contentTag } from '../utils/sha256'
import { escapeRegExp, urlBase } from '../utils/url'
import { callCargo, type CargoLoader, createCargoCache } from './cargo-cache'
import { releaseIndexOf } from './release-index'
import { insideDist, type MarinerFiles } from './files'
import { cargoLiteral, injectInlineCargo } from './inline-cargo'
import { answerOverride } from './override'
import type { PreviewFetch, PreviewFetchOptions } from './preview-fetch'
import { type MarinerOrigin, originFiles } from './remote-files'
import { createStateCache, loadServeState, type ServeState } from './state'

// The serve handler: a dist dir answered as `(Request) => Promise<Response>`, on any runtime with fetch's
// Request and Response (Node, Deno, Bun, Workers). `sail serve` is it behind a node:http adapter
// (node-adapter.ts); the Nitro module mounts it. Nothing here imports Node, not even lazily: what a dist dir
// on disk and the preview pages need comes in `HandlerParts` (mariner-handler.ts gives Node's), so a bundle of
// this module for Workers has no Node-only chunk

/** Content-hashed files never change, so browsers and CDNs may keep them forever */
export const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable'
/** navigator.js (the code, or a pointer), import maps and everything else: always revalidate */
export const CACHE_REVALIDATE = 'no-cache'
/** What a response that depends on the request's release choice varies by (with the CORS origin) */
export const VARY_RELEASE = 'Origin, Cookie, Mariner-Release'

/** The preview pages (`--preview`): Node only, they read the host template from disk */
export type MarinerPreviewOptions = {
  /** The host template; default `mariner.host.html` in the working directory */
  template?: string
  /** @internal The preview panel's module; default mariner-fe's own `dist/preview/index.mjs` */
  panel?: string
}

export type MarinerHandlerOptions = {
  /**
   * Where `sail build` wrote, on disk (`sail serve --dist`; default `dist`): the files are read from
   * `{dist}/{rootBase}` through `node:fs` (Node, Bun, Deno), each cargo imported with `import()`
   */
  dist?: string
  /**
   * Or the files from elsewhere (a bundle, a store): `{dist}/{rootBase}` as `MarinerFiles` (paths relative to
   * it). Give `cargo` with them
   */
  files?: MarinerFiles
  /**
   * Or the dir on another server, read over fetch: a static host, a bucket, a CDN (`{dist}/{rootBase}` as
   * uploaded: `https://static.example.com/cdn/`), with how to read it (`{ url, headers }`: an `Authorization`
   * for a private bucket). The handler in front of it (at the edge) chooses the releases. It never imports
   * code from the origin: runtime and inline cargo run from `cargo` (the cargo modules, bundled with the
   * server), and without it their data is `null`
   */
  origin?: MarinerOrigin
  /**
   * How a `cargo.js` is imported, with `files` or `origin` (with `dist`: Node's `import()`, once per version of
   * the file). With `origin`, a cargo is there when this resolves for its path
   */
  cargo?: CargoLoader
  /** The URL path the dir is served under (`sail build --rootBase`): `cdn` for `/cdn/…`; default none */
  rootBase?: string
  /**
   * Overrides (`sail serve --overrides`; off by default): the `Mariner-Release` header, the `mariner_release`
   * cookie, the override endpoint (`/{rootBase}/_mariner/override`) and, without `overrideSecret`, the releases
   * the import map carries for `?mariner=`. Off, nothing a request says picks a release; a canary still applies
   */
  overrides?: boolean
  /**
   * With overrides on: take only override values signed with this secret (`SAIL_OVERRIDE_SECRET`; `sail releases
   * sign` mints them), in the header, the cookie and the endpoint. The import map then carries no releases:
   * `?mariner=` runs in the browser, where nothing can check a signature
   */
  overrideSecret?: string
  /**
   * Canaries, by app, in place of the app's `_releases/{app}/canary.json` (`sail promote --canary` writes it):
   * `{ release, share }` (share in percent), or null for none. An app not named keeps its file's
   */
  canary?: Record<string, CanaryConfig | null>
  /** How long what it read of the dir (manifests, releases, canaries) is used before it reads it again, in ms. Default 1000 */
  releaseTtl?: number
  /** `sail serve --preview`: the preview pages at `/{rootBase}/_preview/…` (Node only; off by default) */
  preview?: boolean | MarinerPreviewOptions
  /**
   * `sail serve --release-index`: `/{rootBase}/_mariner/releases` answers each app's versions (live, canary,
   * every release kept: the names they export and import, their declarations' files; no cargo), so `sail
   * check --against <url>` sees canaries and releases. Off by default (404)
   */
  releaseIndex?: boolean
  /**
   * Mariner's CORS (default on): any origin may load the files, a request with an `Origin` gets it back with
   * credentials allowed, every answer varies by `Origin`, preflights are answered. Off: no CORS headers at all
   * (something in front answers them)
   */
  cors?: boolean
}

/**
 * What a cache in front keys a response by (Nitro's `cache` route rule: `varies`, `allowCookies`,
 * `allowQuery`). Under one, a response the request's release choice decides (`cargo-data.js`, an inline cargo
 * `navigator.js`) leaves `Cache-Control` and `Vary` to that cache when everything the choice reads is keyed,
 * and is `no-store` when it is not, when it draws a canary seed (it sets the cookie) or when its cargo failed
 */
export type MarinerCacheKey = {
  /** The cookies the cache keys by (true: the whole `Cookie` header) */
  cookies: string[] | true
  /** The request headers it keys by, in lower case */
  headers: string[]
  /** The query parameters it keys by (true: the whole query) */
  query: string[] | true
}

export type MarinerHandlerContext = {
  /** A cache in front keys this response by these (see `MarinerCacheKey`); absent: none */
  cached?: MarinerCacheKey
}

export type MarinerHandler = {
  (request: Request, context?: MarinerHandlerContext): Promise<Response>
  /** Stops what the handler watches (the preview's host template) */
  close: () => void
}

/**
 * An app's cargo for the preview panel: the last run of a cargo the handler runs per request (runtime, inline,
 * or a build's `cargo.js` whose manifest names no mode), the build's (in its code), or none
 */
const previewCargo = (
  manifest: AppManifest | null | undefined,
  cargoFile: boolean,
  run: PanelCargoRun | undefined,
): PanelCargo => {
  const mode = manifest?.cargo
  if (mode === 'runtime' || mode === 'inline') return { cargo: true, mode, run: run ?? null }
  if (mode === 'build') return { cargo: 'build' }
  return cargoFile ? { cargo: true, run: run ?? null } : { cargo: false }
}

/**
 * The entry an import map names a release by: its hashed entry, with its integrity; an inline cargo release
 * (`inline`: app → its URL in the map, relative to the app's dir): `navigator.js`, without, as the handler
 * answers it per request
 */
const mapEntry = (app: string, record: ReleaseRecord, inline: Record<string, string>) =>
  inline[app] !== undefined
    ? { entry: inline[app] }
    : { entry: record.manifest.entry, integrity: record.manifest.integrity[record.manifest.entry] }

/**
 * A canary seed in a navigator.js URL (`?mariner_seed=`): where an import map names an inline cargo release,
 * as a module script of another origin sends no cookie. It picks nothing a seed cookie could not
 */
const seedInUrl = (url: URL) => {
  const value = url.searchParams.get(SEED_COOKIE)
  return value && /^[\w-]{1,64}$/.test(value) ? value : undefined
}

/** The request names this entity tag in `If-None-Match` (weak or strong, one of a list, or `*`) */
const notModified = (request: Request, etag: string) => {
  const header = request.headers.get('if-none-match')
  if (!header) return false
  return header.split(',').some((tag) => {
    const trimmed = tag.trim()
    return trimmed === '*' || trimmed.replace(/^W\//, '') === etag
  })
}

/** Bytes as a body: the handler's never sit in a SharedArrayBuffer */
const asBody = (bytes: Uint8Array) => bytes as Uint8Array<ArrayBuffer>

/** A path's extension in lower case, as `path.extname` gives it (`''` for `.hidden` or none) */
const extensionOf = (file: string) => {
  const name = file.slice(file.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/**
 * @internal What the handler takes from its runtime besides fetch: a dist dir on disk (`dist`: Node's files and
 * `import()`) and the preview pages (Node only). `createMarinerHandler` gives both, loaded when first used
 */
export type HandlerParts = {
  disk?: (dist: string, rootBase: string) => { files: MarinerFiles; cargo: CargoLoader }
  preview?: () => Promise<{ createPreviewFetch: (options: PreviewFetchOptions) => PreviewFetch }>
}

const noCargo: CargoLoader = () => Promise.reject(new Error('the handler was given files without a cargo loader'))

/** What of a request a response made for it reads besides the overrides' header and cookie */
type RequestReads = { query: boolean; seed: boolean }
const CARGO_DATA_READS: RequestReads = { query: false, seed: true }
const INLINE_NAVIGATOR_READS: RequestReads = { query: true, seed: true }
const INLINE_COPY_READS: RequestReads = { query: false, seed: false }
/** No cargo run (HEAD, or a release without one): the data is `null` */
const NO_RUN = { literal: 'null', failed: false }

/**
 * The handler of a built dist dir, as `sail serve` answers it: the apps' files (content-hashed ones
 * immutable), `navigator.js` and the import maps of the release each request runs (an override, a canary, the
 * live one), runtime cargo (`cargo-data.js`) and inline cargo (in `navigator.js`) run per request, the
 * override endpoint and, with `preview` (and `parts.preview`), the preview pages. `files` (and `cargo`), or
 * `dist` with `parts.disk`
 */
export const createHandler = (options: MarinerHandlerOptions, parts: HandlerParts = {}): MarinerHandler => {
  const sources = [options.dist, options.files, options.origin].filter((source) => source !== undefined)
  if (sources.length > 1) throw new Error('[mariner] Give the handler one of dist, files and origin')
  if (!options.files && !options.origin && !parts.disk) {
    throw new Error('[mariner] A dist dir on disk needs createMarinerHandler (mariner-fe/server): else give files')
  }
  const disk = options.files || options.origin ? null : parts.disk!(options.dist ?? 'dist', options.rootBase ?? '')
  const files = options.origin ? originFiles(options.origin, options.cargo) : (options.files ?? disk!.files)
  const load = options.cargo ?? disk?.cargo ?? noCargo
  const root = urlBase(options.rootBase)
  const overrides = options.overrides === true
  const secret = overrides && options.overrideSecret ? options.overrideSecret : undefined
  const accept = secret ? signedRelease(secret) : plainRelease
  const cors = options.cors !== false
  const overridePath = `${root}/${MARINER_DIR}/override`
  const choicePath = `${root}/${MARINER_DIR}/choice`
  const releaseIndexPath = `${root}/${MARINER_DIR}/releases`
  const appFile = new RegExp(`^${escapeRegExp(root)}/([^/]+)/(${FILES.navigator}|${FILES.cargoData})\\.js$`)
  const importMapFile = new RegExp(`^${escapeRegExp(root)}/${FILES.importMap}\\.(js|json)$`)
  const appCargoFile = new RegExp(`^${escapeRegExp(root)}/[^/]+/${FILES.cargo}\\.js$`)
  /** A file of the dir no browser gets (a path relative to it): the release records, an app's built cargo */
  const builtCargo = new RegExp(`^[^/]+/${FILES.cargo}\\.js$`)
  const isServerOnly = (file: string) =>
    file === FILES.releasesDir || file.startsWith(`${FILES.releasesDir}/`) || builtCargo.test(file)

  // Each cargo module is imported once per version of its file: the live apps' and the releases' apart
  const liveCargo = createCargoCache(load, 256)
  const releaseCargo = createCargoCache(load, 32)
  const state = createStateCache(async () => {
    const read = await loadServeState(files, options.canary)
    files.immutable?.(read.immutable)
    // Only the cargo files the dir still has stay
    liveCargo.keep(new Set([...read.cargo].map((app) => `${app}/${FILES.cargo}.js`)))
    releaseCargo.keep(
      new Set(
        [...read.apps].flatMap(([app, served]) =>
          [...served.records.values()]
            .filter((record) => record.cargo)
            .map((record) => `${FILES.releasesDir}/${app}/${record.id}/${FILES.cargo}.js`),
        ),
      ),
    )
    return read
  }, options.releaseTtl)

  // Each app's last cargo run (runtime, inline), for the preview panel
  const lastRuns = new Map<string, PanelCargoRun>()
  // What a cache rule left unkeyed, said once per path
  const warned = new Set<string>()
  // With an origin: the apps whose cargo this server does not have, said once each
  const missingCargo = new Set<string>()
  const cargoMissing = (app: string, mode: string, file: string) => {
    if (missingCargo.has(app)) return
    missingCargo.add(app)
    console.warn(
      `[mariner] ${app} has ${mode} cargo, but this server has no ${file}: a handler over an origin never imports code from it, so the data is null. Give the handler the cargo modules (cargo; the Nitro module bundles them), or build ${app} with build cargo`,
    )
  }

  /**
   * Runs a cargo module for a request: its data as a JavaScript literal, `null` when it fails (or its data
   * has no JSON text). The run is kept for the preview panel
   */
  const runRequestCargo = async (app: string, file: string, cache: ReturnType<typeof createCargoCache>) => {
    let data: unknown = null
    let literal = 'null'
    let error: string | undefined
    const started = performance.now()
    try {
      const info = await files.stat(file)
      if (!info) throw new Error(`${file} is not there`)
      data = (await callCargo(await cache.get(file, info))) ?? null
      literal = cargoLiteral(data)
    } catch (failure) {
      // Cargo failed: the navigator receives null
      data = null
      error = failure instanceof Error ? failure.message : String(failure)
    }
    const ms = Math.round(performance.now() - started)
    lastRuns.set(app, { data, ms, at: Date.now(), ...(error !== undefined && { error }) })
    return { literal, failed: error !== undefined }
  }

  /** An inline cargo release's run: its cargo's data, or `null` when there is none (over an origin: said) */
  const inlineRun = async (app: string, file: string, live: boolean) => {
    if (await files.stat(file)) return runRequestCargo(app, file, live ? liveCargo : releaseCargo)
    if (!options.origin) return NO_RUN
    cargoMissing(app, 'inline', file)
    return { literal: 'null', failed: true }
  }

  const loadPreview = parts.preview
  const previewOptions = options.preview && loadPreview ? (options.preview === true ? {} : options.preview) : null
  let preview: Promise<PreviewFetch> | undefined
  const previewHandler = () => {
    preview ??= loadPreview!().then(({ createPreviewFetch }) => {
      const latest = () => state.latest()
      const settings: PreviewFetchOptions = {
        root,
        mode: 'serve',
        apps: () => latest()?.navigators ?? [],
        // The manifest lists the entry's exports (a build without one: try it)
        mounts: (app) => {
          const exports = latest()?.apps.get(app)?.manifest?.exports
          return !exports || exports.includes('navigator')
        },
        // A build with an import map: it goes first, as on a host page
        importMap: () => latest()?.importMapScript ?? false,
        template: previewOptions?.template,
        panel: previewOptions?.panel,
        cargo: (app) =>
          previewCargo(latest()?.apps.get(app)?.manifest, latest()?.cargo.has(app) ?? false, lastRuns.get(app)),
        warn: (message) => console.warn(`[mariner] ${message}`),
      }
      return createPreviewFetch(settings)
    })
    return preview
  }

  /** Whether an app's canary can pick its release (as `chooseRelease` checks it) */
  const canaryOn = (current: ServeState, app: string) => {
    const served = current.apps.get(app)
    const canary = served?.canary
    return !!served && !!canary && canary.release !== served.live && served.records.has(canary.release)
  }

  /**
   * What a response the release choice decides reads that the cache in front does not key. `reads`: the query
   * (an inline cargo `navigator.js`), the canary seed (all but an inline release's copy)
   */
  const unkeyed = (cached: MarinerCacheKey, current: ServeState, app: string, reads: RequestReads) => {
    const cookie = (name: string) => cached.cookies === true || cached.cookies.includes(name)
    const query = (name: string) => cached.query === true || cached.query.includes(name)
    const missing: string[] = []
    if (overrides) {
      if (!cached.headers.includes(RELEASE_HEADER)) missing.push(`the ${RELEASE_HEADER} header`)
      if (!cookie(RELEASE_COOKIE)) missing.push(`the ${RELEASE_COOKIE} cookie`)
      if (reads.query && !query(OVERRIDE_PARAMETER)) missing.push(`?${OVERRIDE_PARAMETER}=`)
    }
    if (reads.seed && canaryOn(current, app)) {
      if (!cookie(SEED_COOKIE)) missing.push(`the ${SEED_COOKIE} cookie`)
      if (reads.query && !query(SEED_COOKIE)) missing.push(`?${SEED_COOKIE}=`)
    }
    return missing
  }

  const answer = async (request: Request, cached: MarinerCacheKey | undefined): Promise<Response> => {
    const head = request.method === 'HEAD'
    const headers = new Headers()
    // CORS: the origin back (with credentials) when there is one; under a cache that does not key Origin, `*`
    const origin = request.headers.get('origin')
    const echo = cors && !!origin && (!cached || cached.headers.includes('origin'))
    const originVaries = cors && (!cached || echo)
    if (cors) {
      if (echo) {
        headers.set('Access-Control-Allow-Origin', origin!)
        headers.set('Access-Control-Allow-Credentials', 'true')
      } else headers.set('Access-Control-Allow-Origin', '*')
      if (originVaries) headers.set('Vary', 'Origin')
    }
    const releaseVary = originVaries ? VARY_RELEASE : 'Cookie, Mariner-Release'
    const empty = (status: number) => new Response(null, { status, headers })

    if (cors && request.method === 'OPTIONS') {
      // A preflight: `GET, HEAD` (all it answers), the headers asked for (the `Mariner-Release` header from
      // another origin), and private network access when asked (a public page loading from the local network)
      headers.set('Access-Control-Allow-Methods', 'GET, HEAD')
      headers.set('Access-Control-Allow-Headers', request.headers.get('access-control-request-headers') ?? '*')
      if (request.headers.get('access-control-request-private-network') === 'true') {
        headers.set('Access-Control-Allow-Private-Network', 'true')
      }
      headers.set('Access-Control-Max-Age', '600')
      return empty(204)
    }
    if (request.method !== 'GET' && !head) return empty(405)

    let url: URL
    let pathname: string
    try {
      url = new URL(request.url)
      pathname = decodeURIComponent(url.pathname)
    } catch {
      return empty(400)
    }

    const current = await state.get()

    // An app named `_preview` keeps its files: the preview pages never take an app's URLs
    if (previewOptions && !current.navigators.includes(PREVIEW_DIR)) {
      const previewed = await (await previewHandler()).fetch(request, headers)
      if (previewed) return previewed
    }

    /** Sends a body with its entity tag (a `304` when the browser has it), its caching and what it varies by */
    const send = (body: Uint8Array | string, type: string, cache: string, vary: string | undefined, etag?: string) => {
      const bytes = bytesOf(body)
      const tag = `"${etag ?? contentTag(bytes)}"`
      headers.set('Content-Type', type)
      headers.set('Cache-Control', cache)
      headers.set('ETag', tag)
      if (vary) headers.set('Vary', vary)
      if (cached && cache === CACHE_REVALIDATE && !warned.has(pathname)) {
        warned.add(pathname)
        console.warn(
          `[mariner] ${pathname}: a cache rule applies, but every load revalidates it (no-cache): nothing is cached`,
        )
      }
      // Under a cache, the cache answers the conditional requests
      if (!cached && notModified(request, tag)) return empty(304)
      return new Response(head ? null : asBody(bytes), { status: 200, headers })
    }

    // The release a request gets for each app: an override it names, a canary, or the live one
    const cookies = parseCookies(request.headers.get('cookie') ?? undefined)
    const appMatch = appFile.exec(pathname)
    // An override in a navigator.js URL counts as the header does (`navigator.js?mariner=app1@pr-123`: what an
    // import map's `?mariner=` names an inline cargo release by, as that module is never a hashed one)
    const named =
      overrides && appMatch?.[2] === FILES.navigator
        ? parseReleaseList(url.searchParams.getAll(OVERRIDE_PARAMETER).join(','), accept)
        : null
    const headerText = request.headers.get(RELEASE_HEADER) ?? undefined
    const asked = overrides ? parseReleaseList(headerText, accept) : null
    const header = named?.size ? new Map([...(asked ?? []), ...named]) : asked
    const cookie = overrides ? parseReleaseList(cookies.get(RELEASE_COOKIE), accept) : null
    let seed = cookies.get(SEED_COOKIE) ?? (appMatch?.[2] === FILES.navigator ? seedInUrl(url) : undefined)
    const hadSeed = seed !== undefined
    const choose = (app: string) => {
      const served = current.apps.get(app)
      if (!served) return null
      return chooseRelease({
        app,
        live: served.live,
        has: (id) => served.records.has(id),
        canary: served.canary,
        header,
        cookie,
        seed: () => (seed ??= newSeed()),
      })
    }
    /**
     * The URL an import map names an inline cargo release by (relative to its app's dir): `navigator.js`, with the
     * choice the map made (the override as the request gave it, signed ones signed, or the canary seed), so a
     * module request of another origin, which sends no cookie, gets the same release
     */
    const inlineEntry = (app: string, choice: ReleaseChoice) => {
      const navigator = `${FILES.navigator}.js`
      if (choice.why === 'override') {
        const asGiven = (text: string | undefined) => parseReleaseList(text, (_app, value) => value).get(app)
        const value = header?.get(app) === choice.id ? asGiven(headerText) : asGiven(cookies.get(RELEASE_COOKIE))
        if (value !== undefined) return `${navigator}?${OVERRIDE_PARAMETER}=${encodeURIComponent(`${app}@${value}`)}`
      }
      return current.apps.get(app)?.canary && seed !== undefined ? `${navigator}?${SEED_COOKIE}=${seed}` : navigator
    }
    /** The cookie attributes of the cookies it sets: its own path, same-site, never read by scripts */
    const cookieAttributes = () => {
      const secure = request.headers.get('x-forwarded-proto') === 'https' || url.protocol === 'https:'
      return `Path=${root}/; SameSite=Lax; HttpOnly${secure ? '; Secure' : ''}`
    }
    /** A canary drew a seed for this request: the browser keeps it, so it stays on its side */
    const drewSeed = () => !hadSeed && seed !== undefined
    const keepSeed = () => {
      if (drewSeed())
        headers.set('Set-Cookie', `${SEED_COOKIE}=${seed}; Max-Age=${SEED_MAX_AGE}; ${cookieAttributes()}`)
    }
    /**
     * A response made for this request (`cargo-data.js`, an inline cargo `navigator.js`): never kept, or under a
     * cache that keys everything its choice read (and when it set no cookie and its cargo ran), left to it
     */
    const perRequest = (body: Uint8Array, app: string, reads: RequestReads, failed: boolean) => {
      headers.set('Content-Type', JS)
      const missing = cached ? unkeyed(cached, current, app, reads) : []
      if (cached && missing.length === 0 && !failed && !drewSeed()) headers.delete('Vary')
      else {
        headers.set('Cache-Control', 'no-store')
        headers.set('Vary', releaseVary)
        if (cached && missing.length > 0 && !warned.has(pathname)) {
          warned.add(pathname)
          console.warn(
            `[mariner] ${pathname}: a cache rule applies, but it does not key ${missing.join(', ')}: answered no-store (nothing is cached)`,
          )
        }
      }
      return new Response(head ? null : asBody(body), { status: 200, headers })
    }
    /** A release's `navigator.js`: its entry module's code (linked, and inline cargo), or a pointer to it */
    const releaseNavigator = async (record: ReleaseRecord) => {
      if (!codeAtNavigator(record.manifest)) {
        return { body: bytesOf(createPointerSource(record.manifest.entry, record.manifest.exports)) }
      }
      const file = insideDist(record.app, record.manifest.entry)
      const [body, info] = file ? await Promise.all([files.read(file), files.stat(file)]) : [null, null]
      return body ? { body, etag: info?.etag } : null
    }

    /**
     * An inline cargo release's copy of its navigator.js (`navigator-[hash].js`, `copies`: the releases with that
     * code): the code with the data of a release that has it and that the request runs or may run (an override it
     * names, the live release, the canary's), from that release's cargo; another release's copy gets `null`, as
     * a URL alone never runs a release's cargo. Made per request, as navigator.js is: never immutable
     */
    const inlineCopy = async (file: string, copies: ReleaseRecord[]) => {
      const app = copies[0].app
      const served = current.apps.get(app)
      const code = served ? await files.read(file) : null
      if (!served || !code) return empty(404)
      const canary = canaryOn(current, app) ? served.canary!.release : undefined
      const runs = [header?.get(app), cookie?.get(app), served.live ?? undefined, canary]
        .map((id) => copies.find((record) => record.id === id))
        .find((record) => record !== undefined)
      const live = runs?.id === served.live
      const cargoFile = live ? `${app}/${FILES.cargo}.js` : `${FILES.releasesDir}/${app}/${runs?.id}/${FILES.cargo}.js`
      // HEAD runs no cargo
      const run = head || !runs?.cargo ? NO_RUN : await inlineRun(app, cargoFile, live)
      return perRequest(injectInlineCargo(code, run.literal), app, INLINE_COPY_READS, run.failed)
    }

    if (pathname === overridePath) {
      if (!overrides) return empty(404)
      // The cookie's values as they are (signed ones stay signed: every request checks them again)
      const kept = parseReleaseList(cookies.get(RELEASE_COOKIE), (app, value) =>
        accept(app, value) === undefined ? undefined : value,
      )
      return answerOverride({
        request,
        url,
        headers,
        current,
        cookie: kept,
        accept,
        signed: !!secret,
        attributes: cookieAttributes(),
      })
    }
    // The release records are the CLI's (a runtime or inline release's cargo is server code)
    if (pathname === `${root}/${FILES.releasesDir}` || pathname.startsWith(`${root}/${FILES.releasesDir}/`)) {
      return empty(404)
    }
    // An app's built cargo is server code too: the server runs it, a browser never gets it
    if (appCargoFile.test(pathname)) return empty(404)

    if (appMatch?.[2] === FILES.cargoData) {
      // Runtime cargo: run the cargo of the release the request runs (when it says which: else the live one's)
      const app = appMatch[1]
      const served = current.apps.get(app)
      const choice = choose(app)
      const record = choice ? served?.records.get(choice.id) : undefined
      const carried = choice?.why === 'override' || (choice?.why === 'canary' && hadSeed)
      const fromRelease = carried && choice?.id !== served?.live && !!record?.cargo
      const file = fromRelease
        ? `${FILES.releasesDir}/${app}/${choice!.id}/${FILES.cargo}.js`
        : `${app}/${FILES.cargo}.js`
      // Only for runtime cargo (or a build whose manifest names no mode): inline and build cargo have none
      const mode = (fromRelease ? record?.manifest : served?.manifest)?.cargo
      if (mode !== 'inline' && mode !== 'build' && (await files.stat(file))) {
        const run = await runRequestCargo(app, file, fromRelease ? releaseCargo : liveCargo)
        return perRequest(bytesOf(`export default ${run.literal};\n`), app, CARGO_DATA_READS, run.failed)
      }
      // Over an origin, a runtime cargo the server does not have: null, never the origin's code
      if (options.origin && mode === 'runtime') {
        cargoMissing(app, mode, file)
        return perRequest(bytesOf('export default null;\n'), app, CARGO_DATA_READS, true)
      }
    }

    if (appMatch?.[2] === FILES.navigator && current.apps.has(appMatch[1])) {
      // navigator.js: the code (or the pointer) of the release the request runs
      const app = appMatch[1]
      const choice = choose(app)
      const served = current.apps.get(app)!
      const live = !choice || choice.id === served.live
      const chosen = choice ? served.records.get(choice.id) : undefined
      // Inline cargo: that release's code with this request's data, from that release's cargo. Never cached
      // (but by a cache in front that keys the choice), never with an entity tag: the next request runs it again
      if ((live ? served.manifest : chosen?.manifest)?.cargo === 'inline') {
        const code = live
          ? await files.read(`${app}/${FILES.navigator}.js`)
          : chosen
            ? ((await releaseNavigator(chosen))?.body ?? null)
            : null
        if (code) {
          keepSeed()
          const file = live ? `${app}/${FILES.cargo}.js` : `${FILES.releasesDir}/${app}/${chosen!.id}/${FILES.cargo}.js`
          // HEAD runs no cargo: it gets the headers alone
          const run = head ? NO_RUN : await inlineRun(app, file, live)
          return perRequest(injectInlineCargo(code, run.literal), app, INLINE_NAVIGATOR_READS, run.failed)
        }
      }
      if (choice && choice.id !== served.live) {
        keepSeed()
        const source = chosen ? await releaseNavigator(chosen) : null
        if (!source) return empty(404)
        return send(source.body, JS, CACHE_REVALIDATE, releaseVary, source.etag)
      }
      keepSeed()
    }

    /**
     * The release the request runs of every app (each with its record), and the URLs an inline cargo
     * release goes by (app → `navigator.js` with the choice in its query)
     */
    const chooseAll = () => {
      const chosen = new Map<string, ReleaseRecord>()
      const why = new Map<string, ReleaseChoice['why']>()
      const inline: Record<string, string> = {}
      for (const [app, served] of current.apps) {
        const choice = choose(app)
        const record = served.records.get(choice?.id ?? '')
        if (!choice || !record) continue
        chosen.set(app, record)
        why.set(app, choice.why)
        if (record.manifest.cargo === 'inline') inline[app] = inlineEntry(app, choice)
      }
      return { chosen, why, inline }
    }

    if (pathname === releaseIndexPath) {
      if (options.releaseIndex !== true) return empty(404)
      headers.set('Content-Type', MIME_TYPES['.json'])
      headers.set('Cache-Control', 'no-store')
      return new Response(head ? null : JSON.stringify(releaseIndexOf(current)), { status: 200, headers })
    }

    if (pathname === choicePath) {
      // The releases the request runs, for the island runtime on a page without an import map (it asks with
      // credentials, so the cookies come: a module import of another origin sends none). An app the request
      // could get another release of (an override, a canary on) is named by its entry, relative to the dir;
      // the others load their navigator.js, as before (one module per app, whoever imports it)
      const { chosen, why, inline } = chooseAll()
      keepSeed()
      const entries: Record<string, string> = {}
      for (const [app, record] of chosen) {
        if (why.get(app) === 'live' && !canaryOn(current, app)) continue
        entries[app] = `${app}/${mapEntry(app, record, inline).entry}`
      }
      const body = JSON.stringify({
        version: 1,
        entries,
        releases: Object.fromEntries([...chosen].map(([app, record]) => [app, record.id])),
        cargo: chosenCargo(current, chosen),
      })
      headers.set('Content-Type', MIME_TYPES['.json'])
      headers.set('Cache-Control', 'no-store')
      headers.set('Vary', releaseVary)
      return new Response(head ? null : body, { status: 200, headers })
    }

    const mapMatch = importMapFile.exec(pathname)
    if (mapMatch && current.map) {
      // The import map: the releases the request runs, for every app at once (cross-app imports included).
      // Each is named by its content-hashed entry, the live one too: a module script of another origin
      // fetches without cookies, so a stable navigator.js URL would be chosen again, without the seed
      // (an inline cargo release: its navigator.js, with the choice in its URL)
      const { chosen, inline } = chooseAll()
      keepSeed()
      // ?mariner= only with overrides on and no secret: a static script cannot check a signature
      const kind = mapMatch[1] as 'js' | 'json'
      const body = importMapBody(current, chosen, inline, kind, root, overrides && !secret)
      if (body !== null) return send(body, kind === 'js' ? JS : MIME_TYPES['.json'], CACHE_REVALIDATE, releaseVary)
    }

    if (!pathname.startsWith(`${root}/`)) return empty(404)

    // Inside the dir only: a request like /app1/../../etc/passwd must not leave it
    const file = insideDist(pathname.slice(root.length))
    // Checked again on the resolved path: `/app1/x%2f..%2fcargo.js` only becomes `app1/cargo.js` here
    if (file && isServerOnly(file)) return empty(404)
    const copies = file ? current.inlineCopies.get(file) : undefined
    if (copies) return inlineCopy(file!, copies)
    const info = file ? await files.stat(file) : null
    const content = file && info ? await files.read(file) : null
    if (!file || !info || !content) return empty(404)

    return send(
      content,
      MIME_TYPES[extensionOf(file)] ?? 'application/octet-stream',
      current.immutable.has(file) ? CACHE_IMMUTABLE : CACHE_REVALIDATE,
      // navigator.js and the maps depend on the request's release, also when it gets the live one
      appMatch || mapMatch ? releaseVary : originVaries ? 'Origin' : undefined,
      info.etag,
    )
  }

  const handler = async (request: Request, context?: MarinerHandlerContext) => {
    try {
      return await answer(request, context?.cached)
    } catch (error) {
      console.error(`[mariner] ${request.method} ${request.url}:`, error)
      return new Response(null, { status: 500 })
    }
  }
  return Object.assign(handler, {
    close: () => {
      void preview?.then((answering) => answering.close())
    },
  })
}

/** The cargo mode of each app's chosen release (else its live manifest's), for the page: the apps with a cargo */
const chosenCargo = (current: ServeState, chosen: Map<string, ReleaseRecord>) =>
  cargoModes(
    [...current.apps].map(([app, served]) => ({
      name: app,
      cargo: (chosen.get(app)?.manifest ?? served.manifest)?.cargo ?? null,
    })),
  )

/** The route tables of each app's chosen release (else its live manifest's), for the page: the apps with routes */
const chosenRoutes = (current: ServeState, chosen: Map<string, ReleaseRecord>) =>
  pageRoutesOf(
    [...current.apps].map(([app, served]) => ({
      name: app,
      helm: (chosen.get(app)?.manifest ?? served.manifest)?.helm,
    })),
  )

/** The beacons each app's chosen release (else its live manifest) defines, for the page */
const chosenBeacons = (current: ServeState, chosen: Map<string, ReleaseRecord>) =>
  pageBeaconsOf(
    [...current.apps].map(([app, served]) => ({
      name: app,
      lighthouse: (chosen.get(app)?.manifest ?? served.manifest)?.lighthouse,
    })),
  )

/**
 * The import map for a request: the names-only map of a linked dir (the chosen releases as `chosen`, its URLs
 * built in the page) or the full map (the chosen releases mapped in, with their integrity)
 */
const importMapBody = (
  current: ServeState,
  chosen: Map<string, ReleaseRecord>,
  /** The chosen inline cargo releases' URLs (app → `navigator.js`, with the choice in its query) */
  inline: Record<string, string>,
  kind: 'js' | 'json',
  root: string,
  /** The script carries the releases `?mariner=` can pick (overrides on, without a secret); else none */
  overrides: boolean,
): string | null => {
  // The id of each app's release, for the page's measures and errors (window.__MARINER__.releases)
  const running = Object.fromEntries([...chosen].map(([app, record]) => [app, record.id]))
  // The cargo mode of each app's release (the island preloads a runtime app's cargo-data.js)
  const cargo = chosenCargo(current, chosen)
  // The island runtime and the overlay (with the releases as the dir has them now), as the dir's map has them, and
  // the route tables and the beacons of the releases the request runs
  const beacons = chosenBeacons(current, chosen)
  const page = {
    island: current.island,
    overlay: current.overlay,
    routes: chosenRoutes(current, chosen),
    ...(beacons && { beacons }),
  }
  if (current.map === 'names-only') {
    if (kind === 'json') return null // a linked dir has no importmap.json
    return createNamesOnlyImportMapScript({
      ...page,
      apps: current.namesOnlyApps,
      ...(overrides && { releases: current.entries }),
      chosen: Object.fromEntries([...chosen].map(([app, record]) => [app, mapEntry(app, record, inline).entry])),
      running,
      cargo,
      lighthouse: current.lighthouse,
      helm: current.helm,
      fallback: `${root}/`,
    })
  }
  if (!current.fullMap) return null
  const map = withChosenReleases(
    current.fullMap,
    current.dirs,
    Object.fromEntries([...chosen].map(([app, record]) => [app, mapEntry(app, record, inline)])),
  )
  return kind === 'json'
    ? JSON.stringify(map, null, 2) + '\n'
    : createFullImportMapScript(map, overrides ? current.fullEntries : undefined, current.dirs, running, cargo, {
        ...page,
        root: mapRoot(current.dirs, `${root}/`),
      })
}
