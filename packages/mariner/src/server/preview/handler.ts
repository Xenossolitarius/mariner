import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { SSR_PARAM, type PanelCargo, type PanelSsr } from '../../preview/shared'
import { JS, MIME_TYPES } from '../utils/mime'
import {
  islandFallback,
  previewIslands,
  renderPreviewPage,
  renderUnknownApps,
  templateNonce,
  type PreviewIsland,
  type PreviewPageOptions,
} from './page'
import { previewRoute } from './routes'
import { hostAssetFile, PLACEHOLDER, templateFiles } from './template'

export type PreviewHandlerOptions = {
  /** `/{rootBase}` (`''` without one) */
  root: string
  mode: PreviewPageOptions['mode']
  /** The apps there are to preview now: the running ones (dev), the built ones (serve) */
  apps: () => string[]
  /**
   * Whether an app has a navigator to mount (its module exports `navigator`). The page of every app
   * leaves out the ones that do not (a library of shared code, as the playground's `shared`); asked by
   * name, any app has a page. Default: every app
   */
  mounts?: (app: string) => boolean
  /** Whether `importmap.js` loads first: always in dev; serving a build, when it has one (`--import-map`) */
  importMap: () => boolean
  /** The host template's file (`mariner.host.html` in the working directory); read per page, optional */
  template: string
  /** The panel module's code (mariner-fe's `dist/preview/index.mjs`) */
  readPanel: () => Promise<Buffer | string>
  /** An app's cargo for the panel, without running it */
  cargo: (app: string) => PanelCargo
  /** The template has no placeholder: said once per version of the template */
  warn?: (message: string) => void
  /**
   * Watch the template, and every file served from its folder, and tell open previews to reload when one
   * changes (default true)
   */
  watch?: boolean
  /** How often a watched file is checked, in milliseconds (default 300) */
  interval?: number
  /** What each island holds before its app mounts (default: a fallback line); a server render's HTML comes first */
  content?: PreviewPageOptions['content']
  /** Server rendering of the islands of apps built with `ssr: true` (`sail dev`, `sail serve --preview`) */
  renderer?: PreviewRenderer
}

/**
 * One island's server render: its HTML (none when it failed: the island keeps its fallback), how long it took, and
 * more attributes for its tag (`sail serve --preview`: `src`, the release that rendered it, pinned)
 */
export type IslandRender = {
  html?: string
  ms: number
  error?: string
  note?: string
  attributes?: Record<string, string>
  /** A kept render the render service replayed (`ssr: { cache }`) */
  cached?: true
  /** Why a kept render would not stand for it (`sail dev`: other HTML or state for the same inputs) */
  varies?: string
}

/**
 * A page view's server render: more of `<head>` (each app's CSS links and embedded cargo), each island's by id, and
 * the `Set-Cookie` values for the page (`sail serve --preview`: a canary seed drawn for the visitor)
 */
export type PreviewRenders = { head: string; islands: Map<string, IslandRender>; cookies?: string[] }

/** The page's request, as a render service's caller forwards it: its URL and headers */
export type PreviewRequest = { url: string; headers: Record<string, string | string[] | undefined> }

/**
 * Server rendering of the preview pages (`sail dev`, `sail serve --preview`): the islands of apps built with
 * `ssr: true` hold the app's server HTML and hydrate
 */
export type PreviewRenderer = {
  /** A page renders on the server unless its `?ssr=` says otherwise (`sail dev --no-ssr`: false) */
  enabled: boolean
  /** The app renders on the server (its config says `ssr: true`; serving a build, its manifest has `ssr`) */
  renders: (app: string) => boolean
  /**
   * One page view's render of these islands (all of apps that render), with the page's request (the cookies and
   * override header choose the releases a build renders; its URL under `base`, the page's Helm base, is the route):
   * never rejects
   */
  render: (
    islands: PreviewIsland[],
    options: { nonce?: string; request?: PreviewRequest; base?: string },
  ) => Promise<PreviewRenders>
}

/** A server render's failure, as the panel lists it */
export const renderFailure = ({ error, note }: IslandRender) =>
  `${error}. ${note ? `${note}. ` : ''}The island fell back to rendering in the browser`

/** A page's `?ssr=`: on unless `0`, `false`, `off` or `no`; null without one */
export const ssrParam = (value: string | null) => (value === null ? null : !/^(?:0|false|off|no)$/i.test(value))

export type PreviewHandler = {
  /** Answers a GET or HEAD of a preview URL; false for any other request, which the server answers itself */
  handle: (req: http.IncomingMessage, res: http.ServerResponse) => boolean
  /** Tells every open preview to reload */
  reload: () => void
  /** Stops watching and ends the open event streams */
  close: () => void
}

export const PREVIEW_NO_PLACEHOLDER = (file: string) =>
  `${path.basename(file)} has no ${PLACEHOLDER} placeholder: the islands go at the end of <body>`

const hashOf = (text: string) => createHash('sha1').update(text).digest('hex')

/** The version of the host template a page is rendered from (its hash; `none` without one) */
export const templateVersion = (html: string | null) => (html === null ? 'none' : hashOf(html).slice(0, 16))

const send = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  status: number,
  type: string,
  body: string | Buffer,
  cache = 'no-cache',
  cookies: string[] = [],
) => {
  res
    .writeHead(status, {
      'Content-Type': type,
      'Cache-Control': cache,
      ...(cookies.length > 0 && { 'Set-Cookie': cookies }),
    })
    .end(req.method === 'HEAD' ? undefined : body)
}

/** A preview request as a render service's caller forwards it: its URL (on its `Host`) and headers */
const requestOf = (req: http.IncomingMessage): PreviewRequest => {
  const proto = req.headers['x-forwarded-proto']
  const scheme = (Array.isArray(proto) ? proto[0] : proto)?.split(',')[0].trim() === 'https' ? 'https' : 'http'
  return { url: `${scheme}://${req.headers.host ?? 'localhost'}${req.url ?? '/'}`, headers: { ...req.headers } }
}

const HTML = 'text/html; charset=utf-8'

/**
 * The preview pages of `sail dev` and `sail serve --preview` (`/{rootBase}/_preview/…`, see `routes.ts`):
 * each app as `<mariner-island>`, in the host template or the built-in page, with the panel
 */
export const createPreviewHandler = (options: PreviewHandlerOptions): PreviewHandler => {
  const { root, template } = options
  const dir = path.dirname(path.resolve(template))
  /** The open event streams, each with the version of the template its page was rendered from (`?v=`) */
  const clients = new Map<http.ServerResponse, string | null>()
  const watched = new Map<string, (current: fs.Stats, previous: fs.Stats) => void>()
  let warned: string | null = null
  let reloadTimer: NodeJS.Timeout | undefined
  /** What the next reload is for: a file the template loads (every page), or only the template */
  let pending: 'all' | 'template' | null = null

  const broadcast = (only?: (version: string | null) => boolean) => {
    for (const [client, version] of clients) if (!only || only(version)) client.write('data: reload\n\n')
  }
  const reload = () => broadcast()

  /**
   * The template changed: the pages rendered from another version reload. A page rendered after the save,
   * before the watcher's next poll saw it, has the new version already, and stays as it is
   */
  const reloadForTemplate = async () => {
    const version = templateVersion(await readTemplate())
    broadcast((rendered) => rendered !== version)
  }

  // A save often writes a file more than once (and an editor may replace it): one reload for them all
  const scheduleReload = (what: 'all' | 'template') => {
    pending = pending === 'all' ? 'all' : what
    clearTimeout(reloadTimer)
    reloadTimer = setTimeout(() => {
      const all = pending === 'all'
      pending = null
      if (all) reload()
      else void reloadForTemplate()
    }, 50)
    reloadTimer.unref()
  }

  // Polling (fs.watchFile), not fs.watch: it survives an editor replacing the file, and sees it created
  const watch = (file: string, what: 'all' | 'template') => {
    if (options.watch === false || watched.has(file)) return
    const listener = (current: fs.Stats, previous: fs.Stats) => {
      if (current.mtimeMs !== previous.mtimeMs) scheduleReload(what)
    }
    watched.set(file, listener)
    fs.watchFile(file, { interval: options.interval ?? 300, persistent: false }, listener)
  }
  // From the first preview on (a server nobody previews on watches nothing); before the file exists too
  const watchTemplate = () => watch(path.resolve(template), 'template')
  /** The template's HTML; null without one (the built-in page) */
  const readTemplate = () => fs.promises.readFile(template, 'utf8').catch(() => null)

  /**
   * The server render of a page view (`options.renderer`): the islands of its apps built with `ssr: true`, unless
   * the page's `?ssr=` or `sail dev --no-ssr` turns it off. A rendered island gets `ssr` (it hydrates); one that
   * failed keeps its fallback (it mounts). Nothing for a page without such apps, or a HEAD request
   */
  const serverRender = async (
    req: http.IncomingMessage,
    islands: PreviewIsland[],
    query: URLSearchParams,
    html: string | null,
    base: string,
  ): Promise<{ ssr?: PanelSsr; head?: string; renders?: Map<string, { html?: string }>; cookies?: string[] }> => {
    const head = req.method === 'HEAD'
    const renderer = options.renderer
    const apps = renderer ? [...new Set(islands.map((island) => island.name))].filter(renderer.renders) : []
    if (!renderer || apps.length === 0) return {}
    const on = ssrParam(query.get(SSR_PARAM)) ?? renderer.enabled
    if (!on || head) return { ssr: { on, apps, renders: {} } }
    const result = await renderer.render(
      islands.filter((island) => apps.includes(island.name)),
      { nonce: templateNonce(html), request: requestOf(req), base },
    )
    const renders: PanelSsr['renders'] = {}
    for (const island of islands) {
      const one = result.islands.get(island.id)
      if (!one) continue
      renders[island.id] = {
        ms: one.ms,
        ...(one.error !== undefined && { error: renderFailure(one) }),
        ...(one.cached && { cached: true }),
        ...(one.varies !== undefined && { varies: one.varies }),
      }
      // The renderer's attributes (a build's pinned `src`), and `ssr` for an island holding the server HTML
      if (one.attributes) island.attributes = { ...island.attributes, ...one.attributes }
      if (one.html !== undefined) island.attributes = { ...island.attributes, ssr: '' }
    }
    return {
      ssr: { on, apps, renders },
      head: result.head,
      renders: result.islands,
      ...(result.cookies && { cookies: result.cookies }),
    }
  }

  const page = async (req: http.IncomingMessage, res: http.ServerResponse, apps: string[] | null, base: string) => {
    watchTemplate()
    const available = options.apps()
    const unknown = (apps ?? []).filter((app) => !available.includes(app))
    if (unknown.length > 0) {
      send(req, res, 404, HTML, renderUnknownApps(root, unknown, available))
      return
    }
    // No template: the built-in page
    const html = await readTemplate()
    const onPage = apps ?? available.filter((app) => options.mounts?.(app) ?? true)
    const query = new URL(req.url || '/', 'http://localhost').searchParams
    // `?instances=2`: each app's islands, all in the page view (the panel's Add instance adds more in the browser)
    const islands = previewIslands(onPage, Number(query.get('instances') ?? 1))
    const { ssr, head, renders, cookies } = await serverRender(req, islands, query, html, base)
    const content = options.content ?? islandFallback
    const rendered = renderPreviewPage({
      root,
      apps: onPage,
      islands,
      helmBase: base,
      available,
      mode: options.mode,
      importMap: options.importMap(),
      template: html,
      templateVersion: templateVersion(html),
      content: (island) => renders?.get(island.id)?.html ?? content(island),
      head,
      ssr,
    })
    if (html !== null && !rendered.placeholder) {
      const version = hashOf(html)
      if (warned !== version) {
        warned = version
        options.warn?.(PREVIEW_NO_PLACEHOLDER(template))
      }
    }
    send(req, res, 200, HTML, rendered.html, 'no-cache', cookies)
  }

  const events = (req: http.IncomingMessage, res: http.ServerResponse) => {
    watchTemplate()
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' })
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    res.write('retry: 1000\n\n')
    clients.set(res, new URL(req.url || '/', 'http://localhost').searchParams.get('v'))
    req.once('close', () => clients.delete(res))
  }

  const host = async (req: http.IncomingMessage, res: http.ServerResponse, file: string) => {
    // A script or another file the template names is served too: read what it names now
    const html = await fs.promises.readFile(template, 'utf8').catch(() => '')
    const resolved = hostAssetFile(dir, file, templateFiles(html))
    let content: Buffer | null = null
    if (resolved) {
      try {
        content = await fs.promises.readFile(resolved)
      } catch {
        // Not there: 404
      }
    }
    if (!resolved || !content) {
      send(req, res, 404, 'text/plain; charset=utf-8', `No ${file} next to ${path.basename(template)}\n`)
      return
    }
    watch(resolved, 'all')
    send(req, res, 200, MIME_TYPES[path.extname(resolved).toLowerCase()], content)
  }

  const panel = (req: http.IncomingMessage, res: http.ServerResponse) => {
    options.readPanel().then(
      (code) => send(req, res, 200, JS, code),
      () =>
        send(
          req,
          res,
          404,
          'text/plain; charset=utf-8',
          'The preview panel is not built: build mariner-fe (pnpm build in packages/mariner)\n',
        ),
    )
  }

  return {
    handle: (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return false
      const route = previewRoute(req.url || '/', root)
      if (!route) return false
      const failed = () => res.headersSent || res.writeHead(500).end()
      switch (route.type) {
        case 'page':
          page(req, res, route.apps, route.base).catch(failed)
          break
        case 'events':
          events(req, res)
          break
        case 'host':
          host(req, res, route.file).catch(failed)
          break
        case 'panel':
          panel(req, res)
          break
        case 'cargo':
          send(req, res, 200, 'application/json; charset=utf-8', JSON.stringify(options.cargo(route.app)), 'no-store')
          break
      }
      return true
    },
    reload,
    close: () => {
      clearTimeout(reloadTimer)
      for (const [file, listener] of watched) fs.unwatchFile(file, listener)
      watched.clear()
      for (const client of clients.keys()) client.end()
      clients.clear()
    },
  }
}
