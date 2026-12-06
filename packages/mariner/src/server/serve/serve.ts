import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { FILES, MARINER_DIR, PREVIEW_DIR } from '../../constants'
import type { PanelCargo, PanelCargoRun } from '../../preview/shared'
import { readJsonSync } from '../../utils/json'
import { type AppManifest, contentHash } from '../build/navigator-output'
import { runCargo } from '../cargo'
import { createFullImportMapScript, createNamesOnlyImportMapScript, withChosenReleases } from '../import-map/names-only'
import { createPreviewHandler } from '../preview/handler'
import { readPreviewPanel } from '../preview/panel-file'
import { hostTemplateFile } from '../preview/template'
import {
  allowedReturn,
  chooseRelease,
  formatReleaseList,
  newSeed,
  parseCookies,
  parseReleaseList,
  RELEASE_COOKIE,
  RELEASE_HEADER,
  SEED_COOKIE,
  SEED_MAX_AGE,
} from '../releases/choice'
import { CURRENT } from '../releases/ids'
import { plainRelease, signedRelease, type AcceptRelease } from '../releases/signing'
import { liveNavigatorSource } from '../releases/restore'
import type { ReleaseRecord } from '../releases/types'
import { escapeHtml } from '../utils/html'
import { handleCredentialedCors } from '../utils/http'
import { JS, MIME_TYPES } from '../utils/mime'
import { escapeRegExp, urlBase } from '../utils/paths'
import { cachedServeState, type ServeState } from './releases'

export { MIME_TYPES } from '../utils/mime'

export type AppBundle = {
  name: string
  cargoPath: string | null
  manifest: AppManifest | null
}

export type ServeOptions = {
  distDir: string
  rootBase: string
  port: number
  hostname: string
  /**
   * `--preview`: the preview pages at `/{rootBase}/_preview/…`, against the build (off by default: a
   * production server answers only the build's files and cargo)
   */
  preview?: boolean
  /** The preview pages' host template; default `mariner.host.html` in the working directory */
  previewTemplate?: string
  /**
   * Overrides (`--overrides`; off by default): the `Mariner-Release` header, the `mariner_release` cookie, the
   * override endpoint (`/{rootBase}/_mariner/override`) and, without `overrideSecret`, the releases the import
   * map carries for `?mariner=`. Off, nothing a request says picks a release; a canary still applies
   */
  overrides?: boolean
  /**
   * With overrides on: take only override values signed with this secret (`SAIL_OVERRIDE_SECRET`; `sail releases
   * sign` mints them), in the header, the cookie and the endpoint. The import map then carries no releases:
   * `?mariner=` runs in the browser, where nothing can check a signature
   */
  overrideSecret?: string
  /** How long what it read of the releases (live ones, canaries) is used before it reads them again, in ms. Default 1000 */
  releaseTtl?: number
}

export const loadAppBundles = (distDir: string): AppBundle[] => {
  const entries = fs.readdirSync(distDir, { withFileTypes: true })
  const bundles: AppBundle[] = []

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const navigatorPath = path.join(distDir, entry.name, `${FILES.navigator}.js`)
    if (!fs.existsSync(navigatorPath)) continue

    const cargoPath = path.join(distDir, entry.name, `${FILES.cargo}.js`)
    bundles.push({
      name: entry.name,
      cargoPath: fs.existsSync(cargoPath) ? cargoPath : null,
      manifest: readJsonSync<AppManifest>(path.join(distDir, entry.name, FILES.manifest)),
    })
  }

  return bundles
}

/** Content-hashed files never change, so browsers and CDNs may keep them forever */
export const CACHE_IMMUTABLE = 'public, max-age=31536000, immutable'
/** navigator.js (the code, or a pointer), import maps and everything else: always revalidate */
export const CACHE_REVALIDATE = 'no-cache'
/** What a response that depends on the request's release choice varies by (with the CORS origin) */
export const VARY_RELEASE = 'Origin, Cookie, Mariner-Release'

export type ServeHandler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>

/** An app's cargo for the preview panel: an SSR build's last run, baked into the build, or none */
const previewCargo = (bundle: AppBundle | undefined, lastRuns: Map<string, PanelCargoRun>): PanelCargo => {
  if (bundle?.cargoPath) return { cargo: true, run: lastRuns.get(bundle.name) ?? null }
  return bundle?.manifest?.cargo === 'baked' ? { cargo: 'baked' } : { cargo: false }
}

/** An entity tag of the bytes: a response the browser has already is answered `304` */
const etagOf = (body: string | Buffer) => `"${contentHash(body)}"`

/** The request names this entity tag in `If-None-Match` (weak or strong, one of a list, or `*`) */
const notModified = (req: http.IncomingMessage, etag: string) => {
  const header = req.headers?.['if-none-match']
  if (!header) return false
  return header.split(',').some((tag) => {
    const trimmed = tag.trim()
    return trimmed === '*' || trimmed.replace(/^W\//, '') === etag
  })
}

type Body = { body: string | Buffer; type: string; cache: string; vary?: string }

/** Sends a body with its entity tag (a `304` when the browser has it), its caching and what it varies by */
const send = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  { body, type, cache, vary }: Body,
  etag?: string,
) => {
  const tag = etag ?? etagOf(body)
  res.setHeader('Content-Type', type)
  res.setHeader('Cache-Control', cache)
  res.setHeader('ETag', tag)
  if (vary) res.setHeader('Vary', vary)
  if (notModified(req, tag)) {
    res.writeHead(304).end()
    return
  }
  res.writeHead(200).end(req.method === 'HEAD' ? undefined : body)
}

/** A file's entity tag, kept while its size and time stay the same */
const fileTags = () => {
  const tags = new Map<string, { mtimeMs: number; size: number; etag: string }>()
  return (file: string, stat: fs.Stats, body: Buffer) => {
    const known = tags.get(file)
    if (known && known.mtimeMs === stat.mtimeMs && known.size === stat.size) return known.etag
    const etag = etagOf(body)
    tags.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, etag })
    return etag
  }
}

/** The cookie attributes of the cookies `sail serve` sets: its own path, same-site, never read by scripts */
const cookieAttributes = (req: http.IncomingMessage, root: string) => {
  const secure = req.headers?.['x-forwarded-proto'] === 'https' || !!(req.socket as { encrypted?: boolean })?.encrypted
  return `Path=${root}/; SameSite=Lax; HttpOnly${secure ? '; Secure' : ''}`
}

export const createServeHandler = (bundles: AppBundle[], options: ServeOptions): ServeHandler => {
  const rootBasePath = urlBase(options.rootBase)
  const distRoot = path.resolve(options.distDir)
  const overrides = options.overrides === true
  const secret = overrides && options.overrideSecret ? options.overrideSecret : undefined
  const accept = secret ? signedRelease(secret) : plainRelease
  const state = cachedServeState(distRoot, options.releaseTtl)
  const tagOf = fileTags()
  const overridePath = `${rootBasePath}/${MARINER_DIR}/override`
  const appFile = new RegExp(`^${escapeRegExp(rootBasePath)}/([^/]+)/(${FILES.navigator}|${FILES.cargoData})\\.js$`)
  const importMapFile = new RegExp(`^${escapeRegExp(rootBasePath)}/${FILES.importMap}\\.(js|json)$`)

  // Each SSR app's last cargo run, for the preview panel
  const lastRuns = new Map<string, PanelCargoRun>()

  // An app named `_preview` keeps its files: the preview pages never take an app's URLs
  const preview =
    options.preview && !bundles.some((bundle) => bundle.name === PREVIEW_DIR)
      ? createPreviewHandler({
          root: rootBasePath,
          mode: 'serve',
          apps: () => bundles.map((bundle) => bundle.name),
          // The manifest lists the entry's exports (a build without one: try it)
          mounts: (app) => {
            const exports = bundles.find((bundle) => bundle.name === app)?.manifest?.exports
            return !exports || exports.includes('navigator')
          },
          // A build with an import map: it goes first, as on a host page
          importMap: () => fs.existsSync(path.join(distRoot, `${FILES.importMap}.js`)),
          template: options.previewTemplate ?? hostTemplateFile(),
          readPanel: readPreviewPanel,
          cargo: (app) =>
            previewCargo(
              bundles.find((bundle) => bundle.name === app),
              lastRuns,
            ),
          warn: (message) => console.warn(`[mariner] ${message}`),
        })
      : null

  return async (req, res) => {
    if (handleCredentialedCors(req, res)) return
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end()
      return
    }

    let url: URL
    let pathname: string
    try {
      url = new URL(req.url || '/', 'http://localhost')
      pathname = decodeURIComponent(url.pathname)
    } catch {
      res.writeHead(400).end()
      return
    }

    if (preview?.handle(req, res)) return

    // The release a request gets for each app: an override it names, a canary, or the live one
    const current = state()
    const cookies = parseCookies(req.headers?.cookie)
    const header = overrides ? parseReleaseList(headerValue(req.headers?.[RELEASE_HEADER]), accept) : null
    const cookie = overrides ? parseReleaseList(cookies.get(RELEASE_COOKIE), accept) : null
    let seed = cookies.get(SEED_COOKIE)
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
    /** A canary drew a seed for this request: the browser keeps it, so it stays on its side */
    const keepSeed = () => {
      if (!hadSeed && seed !== undefined) {
        res.setHeader(
          'Set-Cookie',
          `${SEED_COOKIE}=${seed}; Max-Age=${SEED_MAX_AGE}; ${cookieAttributes(req, rootBasePath)}`,
        )
      }
    }

    if (pathname === overridePath) {
      if (!overrides) res.writeHead(404).end()
      else {
        // The cookie's values as they are (signed ones stay signed: every request checks them again)
        const kept = parseReleaseList(cookies.get(RELEASE_COOKIE), (app, value) =>
          accept(app, value) === undefined ? undefined : value,
        )
        answerOverride(req, res, url, current, kept, rootBasePath, accept, !!secret)
      }
      return
    }
    // The release records are the CLI's (an SSR release's cargo is server code)
    if (
      pathname === `${rootBasePath}/${FILES.releasesDir}` ||
      pathname.startsWith(`${rootBasePath}/${FILES.releasesDir}/`)
    ) {
      res.writeHead(404).end()
      return
    }

    const appMatch = appFile.exec(pathname)
    if (appMatch?.[2] === FILES.cargoData) {
      // SSR cargo: run the cargo of the release the request runs (when it says which: else the live one's)
      const app = appMatch[1]
      const choice = choose(app)
      const record = choice ? current.apps.get(app)?.records.get(choice.id) : undefined
      const carried = choice?.why === 'override' || (choice?.why === 'canary' && hadSeed)
      const releaseCargo = path.join(distRoot, FILES.releasesDir, app, choice?.id ?? '', `${FILES.cargo}.js`)
      // The live cargo: the app's as it was found (an app that appeared since: its dir's)
      const bundle = bundles.find((one) => one.name === app)
      const liveCargo = bundle ? bundle.cargoPath : path.join(distRoot, app, `${FILES.cargo}.js`)
      const cargoPath =
        carried && choice?.id !== current.apps.get(app)?.live && record?.cargo ? releaseCargo : liveCargo
      if (cargoPath && fs.existsSync(cargoPath)) {
        let data: unknown = null
        let error: string | undefined
        const started = performance.now()
        try {
          data = (await runCargo(cargoPath)) ?? null
        } catch (failure) {
          // Cargo failed — the navigator receives null
          error = failure instanceof Error ? failure.message : String(failure)
        }
        const ms = Math.round(performance.now() - started)
        lastRuns.set(app, { data, ms, at: Date.now(), ...(error !== undefined && { error }) })
        res.setHeader('Content-Type', JS)
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Vary', VARY_RELEASE)
        res.writeHead(200).end(req.method === 'HEAD' ? undefined : `export default ${JSON.stringify(data)};\n`)
        return
      }
    }

    if (appMatch?.[2] === FILES.navigator && current.apps.has(appMatch[1])) {
      // navigator.js: the code (or the pointer) of the release the request runs
      const app = appMatch[1]
      const choice = choose(app)
      const served = current.apps.get(app)!
      if (choice && choice.id !== served.live) {
        keepSeed()
        const record = served.records.get(choice.id)!
        send(req, res, {
          body: await liveNavigatorSource(distRoot, record),
          type: JS,
          cache: CACHE_REVALIDATE,
          vary: VARY_RELEASE,
        })
        return
      }
      keepSeed()
    }

    const mapMatch = importMapFile.exec(pathname)
    if (mapMatch && current.map) {
      // The import map: the releases the request runs, for every app at once (cross-app imports included).
      // Each is named by its content-hashed entry, the live one too: a module script of another origin
      // fetches without cookies, so a stable navigator.js URL would be chosen again, without the seed
      const chosen = new Map<string, ReleaseRecord>()
      for (const [app, served] of current.apps) {
        const record = served.records.get(choose(app)?.id ?? '')
        if (record) chosen.set(app, record)
      }
      keepSeed()
      // ?mariner= only with overrides on and no secret: a static script cannot check a signature
      const body = importMapBody(current, chosen, mapMatch[1] as 'js' | 'json', rootBasePath, overrides && !secret)
      if (body !== null) {
        send(req, res, {
          body,
          type: mapMatch[1] === 'js' ? JS : MIME_TYPES['.json'],
          cache: CACHE_REVALIDATE,
          vary: VARY_RELEASE,
        })
        return
      }
    }

    if (!pathname.startsWith(`${rootBasePath}/`)) {
      res.writeHead(404).end()
      return
    }

    // Resolve inside dist only: a request like /app1/../../etc/passwd must not escape it
    const filePath = path.resolve(distRoot, `.${pathname.slice(rootBasePath.length)}`)
    if (!filePath.startsWith(distRoot + path.sep)) {
      res.writeHead(404).end()
      return
    }

    let content: Buffer
    let stat: fs.Stats
    try {
      stat = fs.statSync(filePath)
      if (!stat.isFile()) throw new Error('not a file')
      content = fs.readFileSync(filePath)
    } catch {
      res.writeHead(404).end()
      return
    }

    const immutable = current.immutable.has(filePath)
    send(
      req,
      res,
      {
        body: content,
        type: MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream',
        cache: immutable ? CACHE_IMMUTABLE : CACHE_REVALIDATE,
        // navigator.js and the maps depend on the request's release, also when it gets the live one
        vary: appMatch || mapMatch ? VARY_RELEASE : 'Origin',
      },
      tagOf(filePath, stat, content),
    )
  }
}

/** A header's value as one string (a repeated header: joined) */
const headerValue = (value: string | string[] | undefined) => (Array.isArray(value) ? value.join(',') : value)

/**
 * The import map for a request: the names-only map of a linked dir (the chosen releases as `chosen`, its URLs
 * built in the page) or the full map (the chosen releases mapped in, with their integrity)
 */
const importMapBody = (
  current: ServeState,
  chosen: Map<string, ReleaseRecord>,
  kind: 'js' | 'json',
  root: string,
  /** The script carries the releases `?mariner=` can pick (overrides on, without a secret); else none */
  overrides: boolean,
): string | null => {
  // The id of each app's release, for the page's measures and errors (window.__MARINER__.releases)
  const running = Object.fromEntries([...chosen].map(([app, record]) => [app, record.id]))
  if (current.map === 'names-only') {
    if (kind === 'json') return null // a linked dir has no importmap.json
    return createNamesOnlyImportMapScript({
      apps: current.namesOnlyApps,
      ...(overrides && { releases: current.entries }),
      chosen: Object.fromEntries([...chosen].map(([app, record]) => [app, record.manifest.entry])),
      running,
      fallback: `${root}/`,
    })
  }
  if (!current.fullMap) return null
  const map = withChosenReleases(
    current.fullMap,
    current.dirs,
    Object.fromEntries(
      [...chosen].map(([app, record]) => [
        app,
        { entry: record.manifest.entry, integrity: record.manifest.integrity[record.manifest.entry] },
      ]),
    ),
  )
  return kind === 'json'
    ? JSON.stringify(map, null, 2) + '\n'
    : createFullImportMapScript(map, overrides ? current.fullEntries : undefined, current.dirs, running)
}

/**
 * `/{rootBase}/_mariner/override?app1=pr-123&return=<page>`: sets the browser's overrides (`app=current`
 * drops one, `clear` all) in the `mariner_release` cookie, for its session. Sends it back to `return` when
 * that is on the origin it came from or on this server's; otherwise answers a page saying what it set. An
 * app or release the dir does not have, or with a secret a value not signed with it, changes nothing (404).
 * `cookie` holds the values as the cookie keeps them (signed ones as they were given)
 */
const answerOverride = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  url: URL,
  current: ServeState,
  cookie: Map<string, string>,
  root: string,
  accept: AcceptRelease,
  signed: boolean,
) => {
  const releases = url.searchParams.has('clear') ? new Map<string, string>() : new Map(cookie)
  const problems: string[] = []
  for (const [app, value] of url.searchParams) {
    if (app === 'return' || app === 'clear') continue
    const served = current.apps.get(app)
    const id = accept(app, value)
    if (!served) problems.push(`There is no app "${app}" here.`)
    else if (id === CURRENT) releases.delete(app)
    else if (id === undefined && signed) {
      problems.push(`${app}: the override is not signed with this server's secret, or it expired (sail releases sign).`)
    } else if (id === undefined || !served.records.has(id)) problems.push(`${app} has no release "${value}" here.`)
    else releases.set(app, signed ? value : id)
  }
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Content-Type', MIME_TYPES['.html'])
  if (problems.length > 0) {
    res.writeHead(404).end(overridePage('Nothing changed', problems, current, cookie, undefined, accept, signed))
    return
  }
  const value = encodeURIComponent(formatReleaseList(releases))
  res.setHeader(
    'Set-Cookie',
    `${RELEASE_COOKIE}=${value}; ${releases.size === 0 ? 'Max-Age=0; ' : ''}${cookieAttributes(req, root)}`,
  )
  const host = req.headers?.host ?? 'localhost'
  const own = `${req.headers?.['x-forwarded-proto'] === 'https' ? 'https' : 'http'}://${host}`
  const target = allowedReturn(url.searchParams.get('return'), req.headers?.referer, own)
  if (target) {
    res.setHeader('Location', target)
    res.writeHead(302).end()
    return
  }
  const asked = url.searchParams.get('return')
  res.writeHead(200).end(overridePage('Overrides set', [], current, releases, asked ?? undefined, accept, signed))
}

/** The override endpoint's page: what this browser is given, and the releases there are */
const overridePage = (
  title: string,
  problems: string[],
  current: ServeState,
  releases: Map<string, string>,
  back: string | undefined,
  accept: AcceptRelease,
  signed: boolean,
) => {
  const items = [...releases].map(
    ([app, value]) => `<li><code>${escapeHtml(app)}@${escapeHtml(accept(app, value) ?? value)}</code></li>`,
  )
  // Signed: a release is picked with a signed value only, so the page lists none of them
  const apps = [...current.apps]
    .filter(() => !signed)
    .filter(([, served]) => served.records.size > 0)
    .map(
      ([app, served]) =>
        `<li><code>${escapeHtml(app)}</code>: ${[...served.records.keys()]
          .map((id) => `<code>${escapeHtml(id)}</code>${id === served.live ? ' (live)' : ''}`)
          .join(', ')}</li>`,
    )
  // Not a link: a page of this server never sends anyone to another origin it was handed
  const link = back
    ? `<p>Not sent back to <code>${escapeHtml(back)}</code>: it is not on the origin you came from. Go back yourself.</p>`
    : ''
  return [
    '<!doctype html><meta charset="utf-8"><title>Mariner overrides</title>',
    `<h1>${escapeHtml(title)}</h1>`,
    ...problems.map((problem) => `<p>${escapeHtml(problem)}</p>`),
    items.length > 0
      ? `<p>This browser runs:</p><ul>${items.join('')}</ul>`
      : '<p>This browser runs the live releases.</p>',
    apps.length > 0 ? `<p>Releases here:</p><ul>${apps.join('')}</ul>` : '',
    link,
    '',
  ].join('\n')
}

export const createServeServer = (options: ServeOptions) => {
  const bundles = loadAppBundles(options.distDir)
  const handler = createServeHandler(bundles, options)
  const server = http.createServer(handler)
  server.listen(options.port, options.hostname)
  return { server, bundles }
}
