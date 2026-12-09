import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Nitro, NitroModule } from 'nitro/types'
import { FILES } from '../constants'
import { type AppManifest, SERVER_MODULE_FILE, serverOnlyFiles } from '../server/build/manifest'
import type { CanaryConfig, ReleaseRecord } from '../server/releases/types'
import { previewPanelFile } from '../server/preview/panel-file'
import { isBuiltCargoName } from '../server/serve/cargo-file'
import { urlBase } from '../server/utils/url'
import { marinerPackage } from '../utils/package-root'
import type { CacheRuleLike, MarinerRouteOptions } from './runtime'

// `mariner-fe/nitro` (experimental): a Nitro 3 module that serves a `sail build` dist dir with Mariner's
// handler, on any Nitro preset. The dir's files and every cargo go into the server build (no file system at
// run time: Workers too), or with `origin` only the cargo, the files read from a static host at run time; and
// Nitro's route rules (cache, headers, redirect, proxy) apply to Mariner's URLs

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
   * `ssr` apps mount in the browser: the module bundles no server modules (no server rendering, no render endpoint)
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
   * `releaseTtl`. The server build bundles only the cargo modules of the local dist dir (when there is one):
   * a server never imports code from the origin, so runtime and inline cargo run from those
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
}

/**
 * A dist dir as the server build takes it: each file the handler reads (size, tag, and its content as text or
 * bytes, or none: a release's built cargo, known by its tag, run from the cargo modules), and each cargo module
 */
export type ScannedDist = {
  files: { path: string; size: number; etag: string; content: 'text' | 'bytes' | null }[]
  cargo: string[]
}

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
 * records list, and any other `{app}/server-*.mjs` (and map) no manifest lists as a browser's file (a build's leftover)
 */
const serverModulesOf = (distDir: string) => {
  const serverOnly = new Set<string>()
  const listed = new Set<string>()
  const add = (app: string, manifest: AppManifest | undefined | null) => {
    if (!manifest?.files) return
    for (const file of manifest.files) listed.add(path.posix.join(app, file))
    for (const file of serverOnlyFiles(manifest)) serverOnly.add(path.posix.join(app, file))
  }
  for (const app of fs.readdirSync(distDir)) {
    if (app === FILES.releasesDir) continue
    add(app, readJsonFile<AppManifest>(path.join(distDir, app, FILES.manifest)))
  }
  const releases = path.join(distDir, FILES.releasesDir)
  for (const app of fs.existsSync(releases) ? fs.readdirSync(releases) : []) {
    const dir = path.join(releases, app)
    if (!fs.statSync(dir).isDirectory()) continue
    for (const id of fs.readdirSync(dir)) {
      add(app, readJsonFile<ReleaseRecord>(path.join(dir, id, FILES.releaseRecord))?.manifest)
    }
  }
  return (file: string) => serverOnly.has(file) || (SERVER_MODULE_FILE.test(file) && !listed.has(file))
}

/**
 * Every file of the dist dir the handler may need: what it serves (the release records' dir aside), the
 * release records and canaries (it reads them), and every built cargo (each app's and each release's, `cargo.mjs`,
 * or `cargo.js` of an earlier build) as code; a release's is listed by its tag too (the handler checks it is there),
 * with no content. Not the apps'
 * server modules (`ssr`), which the handler never serves
 */
export const scanDist = (distDir: string): ScannedDist => {
  const scanned: ScannedDist = { files: [], cargo: [] }
  const serverModule = serverModulesOf(distDir)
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
      if (serverModule(file)) continue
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

/** The options the route handler is made with (the files and the cargo come from their own modules) */
export const routeOptions = (
  options: MarinerNitroOptions,
  {
    rootDir,
    node,
    cacheDefaults,
  }: { rootDir: string; node: boolean; cacheDefaults?: CacheRuleLike & Record<string, unknown> },
): Omit<MarinerRouteOptions, 'files' | 'cargo' | 'loadPreview'> => {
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
  }
}

/** A `Cache-Control` that lets no cache keep a response without asking again (`no-store`, `no-cache`) */
const revalidates = (value: unknown) =>
  typeof value === 'string' && /(?:^|,)\s*no-(?:store|cache)\s*(?:,|$)/i.test(value)

/**
 * What the route rules over Mariner's URLs do that they should not (said when the server is built): a
 * `headers` rule's `Cache-Control` that lets a cache keep a response (h3 sets it last, over Mariner's; one
 * that revalidates, such as `private, no-cache`, is safe), a `cors` rule with Mariner's CORS on (both would
 * answer)
 */
export const routeRuleWarnings = (
  routeRules: Record<string, unknown> | undefined,
  { rootBase, cors }: { rootBase?: string; cors?: boolean },
): string[] => {
  const base = urlBase(rootBase)
  const covers = (pattern: string) => !base || pattern === '/**' || pattern === base || pattern.startsWith(`${base}/`)
  const warnings: string[] = []
  for (const [pattern, rule] of Object.entries(routeRules ?? {})) {
    if (!covers(pattern) || !rule || typeof rule !== 'object') continue
    const { headers, cors: corsRule } = rule as { headers?: unknown; cors?: unknown }
    if (
      headers &&
      typeof headers === 'object' &&
      Object.entries(headers).some(([name, value]) => name.toLowerCase() === 'cache-control' && !revalidates(value))
    ) {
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
  return warnings
}

/**
 * The virtual modules the module writes into the server build. Their ids are only ever written into the code
 * it generates (as JSON), never imported by mariner-fe's own code
 */
const VIRTUAL = {
  files: '#mariner/files',
  cargo: '#mariner/cargo',
  handler: '#mariner/handler',
  middleware: '#mariner/middleware',
}

/** A module of mariner-fe's own `dist/nitro/` the virtual modules import: `runtime.mjs`, `preview.mjs` */
const nitroFile = (name: string) => path.join(marinerPackage().root, 'dist', 'nitro', `${name}.mjs`)

/**
 * The Nitro module: `modules: [mariner({ dist: './dist', rootBase: 'cdn' })]`. Mounts Mariner's handler on
 * `/{rootBase}/**` (every path without a rootBase), with a middleware in front for CORS and the request as it
 * came in, and bundles the dist dir into the server build (read again at each build: `sail build` first)
 */
export const mariner = (options: MarinerNitroOptions = {}): NitroModule => ({
  name: 'mariner',
  setup: (nitro: Nitro) => {
    const distDir = path.resolve(nitro.options.rootDir, options.dist ?? 'dist', options.rootBase ?? '')
    const route = options.rootBase ? `${urlBase(options.rootBase)}/**` : '/**'
    const runtime = JSON.stringify(nitroFile('runtime'))
    if (options.preview && !nitro.options.node) {
      nitro.logger.warn('[mariner] preview needs a Node preset (it reads the host template from disk): left out')
    }
    for (const warning of routeRuleWarnings(nitro.options.routeRules, options)) nitro.logger.warn(warning)
    // Read when the server is built (a build after `sail build` takes the new files)
    const scan = () => {
      if (!fs.existsSync(distDir)) {
        throw new Error(`[mariner] No build at ${distDir}: run sail build first (or set dist and rootBase)`)
      }
      return scanDist(distDir)
    }
    // With an origin, only the cargo of the local dist dir goes in (none without one: the files are the origin's)
    const scanCargo = (): ScannedDist => {
      if (fs.existsSync(distDir)) return { files: [], cargo: scanDist(distDir).cargo }
      nitro.logger.warn(
        `[mariner] No build at ${distDir}: the server has no cargo modules, so runtime and inline cargo of the origin's apps are null`,
      )
      return { files: [], cargo: [] }
    }

    nitro.options.virtual[VIRTUAL.files] = () =>
      filesModule(distDir, options.origin ? { files: [], cargo: [] } : scan())
    nitro.options.virtual[VIRTUAL.cargo] = () => cargoModule(distDir, options.origin ? scanCargo() : scan())
    nitro.options.virtual[VIRTUAL.handler] = () => {
      const route = routeOptions(options, {
        rootDir: nitro.options.rootDir,
        node: nitro.options.node,
        cacheDefaults: nitro.options.cache?.defaults as CacheRuleLike & Record<string, unknown>,
      })
      // The preview pages' module only where they run (a Node preset): no other build has it
      const loadPreview = route.preview ? `, loadPreview: () => import(${JSON.stringify(nitroFile('preview'))})` : ''
      return [
        `import { createMarinerRoute } from ${runtime}`,
        `import { files } from ${JSON.stringify(VIRTUAL.files)}`,
        `import { cargo } from ${JSON.stringify(VIRTUAL.cargo)}`,
        `export default createMarinerRoute({ ...${JSON.stringify(route)}, files, cargo${loadPreview} })`,
        '',
      ].join('\n')
    }
    nitro.options.virtual[VIRTUAL.middleware] = () =>
      [
        `import { createMarinerMiddleware } from ${runtime}`,
        `export default createMarinerMiddleware(${JSON.stringify({ cors: options.cors !== false })})`,
        '',
      ].join('\n')

    nitro.options.handlers.push(
      { route, handler: VIRTUAL.middleware, middleware: true },
      { route, handler: VIRTUAL.handler },
    )
  },
})

export default mariner
