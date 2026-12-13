import {
  checkRenderInput,
  type RenderIslandsInput,
  type RenderIslandsResult,
  type RenderRequestInfo,
} from '../render/call'
import { endpointGate, endpointProblem, PAGE_MAX_BODY, readBodyBytes } from '../render/endpoint'
import { describeError } from '../render/page'
import { bytesResponse } from '../serve/bytes-response'
import { MIME_TYPES } from '../utils/mime'
import {
  addVary,
  bufferedBody,
  bufferedInput,
  directives,
  dropRenders,
  islandApp,
  pageRedirect,
  placeAnswers,
  policyNonce,
  readBufferedPage,
  strictestCache,
  VARY_COOKIE,
  VARY_OVERRIDES,
  varyAdded,
} from './buffered'
import { attributeOf } from './html'
import { BASE_HEADER, isPageBase, proxySettings, STREAM_HEADER, type ProxyMode } from './options'
import type { createProxy, ProxyRenderer } from './proxy'

// The page endpoint (server rendering, experimental): `POST /{rootBase}/_mariner/page`, a backend's whole page posted
// and answered with its `ssr` islands rendered, for a backend that keeps its page in hand (the per-language packages'
// middleware), in two forms chosen by the call's `Content-Type`:
//
// - JSON (`application/json`, or none): `{ html, request, headers?, base? }` in, a `PageAnswer` out, buffered: exactly
//   the proxy's buffered page (`buffered.ts`) over the posted HTML instead of the site's answer;
// - the pipe (`text/html`): the page's bytes as the body and the call's metadata as its headers (`Mariner-Url`, the
//   visitor's forwarded headers as they are, the page's own `Cache-Control`, `Content-Security-Policy` and `Vary` as
//   `Mariner-Page-*`, `Mariner-Base`, `Mariner-Stream`); the page answered as `text/html` with its metadata as the
//   answer's own headers. Buffered (the default): the same render as the JSON form, the page sent once complete, the
//   islands' errors in `Mariner-Island-Errors`, an island's redirect in `Mariner-Island-Redirect`. In order and in any
//   order: the proxy's streamed page with the page in hand (`createProxy(…).page(request, response)`, as
//   `mariner-fe/express`'s streamed path), `no-store, private`, the seed decided before the first byte, the islands'
//   errors in Mariner's log.
//
// Its checks are the render endpoint's (`render/endpoint.ts` `endpointGate`), its body limit its own. The packages in
// `integrations/` are built against its contract (`docs/api/server/endpoints.md`, "The page endpoint"; the fixture
// `integrations/fixtures/page-endpoint.mjs` answers as it does): a change needs them changed too. No imports of Node

/** The page's own response headers the answer depends on */
export type PageHeaders = {
  /** The strictest of it and the render's is answered */
  'cache-control'?: string
  /** Its nonce (the first `'nonce-…'`) goes on everything the answer adds */
  'content-security-policy'?: string
  /** The names it lacks are answered */
  vary?: string
}

/** What a backend posts: its page, the visitor's request, the page's headers, its Helm base */
export type PageInput = {
  /** The page as the backend made it */
  html: string
  /** The visitor's request, as the render endpoint's `request` (header names lower case) */
  request: RenderRequestInfo
  headers?: PageHeaders
  /** The page's Helm base (`''`: none) */
  base?: string
}

/** What happened to one island, for the backend's log */
export type PageIslandReport = {
  app: string
  id?: string
  /** Why it has no HTML: it mounts in the browser over its fallback */
  error?: string
  /** Its HTML is a render the service kept */
  cached?: true
}

/** The page endpoint's answer */
export type PageAnswer = {
  /** The page to send: its islands rendered, the head part in */
  html: string
  /** For the page's response: set `cache-control` (in place of its own), add `vary`'s names to its `Vary` */
  headers: { 'cache-control'?: string; vary?: string }
  /** `Set-Cookie` values to append after the page's own */
  cookies: string[]
  /** Every island that renders here, in page order */
  islands: PageIslandReport[]
  /** False: no island renders here, `html` is the page as posted */
  rendered: boolean
  /**
   * An island redirected while it rendered: where to (a path on the page's own origin, else a URL), for a backend that
   * answers `302` in place of the page. `html` is the page all the same: that island's app navigates in the browser
   */
  redirect?: string
  /**
   * `redirect` is where an app's action sent the visitor, for the page's form (`request.method` `POST`): answer `303`
   * to it whatever the backend does with other redirects (nothing in the browser runs the action again)
   */
  submitted?: true
}

/** How a page's islands are rendered: the render service's `renderIslands`, or `sail dev`'s */
export type PageRender = (
  input: RenderIslandsInput,
  options: { signal?: AbortSignal; timeout?: number; context?: false },
) => Promise<RenderIslandsResult>

export type RenderPageOptions = {
  /** The visitor is gone: the renders stop */
  signal?: AbortSignal
  /** The page's render timeout, in ms (none: the renderer's) */
  timeout?: number
  /** Overrides are on: the page varies by their header too */
  overrides?: boolean
}

const PAGE_HEADERS = new Set(['cache-control', 'content-security-policy', 'vary'])
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A posted page checked: a `TypeError` naming what is wrong */
export const checkPageInput = (input: unknown): PageInput => {
  if (!isRecord(input)) throw new TypeError('the page input is an object: { html, request, headers?, base? }')
  if (typeof input.html !== 'string') throw new TypeError('html: the page, a string')
  if (!isRecord(input.request)) {
    throw new TypeError('request: { url?, headers?, method?, body? }, the visitor’s request')
  }
  const headers = input.headers
  if (headers !== undefined) {
    if (!isRecord(headers)) throw new TypeError('headers: { cache-control?, content-security-policy?, vary? }')
    for (const [name, value] of Object.entries(headers)) {
      if (!PAGE_HEADERS.has(name)) {
        throw new TypeError(`headers: cache-control, content-security-policy and vary only (${name} given)`)
      }
      if (typeof value !== 'string') throw new TypeError(`headers.${name}: a string`)
    }
  }
  // The request and the base as the render endpoint checks them
  checkRenderInput({ islands: [], request: input.request, base: input.base })
  return input as PageInput
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** The call's parts a page's render needs: the visitor's request, the page's headers, its Helm base */
type PageCall = Pick<PageInput, 'request' | 'headers' | 'base'>

/** A page's render: its bytes (undefined: as posted, nothing renders here) and the rest of the {@link PageAnswer} */
type RenderedPage = Omit<PageAnswer, 'html'> & { body?: Uint8Array }

/**
 * A page's `ssr` islands rendered (`rendersHere`), from its bytes: one call with the request, the base, the page's CSP
 * nonce and its own cargo scripts (`cargo` + `embedded`), no context token; each answer in place, the head part before
 * `</head>` (else after `<body>`, else before the first island); `cache-control` the strictest of the page's and the
 * render's, `vary` the names it lacks (`Cookie`, and `Mariner-Release` with overrides) unless `no-store`, the render's
 * cookies. A failed call: every island without `ssr` (it mounts in the browser), no headers. Throws when the page
 * cannot be read
 */
const renderPageBytes = async (
  bytes: Uint8Array,
  input: PageCall,
  render: PageRender,
  options: RenderPageOptions,
): Promise<RenderedPage> => {
  const page = readBufferedPage(bytes)
  if (!page) return { headers: {}, cookies: [], islands: [], rendered: false }
  const report = (answered?: (index: number) => PageIslandReport) => {
    const islands: PageIslandReport[] = []
    let index = 0
    for (const island of page.islands) {
      const refused = page.refused?.get(island)
      if (refused !== undefined || !answered) {
        const id = attributeOf(island.tag, 'id')
        islands.push({
          app: islandApp(island),
          ...(id !== undefined && { id }),
          ...(refused !== undefined && { error: describeError(refused) }),
        })
      } else islands.push(answered(index))
      if (refused === undefined) index++
    }
    return islands
  }
  if (page.sent.length === 0) {
    return { body: bufferedBody(page), headers: {}, cookies: [], islands: report(), rendered: true }
  }

  const call = bufferedInput(page, input.request, input.base, policyNonce(input.headers?.['content-security-policy']))
  let result: RenderIslandsResult
  try {
    // One call for the page: no context token for a next one
    result = await render(call, {
      ...(options.signal && { signal: options.signal }),
      ...(options.timeout !== undefined && { timeout: options.timeout }),
      context: false,
    })
  } catch (error) {
    // The call failed (never for what an app does): every island mounts in the browser
    dropRenders(page)
    const why = describeError(error)
    const islands = report().map((island) =>
      island.error === undefined ? { ...island, error: `the render call failed: ${why}` } : island,
    )
    return { body: bufferedBody(page), headers: {}, cookies: [], islands, rendered: true }
  }
  placeAnswers(page, result)
  const cacheControl = strictestCache(input.headers?.['cache-control'] ?? null, result.cacheControl)
  const vary = directives(cacheControl).has('no-store')
    ? []
    : varyAdded(input.headers?.vary, options.overrides ? VARY_OVERRIDES : VARY_COOKIE)
  const islands = report((index) => {
    const answer = result.islands[index]!
    return {
      app: answer.app,
      ...(answer.id !== undefined && { id: answer.id }),
      ...(answer.error !== undefined && { error: answer.error }),
      ...(answer.cached && { cached: true as const }),
    }
  })
  const redirect = pageRedirect(result.islands, input.request.url)
  return {
    body: bufferedBody(page, result.head),
    headers: { 'cache-control': cacheControl, ...(vary.length > 0 && { vary: vary.join(', ') }) },
    cookies: result.cookies,
    islands,
    rendered: true,
    ...(redirect !== undefined && { redirect: redirect.location }),
    ...(redirect?.status === 303 && { submitted: true as const }),
  }
}

/**
 * A posted page's `ssr` islands rendered (`rendersHere`): one call with the request, the base, the page's CSP nonce and
 * its own cargo scripts (`cargo` + `embedded`), no context token; each answer in place, the head part before
 * `</head>` (else after `<body>`, else before the first island); `cache-control` the strictest of the page's and the
 * render's, `vary` the names it lacks (`Cookie`, and `Mariner-Release` with overrides) unless `no-store`, the render's
 * cookies. A failed call: every island without `ssr` (it mounts in the browser), no headers. Throws when the page
 * cannot be read
 */
export const renderPage = async (
  input: PageInput,
  render: PageRender,
  options: RenderPageOptions = {},
): Promise<PageAnswer> => {
  const { body, ...rest } = await renderPageBytes(encoder.encode(input.html), input, render, options)
  return { html: body ? decoder.decode(body) : input.html, ...rest }
}

/** The request header of a piped page: the visitor's URL (an absolute http(s) URL) */
export const URL_HEADER = 'mariner-url'
/** The request headers of a piped page's own headers: `Mariner-Page-Cache-Control`, `-Content-Security-Policy`, `-Vary` */
export const PAGE_HEADER_PREFIX = 'mariner-page-'
/** A buffered piped page's answer: the islands that did not render, `[{ app, id?, error }]` as JSON (ASCII) */
export const ISLAND_ERRORS_HEADER = 'mariner-island-errors'
/** A buffered piped page's answer: an island's redirect ({@link PageAnswer}'s `redirect`), for a backend's `302` */
export const ISLAND_REDIRECT_HEADER = 'mariner-island-redirect'

/** The longest error `Mariner-Island-Errors` carries for an island, in characters (a header line stays small) */
const ISLAND_ERROR_LENGTH = 500

/**
 * A piped call's own headers, never the visitor's: the connection's, the body's, what it accepts back, the secret, and
 * Mariner's metadata (every `mariner-*` header but `mariner-release`, the visitor's override). Any other is the
 * visitor's, as the backend forwards it (its HTTP client's own `User-Agent` too, unless it sends the visitor's)
 */
const CALL_HEADERS = new Set([
  'accept',
  'accept-encoding',
  'authorization',
  'connection',
  'content-length',
  'content-type',
  'expect',
  'host',
  'keep-alive',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
])

const isCallHeader = (name: string) =>
  CALL_HEADERS.has(name) || (name.startsWith('mariner-') && name !== 'mariner-release')

/** A call that pipes its page: `Content-Type: text/html` */
const HTML_TYPE = /^\s*text\/html\s*(;|$)/i
const CHARSET = /;\s*charset\s*=\s*"?([^";\s]+)/i

const PIPE_MODES: Record<string, ProxyMode> = {
  buffered: 'buffered',
  false: 'buffered',
  'in-order': 'in-order',
  'any-order': 'any-order',
  true: 'any-order',
}

/** JSON with every character past ASCII escaped: a header value */
const asciiJson = (value: unknown) =>
  JSON.stringify(value).replace(/[\u007f-\uffff]/g, (one) => `\\u${one.charCodeAt(0).toString(16).padStart(4, '0')}`)

/** The islands that did not render, for `Mariner-Island-Errors`; undefined when every one did */
const islandErrors = (islands: PageIslandReport[]) => {
  const failed = islands.filter((island) => island.error !== undefined)
  if (failed.length === 0) return undefined
  return asciiJson(
    failed.map(({ app, id, error }) => ({
      app,
      ...(id !== undefined && { id }),
      error: error!.length > ISLAND_ERROR_LENGTH ? `${error!.slice(0, ISLAND_ERROR_LENGTH - 1)}…` : error,
    })),
  )
}

export type PageEndpointOptions = RenderPageOptions & {
  render: PageRender
  /**
   * The renderer of a piped page streamed (`Mariner-Stream: in-order` or `any-order`): the render service, or `sail
   * dev`'s renderer (made on first use). None: such a call is a `400`
   */
  service?: () => Promise<ProxyRenderer>
  /** Releases are chosen (default): a streamed page draws a seed for a visitor without one. `sail dev` has none */
  releases?: boolean
  /** The secret a caller sends as `Authorization: Bearer <secret>`, else 401 (the render endpoint's) */
  secret?: string
}

/**
 * The page endpoint's answer to a request at its path (any method): the render endpoint's `405` and `401`; `413` for
 * a body over {@link PAGE_MAX_BODY}; `400` naming what is wrong (not JSON, a bad field or header, a page that cannot
 * be read), as JSON `{ error }`. Else, for JSON, `200` with the {@link PageAnswer} as JSON, `no-store`; for a piped page
 * (`Content-Type: text/html`), `200` with the page as `text/html` (`pipePage`). A request's `signal` (the backend gone)
 * stops the renders
 */
export const createPageEndpoint = (options: PageEndpointOptions) => {
  const gate = endpointGate(options.secret)
  const renderOptions = (signal: AbortSignal): RenderPageOptions => ({
    signal,
    ...(options.timeout !== undefined && { timeout: options.timeout }),
    ...(options.overrides && { overrides: true }),
  })

  /**
   * The proxy that streams a piped page, made on first use: the page is in hand, the origin never asked. Imported then,
   * so a buffered page (`mariner-fe/express`'s `renderPage`) never loads the proxy's streamed pages
   */
  let proxy: Promise<ReturnType<typeof createProxy>> | undefined
  const streamer = (service: () => Promise<ProxyRenderer>) =>
    (proxy ??= import('./proxy').then(({ createProxy }) =>
      createProxy({
        settings: proxySettings({
          origin: 'http://localhost',
          ...(options.timeout !== undefined && { timeout: options.timeout }),
          cache: false,
        }),
        service,
        ...(options.timeout !== undefined && { timeout: options.timeout }),
        overrides: options.overrides === true,
        ...(options.releases === false && { releases: false }),
        label: 'page',
      }),
    ))

  /**
   * A piped page: the call's headers checked (`Content-Type` in UTF-8, `Mariner-Url`, `Mariner-Stream`, `Mariner-Base`,
   * the visitor's headers as the render endpoint takes a request), then buffered (`renderPageBytes`: the page sent once
   * complete, `Cache-Control` and `Vary` when the call rendered, the cookies, `Mariner-Island-Errors`) or streamed (the
   * proxy's page in hand)
   */
  const pipePage = async (request: Request, type: string, bytes: Uint8Array): Promise<Response> => {
    const charset = CHARSET.exec(type)?.[1]?.toLowerCase()
    if (charset !== undefined && charset !== 'utf-8' && charset !== 'utf8') {
      return endpointProblem(400, `Content-Type: the page in UTF-8 (text/html; charset=utf-8), not ${charset}`)
    }
    const url = request.headers.get(URL_HEADER)?.trim()
    const parsed = url && URL.canParse(url) ? new URL(url) : undefined
    if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
      return endpointProblem(400, 'Mariner-Url: the visitor’s URL, an absolute http(s) URL')
    }
    const stream = request.headers.get(STREAM_HEADER)?.trim().toLowerCase()
    const mode = stream ? PIPE_MODES[stream] : 'buffered'
    if (!mode) return endpointProblem(400, `Mariner-Stream: buffered, in-order or any-order (${stream} given)`)
    const base = request.headers.get(BASE_HEADER)?.trim()
    if (base !== undefined && !isPageBase(base)) {
      return endpointProblem(400, 'Mariner-Base: the page base, a path starting with / (or empty)')
    }
    const visitor = new Headers()
    const pageHeaders: PageHeaders = {}
    for (const [name, value] of request.headers) {
      if (name.startsWith(PAGE_HEADER_PREFIX)) {
        const header = name.slice(PAGE_HEADER_PREFIX.length)
        if (header === 'cache-control' || header === 'content-security-policy' || header === 'vary') {
          pageHeaders[header] = value
        }
      } else if (!isCallHeader(name)) visitor.append(name, value)
    }
    if (mode !== 'buffered') {
      if (!options.service) return endpointProblem(400, `Mariner-Stream: ${mode}: no streamed pages here`)
      const page = new Headers({ 'Content-Type': 'text/html; charset=utf-8', [STREAM_HEADER]: mode })
      if (base !== undefined) page.set(BASE_HEADER, base)
      for (const [name, value] of Object.entries(pageHeaders)) page.set(name, value)
      const out = await (
        await streamer(options.service)
      ).page(
        new Request(parsed, { headers: visitor, signal: request.signal }),
        // A request body's bytes: an ArrayBuffer's
        new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200, headers: page }),
      )
      // The page's policy gave the nonce: the backend's response has its own
      out.headers.delete('content-security-policy')
      return out
    }
    const call: PageCall = {
      request: { url: parsed.href, headers: Object.fromEntries(visitor) },
      ...(Object.keys(pageHeaders).length > 0 && { headers: pageHeaders }),
      ...(base !== undefined && { base }),
    }
    let rendered: RenderedPage
    try {
      rendered = await renderPageBytes(bytes, call, options.render, renderOptions(request.signal))
    } catch (error) {
      return endpointProblem(400, `the page could not be read: ${describeError(error)}`)
    }
    const headers = new Headers({ 'Content-Type': 'text/html; charset=utf-8' })
    const cacheControl = rendered.headers['cache-control']
    if (cacheControl !== undefined) {
      headers.set('Cache-Control', cacheControl)
      if (pageHeaders.vary) headers.set('Vary', pageHeaders.vary)
      if (rendered.headers.vary) addVary(headers, rendered.headers.vary.split(', '))
    }
    for (const cookie of rendered.cookies) headers.append('Set-Cookie', cookie)
    const errors = islandErrors(rendered.islands)
    if (errors !== undefined) headers.set(ISLAND_ERRORS_HEADER, errors)
    if (rendered.redirect !== undefined) headers.set(ISLAND_REDIRECT_HEADER, rendered.redirect)
    return bytesResponse(rendered.body ?? bytes, { status: 200, headers })
  }

  return async (request: Request): Promise<Response> => {
    const refused = await gate(request)
    if (refused) return refused
    const bytes = await readBodyBytes(request, PAGE_MAX_BODY)
    if (bytes === null) return endpointProblem(413, `the body is larger than ${PAGE_MAX_BODY} bytes`)
    const type = request.headers.get('content-type')
    if (type !== null && HTML_TYPE.test(type)) return pipePage(request, type, bytes)
    let input: PageInput
    try {
      input = checkPageInput(JSON.parse(decoder.decode(bytes)))
    } catch (error) {
      if (error instanceof SyntaxError) {
        return endpointProblem(400, 'the body is not JSON: { html, request: { url?, headers? }, headers?, base? }')
      }
      if (error instanceof TypeError) return endpointProblem(400, error.message)
      throw error
    }
    let answer: PageAnswer
    try {
      answer = await renderPage(input, options.render, renderOptions(request.signal))
    } catch (error) {
      // The scanner reads any text; kept so a page it cannot read is the backend's failure path, not a 500
      return endpointProblem(400, `the page could not be read: ${describeError(error)}`)
    }
    return bytesResponse(JSON.stringify(answer), {
      status: 200,
      headers: { 'Content-Type': MIME_TYPES['.json'], 'Cache-Control': 'no-store' },
    })
  }
}
