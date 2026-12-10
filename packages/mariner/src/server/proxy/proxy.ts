import type { RenderedApp, RenderIslandsInput } from '../render/call'
import { describeError, headTemplate, SWAP_MARKER } from '../render/page'
import type { RenderService } from '../render/service'
import { marinerCookies, newSeed, pageSeedCookie, SEED_COOKIE } from '../releases/choice'
import { bytesResponse } from '../serve/bytes-response'
import { createPageBytes, joinedBytes } from './bytes'
import { attributeOf, createHtmlScanner, type HtmlStartTag, mentionsTag, tagAttribute } from './html'
import { BASE_HEADER, isPageBase, PROXY_HEADER, type ProxyMode, type ProxySettings, STREAM_HEADER } from './options'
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

// Mariner in front of the page (server rendering, experimental): every request outside `/{rootBase}/` forwarded to the
// site's server, and its HTML pages sent on with their `ssr` islands rendered by the render service in this process,
// buffered (the page read whole, one call), streamed in order (each island held until its app rendered it) or in any
// order (the islands waiting with their fallback, each app's result before `</body>` as it ends). Anything else passes
// through as it came. A failure leaves the page as the origin sent it (the islands that could not render
// without `ssr`: they mount in the browser). A page is read and edited as bytes (`html.ts`, `bytes.ts`): what the site
// sent goes out byte for byte, only the islands' HTML and the head parts encoded in. No imports of Node: Workers run
// it too

/** What renders the proxy's pages: the render service (`sail serve`, Nitro), or `sail dev`'s renderer */
export type ProxyRenderer = Pick<RenderService, 'renderIslands' | 'renderIslandsStream'>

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
}

/** Headers that belong to one connection, never forwarded (and those its `Connection` names) */
const HOP_BY_HOP = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]
/** Encodings fetch decodes: the body it gives is no longer in them */
const DECODED = new Set(['gzip', 'x-gzip', 'deflate', 'br', 'zstd'])
/** Statuses whose responses have no body */
const NO_BODY = new Set([101, 103, 204, 205, 304])

const HOP_BY_HOP_NAMES: ReadonlySet<string> = new Set(HOP_BY_HOP)

const connectionHeaders = (headers: Headers): ReadonlySet<string> => {
  const listed = headers.get('connection')
  // Nearly every message names none: the shared set, nothing made per request
  if (!listed) return HOP_BY_HOP_NAMES
  const names = new Set(HOP_BY_HOP)
  for (const name of listed.split(',')) if (name.trim()) names.add(name.trim().toLowerCase())
  return names
}

const NO_ATTRIBUTES: Readonly<Record<string, string>> = {}

/** An answer's attributes without `ssr` (a copy: the rest of an object pattern, no `delete`) */
const withoutSsr = (attributes: Readonly<Record<string, string>> | undefined) => {
  const { ssr: _ssr, ...rest } = attributes ?? NO_ATTRIBUTES
  return rest
}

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
 * (the page is read), `Mariner-Proxy: 1`, its body streamed, redirects left to the browser
 */
const originRequest = (request: Request, url: URL, origin: string, address: string | undefined) => {
  const drop = connectionHeaders(request.headers)
  const headers = new Headers()
  for (const [name, value] of request.headers) {
    if (drop.has(name) || name === 'host' || name === 'accept-encoding' || name === PROXY_HEADER) continue
    headers.append(name, value)
  }
  if (!headers.has('x-forwarded-host')) headers.set('x-forwarded-host', url.host)
  if (!headers.has('x-forwarded-proto')) headers.set('x-forwarded-proto', url.protocol.slice(0, -1))
  if (address) {
    const forwarded = request.headers.get('x-forwarded-for')
    headers.set('x-forwarded-for', forwarded ? `${forwarded}, ${address}` : address)
  }
  headers.set('accept-encoding', 'identity')
  headers.set(PROXY_HEADER, '1')
  const body = request.method === 'GET' || request.method === 'HEAD' ? null : request.body
  // A stream body needs `duplex: 'half'` (fetch's Request, which the DOM types do not list yet)
  return new Request(new URL(url.pathname + url.search, origin), {
    method: request.method,
    headers,
    redirect: 'manual',
    signal: request.signal,
    ...(body && { body, duplex: 'half' }),
  } as RequestInit)
}

/** The origin's response headers for the client: no connection headers, no `Mariner-*`, no encoding fetch decoded */
const clientHeaders = (response: Response) => {
  const drop = connectionHeaders(response.headers)
  const headers = new Headers()
  for (const [name, value] of response.headers) {
    if (drop.has(name) || name === STREAM_HEADER || name === BASE_HEADER) continue
    headers.append(name, value)
  }
  const encoding = response.headers.get('content-encoding')
  if (encoding && encoding.split(',').every((one) => DECODED.has(one.trim().toLowerCase()))) {
    headers.delete('content-encoding')
    headers.delete('content-length')
  }
  return headers
}

/**
 * A page the proxy reads: a 200 HTML answer to a GET, in UTF-8 (or no charset said: its bytes go out as they came, the
 * HTML written in is UTF-8)
 */
const isPage = (request: Request, response: Response) => {
  if (request.method !== 'GET' || response.status !== 200 || !response.body) return false
  const type = (response.headers.get('content-type') ?? '').toLowerCase()
  if (!/^\s*text\/html\s*(;|$)/.test(type)) return false
  const charset = /;\s*charset\s*=\s*"?([^";\s]+)/.exec(type)?.[1]
  return charset === undefined || charset === 'utf-8' || charset === 'utf8'
}

/** The page's CSP nonce, from its policy (the first `'nonce-…'`) */
const nonceOf = (headers: Headers) => {
  const policy = headers.get('content-security-policy') ?? headers.get('content-security-policy-report-only')
  // Most pages have no policy: no match to try
  return policy ? /'nonce-([^']+)'/.exec(policy)?.[1] : undefined
}

/** The page's mode and Helm base: the origin's headers, else the options */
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
  return { mode, base }
}

/** Cache directives by name */
const directives = (value: string) => {
  const names = new Set<string>()
  for (const one of value.toLowerCase().split(',')) {
    const trimmed = one.trim()
    const eq = trimmed.indexOf('=')
    const name = eq < 0 ? trimmed : trimmed.slice(0, eq)
    if (name) names.add(name)
  }
  return names
}
const strictness = (names: Set<string>) => (names.has('no-store') ? 2 : names.has('no-cache') ? 1 : 0)

/** The stricter of the origin's `Cache-Control` and the render's (`no-store`, `no-cache`), the origin's `private` kept */
export const strictestCache = (origin: string | null, render: string) => {
  const own = directives(origin ?? '')
  if (origin && strictness(own) >= strictness(directives(render))) return origin
  return own.has('private') ? `${render}, private` : render
}

/** Adds names to `Vary` that it lacks */
const addVary = (headers: Headers, names: readonly string[]) => {
  const vary = headers.get('vary')
  if (!vary) {
    // The usual page: the origin said none
    headers.set('vary', names.join(', '))
    return
  }
  if (vary.trim() === '*') return
  const have = new Set(vary.split(',').map((one) => one.trim().toLowerCase()))
  const added = names.filter((name) => !have.has(name.toLowerCase()))
  if (added.length) headers.set('vary', `${vary}, ${added.join(', ')}`)
}
const VARY_COOKIE = ['Cookie'] as const
const VARY_OVERRIDES = ['Cookie', 'Mariner-Release'] as const

/** The page's request as the renders get it: its URL and headers */
const requestInfo = (request: Request) => ({
  url: request.url,
  headers: Object.fromEntries(request.headers),
})

/** The request came over https (its URL, or what is in front said so) */
const secureRequest = (request: Request, url: URL) =>
  url.protocol === 'https:' || request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https'

/** An island the proxy renders: `ssr`, not one a backend rendered (`data-mariner-rendered`) or streams (`stream`) */
const rendersHere = (tag: HtmlStartTag) =>
  tagAttribute(tag, 'ssr') !== undefined &&
  tagAttribute(tag, 'data-mariner-rendered') === undefined &&
  tagAttribute(tag, 'stream') === undefined

/**
 * The page's embedded cargo of the apps it renders, as the call takes it: `cargo` (each app's value, its script's JSON)
 * and `embedded` (those apps: their head part leaves the script out). A script that is no JSON is left to the browser
 */
const pageCargo = (scripts: ReadonlyMap<string, string>, apps: Iterable<string>) => {
  if (scripts.size === 0) return {} // no cargo script on the page: the usual one
  const cargo: Record<string, unknown> = {}
  for (const app of new Set(apps)) {
    const text = scripts.get(app)
    if (text === undefined) continue
    try {
      cargo[app] = JSON.parse(text)
    } catch {
      // The app's browser code finds it no JSON either: its server render runs the app's own cargo
    }
  }
  const embedded = Object.keys(cargo)
  return embedded.length ? { cargo, embedded } : {}
}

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

/** Mariner in front of the page: `(request, address?) => Promise<Response>` for every request not under the root */
export const createProxy = (context: ProxyContext) => {
  const { settings } = context
  const fetchOrigin = settings.fetch ?? context.client ?? ((request: Request) => fetch(request))

  /** The islands that could not render, said once per page view */
  const report = (url: string, failed: string[]) => {
    if (failed.length) console.warn(`[mariner] proxy ${url}: islands left to the browser: ${failed.join('; ')}`)
  }

  /** The page read whole, its `ssr` islands rendered in one call; the page as it came when nothing is to render */
  const buffered = async (request: Request, url: URL, response: Response, headers: Headers, base?: string) => {
    const { chunks, size, rest } = await readUpTo(response.body!, settings.maxBody)
    const status = { status: response.status, statusText: response.statusText }
    if (rest) {
      warnOnce(`proxy: a page past ${settings.maxBody} bytes goes out as it came (maxBody): ${url.pathname}`)
      return new Response(replayed(chunks, rest), { ...status, headers })
    }
    const bytes = joined(chunks, size)
    const asItCame = () => bytesResponse(bytes, { ...status, headers })
    let page: ReturnType<typeof createPageReader>
    try {
      if (!mentionsTag(bytes, 'mariner-island')) return asItCame()
      page = createPageReader()
      const scanner = createHtmlScanner()
      for (const token of scanner.write(bytes)) page.read(token)
      for (const token of scanner.end()) page.read(token)
    } catch (error) {
      console.error(`[mariner] proxy ${url.pathname}: the page could not be read, sent as it came:`, error)
      return asItCame()
    }
    const islands = page.islands.filter((island) => rendersHere(island.tag))
    if (islands.length === 0) return asItCame()

    const edits: Edit[] = []
    const sent: PageIsland[] = []
    const asked: RenderIslandsInput['islands'] = []
    const failed: string[] = []
    for (const island of islands) {
      try {
        asked.push(islandInput(island, page.ids))
        sent.push(island)
      } catch (error) {
        const app = attributeOf(island.tag, 'name')?.trim()
        failed.push(`${app || 'an island'} (${describeError(error)})`)
        removeSsr(edits, island.tag, bytes)
      }
    }
    const changed = (head?: string) => {
      if (head) {
        const at = page.headEnd ?? page.bodyStart ?? sent[0]?.tag.start ?? 0
        edits.push({ start: at, end: at, text: head })
      }
      headers.delete('content-length')
      headers.delete('etag')
      return bytesResponse(applyEdits(bytes, edits), { ...status, headers })
    }
    if (sent.length === 0) {
      report(url.pathname, failed)
      return changed()
    }

    const input: RenderIslandsInput = {
      islands: asked,
      request: requestInfo(request),
      ...(base !== undefined && { base }),
      ...(page.cargo.size > 0 &&
        pageCargo(
          page.cargo,
          asked.map((island) => island.app),
        )),
    }
    const nonce = nonceOf(headers)
    if (nonce) input.nonce = nonce
    let result: Awaited<ReturnType<ProxyRenderer['renderIslands']>>
    try {
      // One call for the page: no context token for a next one
      result = await (
        await context.service()
      ).renderIslands(input, { signal: request.signal, timeout: context.timeout, context: false })
    } catch (error) {
      // The call failed (never for what an app does): every island mounts in the browser
      report(url.pathname, [`every island (${describeError(error)})`])
      for (const island of sent) removeSsr(edits, island.tag, bytes)
      return changed()
    }
    for (let i = 0; i < sent.length; i++) {
      const island = sent[i]!
      const answer = result.islands[i]
      // Nothing to hydrate: the app mounts over the fallback
      const attributes =
        answer?.html === undefined ? withoutSsr(answer?.attributes) : (answer.attributes ?? NO_ATTRIBUTES)
      setAttributes(edits, island.tag, attributes, bytes)
      if (answer?.html !== undefined) replaceContent(edits, island, answer.html)
      if (answer?.error !== undefined && answer.redirect === undefined) failed.push(`${answer.app}: ${answer.error}`)
    }
    report(url.pathname, failed)
    const cacheControl = strictestCache(headers.get('cache-control'), result.cacheControl)
    headers.set('cache-control', cacheControl)
    if (!directives(cacheControl).has('no-store')) {
      addVary(headers, context.overrides ? VARY_OVERRIDES : VARY_COOKIE)
    }
    for (const cookie of result.cookies) headers.append('set-cookie', cookie)
    return changed(result.head)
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
   * result never comes stays a `stream` island: the island runtime mounts it when the document ends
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
            out(heads)
            heads = ''
            out(first.markup)
            written = first.island!.end
            page.drop(written)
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
          }
          let began = false
          let got = false
          try {
            const service = await context.service()
            for await (const part of service.renderIslandsStream(input, {
              signal: controller.signal,
              timeout: context.timeout,
            })) {
              if (part.type === 'start') {
                began = true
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
                if (anyOrder) results.push(part.markup)
                else batch.forEach((held, i) => rendered(held, part, i === 0))
                flush()
              } else contexts.push(part.context)
            }
          } catch (error) {
            if (!controller.signal.aborted) failed.push(`${app} (${describeError(error)})`)
          }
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
              console.error(`[mariner] proxy ${url.pathname}: ${app}'s islands could not be written:`, error)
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
          if (chunk) page.push(chunk)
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
              `[mariner] proxy ${url.pathname}: the page could not be read, the rest sent as it came:`,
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
            if (!closed) {
              closed = true
              output.close()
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

  return async (request: Request, address?: string): Promise<Response> => {
    const url = new URL(request.url)
    let response: Response
    try {
      response = await fetchOrigin(originRequest(request, url, settings.origin, address))
    } catch (error) {
      if (request.signal.aborted) throw error
      console.error(`[mariner] proxy ${request.method} ${url.pathname}: ${settings.origin} did not answer:`, error)
      return new Response(null, { status: 502 })
    }
    const headers = clientHeaders(response)
    if (!isPage(request, response)) {
      return new Response(NO_BODY.has(response.status) || request.method === 'HEAD' ? null : response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      })
    }
    const { mode, base } = pageSettings(response, settings)
    return mode === 'buffered'
      ? buffered(request, url, response, headers, base)
      : streamed(request, url, response, headers, mode, base)
  }
}
