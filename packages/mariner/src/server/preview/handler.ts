import fs from 'node:fs'
import type http from 'node:http'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { PanelCargo } from '../../preview/shared'
import { JS, MIME_TYPES } from '../utils/mime'
import { renderPreviewPage, renderUnknownApps, type PreviewPageOptions } from './page'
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
  /** What server rendering (next) hooks into: what each island holds before its app mounts */
  content?: PreviewPageOptions['content']
}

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
) => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': cache }).end(req.method === 'HEAD' ? undefined : body)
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
    const rendered = renderPreviewPage({
      root,
      apps: apps ?? available.filter((app) => options.mounts?.(app) ?? true),
      helmBase: base,
      available,
      mode: options.mode,
      importMap: options.importMap(),
      template: html,
      templateVersion: templateVersion(html),
      content: options.content,
    })
    if (html !== null && !rendered.placeholder) {
      const version = hashOf(html)
      if (warned !== version) {
        warned = version
        options.warn?.(PREVIEW_NO_PLACEHOLDER(template))
      }
    }
    send(req, res, 200, HTML, rendered.html)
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
