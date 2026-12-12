import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import type { Nitro, NitroModule } from 'nitro/types'
import { FILES } from '../constants'
import { MARINER_DIR } from '../constants'
import { type AppManifest, SERVER_MODULE_FILE, serverOnlyFiles } from '../server/build/manifest'
import { type MarinerProxyOptions, proxySettings } from '../server/proxy/options'
import { RELEASE_COOKIE, RELEASE_HEADER, SEED_COOKIE } from '../server/releases/choice'
import type { CanaryConfig, ReleaseRecord } from '../server/releases/types'
import { renderCacheProblem } from '../server/render/cache'
import { renderOrigin } from '../server/render/page'
import { previewPanelFile } from '../server/preview/panel-file'
import { isBuiltCargoName } from '../server/serve/cargo-file'
import {
  HEALTH_PATH,
  READY_PATH,
  type MarinerRenderOptions,
  WARM_LEVELS,
  type WarmLevel,
} from '../server/serve/handler'
import { urlBase } from '../server/utils/url'
import { marinerPackage } from '../utils/package-root'
import { type CacheRuleLike, cacheKeyOf, type MarinerRouteOptions } from './runtime'

// `mariner-fe/nitro` (experimental): a Nitro 3 module that serves a `sail build` dist dir with Mariner's
// handler, on any Nitro preset. The dir's files and every cargo go into the server build (no file system at
// run time: Workers too), or with `origin` only the cargo, the files read from a static host at run time; and
// Nitro's route rules (cache, headers, redirect, proxy) apply to Mariner's URLs. With `render` or `proxy` (server
// rendering, experimental) the `ssr` apps' server modules go in too: the render endpoint, and Mariner in front of the
// site's pages

export type MarinerNitroOptions = {
  /** Where `sail build` wrote, against Nitro's `rootDir` (`sail serve --dist`); default `dist` */
  dist?: string
  /** `sail build --rootBase`: the dir is `{dist}/{rootBase}`, served under `/{rootBase}/` (`sail serve --rootBase`) */
  rootBase?: string
  /** `sail serve --overrides`: the `Mariner-Release` header, the `mariner_release` cookie, the override endpoint */
  overrides?: boolean
  /**
   * With overrides: take only values signed with this secret. Default: `SAIL_OVERRIDE_SECRET` from the server's
   * environment, read at run time (as `sail serve` reads it), which keeps the secret out of the build
   */
  overrideSecret?: string
  /**
   * Canaries, by app, in place of the dir's `_releases/{app}/canary.json` (which the build bundles as it is):
   * `{ release, share }`, or null for none
   */
  canary?: Record<string, CanaryConfig | null>
  /**
   * `sail serve --preview`: the preview pages at `/{rootBase}/_preview/…`, with the host template (default
   * `mariner.host.html` in Nitro's `rootDir`). Node presets only: they read the template from disk. The islands of
   * `ssr` apps mount in the browser, unless `render` or `proxy` bundles the server modules: then they are rendered
   */
  preview?: boolean | { template?: string }
  /** Mariner's CORS on its URLs (default on). Off: no CORS headers from Mariner (a `cors` route rule answers) */
  cors?: boolean
  /** `sail serve --release-index`: `/{rootBase}/_mariner/releases` for `sail check --against <url>` (off by default) */
  releaseIndex?: boolean
  /**
   * The dist dir on another server, read over fetch at run time: a static host, a bucket, a CDN
   * (`{dist}/{rootBase}` as uploaded: `https://static.example.com/cdn/`). The server chooses the releases in
   * front of it (at the edge); the files and the release history come from the origin, read again every
   * `releaseTtl`. The server build bundles only the cargo modules of the local dist dir (when there is one), and with
   * `render` or `proxy` its server modules: a server never imports code from the origin, so runtime and inline cargo
   * run from those, and a release the local dir lacks is not rendered (its islands mount in the browser)
   */
  origin?: string
  /**
   * Headers for every request to the origin, written into the server build. A secret goes in the server's
   * environment instead: `SAIL_ORIGIN_AUTHORIZATION` is sent as `Authorization`, read at run time
   */
  originHeaders?: Record<string, string>
  /**
   * With `origin`: how long the release history and the origin's files that may change are used before they
   * are read again, in ms. Default 1000 (without `origin` the files are the build's, read once)
   */
  releaseTtl?: number
  /**
   * `sail serve --render` (server rendering, experimental): the render endpoint, `POST /{rootBase}/_mariner/render`,
   * for a backend's server. `true`, or `{ origin, timeout, secret }`. The secret, when not here (where it would be
   * written into the server build), is `SAIL_RENDER_SECRET` from the server's environment, read at run time
   */
  render?: boolean | MarinerRenderOptions
  /**
   * `sail serve --proxy` (Mariner in front of the page, server rendering, experimental): the site's origin
   * (`http://localhost:8000`), or `{ origin, mode, base, timeout, maxBody, cache }`. The handler is mounted on every
   * path (a `rootBase` is needed): Nitro's own routes and public files first, then Mariner's URLs under `/{rootBase}/`,
   * and every other path the site's, its HTML pages sent on with their `ssr` islands rendered. Its `cache` of whole
   * pages (`sail serve --proxy-cache`): 64 MiB by default on the presets whose server listens itself, 8 MiB elsewhere
   * ({@link EDGE_RENDER_CACHE_SIZE}); its `store`, the name of a Nitro storage mount shared between processes behind it.
   * The site's WebSockets go to it too, on the presets that take them (Node's, Bun, Deno, Cloudflare's): the module turns
   * Nitro's `features.websocket` on unless the config says it
   */
  proxy?: string | (Omit<MarinerProxyOptions, 'fetch' | 'cache'> & { cache?: NitroCacheOptions })
  /**
   * Which `ssr` server modules go into the server build with `render` or `proxy`: `all` (default) every one the
   * dir's live apps and kept releases name, so an override, a rollback or a promotion renders without building the
   * server again; `live` only the live releases' and the canaries'. A release whose module is not in the build is not
   * rendered: its islands mount in the browser. Past 10 MiB of them the build says so (`sail link --prune` keeps fewer
   * releases)
   */
  serverModules?: 'all' | 'live'
  /**
   * Warming (experimental), on the presets whose server listens itself (`node`, `node-cluster`, `node-middleware`,
   * `bun`, `deno-server`: `runsAsServer`): what the server imports when it starts, before
   * `/{rootBase}/_mariner/ready` answers 200 (`sail serve --warm`): `modules` (default: every live and canary
   * release's cargo and, with `render` or `proxy`, server modules), `render` (then each `ssr` app rendered once) or
   * `none`. Serverless and edge presets warm nothing (`none`): the platform owns readiness there, and `/ready`
   * answers as `/health`
   */
  warm?: WarmLevel
  /**
   * With `render` or `proxy` (server rendering, experimental): the render service's cache of islands' renders, for
   * the apps whose release keeps them (`ssr: { cache }` in their `mariner.config`), in each process or isolate (`sail
   * serve --render-cache`): `false` none, else `{ maxSize }` in bytes. Default 64 MiB on the presets whose server
   * listens itself, 8 MiB elsewhere (a Workers isolate has 128 MB in all). `store`: the name of a Nitro storage mount
   * (`storage: { [name]: { driver: 'redis', … } }` in the Nitro config; `useKV(name)` at run time) shared between
   * processes behind it (`sail serve --cache-store`); `storeTimeout`: how long a read of it may take, default 50 ms
   */
  renderCache?: NitroCacheOptions
}

/**
 * A cache's options in the Nitro module (the render cache's, the proxy's page cache's): `false` none, else its size in
 * bytes, and `store`, the name of the Nitro storage mount behind it (a store object cannot go into the server build)
 */
export type NitroCacheOptions = false | { maxSize?: number; store?: string; storeTimeout?: number }

/** What is wrong with a cache's `store` in the Nitro module, in words (undefined: nothing) */
const storeNameProblem = (store: unknown, name: string) =>
  store === undefined || (typeof store === 'string' && /^[\w.-]+(?::[\w.-]+)*$/.test(store))
    ? undefined
    : `${name}: the name of a Nitro storage mount (storage: { [name]: { driver } } in the Nitro config), got ${JSON.stringify(store) ?? typeof store}`

/** A cache's options without the store's name: what the handler's own checks take */
const withoutStore = (
  cache: NitroCacheOptions | undefined,
): false | { maxSize?: number; storeTimeout?: number } | undefined => {
  if (!cache || typeof cache !== 'object') return cache
  const { store: _store, ...rest } = cache
  return rest
}

/** The storage mounts a module's caches name (the render cache's, the proxy's page cache's) */
const storeNames = (options: MarinerNitroOptions) =>
  [
    options.renderCache ? options.renderCache.store : undefined,
    typeof options.proxy === 'object' && options.proxy.cache ? options.proxy.cache.store : undefined,
  ].filter((name): name is string => typeof name === 'string')

/**
 * The render cache's size by default on serverless and edge presets, in bytes: an isolate's memory is small (the
 * proxy's page cache's too)
 */
export const EDGE_RENDER_CACHE_SIZE = 8 * 1024 * 1024

/** The proxy's options with the page cache's size an edge preset takes by default, when they name none */
const edgeProxy = (proxy: NonNullable<MarinerNitroOptions['proxy']>, server: boolean) => {
  if (server) return proxy
  const options = typeof proxy === 'string' ? { origin: proxy } : proxy
  return options.cache === undefined ? { ...options, cache: { maxSize: EDGE_RENDER_CACHE_SIZE } } : proxy
}

/**
 * A dist dir as the server build takes it: each file the handler reads (size, tag, and its content as text or
 * bytes, or none: a release's built cargo, known by its tag, run from the cargo modules), and each cargo module
 */
export type ScannedDist = {
  files: { path: string; size: number; etag: string; content: 'text' | 'bytes' | null }[]
  cargo: string[]
  /** The server modules that go into the build (with `render` or `proxy`), by path, with their sizes */
  serverModules?: { path: string; size: number }[]
}

/** How many bytes of server modules the build bundles before it says so */
export const SERVER_MODULES_WARNING_SIZE = 10 * 1024 * 1024

const TEXT = new Set(['.js', '.mjs', '.json', '.map', '.css', '.html', '.txt', '.svg'])

/** A JSON file of the dir, null when it is not there or not JSON */
const readJsonFile = <T>(file: string): T | null => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

/**
 * The server modules (`ssr`) of the dir's apps and releases, which the handler never serves: those the manifests and
 * records list, and any other `{app}/server-*.mjs` (and map) no manifest lists as a browser's file (a build's leftover).
 * `named`: the modules (no maps) the manifests and records name, `live` those of the live releases and the canaries'
 * (`canary`: the module's options, over the dir's `canary.json`)
 */
const serverModulesOf = (distDir: string, canary?: Record<string, CanaryConfig | null>) => {
  const serverOnly = new Set<string>()
  const listed = new Set<string>()
  const named = new Set<string>()
  const live = new Set<string>()
  const add = (app: string, manifest: AppManifest | undefined | null, isLive: boolean) => {
    if (!manifest?.files) return
    for (const file of manifest.files) listed.add(path.posix.join(app, file))
    for (const file of serverOnlyFiles(manifest)) serverOnly.add(path.posix.join(app, file))
    const server = manifest.ssr?.server && path.posix.join(app, manifest.ssr.server)
    if (server && SERVER_MODULE_FILE.test(server) && !server.endsWith('.map')) {
      named.add(server)
      if (isLive) live.add(server)
    }
  }
  for (const app of fs.readdirSync(distDir)) {
    if (app === FILES.releasesDir) continue
    add(app, readJsonFile<AppManifest>(path.join(distDir, app, FILES.manifest)), true)
  }
  const releases = path.join(distDir, FILES.releasesDir)
  for (const app of fs.existsSync(releases) ? fs.readdirSync(releases) : []) {
    const dir = path.join(releases, app)
    if (!fs.statSync(dir).isDirectory()) continue
    const chosen =
      canary && Object.hasOwn(canary, app) ? canary[app] : readJsonFile<CanaryConfig>(path.join(dir, FILES.canary))
    for (const id of fs.readdirSync(dir)) {
      if (!fs.statSync(path.join(dir, id)).isDirectory()) continue
      const record = readJsonFile<ReleaseRecord>(path.join(dir, id, FILES.releaseRecord))
      add(app, record?.manifest, chosen?.release === id)
    }
  }
  return {
    isServerOnly: (file: string) => serverOnly.has(file) || (SERVER_MODULE_FILE.test(file) && !listed.has(file)),
    named,
    live,
  }
}

/** What `scanDist` reads besides the files and cargo */
export type ScanOptions = {
  /** The server modules to bundle (`render` or `proxy`): every one the dir names, or the live and canary releases' */
  serverModules?: 'all' | 'live'
  /** The module's canaries, over the dir's `canary.json` (for `live`) */
  canary?: Record<string, CanaryConfig | null>
}

/**
 * Every file of the dist dir the handler may need: what it serves (the release records' dir aside), the
 * release records and canaries (it reads them), and every built cargo (each app's and each release's, `cargo.mjs`,
 * or `cargo.js` of an earlier build) as code; a release's is listed by its tag too (the handler checks it is there),
 * with no content. Not the apps' server modules (`ssr`), which the handler never serves, unless `serverModules` says
 * which go into the build: then every one the dir names is listed by its tag (the render service checks it is there),
 * with no content, and those bundled are in `serverModules`
 */
export const scanDist = (distDir: string, options: ScanOptions = {}): ScannedDist => {
  const scanned: ScannedDist = { files: [], cargo: [], ...(options.serverModules && { serverModules: [] }) }
  const servers = serverModulesOf(distDir, options.canary)
  const bundled = options.serverModules === 'live' ? servers.live : servers.named
  const walk = (dir: string, prefix: string) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const full = path.join(dir, name)
      const file = prefix ? `${prefix}/${name}` : name
      const stat = fs.statSync(full)
      if (stat.isDirectory()) {
        walk(full, file)
        continue
      }
      if (!stat.isFile() || /[?#\\]/.test(file)) continue
      if (servers.isServerOnly(file)) {
        if (!options.serverModules || !servers.named.has(file)) continue
        const etag = createHash('sha256').update(fs.readFileSync(full)).digest('base64url').slice(0, 8)
        scanned.files.push({ path: file, size: stat.size, etag, content: null })
        if (bundled.has(file)) scanned.serverModules!.push({ path: file, size: stat.size })
        continue
      }
      const releases = file.startsWith(`${FILES.releasesDir}/`)
      const cargo = isBuiltCargoName(name) && (releases || (prefix !== '' && !prefix.includes('/')))
      if (cargo) scanned.cargo.push(file)
      if (releases && !cargo && name !== FILES.releaseRecord && name !== FILES.canary) continue
      const bytes = fs.readFileSync(full)
      const etag = createHash('sha256').update(bytes).digest('base64url').slice(0, 8)
      const text = TEXT.has(path.extname(name).toLowerCase()) && Buffer.from(bytes.toString('utf8')).equals(bytes)
      const content = releases && cargo ? null : text ? 'text' : 'bytes'
      scanned.files.push({ path: file, size: stat.size, etag, content })
    }
  }
  walk(distDir, '')
  return scanned
}

/** The virtual module of the files: path → size, tag and a lazy import of the content (Nitro inlines it) */
export const filesModule = (distDir: string, scanned: ScannedDist) =>
  [
    'export const files = {',
    ...scanned.files.map((file) => {
      const load = file.content
        ? `, load: () => import(${JSON.stringify(`${file.content}:${path.join(distDir, file.path)}`)})`
        : ''
      return `  ${JSON.stringify(file.path)}: { size: ${file.size}, etag: ${JSON.stringify(file.etag)}${load} },`
    }),
    '}',
    '',
  ].join('\n')

/** The virtual module of the cargo: every built cargo, imported statically into the server build */
export const cargoModule = (distDir: string, scanned: ScannedDist) =>
  [
    ...scanned.cargo.map((file, i) => `import * as cargo${i} from ${JSON.stringify(path.join(distDir, file))}`),
    'export const cargo = {',
    ...scanned.cargo.map((file, i) => `  ${JSON.stringify(file)}: cargo${i},`),
    '}',
    '',
  ].join('\n')

/**
 * The virtual module of the server modules: path → a lazy import of it (Nitro bundles each as a chunk of its own,
 * imported on the first render of its app)
 */
export const serverModulesModule = (distDir: string, scanned: ScannedDist) =>
  [
    'export const serverModules = {',
    ...(scanned.serverModules ?? []).map(
      (file) => `  ${JSON.stringify(file.path)}: () => import(${JSON.stringify(path.join(distDir, file.path))}),`,
    ),
    '}',
    '',
  ].join('\n')

/** The size of the server modules a scan bundles, said past `SERVER_MODULES_WARNING_SIZE`; null under it */
export const serverModulesSizeWarning = (scanned: ScannedDist, scope: 'all' | 'live') => {
  const modules = scanned.serverModules ?? []
  const size = modules.reduce((total, file) => total + file.size, 0)
  if (size <= SERVER_MODULES_WARNING_SIZE) return null
  const mib = (size / 1024 / 1024).toFixed(1)
  const fewer =
    scope === 'all'
      ? ": every kept release's. serverModules: 'live' bundles the live and canary releases' only, and sail link --prune keeps fewer releases"
      : ''
  return `[mariner] The server build bundles ${modules.length} server modules (${mib} MiB before compression)${fewer}. A Workers bundle is limited (3 MiB compressed on the free plan, 10 MiB on a paid one)`
}

/** The runtimes of the presets whose server listens itself and runs until stopped (`nitro.options.entry`'s name) */
const SERVER_RUNTIMES = new Set(['node-server', 'node-cluster', 'node-middleware', 'bun', 'deno-server'])

/**
 * Whether a preset's server listens itself and runs until it is stopped (Node's, its cluster and middleware, Bun's,
 * Deno's, and the hosts' presets built on them): where warming as it starts and `/ready`'s states mean something. Not
 * a serverless or edge preset (AWS Lambda, Netlify, Vercel, Workers, …), Node's or not, whose platform owns both
 */
export const runsAsServer = (entry: string | undefined) =>
  !!entry && SERVER_RUNTIMES.has(path.basename(entry).replace(/\.[cm]?[jt]s$/, ''))

/**
 * How a preset's server takes the site's WebSockets (`proxy`), by its runtime: `tunnel` the raw connection (Node's own
 * server), `platform` (Workers' fetch), `frames` crossws's proxy (Bun, Deno, Node's middleware), `any` (Nitro's dev
 * server, whose worker may be any of them). Undefined: it takes none
 */
export const webSocketsOf = (entry: string | undefined) => {
  const runtime = path.basename(entry ?? '').replace(/\.[cm]?[jt]s$/, '')
  if (runtime === 'node-server' || runtime === 'node-cluster') return 'tunnel'
  if (runtime === 'cloudflare-module' || runtime === 'cloudflare-pages') return 'platform'
  if (runtime === 'node-middleware' || runtime === 'bun' || runtime === 'deno-server') return 'frames'
  return runtime === 'nitro-dev' ? 'any' : undefined
}

/** Whether the server renders (`render` or `proxy`): the server modules go into the build */
const renders = (options: MarinerNitroOptions) => !!options.render || options.proxy !== undefined

/** The options the route handler is made with (the files, the cargo and the server modules come from their modules) */
export const routeOptions = (
  options: MarinerNitroOptions,
  {
    rootDir,
    node,
    server = node,
    cacheDefaults,
  }: { rootDir: string; node: boolean; server?: boolean; cacheDefaults?: CacheRuleLike & Record<string, unknown> },
): Omit<
  MarinerRouteOptions,
  | 'files'
  | 'cargo'
  | 'loadPreview'
  | 'serverModules'
  | 'loadRender'
  | 'loadProxy'
  | 'loadUpgrade'
  | 'createWebSocketProxy'
> => {
  const preview = options.preview && node ? (options.preview === true ? {} : options.preview) : null
  const defaults = Object.fromEntries(
    (['varies', 'allowCookies', 'allowQuery', 'allowAuthorization'] as const)
      .filter((key) => cacheDefaults?.[key] !== undefined)
      .map((key) => [key, cacheDefaults![key]]),
  )
  return {
    ...(options.rootBase && { rootBase: options.rootBase }),
    ...(options.origin && {
      origin: options.origin,
      ...(options.originHeaders && { originHeaders: options.originHeaders }),
      ...(options.releaseTtl !== undefined && { releaseTtl: options.releaseTtl }),
    }),
    overrides: options.overrides === true,
    ...(options.overrideSecret && { overrideSecret: options.overrideSecret }),
    ...(options.canary && { canary: options.canary }),
    ...(options.releaseIndex && { releaseIndex: true }),
    ...(preview && {
      preview: {
        template: path.resolve(rootDir, preview.template ?? FILES.hostTemplate),
        panel: previewPanelFile(),
      },
    }),
    ...(Object.keys(defaults).length > 0 && { cacheDefaults: defaults }),
    ...(options.render && { render: options.render }),
    ...(options.proxy !== undefined && { proxy: edgeProxy(options.proxy, server) }),
    ...(renders(options) && { serverModulesScope: options.serverModules ?? 'all' }),
    ...(renders(options) &&
      (options.renderCache !== undefined
        ? { renderCache: options.renderCache }
        : !server && { renderCache: { maxSize: EDGE_RENDER_CACHE_SIZE } })),
    // A server warms as it starts (the plugin); elsewhere each instance's platform owns readiness
    warm: server ? (options.warm ?? 'modules') : 'none',
  }
}

/** A `Cache-Control` that lets no cache keep a response without asking again (`no-store`, `no-cache`) */
const revalidates = (value: unknown) =>
  typeof value === 'string' && /(?:^|,)\s*no-(?:store|cache)\s*(?:,|$)/i.test(value)

/** A route rule's cache options: its `cache` (an object), or `swr` (Nitro's shorthand for one); null for none */
const cacheRuleOf = (rule: { cache?: unknown; swr?: unknown }): CacheRuleLike | null => {
  if (rule.cache && typeof rule.cache === 'object') return rule.cache as CacheRuleLike
  return rule.swr !== undefined && rule.swr !== false ? {} : null
}

/**
 * What the route rules over Mariner's URLs do that they should not (said when the server is built): a
 * `headers` rule's `Cache-Control` that lets a cache keep a response (h3 sets it last, over Mariner's; one
 * that revalidates, such as `private, no-cache`, is safe), a `cors` rule with Mariner's CORS on (both would
 * answer). With `proxy`, over the site's paths: a `headers` rule's `Cache-Control` that lets a cache keep a page (it
 * replaces the page's `no-store`), and a cache rule that does not key the release cookies (under it the site and the
 * render get only what it keys: a canary's side drawn again on every page view, no override)
 */
export const routeRuleWarnings = (
  routeRules: Record<string, unknown> | undefined,
  {
    rootBase,
    cors,
    proxy,
    overrides,
    cacheDefaults,
  }: { rootBase?: string; cors?: boolean; proxy?: boolean; overrides?: boolean; cacheDefaults?: CacheRuleLike },
): string[] => {
  const base = urlBase(rootBase)
  const ours = (pattern: string) => pattern === base || pattern.startsWith(`${base}/`)
  const covers = (pattern: string) => !base || pattern === '/**' || ours(pattern)
  const coversSite = (pattern: string) => !!proxy && !!base && !ours(pattern)
  const warnings: string[] = []
  for (const [pattern, rule] of Object.entries(routeRules ?? {})) {
    if (!rule || typeof rule !== 'object') continue
    const { headers, cors: corsRule } = rule as { headers?: unknown; cors?: unknown }
    const setsCache =
      !!headers &&
      typeof headers === 'object' &&
      Object.entries(headers).some(([name, value]) => name.toLowerCase() === 'cache-control' && !revalidates(value))
    if (covers(pattern)) {
      if (setsCache) {
        warnings.push(
          `[mariner] Route rule ${pattern} sets Cache-Control: it replaces Mariner's (navigator.js and the import map revalidated on every load, per-request cargo no-store), so a release, a rollback or a canary waits for it to expire. Leave Cache-Control to Mariner (a cache rule's applies where Mariner leaves it one), or make it revalidate (private, no-cache)`,
        )
      }
      if (corsRule && cors !== false) {
        warnings.push(
          `[mariner] Route rule ${pattern} answers CORS, and so does Mariner: set cors: false in mariner()'s options to leave it to the rule`,
        )
      }
    }
    if (!coversSite(pattern)) continue
    if (setsCache) {
      warnings.push(
        `[mariner] Route rule ${pattern} sets Cache-Control on the pages Mariner proxies: it replaces the page's (no-store for a page view with per-request cargo, a canary or an override), so a cache keeps one visitor's page for the others. Leave Cache-Control to the site and Mariner, or make it revalidate (private, no-cache)`,
      )
    }
    const cache = cacheRuleOf(rule as { cache?: unknown; swr?: unknown })
    if (!cache) continue
    const key = cacheKeyOf({ ...cacheDefaults, ...cache })
    const cookie = (name: string) => key.cookies === true || key.cookies.includes(name)
    const missing = [
      ...(cookie(SEED_COOKIE) ? [] : [`the ${SEED_COOKIE} cookie`]),
      ...(overrides && !cookie(RELEASE_COOKIE) ? [`the ${RELEASE_COOKIE} cookie`] : []),
      ...(overrides && !key.headers.includes(RELEASE_HEADER) ? [`the ${RELEASE_HEADER} header`] : []),
    ]
    if (missing.length === 0) continue
    warnings.push(
      `[mariner] Route rule ${pattern} caches the pages Mariner proxies without keying ${missing.join(', ')}: under it the site and the render get only what the rule keys, so a canary's side is drawn again on every page view${overrides ? ' and overrides never apply there' : ''}. Name ${[SEED_COOKIE, ...(overrides ? [RELEASE_COOKIE] : [])].join(' and ')} in allowCookies${overrides ? ` and ${RELEASE_HEADER} in varies` : ''}. A page whose islands Mariner renders is never stored (it is no-cache at least): the rule keeps the site's other answers`,
    )
  }
  return warnings
}

/**
 * The virtual modules the module writes into the server build. Their ids are only ever written into the code
 * it generates (as JSON), never imported by mariner-fe's own code
 */
const VIRTUAL = {
  files: '#mariner/files',
  cargo: '#mariner/cargo',
  serverModules: '#mariner/server-modules',
  handler: '#mariner/handler',
  middleware: '#mariner/middleware',
  plugin: '#mariner/plugin',
}

/**
 * A module of mariner-fe's own `dist/nitro/` the virtual modules import: `runtime.mjs`, and lazily `preview.mjs`,
 * `render.mjs`, `proxy.mjs`, `upgrade.mjs`
 */
const nitroFile = (name: string) => path.join(marinerPackage().root, 'dist', 'nitro', `${name}.mjs`)

/**
 * crossws as the preset's own runtime imports it: a dependency of Nitro's, which the project need not have (Nitro finds
 * its dependencies only for its own virtual modules)
 */
const crosswsFile = (entry: string | undefined) => {
  try {
    return createRequire(entry ?? import.meta.url).resolve('crossws')
  } catch {
    return 'crossws'
  }
}

/** The options' `proxy`, checked when the server is built (its own `TypeError` otherwise comes on the first request) */
const checkProxy = (proxy: MarinerNitroOptions['proxy'], rootBase: string | undefined) => {
  if (proxy === undefined) return
  if (typeof proxy === 'object' && proxy !== null && 'fetch' in proxy) {
    throw new TypeError('[mariner] proxy.fetch cannot go into the server build: the proxy fetches the site with fetch')
  }
  let settings: ReturnType<typeof proxySettings>
  if (typeof proxy === 'object' && proxy.cache) {
    const problem = storeNameProblem(proxy.cache.store, 'proxy.cache.store')
    if (problem) throw new TypeError(`[mariner] ${problem}`)
  }
  try {
    settings = proxySettings(
      typeof proxy === 'object' && proxy.cache ? { ...proxy, cache: withoutStore(proxy.cache) } : (proxy as string),
    )
  } catch (error) {
    throw new TypeError(`[mariner] ${(error as Error).message}`, { cause: error })
  }
  if (settings.socket !== undefined) {
    throw new TypeError(
      `[mariner] proxy.origin ${settings.origin}: the Nitro module asks the site with fetch, which cannot reach a Unix socket; give the site's http origin (a site on a socket: sail serve --proxy or createMarinerHandler on Node)`,
    )
  }
  if (!rootBase) {
    throw new TypeError(
      "[mariner] The proxy needs a rootBase: the paths under /{rootBase}/ are Mariner's, all others the site's",
    )
  }
}

/** A lazy import of one of mariner-fe's `dist/nitro/` modules, as the virtual module writes it */
const lazy = (name: string) => `() => import(${JSON.stringify(nitroFile(name))})`

/**
 * The Nitro module: `modules: [mariner({ dist: './dist', rootBase: 'cdn' })]`. Mounts Mariner's handler on
 * `/{rootBase}/**` (every path without a rootBase; with `proxy`, every path), with a middleware in front of
 * `/{rootBase}/**` for CORS and the request as it came in, and bundles the dist dir into the server build (read again
 * at each build: `sail build` first)
 */
export const mariner = (options: MarinerNitroOptions = {}): NitroModule => ({
  name: 'mariner',
  setup: (nitro: Nitro) => {
    const distDir = path.resolve(nitro.options.rootDir, options.dist ?? 'dist', options.rootBase ?? '')
    const base = urlBase(options.rootBase)
    const route = options.rootBase ? `${base}/**` : '/**'
    const runtime = JSON.stringify(nitroFile('runtime'))
    const rendering = renders(options)
    const scope = options.serverModules ?? 'all'
    checkProxy(options.proxy, options.rootBase)
    const cacheProblem =
      (options.renderCache ? storeNameProblem(options.renderCache.store, 'renderCache.store') : undefined) ??
      renderCacheProblem(withoutStore(options.renderCache))
    if (cacheProblem) throw new TypeError(`[mariner] ${cacheProblem}`)
    if (options.serverModules !== undefined && scope !== 'all' && scope !== 'live') {
      throw new TypeError(`[mariner] serverModules: all or live, got "${String(options.serverModules)}"`)
    }
    if (options.render && typeof options.render === 'object') renderOrigin(options.render.origin)
    if (options.warm !== undefined && !WARM_LEVELS.includes(options.warm)) {
      throw new TypeError(`[mariner] warm: ${WARM_LEVELS.join(', ')}, got "${String(options.warm)}"`)
    }
    const server = runsAsServer(nitro.options.entry)
    if (options.warm !== undefined && options.warm !== 'none' && !server) {
      nitro.logger.warn(
        '[mariner] warm applies to presets whose server listens itself (node, node-cluster, bun, deno-server): this one warms nothing and its /_mariner/ready answers as /health (the platform owns readiness)',
      )
    }
    // A cache's store names a storage mount: one Nitro has no mount for is its default, in each process's memory
    for (const name of rendering ? storeNames(options) : []) {
      const mounts = { ...nitro.options.storage, ...(nitro.options.dev ? nitro.options.devStorage : {}) }
      if (!Object.hasOwn(mounts, name)) {
        nitro.logger.warn(
          `[mariner] the cache store "${name}" is no storage mount of the Nitro config (storage: { ${JSON.stringify(name)}: { driver: 'redis', … } }): Nitro's default storage takes it, in each process's memory, shared with no other process`,
        )
      }
    }
    if (options.preview && !nitro.options.node) {
      nitro.logger.warn('[mariner] preview needs a Node preset (it reads the host template from disk): left out')
    }
    // Workers: the render scope's AsyncLocalStorage is node:async_hooks (`nodejs_compat`, which Nitro's cloudflare
    // presets turn on unless told not to)
    const cloudflare = (nitro.options as { cloudflare?: { nodeCompat?: boolean } }).cloudflare
    if (rendering && String(nitro.options.preset).startsWith('cloudflare') && cloudflare?.nodeCompat === false) {
      nitro.logger.warn(
        "[mariner] render and proxy need Node's AsyncLocalStorage on Workers (node:async_hooks): cloudflare.nodeCompat is off, so every render fails and the islands mount in the browser. Turn it on (the nodejs_compat flag)",
      )
    }
    // The site's WebSockets: Nitro hands its app their handshakes only with `features.websocket`
    const { features, experimental } = nitro.options
    const sockets = options.proxy === undefined ? undefined : webSocketsOf(nitro.options.entry)
    if (sockets && features.websocket === undefined && experimental?.websocket === undefined) features.websocket = true
    const webSockets = sockets && (features.websocket ?? experimental?.websocket) ? sockets : undefined
    const cacheDefaults = nitro.options.cache?.defaults as CacheRuleLike & Record<string, unknown>
    for (const warning of routeRuleWarnings(nitro.options.routeRules, {
      ...options,
      proxy: options.proxy !== undefined,
      cacheDefaults,
    })) {
      nitro.logger.warn(warning)
    }
    const scanOptions = rendering ? { serverModules: scope, ...(options.canary && { canary: options.canary }) } : {}
    // Read when the server is built (a build after `sail build` takes the new files), once for all the virtual modules
    let scanned: ScannedDist | undefined
    const scan = () => {
      if (scanned) return scanned
      if (!fs.existsSync(distDir)) {
        throw new Error(`[mariner] No build at ${distDir}: run sail build first (or set dist and rootBase)`)
      }
      scanned = scanDist(distDir, scanOptions)
      const warning = serverModulesSizeWarning(scanned, scope)
      if (warning) nitro.logger.warn(warning)
      return scanned
    }
    // With an origin, only the cargo and the server modules of the local dist dir go in (none without one: the files
    // are the origin's)
    let scannedLocal: ScannedDist | undefined
    const scanLocal = (): ScannedDist => {
      if (scannedLocal) return scannedLocal
      if (fs.existsSync(distDir)) {
        const { cargo, serverModules } = scan()
        return (scannedLocal = { files: [], cargo, ...(serverModules && { serverModules }) })
      }
      nitro.logger.warn(
        `[mariner] No build at ${distDir}: the server has no cargo modules, so runtime and inline cargo of the origin's apps are null${rendering ? ', and no server modules: no island is rendered' : ''}`,
      )
      return (scannedLocal = { files: [], cargo: [], ...(rendering && { serverModules: [] }) })
    }
    // Each build reads the dir again
    nitro.hooks.hook('build:before', () => {
      scanned = undefined
      scannedLocal = undefined
    })
    const dir = () => (options.origin ? scanLocal() : scan())

    nitro.options.virtual[VIRTUAL.files] = () => filesModule(distDir, options.origin ? scanLocal() : scan())
    nitro.options.virtual[VIRTUAL.cargo] = () => cargoModule(distDir, dir())
    if (rendering) nitro.options.virtual[VIRTUAL.serverModules] = () => serverModulesModule(distDir, dir())
    nitro.options.virtual[VIRTUAL.handler] = () => {
      const route = routeOptions(options, {
        rootDir: nitro.options.rootDir,
        node: nitro.options.node,
        server,
        cacheDefaults,
      })
      // The preview pages' module only where they run (a Node preset): no other build has it. The render service's
      // and the proxy's only with `render` or `proxy`
      const loads = [
        ...(route.preview ? [`loadPreview: ${lazy('preview')}`] : []),
        // The proxy's part with either: the proxy, and with `render` the page endpoint (its buffered pages over a
        // posted page)
        ...(rendering ? [`serverModules`, `loadRender: ${lazy('render')}`, `loadProxy: ${lazy('proxy')}`] : []),
        ...(webSockets ? ['webSockets: true'] : []),
        ...(webSockets === 'tunnel' || webSockets === 'any' ? [`loadUpgrade: ${lazy('upgrade')}`] : []),
        ...(webSockets === 'frames' || webSockets === 'any' ? ['createWebSocketProxy'] : []),
      ]
      // A cache's store: a Nitro storage mount, named in the options, given at run time by Nitro's `useKV`
      const storage = rendering && storeNames(options).length > 0
      return [
        `import { createMarinerRoute } from ${runtime}`,
        `import { files } from ${JSON.stringify(VIRTUAL.files)}`,
        `import { cargo } from ${JSON.stringify(VIRTUAL.cargo)}`,
        ...(rendering ? [`import { serverModules } from ${JSON.stringify(VIRTUAL.serverModules)}`] : []),
        ...(storage ? [`import { useKV } from 'nitro/kv'`] : []),
        ...(webSockets === 'frames' || webSockets === 'any'
          ? [`import { createWebSocketProxy } from ${JSON.stringify(crosswsFile(nitro.options.entry))}`]
          : []),
        `export default createMarinerRoute({ ...${JSON.stringify(route)}, files, cargo${[...loads, ...(storage ? ['storage: useKV'] : [])].map((load) => `, ${load}`).join('')} })`,
        '',
      ].join('\n')
    }
    // The render endpoint is a backend's call and the probes a load balancer's: no CORS, their answers their own
    const middleware = {
      cors: options.cors !== false,
      plainPaths: [
        ...(options.render ? [`${base}/${MARINER_DIR}/render`, `${base}/${MARINER_DIR}/page`] : []),
        `${base}/${MARINER_DIR}/${HEALTH_PATH}`,
        `${base}/${MARINER_DIR}/${READY_PATH}`,
      ],
    }
    nitro.options.virtual[VIRTUAL.middleware] = () =>
      [
        `import { createMarinerMiddleware } from ${runtime}`,
        `export default createMarinerMiddleware(${JSON.stringify(middleware)})`,
        '',
      ].join('\n')

    // A server: the handler made (and warming) when the server starts, `/ready` stopping from the stop signal
    if (server) {
      nitro.options.virtual[VIRTUAL.plugin] = () =>
        [
          `import { createMarinerPlugin } from ${runtime}`,
          `import route from ${JSON.stringify(VIRTUAL.handler)}`,
          `export default createMarinerPlugin(route)`,
          '',
        ].join('\n')
      nitro.options.plugins.push(VIRTUAL.plugin)
    }

    nitro.options.handlers.push(
      { route, handler: VIRTUAL.middleware, middleware: true },
      // With the proxy, every path: Mariner's under the root, the site's elsewhere (Nitro's own routes match first)
      { route: options.proxy !== undefined ? '/**' : route, handler: VIRTUAL.handler },
    )
  },
})

export default mariner
