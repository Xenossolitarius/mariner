import type { RenderedApp, RenderIslandsInput } from '../render/call'
import { describeError, headTemplate, SWAP_MARKER } from '../render/page'
import type { RenderService } from '../render/service'
import { marinerCookies, newSeed, pageSeedCookie, SEED_COOKIE } from '../releases/choice'
import { onDeno } from '../../utils/runtime'
import { bytesResponse } from '../serve/bytes-response'
import { createPageBytes, joinedBytes } from './bytes'
import {
  createPageCache,
  keptKey,
  type KeptPage,
  type PageDescriptor,
  requestCaching,
  siteFreshness,
  varyNames,
} from './page-cache'
import {
  addVary,
  BODY_HEADERS,
  type BufferedPage,
  bufferedBody,
  bufferedInput,
  directives,
  dropRenders,
  pageCargo,
  pageRedirect,
  placeAnswers,
  policyNonce,
  readBufferedPage,
  refusals,
  rendersHere,
  strictestCache,
  VARY_COOKIE,
  VARY_OVERRIDES,
  withoutSsr,
} from './buffered'
import { attributeOf, createHtmlScanner, type HtmlStartTag, tagAttribute } from './html'
import {
  ACTIONS_HEADER,
  BASE_HEADER,
  isFormType,
  isPageBase,
  type ProxyMode,
  type ProxySettings,
  REDIRECTS_HEADER,
  STREAM_HEADER,
  switchOf,
} from './options'
import {
  applyEdits,
  attributeText,
  createPageReader,
  type Edit,
  islandInput,
  type PageIsland,
  removeSsr,
  replaceContent,
  setAttributes,
} from './page'
import { connectionHeaders, siteRequestHeaders } from './site-request'
import { decoded } from './decoded'
import { keepStreamed } from './streamed-keep'

// Mariner in front of the page (server rendering, experimental): every request outside `/{rootBase}/` forwarded to the
// site's server, and its HTML pages sent on with their `ssr` islands rendered by the render service in this process,
// buffered (the page read whole, one call), streamed in order (each island held until its app rendered it) or in any
// order (the islands waiting with their fallback, each app's result before `</body>` as it ends). Anything else passes
// through as it came. A failure leaves the page as the origin sent it (the islands that could not render
// without `ssr`: they mount in the browser). A page is read and edited as bytes (`html.ts`, `bytes.ts`): what the site
// sent goes out byte for byte, only the islands' HTML and the head parts encoded in. No imports of Node: Workers run
// it too

/**
 * What renders the proxy's pages: the render service (`sail serve`, Nitro), or `sail dev`'s renderer (no `pageKey`:
 * no page is kept)
 */
export type ProxyRenderer = Pick<RenderService, 'renderIslands' | 'renderIslandsStream'> &
  Partial<Pick<RenderService, 'pageKey'>>

/** What the proxy needs of the handler */
export type ProxyContext = {
  settings: ProxySettings
  /** The render service, made on first use */
  service: () => Promise<ProxyRenderer>
  /** A page's render timeout, in ms (none: the service's) */
  timeout?: number
  /** Overrides are on: a page the release header and cookie may choose for varies by them */
  overrides: boolean
  /** Releases are chosen (default): a streamed page draws a seed for a visitor without one. `sail dev` has none */
  releases?: boolean
  /**
   * How the site is asked when the settings name no `fetch`: on Node, undici's `request()` behind fetch's shape
   * (`serve/node-fetch.ts`: fewer instructions than fetch); default the global `fetch`
   */
  client?: (request: Request) => Promise<Response>
  /** What its log lines name (default `proxy`; `mariner-fe/express`'s `express`) */
  label?: string
}

/** Encodings fetch decodes: the body it gives is no longer in them */
const DECODED = new Set(['gzip', 'x-gzip', 'deflate', 'br', 'zstd'])
/** Statuses whose responses have no body */
const NO_BODY = new Set([101, 103, 204, 205, 304])

/** Said once per process */
const said = new Set<string>()
const warnOnce = (message: string) => {
  if (said.has(message)) return
  said.add(message)
  console.warn(`[mariner] ${message}`)
}

/**
 * The request for the origin: its method, headers (no connection headers or `Host`; `X-Forwarded-Host`, `-Proto` as
 * the client asked, unless something in front set them, `-For` with the client's address), `Accept-Encoding: identity`
 * (the page is read), `Mariner-Proxy: 1`, its body streamed, redirects left to the browser. Its URL is on `origin`:
 * the site's, or for a site on a socket `http://{the visitor's host}` (the client sends `Host` from it). `form`: its
 * body, when the proxy read it
 */
const originRequest = (
  request: Request,
  url: URL,
  origin: string,
  address: string | undefined,
  form?: Uint8Array | ReadableStream<Uint8Array>,
) => {
  const headers = siteRequestHeaders(request, url, address)
  headers.set('accept-encoding', 'identity')
  const body = form ?? (request.method === 'GET' || request.method === 'HEAD' ? null : request.body)
  // A stream body needs `duplex: 'half'` (fetch's Request, which the DOM types do not list yet)
  return new Request(new URL(url.pathname + url.search, origin), {
    method: request.method,
    headers,
    redirect: 'manual',
    signal: request.signal,
    ...(body && { body, duplex: 'half' }),
  } as RequestInit)
}

/** The headers the origin speaks to Mariner with: never the client's */
const MARINER_HEADERS: ReadonlySet<string> = new Set([STREAM_HEADER, BASE_HEADER, REDIRECTS_HEADER, ACTIONS_HEADER])

/**
 * The origin's response headers for the client: no connection headers, no `Mariner-*`, no encoding fetch decoded
 * (`encoded`: an encoding still named is the body's)
 */
const clientHeaders = (response: Response, encoded: boolean) => {
  const drop = connectionHeaders(response.headers)
  const headers = new Headers()
  for (const [name, value] of response.headers) {
    if (drop.has(name) || MARINER_HEADERS.has(name)) continue
    headers.append(name, value)
  }
  const encoding = encoded ? null : response.headers.get('content-encoding')
  if (encoding && encoding.split(',').every((one) => DECODED.has(one.trim().toLowerCase()))) {
    headers.delete('content-encoding')
    headers.delete('content-length')
  }
  return headers
}

/** A form as a browser sends one without JavaScript (`<form method="post">`) */
const isForm = (request: Request) => request.method === 'POST' && isFormType(request.headers.get('content-type'))

/**
 * A page the proxy reads: a 200 HTML answer to a GET (or to a form the apps may take), in UTF-8 (or no charset said:
 * its bytes go out as they came, the HTML written in is UTF-8)
 */
const isPage = (request: Request, response: Response, form: Uint8Array | undefined) => {
  if ((request.method !== 'GET' && !form) || response.status !== 200 || !response.body) return false
  const type = (response.headers.get('content-type') ?? '').toLowerCase()
  if (!/^\s*text\/html\s*(;|$)/.test(type)) return false
  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/.exec(type)?.[1]
  return charset === undefined || charset === 'utf-8' || charset === 'utf8'
}

/** The page's CSP nonce, from its policy (the first `'nonce-…'`) */
const nonceOf = (headers: Headers) =>
  policyNonce(headers.get('content-security-policy') ?? headers.get('content-security-policy-report-only'))

/** The page's mode, its Helm base and whether an island's redirect is its own: the origin's headers, else the options */
const pageSettings = (response: Response, settings: ProxySettings) => {
  let mode: ProxyMode = settings.mode
  const stream = response.headers.get(STREAM_HEADER)?.trim().toLowerCase()
  if (stream === 'buffered' || stream === 'false') mode = 'buffered'
  else if (stream === 'in-order') mode = 'in-order'
  else if (stream === 'any-order' || stream === 'true') mode = 'any-order'
  else if (stream) {
    warnOnce(`proxy: Mariner-Stream: "${stream}" is no mode (buffered, in-order or any-order): ignored`)
  }
  let base = settings.base
  const given = response.headers.get(BASE_HEADER)
  if (given !== null) {
    const trimmed = given.trim()
    if (isPageBase(trimmed)) base = trimmed
    else warnOnce(`proxy: Mariner-Base: "${given}" is no page base (a path starting with /, or empty): ignored`)
  }
  return { mode, base, redirects: switchOf(response.headers.get(REDIRECTS_HEADER)) ?? settings.islandRedirects }
}

/** The page's request as the renders get it: its URL and headers, the form it answers */
const requestInfo = (request: Request, form?: Uint8Array) => ({
  url: request.url,
  headers: Object.fromEntries(request.headers),
  ...(form && { method: 'POST', body: form }),
})

/** The request came over https (its URL, or what is in front said so) */
const secureRequest = (request: Request, url: URL) =>
  url.protocol === 'https:' || request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https'

/** A body read up to `limit` bytes: its chunks, and the rest of the stream when it is longer */
const readUpTo = async (body: ReadableStream<Uint8Array>, limit: number) => {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return { chunks, size, rest: null }
    chunks.push(value)
    size += value.byteLength
    if (size > limit) return { chunks, size, rest: reader }
  }
}

const joined = (chunks: Uint8Array[], size: number) => {
  if (chunks.length === 1) return chunks[0]!
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return bytes
}

/** The chunks read, then the rest of the body as it comes */
const replayed = (chunks: Uint8Array[], rest: ReadableStreamDefaultReader<Uint8Array>) =>
  new ReadableStream<Uint8Array>({
    start: (controller) => {
      for (const chunk of chunks) controller.enqueue(chunk)
    },
    pull: async (controller) => {
      const { done, value } = await rest.read()
      if (done) controller.close()
      else controller.enqueue(value)
    },
    cancel: (reason) => rest.cancel(reason),
  })

export { strictestCache } from './buffered'

/** Mariner in front of the page: `(request, address?) => Promise<Response>` for every request not under the root */
export const createProxy = (context: ProxyContext) => {
  const { settings } = context
  const label = context.label ?? 'proxy'
  // A site on a socket: only a client that speaks to it (fetch would ask the visitor's host over the network)
  if (settings.socket !== undefined && !context.client) {
    throw new TypeError(`[mariner] proxy: ${settings.origin} needs Node's client (serve/node-fetch.ts nodeSocketFetch)`)
  }
  const client = settings.fetch ?? context.client ?? ((request: Request) => fetch(request))
  // Deno's fetch leaves a body encoded (`decoded.ts`); undici's, the client there for a site on a socket, does not
  const encoded = onDeno() && client !== context.client
  const fetchOrigin = encoded ? async (request: Request) => decoded(await client(request)) : client
  // Whole pages kept (those the site and the apps let it keep); none in `sail dev` (no releases)
  const pages = settings.cache && context.releases !== false ? createPageCache(settings.cache) : undefined

  /**
   * The page kept for the request (undefined: none, or the request or its apps' releases rule it out): the process's,
   * else the one in flight (with a store), else the store's
   */
  const keptPage = async (request: Request, url: URL) => {
    if (!pages || !requestCaching(request).lookup) return undefined
    const descriptor = pages.describe(url.href) ?? (pages.shared ? await pages.describeShared(url.href) : undefined)
    if (!descriptor) return undefined
    const service = await context.service()
    const keyed = await service.pageKey?.(descriptor.apps, requestInfo(request))
    if (!keyed) return undefined
    const key = keptKey(url.href, descriptor, request.headers, keyed.key)
    let page = pages.get(key)
    if (!page && pages.shared) {
      const flight = pages.flight(key)
      page = flight ? await flight : await pages.find(key)
    }
    if (!page) return undefined
    pages.hit()
    const headers = new Headers(page.headers)
    headers.set('age', String(Math.max(0, Math.floor((Date.now() - page.at) / 1000))))
    return bytesResponse(page.body, { status: page.status, statusText: page.statusText, headers })
  }

  /** The islands that could not render, said once per page view */
  const report = (url: string, failed: string[]) => {
    if (failed.length) console.warn(`[mariner] ${label} ${url}: islands left to the browser: ${failed.join('; ')}`)
  }

  /**
   * The page read whole, its `ssr` islands rendered in one call; the page as it came when nothing is to render. With
   * `redirects`, an island's redirect is the page's: `302` to its target, with the site's other headers and cookies.
   * `form`: the page answers it, an app's action runs with it, and where the action sends the visitor is always the
   * page's redirect (`303`)
   */
  const buffered = async (
    request: Request,
    url: URL,
    response: Response,
    headers: Headers,
    base: string | undefined,
    redirects: boolean,
    form: Uint8Array | undefined,
  ) => {
    const { chunks, size, rest } = await readUpTo(response.body!, settings.maxBody)
    const status = { status: response.status, statusText: response.statusText }
    if (rest) {
      warnOnce(`proxy: a page past ${settings.maxBody} bytes goes out as it came (maxBody): ${url.pathname}`)
      return new Response(replayed(chunks, rest), { ...status, headers })
    }
    const bytes = joined(chunks, size)
    const asItCame = () => bytesResponse(bytes, { ...status, headers })
    let read: BufferedPage | undefined
    try {
      read = readBufferedPage(bytes)
    } catch (error) {
      console.error(`[mariner] ${label} ${url.pathname}: the page could not be read, sent as it came:`, error)
      return asItCame()
    }
    if (!read) return asItCame()
    const page = read
    const failed = refusals(page)
    const changed = (head?: string, keep?: (body: Uint8Array) => void) => {
      headers.delete('content-length')
      headers.delete('etag')
      const body = bufferedBody(page, head)
      keep?.(body)
      return bytesResponse(body, { ...status, headers })
    }
    if (page.sent.length === 0) {
      report(url.pathname, failed)
      return changed()
    }

    const input = bufferedInput(page, requestInfo(request, form), base, nonceOf(headers))
    let result: Awaited<ReturnType<ProxyRenderer['renderIslands']>>
    let keyed: Awaited<ReturnType<NonNullable<ProxyRenderer['pageKey']>>>
    let descriptor: PageDescriptor | undefined
    let land: ((page: KeptPage | undefined) => void) | undefined
    try {
      const service = await context.service()
      // A page the cache may keep (the request and the site's answer let it): its apps' key, before they render
      const freshness = pages && requestCaching(request).keep ? siteFreshness(response.headers) : undefined
      keyed =
        freshness === undefined
          ? undefined
          : await service.pageKey?.([...new Set(page.asked.map((island) => island.app))], input.request!)
      if (keyed) {
        keyed.maxAge = Math.min(keyed.maxAge, freshness!)
        // With a store: the page views of this process asking for this page meanwhile wait for this render
        descriptor = {
          apps: Object.keys(keyed.releases),
          vary: varyNames(response.headers),
          ...(base !== undefined && { base }),
        }
        land = pages!.takeOff(
          url.href,
          descriptor,
          keptKey(url.href, descriptor, request.headers, keyed.key),
          keyed.maxAge,
        )
      }
      // One call for the page: no context token for a next one
      result = await service.renderIslands(input, { signal: request.signal, timeout: context.timeout, context: false })
    } catch (error) {
      land?.(undefined)
      // The call failed (never for what an app does): every island mounts in the browser
      report(url.pathname, [`every island (${describeError(error)})`])
      dropRenders(page)
      return changed()
    }
    const redirect = pageRedirect(result.islands, request.url, redirects)
    if (redirect !== undefined) {
      land?.(undefined)
      for (const name of BODY_HEADERS) headers.delete(name)
      headers.set('location', redirect.location)
      headers.set('cache-control', 'no-store')
      for (const cookie of result.cookies) headers.append('set-cookie', cookie)
      return new Response(null, { status: redirect.status, headers })
    }
    // Nothing to hydrate: the app mounts over the fallback
    failed.push(...placeAnswers(page, result))
    report(url.pathname, failed)
    const cacheControl = strictestCache(headers.get('cache-control'), result.cacheControl)
    headers.set('cache-control', cacheControl)
    if (!directives(cacheControl).has('no-store')) {
      addVary(headers, context.overrides ? VARY_OVERRIDES : VARY_COOKIE)
    }
    for (const cookie of result.cookies) headers.append('set-cookie', cookie)
    // Kept when every island rendered the release its key names and the answer is the same for every such request
    const kept = keyed
    if (
      !kept ||
      !descriptor ||
      failed.length > 0 ||
      result.cookies.length > 0 ||
      directives(cacheControl).has('no-store') ||
      !result.islands.every(
        (answer) =>
          answer.html !== undefined &&
          answer.error === undefined &&
          answer.redirect === undefined &&
          (answer.release ?? null) === kept.releases[answer.app],
      )
    ) {
      land?.(undefined)
      return changed(result.head)
    }
    pages!.miss()
    const made = descriptor
    try {
      return changed(result.head, (body) => {
        const stored: KeptPage = {
          body,
          status: status.status,
          statusText: status.statusText,
          headers: [...headers],
          at: Date.now(),
        }
        pages!.set(url.href, made, keptKey(url.href, made, request.headers, kept.key), stored, kept.maxAge)
        land?.(stored)
      })
    } finally {
      // Landed already, or the page could not be made: the waiting ones go on to the site
      land?.(undefined)
    }
  }

  /**
   * The page streamed as it comes, in order or in any order. The headers go first: `no-store, private`, the seed
   * cookie for a visitor without one (every call takes that seed). Each app's islands go in one call at a time, started
   * as its first island is read (the next carries the context of those before: one page view), the apps in parallel.
   *
   * In order: the text before the first `ssr` island at once, each island held until its app's part came (its head
   * part before it, as a result template, its HTML and attributes in place, a bare `<mariner-swap>` after it), then
   * what follows it.
   *
   * Any order: each `ssr` island goes out as a `stream` island holding its fallback (an `id` assigned where it has
   * none), once its app's early head came (written before it); the rest of the page as it comes, up to its last
   * `</body>`, which waits there until the origin's body ended; then each app's result (`streamedMarkup`) as its call
   * ends, then the rest. A result is never written mid-page, where a table or a list would move it. An island whose
   * result never comes stays a `stream` island: the island runtime mounts it when the document ends.
   *
   * Either way, a page the site and its apps let the cache keep is kept once it went out, in its buffered form
   * (`streamed-keep.ts`): the next visitor gets it whole
   */
  const streamed = (
    request: Request,
    url: URL,
    response: Response,
    headers: Headers,
    order: 'in-order' | 'any-order',
    base?: string,
  ) => {
    const anyOrder = order === 'any-order'
    const keep =
      pages && requestCaching(request).keep
        ? keepStreamed({
            pages,
            url: url.href,
            request,
            response,
            headers,
            base,
            maxBody: settings.maxBody,
            overrides: context.overrides,
            keyOf: async (apps) => (await context.service()).pageKey?.(apps, requestInfo(request)),
            failed: (error) => console.error(`[mariner] ${label} ${url.pathname}: the page could not be kept:`, error),
          })
        : undefined
    headers.set('cache-control', 'no-store, private')
    headers.set('x-accel-buffering', 'no')
    headers.delete('content-length')
    headers.delete('etag')
    const cookie = request.headers.get('cookie')
    const seed =
      context.releases === false || (cookie !== null && marinerCookies(cookie)[SEED_COOKIE] !== undefined)
        ? undefined
        : newSeed()
    if (seed) headers.append('set-cookie', pageSeedCookie(seed, secureRequest(request, url)))
    const nonce = nonceOf(headers)
    const controller = new AbortController()
    const stop = () => controller.abort(request.signal.reason)
    if (request.signal.aborted) stop()
    else request.signal.addEventListener('abort', stop, { once: true })
    const source = response.body!.getReader()
    /** Nothing more goes out: the body ended, failed, or its reader went away (`cancel`: the visitor left) */
    let closed = false

    /** An `ssr` island of the page, from its start tag until it is written */
    type Held = {
      tag: HtmlStartTag
      island?: PageIsland
      /** Its bytes as the page has them, from its tag's `<` to after its end tag */
      bytes?: Uint8Array
      app?: string
      props?: Record<string, unknown>
      id?: string
      /** Its id is the proxy's (`mariner-{n}`): the tag gets it */
      assigned?: boolean
      /** Written as this (its result in place, or the page's bytes); undefined while it waits */
      markup?: Uint8Array
      /** Any order: its `stream` island, written once its app's early head came */
      streamed?: Uint8Array
      /** In order: its markup is out */
      sent?: boolean
      /** In order: the pieces of its HTML after its first part (React's Suspense parts) not written yet */
      rest?: string[]
      /** In order: more pieces come; what follows it waits for them */
      restOpen?: boolean
    }

    const body = new ReadableStream<Uint8Array>({
      start: (output) => {
        const scanner = createHtmlScanner()
        const reader = createPageReader()
        /** The page's bytes from `written` on: what is not sent yet */
        const page = createPageBytes()
        let written = 0
        const queue: Held[] = []
        const used = new Set<string>()
        let counter = 0
        const contexts: string[] = []
        const calls = new Map<string, { running: boolean; waiting: Held[] }>()
        const failed: string[] = []
        /** Something went wrong in here: the rest goes out as it comes */
        let broken = false
        let idle: (() => void) | undefined
        let callsDone: (() => void) | undefined
        /** Any order: the apps whose first call gave its early head (their islands go out once read) */
        const started = new Set<string>()
        /** Any order: early heads not written yet (before the next island, else before the results) */
        let heads = ''
        /** Any order: the apps' results not written yet */
        const results: string[] = []
        /** Any order: the last `</body>` after the last `ssr` island; nothing past it goes out before the page ended */
        let holdAt: number | undefined
        /** Any order: the origin's body ended (the results go out at `holdAt`, else at the end) */
        let ended = false
        /** What goes out next, as one chunk (`send`) */
        const parts: (Uint8Array | string)[] = []

        const out = (part: Uint8Array | string) => {
          if (part.length > 0) parts.push(part)
        }
        /** The parts so far as one chunk (the page's own bytes as they came when they are all of it) */
        const send = () => {
          if (parts.length > 0 && !closed) output.enqueue(joinedBytes(parts))
          parts.length = 0
        }
        /** The page's bytes up to `until` out, as they came */
        const pass = (until: number) => {
          for (const part of page.range(written, until)) out(part)
          written = until
          page.drop(written)
        }
        /**
         * The page up to the first island still waiting (all that is read when none; in any order, never past the
         * held `</body>`), and each island ready; in any order, once the page ended and every island is out, the
         * early heads left and the results
         */
        const flush = () => {
          if (broken) return
          for (;;) {
            const first = queue[0]
            let until = first ? first.tag.start : scanner.safe
            if (holdAt !== undefined && holdAt < until) until = holdAt
            if (until > written) pass(until)
            if (!first || first.markup === undefined) break
            if (!first.sent) {
              out(heads)
              heads = ''
              out(first.markup)
              written = first.island!.end
              page.drop(written)
              first.sent = true
            }
            // In order: its HTML's later pieces right after it, and what follows it once the last came
            if (first.rest?.length) {
              for (const piece of first.rest) out(piece)
              first.rest.length = 0
            }
            if (first.restOpen) break
            queue.shift()
          }
          if (queue.length === 0 && ended) {
            out(heads)
            heads = ''
            for (const result of results) out(result)
            results.length = 0
          }
          send()
          if (queue.length === 0) idle?.()
        }

        /** An island written as the page has it, without `ssr` (no call, or none that answered it) */
        const fallback = (held: Held, marker: boolean) => {
          const island = held.island!
          const edits: Edit[] = []
          removeSsr(edits, held.tag, held.bytes!, held.tag.start)
          if (marker) edits.push({ start: island.end, end: island.end, text: SWAP_MARKER })
          held.markup = applyEdits(held.bytes!, edits, held.tag.start, island.end, held.tag.start)
        }

        /** In order: an island with its app's part, the part's head before the part's first island, its result in place */
        const rendered = (held: Held, part: RenderedApp, first: boolean) => {
          const island = held.island!
          const result = part.islands.find((one) => one.id === held.id)
          const attributes: Record<string, string> = {
            ...(held.assigned && { id: held.id! }),
            ...(result?.html === undefined ? withoutSsr(result?.attributes) : result.attributes),
          }
          const edits: Edit[] = []
          if (first && part.head) {
            edits.push({ start: held.tag.start, end: held.tag.start, text: headTemplate(part.app, part.head) })
          }
          setAttributes(edits, held.tag, attributes, held.bytes!, held.tag.start)
          if (result?.html !== undefined) replaceContent(edits, island, result.html)
          edits.push({ start: island.end, end: island.end, text: SWAP_MARKER })
          held.markup = applyEdits(held.bytes!, edits, held.tag.start, island.end, held.tag.start)
          // Its HTML in parts (React's Suspense parts): they follow its marker as they come
          if (result?.rest && result.html !== undefined) held.restOpen = true
        }

        /** Any order: the app's early head came (or its call ended without one): its islands read so far go out */
        const begin = (app: string) => {
          started.add(app)
          for (const held of queue) if (held.app === app && held.markup === undefined) held.markup = held.streamed
        }

        /** One call for an app's islands that are waiting; the next once it ended */
        const call = async (app: string, batch: Held[]) => {
          const input: RenderIslandsInput = {
            islands: batch.map((held) => ({ app, id: held.id!, ...(held.props && { props: held.props }) })),
            request: requestInfo(request),
            ...(seed && { seed }),
            ...(base !== undefined && { base }),
            ...(nonce && { nonce }),
            ...(contexts.length > 0 && { context: [...contexts] }),
            ...pageCargo(reader.cargo, [app]),
            // In order: an island's HTML may come in parts, each written after it as it comes
            ...(!anyOrder && { inOrder: true }),
          }
          let began = false
          let got = false
          keep?.asked(app)
          try {
            const service = await context.service()
            for await (const part of service.renderIslandsStream(input, {
              signal: controller.signal,
              timeout: context.timeout,
            })) {
              if (part.type === 'start') {
                began = true
                keep?.head(app, part.head)
                if (anyOrder) {
                  heads += part.head
                  begin(app)
                  flush()
                } else if (part.head) {
                  // Its stylesheets and module, where the page is: before the first island still waiting
                  flush()
                  if (!broken) {
                    out(part.head)
                    send()
                  }
                }
              } else if (part.type === 'app') {
                got = true
                for (const result of part.islands) {
                  if (result.error !== undefined && result.redirect === undefined)
                    failed.push(`${part.app}: ${result.error}`)
                }
                if (keep) {
                  keep.head(app, part.head)
                  for (const held of batch) {
                    const result = part.islands.find((one) => one.id === held.id)
                    if (result) keep.answer(held.tag.start, result, held.assigned ? held.id : undefined)
                  }
                }
                if (anyOrder) results.push(part.markup)
                else batch.forEach((held, i) => rendered(held, part, i === 0))
                flush()
              } else if (part.type === 'rest') {
                const held = batch.find((one) => one.id === part.id)
                if (held?.restOpen) {
                  if (part.html) (held.rest ??= []).push(part.html)
                  if (part.last) held.restOpen = false
                  if (part.error !== undefined) failed.push(`${part.app}: ${part.error}`)
                  flush()
                }
              } else {
                contexts.push(part.context)
                keep?.ended(part)
              }
            }
          } catch (error) {
            if (!controller.signal.aborted) failed.push(`${app} (${describeError(error)})`)
          }
          // A rest the call never finished: what follows the island goes on
          for (const held of batch) held.restOpen = false
          if (anyOrder) {
            // No early head came: the islands still here mount at once; any later ones go out to wait for a result
            if (!began) for (const held of batch) if (held.markup === undefined) fallback(held, false)
            begin(app)
          } else if (!got) for (const held of batch) if (held.markup === undefined) fallback(held, true)
          flush()
        }
        const start = (app: string) => {
          const one = calls.get(app)!
          const batch = one.waiting.splice(0)
          one.running = true
          // A call never rejects but by a bug here: it ends the page, never the server (no unhandled rejection)
          void call(app, batch)
            .catch((error: unknown) => {
              console.error(`[mariner] ${label} ${url.pathname}: ${app}'s islands could not be written:`, error)
            })
            .finally(() => {
              one.running = false
              if (one.waiting.length > 0) start(app)
              else if (![...calls.values()].some((other) => other.running)) callsDone?.()
            })
        }

        /** An `ssr` island read whole: sent to its app's call, or written as the page has it */
        const closedIsland = (held: Held, island: PageIsland) => {
          held.island = island
          held.bytes = page.slice(held.tag.start, island.end)
          let input: ReturnType<typeof islandInput>
          try {
            input = islandInput(island)
            if (input.id !== undefined && used.has(input.id))
              throw new TypeError(`its id ${input.id} is the page's twice`)
          } catch (error) {
            const app = attributeOf(island.tag, 'name')?.trim()
            failed.push(`${app || 'an island'} (${describeError(error)})`)
            fallback(held, false)
            return
          }
          held.app = input.app
          if (input.props) held.props = input.props
          if (input.id !== undefined) held.id = input.id
          else {
            // A streamed call finds an island by its id: one of the proxy's, no element of the page read so far has
            do held.id = `mariner-${++counter}`
            while (reader.ids.has(held.id) || used.has(held.id))
            held.assigned = true
          }
          used.add(held.id)
          if (anyOrder) {
            // `ssr` becomes `stream`: the island waits for its result, showing its fallback
            const ssr = tagAttribute(held.tag, 'ssr')!
            const edits: Edit[] = [{ start: ssr.start, end: ssr.end, text: 'stream' }]
            if (held.assigned) {
              edits.push({ start: held.tag.close, end: held.tag.close, text: ` ${attributeText('id', held.id)}` })
            }
            held.streamed = applyEdits(held.bytes, edits, held.tag.start, island.end, held.tag.start)
            if (started.has(input.app)) held.markup = held.streamed
          }
          const one = calls.get(input.app) ?? { running: false, waiting: [] }
          calls.set(input.app, one)
          one.waiting.push(held)
          if (!one.running) start(input.app)
        }

        /** The page's next bytes (none: it ended) read: its islands queued, sent to their calls, the page flushed */
        const read = (chunk: Uint8Array | null) => {
          if (chunk) {
            page.push(chunk)
            keep?.bytes(chunk)
          }
          try {
            const tokens = chunk ? scanner.write(chunk) : scanner.end()
            for (const token of tokens) {
              const event = reader.read(token)
              if (event?.opened && rendersHere(event.opened)) {
                queue.push({ tag: event.opened })
                // The results go after every island: a `</body>` before this one is no place for them
                holdAt = undefined
              }
              if (anyOrder && event?.bodyEnd !== undefined) holdAt = event.bodyEnd
              if (event?.closed) {
                const held = queue.find((one) => one.tag === event.closed!.tag)
                if (held) closedIsland(held, event.closed)
              }
            }
            // An island the page never closed is no island: its bytes go out as they came
            if (!chunk) {
              const open = queue.findIndex((one) => !one.island)
              if (open >= 0) queue.splice(open)
            }
            flush()
          } catch (error) {
            // Nothing more is changed: the rest of the page as it came (the islands not written yet included)
            console.error(
              `[mariner] ${label} ${url.pathname}: the page could not be read, the rest sent as it came:`,
              error,
            )
            broken = true
            controller.abort(error)
            pass(page.received)
            send()
          }
        }

        void (async () => {
          try {
            for (;;) {
              const { done, value } = await source.read()
              if (done) break
              if (broken) {
                out(value)
                send()
              } else read(value)
            }
            if (!broken) {
              read(null)
              // Every island written
              if (queue.length > 0) await new Promise<void>((resolve) => (idle = resolve))
              if (anyOrder) {
                // The page up to its last `</body>` (else all of it), the results there as they come, then the rest
                ended = true
                flush()
                if ([...calls.values()].some((one) => one.running)) {
                  await new Promise<void>((resolve) => (callsDone = resolve))
                }
                flush()
                if (!broken) {
                  pass(page.received)
                  send()
                }
              } else flush()
            }
            // A visitor who left (closed by `cancel`) took no island to the browser: nothing to report
            if (!closed) report(url.pathname, failed)
            const whole = !closed && !broken
            if (!closed) {
              closed = true
              output.close()
            }
            if (whole && keep) {
              // The visitor has all of it: the page is made for the next ones, once every call said how it may be
              // cached (its end part, which comes after its last island went out)
              if ([...calls.values()].some((one) => one.running)) {
                await new Promise<void>((resolve) => (callsDone = resolve))
              }
              if (failed.length === 0) await keep.keep()
            }
          } catch (error) {
            controller.abort(error)
            if (!closed) {
              closed = true
              output.error(error)
            }
          } finally {
            request.signal.removeEventListener('abort', stop)
          }
        })()
      },
      cancel: (reason) => {
        // The stream is closed now: a call that ends later writes nothing (enqueue would throw)
        closed = true
        controller.abort(reason)
        void source.cancel(reason).catch(() => {})
      },
    })
    return new Response(body, { status: response.status, statusText: response.statusText, headers })
  }

  /** The site's answer sent on: a page with its islands rendered (buffered, in order or in any order), else as it came */
  const answer = (request: Request, url: URL, response: Response, form?: Uint8Array): Promise<Response> | Response => {
    const headers = clientHeaders(response, encoded)
    const actions = switchOf(response.headers.get(ACTIONS_HEADER))
    if (actions && !settings.islandActions && isForm(request)) {
      warnOnce(
        "proxy: Mariner-Island-Actions: 1 does nothing without the proxy's islandActions (--island-actions): the form went to the site alone",
      )
    }
    if (!isPage(request, response, actions === false ? undefined : form)) {
      return new Response(NO_BODY.has(response.status) || request.method === 'HEAD' ? null : response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }
    const { mode, base, redirects } = pageSettings(response, settings)
    // A form's page is buffered: its action's cookies and redirect are headers
    return mode === 'buffered' || form
      ? buffered(request, url, response, headers, base, redirects, form)
      : streamed(request, url, response, headers, mode, base)
  }

  const proxy = async (request: Request, address?: string): Promise<Response> => {
    const url = new URL(request.url)
    const kept = await keptPage(request, url)
    if (kept) return kept
    // A form the apps may take (`islandActions`): read before the site gets it, for the action that runs after it
    let form: Uint8Array | undefined
    let sent: Uint8Array | ReadableStream<Uint8Array> | undefined
    if (settings.islandActions && isForm(request)) {
      const { chunks, size, rest } = request.body
        ? await readUpTo(request.body, settings.maxBody)
        : { chunks: [], size: 0, rest: null }
      if (rest) {
        // Without its path: anyone may send one anywhere
        warnOnce(`proxy: a form past ${settings.maxBody} bytes goes to the site alone (maxBody)`)
        sent = replayed(chunks, rest)
      } else sent = form = joined(chunks, size)
    }
    let response: Response
    try {
      // On a socket the site gets the visitor's host (plain HTTP there), as `Host` and `X-Forwarded-Host`
      const origin = settings.socket === undefined ? settings.origin : `http://${url.host}`
      response = await fetchOrigin(originRequest(request, url, origin, address, sent))
    } catch (error) {
      if (request.signal.aborted) throw error
      console.error(`[mariner] proxy ${request.method} ${url.pathname}: ${settings.origin} did not answer:`, error)
      return new Response(null, { status: 502 })
    }
    return answer(request, url, response, form)
  }
  return Object.assign(proxy, {
    /** The page cache's counts (undefined: none) */
    cacheStats: () => pages?.stats(),
    /**
     * A page already in hand (`mariner-fe/express`: the view's HTML) sent on as the site's answer would be: the request
     * is the visitor's, the response the page as the site made it. No page is looked up in the cache
     */
    page: (request: Request, response: Response) => Promise.resolve(answer(request, new URL(request.url), response)),
  })
}
