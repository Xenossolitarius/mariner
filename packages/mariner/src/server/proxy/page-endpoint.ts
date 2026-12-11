import {
  checkRenderInput,
  type RenderIslandsInput,
  type RenderIslandsResult,
  type RenderRequestInfo,
} from '../render/call'
import { endpointGate, endpointProblem, PAGE_MAX_BODY, readBody } from '../render/endpoint'
import { describeError } from '../render/page'
import { bytesResponse } from '../serve/bytes-response'
import { MIME_TYPES } from '../utils/mime'
import {
  bufferedBody,
  bufferedInput,
  directives,
  dropRenders,
  islandApp,
  placeAnswers,
  policyNonce,
  readBufferedPage,
  strictestCache,
  VARY_COOKIE,
  VARY_OVERRIDES,
  varyAdded,
} from './buffered'
import { attributeOf } from './html'

// The page endpoint (server rendering, experimental): `POST /{rootBase}/_mariner/page`, a backend's whole page posted
// as JSON and answered with its `ssr` islands rendered: exactly the proxy's buffered page (`buffered.ts`) over the
// posted HTML instead of the site's answer, for a backend that keeps its page in hand (the per-language packages'
// middleware). Its checks are the render endpoint's (`render/endpoint.ts` `endpointGate`), its body limit its own. The
// packages in `integrations/` are built against its contract (`docs/api/server.md`, "The page endpoint"; the fixture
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
  if (!isRecord(input.request)) throw new TypeError('request: { url?, headers? }, the visitor’s request')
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
  const page = readBufferedPage(encoder.encode(input.html))
  if (!page) return { html: input.html, headers: {}, cookies: [], islands: [], rendered: false }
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
  const html = (head?: string) => decoder.decode(bufferedBody(page, head))
  if (page.sent.length === 0) return { html: html(), headers: {}, cookies: [], islands: report(), rendered: true }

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
    return { html: html(), headers: {}, cookies: [], islands, rendered: true }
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
  return {
    html: html(result.head),
    headers: { 'cache-control': cacheControl, ...(vary.length > 0 && { vary: vary.join(', ') }) },
    cookies: result.cookies,
    islands,
    rendered: true,
  }
}

export type PageEndpointOptions = RenderPageOptions & {
  render: PageRender
  /** The secret a caller sends as `Authorization: Bearer <secret>`, else 401 (the render endpoint's) */
  secret?: string
}

/**
 * The page endpoint's answer to a request at its path (any method): the render endpoint's `405` and `401`; `413` for
 * a body over {@link PAGE_MAX_BODY}; `400` naming what is wrong (not JSON, a bad field, a page that cannot be read);
 * else `200` with the {@link PageAnswer} as JSON, `no-store`. A request's `signal` (the backend gone) stops the renders
 */
export const createPageEndpoint = (options: PageEndpointOptions) => {
  const gate = endpointGate(options.secret)
  return async (request: Request): Promise<Response> => {
    const refused = await gate(request)
    if (refused) return refused
    const text = await readBody(request, PAGE_MAX_BODY)
    if (text === null) return endpointProblem(413, `the body is larger than ${PAGE_MAX_BODY} bytes`)
    let input: PageInput
    try {
      input = checkPageInput(JSON.parse(text))
    } catch (error) {
      if (error instanceof SyntaxError) {
        return endpointProblem(400, 'the body is not JSON: { html, request: { url?, headers? }, headers?, base? }')
      }
      if (error instanceof TypeError) return endpointProblem(400, error.message)
      throw error
    }
    let answer: PageAnswer
    try {
      answer = await renderPage(input, options.render, {
        signal: request.signal,
        ...(options.timeout !== undefined && { timeout: options.timeout }),
        ...(options.overrides && { overrides: true }),
      })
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
