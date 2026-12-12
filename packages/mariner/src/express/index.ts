import type http from 'node:http'
import { BODY_HEADERS, policyNonce } from '../server/proxy/buffered'
import { escapeHtml } from '../navigator/escape'
import {
  ACTIONS_HEADER,
  BASE_HEADER,
  isPageBase,
  PROXY_HEADER,
  type ProxyMode,
  PROXY_MODES,
  proxySettings,
  REDIRECTS_HEADER,
  STREAM_HEADER,
  switchOf,
} from '../server/proxy/options'
import { type PageAnswer, type PageHeaders, renderPage } from '../server/proxy/page-endpoint'
import { createMarinerRenderer, type MarinerRenderer, type MarinerRendererOptions } from '../server/render/renderer'
import { urlBase } from '../server/utils/url'
import { formOf } from './form'
import { cargoScript, islandTag, type IslandTagOptions } from './tags'

// `mariner-fe/express` (server rendering, experimental): Mariner's islands rendered in an Express app's own process.
// A view writes `<mariner-island ssr>` tags with `res.locals.mariner.island(…)` (any view engine, printed unescaped);
// the middleware takes the HTML the app sends (`res.send`, which `res.render` calls) and renders its `ssr` islands
// with `createMarinerRenderer` as the proxy renders a page: buffered (the page endpoint's `renderPage`: one call, each
// island's HTML in place, the head part before `</head>`) or streamed in order or in any order (the proxy's own code,
// over the page in hand). No HTTP between them, and Express itself is never imported: any app whose `res` has
// Express's `send` and `locals`. Never takes the page down: a failure sends the page with its islands left to the
// browser

export type { IslandTagOptions } from './tags'
export { cargoScript, islandTag } from './tags'

/** What renders the pages: `createMarinerRenderer`'s (made from the options when none is given), or one of your own */
export type ExpressRenderer = Pick<MarinerRenderer, 'renderIslands' | 'renderIslandsStream'>

export type MarinerExpressOptions = MarinerRendererOptions & {
  /** The renderer to use in place of one made from the options (one renderer for several apps or middlewares) */
  renderer?: ExpressRenderer
  /**
   * How a page with `ssr` islands goes out: `buffered` (default: rendered whole, then sent), `in-order` (streamed,
   * each island held until its app rendered it) or `any-order` (streamed, each island showing its fallback until its
   * result comes before `</body>`). A response's `Mariner-Stream` header chooses for its page (a streamed mode only
   * for a `GET`)
   */
  mode?: ProxyMode
  /** The pages' Helm base (`/shop`): the apps' routes match the page's path under it. A `Mariner-Base` header wins */
  base?: string
  /**
   * An island that redirects while it renders (a route guard, a loader's `redirect()`) redirects the visitor: the page
   * is answered `302` with the island's target (default `false`: the page goes out, the island's app navigates in the
   * browser). Buffered pages only. A response's `Mariner-Island-Redirects` header (`1` or `0`) chooses for its page
   */
  islandRedirects?: boolean
  /**
   * A form an app's React Router rendered (`<Form method="post">`), sent before the app ran in the browser or without
   * JavaScript, runs its route's action here (default `false`): the Express route that answers the `POST` with its page
   * has the islands rendered with the action's data (`useActionData()`), the action's cookies set, and its
   * `redirect()` as the page's (`303`). Only a form of the page's own site. A response's `Mariner-Island-Actions`
   * header (`1` or `0`) chooses for its page: leave it off where the form is the route's own
   */
  islandActions?: boolean
  /**
   * Serve the build too: every request under `/{rootBase}/` answered by `createMarinerHandler` over `dist` (the
   * navigators, the CSS, per-request cargo, the island runtime, releases and canaries), so the islands' `src` can be
   * root-relative (no `origin`). Needs a `rootBase`. Off by default (the build served from elsewhere: give `origin`)
   */
  serve?: boolean
}

/** What a view has as `mariner` (`res.locals.mariner`) */
export type MarinerLocals = {
  /**
   * `<mariner-island ssr name="…" props="…">fallback</mariner-island>`, for the middleware to render (`ssr: false`: a
   * client-only island). Print it unescaped: `<%- mariner.island('catalog', { category }) %>`
   */
  island: (name: string, props?: Record<string, unknown> | null, options?: IslandTagOptions) => string
  /**
   * An app's cargo for this page view, as the `data-mariner="cargo"` script its render and its browser code read (no
   * run of its `cargo.mjs`). The nonce: the option, else the response's Content-Security-Policy's
   */
  cargo: (app: string, data: unknown, options?: { nonce?: string }) => string
  /**
   * The island runtime's script (`<script type="module" async src="{origin}/{rootBase}/mariner-island.js">`), with
   * the nonce as `cargo` takes it. `async`: a streamed page's islands begin as they arrive
   */
  runtime: (options?: { nonce?: string }) => string
}

/** The request as Express gives it (the parts the middleware reads) */
export type ExpressRequestLike = http.IncomingMessage & {
  originalUrl?: string
  protocol?: string
  path?: string
  get?: (name: string) => string | undefined
}

/** The response as Express gives it (the parts the middleware uses) */
export type ExpressResponseLike = http.ServerResponse & {
  locals: Record<string, unknown>
  send: (body?: unknown) => unknown
}

export type MarinerMiddleware = ((
  req: ExpressRequestLike,
  res: ExpressResponseLike,
  next: (error?: unknown) => void,
) => void) & {
  /** The renderer it renders with */
  renderer: ExpressRenderer
  /** Forgets what the renderer it made imported and kept (none: the one given stays as it is) */
  close: () => void
}

/** The proxy (its code for a page in hand) and the adapter's writer, loaded on the first streamed page */
type Streaming = {
  page: (request: Request, response: Response) => Promise<Response>
  write: (response: Response, req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>
}

const ISLAND = /<mariner-island/i
/** The island helper's form, which the failure path turns into a client-only island */
const SSR_FORM = /<mariner-island ssr /g

/** A header's value as one string (Node keeps numbers and arrays) */
const headerText = (value: number | string | readonly string[] | undefined) =>
  value === undefined ? undefined : Array.isArray(value) ? value.join(', ') : String(value)

/** A response's mode by its `Mariner-Stream` header (`true`/`false` as Laravel's), else undefined */
const modeOf = (value: string | undefined): ProxyMode | undefined => {
  const mode = value?.trim().toLowerCase()
  if (mode === 'buffered' || mode === 'false') return 'buffered'
  if (mode === 'in-order') return 'in-order'
  if (mode === 'any-order' || mode === 'true') return 'any-order'
  return undefined
}

/** The page's URL as the visitor asked for it */
const urlOf = (req: ExpressRequestLike) => {
  const host = req.get?.('host') ?? req.headers.host ?? 'localhost'
  const protocol = req.protocol ?? ('encrypted' in req.socket && req.socket.encrypted ? 'https' : 'http')
  return `${protocol}://${host}${req.originalUrl ?? req.url ?? '/'}`
}

/** The visitor's headers, each one string (HTTP/2's pseudo-headers left out) */
const headersOf = (req: http.IncomingMessage) => {
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (name.startsWith(':') || value === undefined) continue
    headers[name] = Array.isArray(value) ? value.join(', ') : value
  }
  return headers
}

/** The page's own headers the answer depends on */
const pageHeadersOf = (res: http.ServerResponse) => {
  const headers: PageHeaders = {}
  for (const name of ['cache-control', 'content-security-policy', 'vary'] as const) {
    const value = headerText(res.getHeader(name))
    if (value !== undefined) headers[name] = value
  }
  return headers
}

/** The page's response headers as fetch's, for the proxy's code */
const responseHeadersOf = (res: http.ServerResponse) => {
  const headers = new Headers()
  for (const [name, value] of Object.entries(res.getHeaders())) {
    if (value === undefined) continue
    for (const one of Array.isArray(value) ? value : [String(value)]) headers.append(name, one)
  }
  if (!headers.has('content-type')) headers.set('content-type', 'text/html; charset=utf-8')
  return headers
}

/** A body the middleware renders: HTML text (a string, or bytes said to be `text/html` in UTF-8) */
const pageText = (res: http.ServerResponse, body: unknown) => {
  const type = headerText(res.getHeader('content-type'))?.toLowerCase()
  if (type !== undefined) {
    if (!/^\s*text\/html\s*(;|$)/.test(type)) return undefined
    const charset = /;\s*charset\s*=\s*"?([^";\s]+)/.exec(type)?.[1]
    if (charset !== undefined && charset !== 'utf-8' && charset !== 'utf8') return undefined
  }
  if (typeof body === 'string') return body
  // Bytes are HTML only when the response says so (Express sends them as `application/octet-stream`)
  if (type !== undefined && body instanceof Uint8Array) return new TextDecoder().decode(body)
  return undefined
}

/** One line for the islands that could not render on this page view (as the proxy says it) */
const report = (path: string, islands: PageAnswer['islands']) => {
  const failed = islands.filter((island) => island.error !== undefined)
  if (failed.length === 0) return
  console.warn(
    `[mariner] express ${path}: islands left to the browser: ${failed.map((island) => `${island.app} (${island.error})`).join('; ')}`,
  )
}

/** The middleware's options, checked: a `TypeError` names what is wrong */
const checkOptions = (options: MarinerExpressOptions) => {
  if (options.mode !== undefined && !PROXY_MODES.includes(options.mode)) {
    throw new TypeError(`[mariner] express: mode is buffered, in-order or any-order, got "${String(options.mode)}"`)
  }
  if (options.base !== undefined && (typeof options.base !== 'string' || !isPageBase(options.base))) {
    throw new TypeError("[mariner] express: base is a path starting with / (no query or hash), or ''")
  }
  if (options.islandRedirects !== undefined && typeof options.islandRedirects !== 'boolean') {
    throw new TypeError('[mariner] express: islandRedirects is a boolean')
  }
  if (options.islandActions !== undefined && typeof options.islandActions !== 'boolean') {
    throw new TypeError('[mariner] express: islandActions is a boolean')
  }
  if (options.serve && !options.rootBase) {
    throw new TypeError("[mariner] express: serve needs a rootBase (the build's files under /{rootBase}/)")
  }
}

/**
 * The Express middleware (server rendering, experimental): `app.use(mariner({ dist, rootBase }))` before the routes.
 * It gives each view `mariner` (`res.locals.mariner`: `island`, `cargo`, `runtime`) and renders the `ssr` islands of
 * every `200` HTML page the app sends with `res.send` (and `res.render`), buffered or streamed
 */
export const mariner = (options: MarinerExpressOptions = {}): MarinerMiddleware => {
  checkOptions(options)
  const {
    renderer: given,
    mode: defaultMode = 'buffered',
    base: defaultBase,
    islandRedirects = false,
    islandActions = false,
    serve,
    ...rendering
  } = options
  const made = given ? undefined : createMarinerRenderer(rendering)
  const renderer: ExpressRenderer = given ?? made!
  const root = urlBase(options.rootBase?.replace(/^\/+|\/+$/g, ''))
  const runtimeSrc = `${options.origin ?? ''}${root}/mariner-island.js`

  let streaming: Promise<Streaming> | undefined
  const streamingParts = () =>
    (streaming ??= Promise.all([import('../server/proxy/proxy'), import('../server/serve/node-adapter')]).then(
      ([{ createProxy }, { writeResponse }]) => {
        const proxy = createProxy({
          settings: proxySettings({
            // Never asked: the page is in hand
            origin: 'http://localhost',
            ...(options.timeout !== undefined && { timeout: options.timeout }),
            cache: false,
          }),
          service: () => Promise.resolve(renderer),
          ...(options.timeout !== undefined && { timeout: options.timeout }),
          overrides: options.overrides === true,
          label: 'express',
        })
        return { page: proxy.page, write: writeResponse }
      },
    ))

  let files: Promise<(req: http.IncomingMessage, res: http.ServerResponse) => void> | undefined
  const filesListener = () =>
    (files ??= Promise.all([import('../server/serve/mariner-handler'), import('../server/serve/node-adapter')]).then(
      ([{ createMarinerHandler }, { toNodeListener }]) =>
        toNodeListener(
          createMarinerHandler({
            // The renderer's files (a bundle's, a store's) when it was given them, else the dir on disk
            ...(options.files
              ? { files: options.files, ...(options.cargo && { cargo: options.cargo }) }
              : { dist: options.dist ?? 'dist' }),
            rootBase: options.rootBase!.replace(/^\/+|\/+$/g, ''),
            ...(options.overrides !== undefined && { overrides: options.overrides }),
            ...(options.overrideSecret !== undefined && { overrideSecret: options.overrideSecret }),
            ...(options.canary !== undefined && { canary: options.canary }),
            ...(options.releaseTtl !== undefined && { releaseTtl: options.releaseTtl }),
          }),
        ),
    ))

  /** The page's CSP nonce, for what a view adds: the response's policy, else `res.locals.cspNonce` (helmet's recipe) */
  const nonceFor = (res: ExpressResponseLike) =>
    policyNonce(headerText(res.getHeader('content-security-policy'))) ??
    (typeof res.locals.cspNonce === 'string' ? res.locals.cspNonce : undefined)

  const locals = (res: ExpressResponseLike): MarinerLocals => ({
    island: islandTag,
    cargo: (app, data, { nonce = nonceFor(res) } = {}) => cargoScript(app, data, nonce),
    runtime: ({ nonce = nonceFor(res) } = {}) =>
      `<script type="module" async src="${escapeHtml(runtimeSrc)}"${nonce ? ` nonce="${escapeHtml(nonce)}"` : ''}></script>`,
  })

  /** The page rendered and sent; on any failure sent with its islands left to the browser */
  const sendRendered = async (
    req: ExpressRequestLike,
    res: ExpressResponseLike,
    send: (body?: unknown) => unknown,
    html: string,
  ) => {
    const mode = modeOf(headerText(res.getHeader(STREAM_HEADER))) ?? defaultMode
    const given = headerText(res.getHeader(BASE_HEADER))?.trim()
    const base = given !== undefined && isPageBase(given) ? given : defaultBase
    const redirects = switchOf(headerText(res.getHeader(REDIRECTS_HEADER))) ?? islandRedirects
    const actions = switchOf(headerText(res.getHeader(ACTIONS_HEADER))) ?? islandActions
    for (const name of [STREAM_HEADER, BASE_HEADER, REDIRECTS_HEADER, ACTIONS_HEADER]) res.removeHeader(name)
    const path = req.path ?? req.url ?? '/'
    const controller = new AbortController()
    const gone = () => {
      if (!res.writableFinished) controller.abort()
    }
    res.once('close', gone)
    try {
      if (mode !== 'buffered' && req.method === 'GET') {
        const { page, write } = await streamingParts()
        const headers = responseHeadersOf(res)
        headers.set(STREAM_HEADER, mode)
        if (base !== undefined) headers.set(BASE_HEADER, base)
        const request = new Request(urlOf(req), { headers: headersOf(req), signal: controller.signal })
        const out = await page(request, new Response(html, { status: 200, headers }))
        for (const name of res.getHeaderNames()) res.removeHeader(name)
        await write(out, req, res)
        return
      }
      const form = actions ? await formOf(req) : undefined
      const answer = await renderPage(
        {
          html,
          request: {
            url: urlOf(req),
            headers: headersOf(req),
            ...(form !== undefined && { method: 'POST', body: form }),
          },
          headers: pageHeadersOf(res),
          ...(base !== undefined && { base }),
        },
        renderer.renderIslands,
        {
          signal: controller.signal,
          ...(options.timeout !== undefined && { timeout: options.timeout }),
          overrides: options.overrides === true,
        },
      )
      if (answer.cookies.length > 0) {
        const set = res.getHeader('set-cookie')
        const cookies = set === undefined ? [] : Array.isArray(set) ? set : [String(set)]
        res.setHeader('Set-Cookie', [...cookies, ...answer.cookies])
      }
      // Where a form's action sends the visitor is always the page's answer: nothing in the browser runs it again
      if ((redirects || answer.submitted) && answer.redirect !== undefined) {
        for (const name of BODY_HEADERS) res.removeHeader(name)
        res.statusCode = answer.submitted ? 303 : 302
        res.setHeader('Location', answer.redirect)
        res.setHeader('Cache-Control', 'no-store')
        res.end()
        return
      }
      report(path, answer.islands)
      const cacheControl = answer.headers['cache-control']
      if (cacheControl !== undefined) res.setHeader('Cache-Control', cacheControl)
      if (answer.headers.vary) {
        const vary = headerText(res.getHeader('vary'))
        res.setHeader('Vary', vary ? `${vary}, ${answer.headers.vary}` : answer.headers.vary)
      }
      send.call(res, answer.html)
    } catch (error) {
      if (res.headersSent) {
        // Streamed and broken midway: nothing more can be said
        console.error(`[mariner] express ${path}: the page could not be finished:`, error)
        res.destroy()
        return
      }
      console.warn(`[mariner] express ${path}: every island left to the browser:`, error)
      send.call(res, html.replace(SSR_FORM, '<mariner-island '))
    } finally {
      res.off('close', gone)
    }
  }

  const middleware = (req: ExpressRequestLike, res: ExpressResponseLike, next: (error?: unknown) => void) => {
    if (serve) {
      const path = (req.originalUrl ?? req.url ?? '/').split('?')[0]!
      if (path.startsWith(`${root}/`)) {
        filesListener().then(
          (listener) => listener(req, res),
          (error: unknown) => next(error),
        )
        return
      }
    }
    res.locals.mariner = locals(res)
    const send = res.send
    let sent = false
    res.send = function (this: ExpressResponseLike, body?: unknown) {
      if (
        sent ||
        this.statusCode !== 200 ||
        req.method === 'HEAD' ||
        this.getHeader('content-encoding') !== undefined
      ) {
        return send.call(this, body)
      }
      const html = pageText(this, body)
      if (html === undefined || !ISLAND.test(html)) return send.call(this, body)
      sent = true
      if (req.headers[PROXY_HEADER] === '1') {
        // Mariner in front renders the page: what it needs said, nothing rendered here
        if (defaultBase !== undefined && this.getHeader(BASE_HEADER) === undefined) {
          this.setHeader(BASE_HEADER, defaultBase)
        }
        if (options.mode !== undefined && this.getHeader(STREAM_HEADER) === undefined) {
          this.setHeader(STREAM_HEADER, options.mode)
        }
        if (options.islandRedirects !== undefined && this.getHeader(REDIRECTS_HEADER) === undefined) {
          this.setHeader(REDIRECTS_HEADER, islandRedirects ? '1' : '0')
        }
        if (options.islandActions !== undefined && this.getHeader(ACTIONS_HEADER) === undefined) {
          this.setHeader(ACTIONS_HEADER, islandActions ? '1' : '0')
        }
        return send.call(this, body)
      }
      void sendRendered(req, this, send, html)
      return this
    }
    next()
  }
  return Object.assign(middleware, {
    renderer,
    close: () => made?.close(),
  })
}
