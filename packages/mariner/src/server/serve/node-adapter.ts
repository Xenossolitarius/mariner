import type http from 'node:http'
import { heldBytes } from './bytes-response'

// node:http in front of a fetch handler, written out by hand (no dependency): what `sail serve` is. Only
// types come from Node here, so the public `mariner-fe/server` entry imports nothing of it at run time

/**
 * A fetch handler: what `createMarinerHandler` returns. Its context's `address` is the client's (the socket's remote
 * address: the proxy's `X-Forwarded-For`)
 */
export type FetchHandler = (request: Request, context?: { address?: string }) => Promise<Response>

/**
 * The canonical spelling of each header name met (`content-type` → `Content-Type`; `etag` → `ETag`): a response's
 * few names, spelled once each instead of by a regular expression per header of every response (a tenth of
 * `writeResponse`). At most `SPELLINGS` (a proxied site's own names are many)
 */
const spelled = new Map<string, string>([
  ['etag', 'ETag'],
  ['www-authenticate', 'WWW-Authenticate'],
  ['x-xss-protection', 'X-XSS-Protection'],
])
const SPELLINGS = 512
export const headerName = (name: string) => {
  let spelling = spelled.get(name)
  if (spelling === undefined) {
    spelling = name.replace(/(^|-)([a-z])/g, (_, dash: string, letter: string) => dash + letter.toUpperCase())
    if (spelled.size < SPELLINGS) spelled.set(name, spelling)
  }
  return spelling
}

/** An IncomingMessage's body as a stream, and whether it was read or cancelled (`bodyUsed`) */
type NodeBody = { stream: ReadableStream<Uint8Array>; disturbed: () => boolean }

/**
 * An IncomingMessage's body as a stream read on demand (`highWaterMark` 0: nothing is read before the handler
 * asks), the message paused between reads. A body the handler leaves unread stays in the socket for Node to drain
 * after the response; one it cancels (too large) is let flow away
 */
const bodyOf = (req: http.IncomingMessage): NodeBody => {
  let started = false
  let finished = false
  let cancelled = false
  const done = () => {
    finished = true
    req.off('data', onData)
  }
  let controller: ReadableStreamDefaultController<Uint8Array>
  const onData = (chunk: Buffer | string) => {
    if (finished) return
    const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk
    controller.enqueue(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
    req.pause()
  }
  const stream = new ReadableStream<Uint8Array>(
    {
      start: (streamController) => {
        controller = streamController
      },
      pull: () => {
        if (!started) {
          started = true
          req.on('data', onData)
          req.once('end', () => {
            if (finished) return
            done()
            controller.close()
          })
          req.once('error', (error) => {
            if (finished) return
            done()
            controller.error(error)
          })
        }
        req.resume()
      },
      cancel: () => {
        // Read no more of it: what is left flows away (the response is on its way)
        cancelled = true
        done()
        req.resume()
      },
    },
    { highWaterMark: 0 },
  )
  return { stream, disturbed: () => started || cancelled }
}

/** The methods fetch has no Request for: `new Request` refuses them */
const FORBIDDEN_METHODS = new Set(['CONNECT', 'TRACE', 'TRACK'])
/** The methods fetch writes in upper case, whatever case they came in */
const UPPER_METHODS = new Set(['DELETE', 'GET', 'HEAD', 'OPTIONS', 'POST', 'PUT'])

/** The request's method as fetch's Request has it; a `TypeError` for one it refuses */
const methodOf = (req: http.IncomingMessage) => {
  const method = req.method ?? 'GET'
  if (UPPER_METHODS.has(method)) return method
  const upper = method.toUpperCase()
  if (FORBIDDEN_METHODS.has(upper)) throw new TypeError(`'${method}' HTTP method is unsupported.`)
  return UPPER_METHODS.has(upper) ? upper : method
}

/**
 * The request's URL: from the `Host` header (https on a TLS socket); an unreadable Host header or target, or one
 * with credentials (which fetch's Request refuses), gives the path on localhost
 */
const urlOf = (req: http.IncomingMessage) => {
  const protocol = (req.socket as { encrypted?: boolean } | undefined)?.encrypted ? 'https' : 'http'
  const target = req.url || '/'
  try {
    const url = target.startsWith('/')
      ? new URL(`${protocol}://${req.headers.host ?? 'localhost'}${target}`)
      : new URL(target)
    if (url.username === '' && url.password === '') return url.href
  } catch {
    // The path, on localhost
  }
  return new URL(target.startsWith('/') ? target : '/', `${protocol}://localhost`).href
}

/** Node's headers as fetch's Headers: each name as Node joined it (one `Cookie`), a value Headers refuses left out */
const headersFrom = (node: http.IncomingHttpHeaders) => {
  const headers = new Headers()
  for (const [name, value] of Object.entries(node)) {
    if (value === undefined) continue
    try {
      if (Array.isArray(value)) for (const one of value) headers.append(name, one)
      else headers.append(name, value)
    } catch {
      // A value fetch's Headers refuses: left out
    }
  }
  return headers
}

/** A header's value as Node keeps it (names in lower case), null for none (a name `Object.prototype` has too) */
const nodeValue = (node: http.IncomingHttpHeaders, name: string) => {
  const value = node[name]
  return typeof value === 'string' ? value : Array.isArray(value) ? value.join(', ') : null
}

/** The fetch object behind a look-alike, made when something it does not do itself is asked */
const REAL = Symbol('mariner.real')
type LookAlike = { [REAL]: () => object }

/**
 * Makes a look-alike class pass for `real`'s (`instanceof`, `Object.prototype.toString`): every member of `real`'s
 * prototype it does not define goes to its real object (a fetch object of a later Node that has more)
 */
const passFor = (lookAlike: { prototype: object }, real: { prototype: object }) => {
  for (const key of Reflect.ownKeys(real.prototype)) {
    if (key === 'constructor' || Object.hasOwn(lookAlike.prototype, key)) continue
    // Taken off the prototype to be applied to the real object (`Reflect.apply`): property signatures, not methods
    const descriptor = Object.getOwnPropertyDescriptor(real.prototype, key) as { value?: unknown; get?: () => unknown }
    if (typeof descriptor.value === 'function') {
      const method = descriptor.value as (...args: unknown[]) => unknown
      Object.defineProperty(lookAlike.prototype, key, {
        configurable: true,
        writable: true,
        value(this: LookAlike, ...args: unknown[]) {
          return Reflect.apply(method, this[REAL](), args)
        },
      })
    } else if (descriptor.get) {
      const get = descriptor.get
      Object.defineProperty(lookAlike.prototype, key, {
        configurable: true,
        get(this: LookAlike) {
          return Reflect.apply(get, this[REAL](), [])
        },
      })
    }
  }
  Object.setPrototypeOf(lookAlike.prototype, real.prototype)
}

/**
 * A request's headers read from Node's, without building fetch's Headers (each name checked and copied for every
 * request): `get` and `has` look Node's up, the iteration is sorted as Headers sorts it (`Set-Cookie` one by one).
 * The first change (`set`, `append`, `delete`) makes the real Headers, which everything reads from then on
 */
const NodeHeaders = /* @__PURE__ */ (() => {
  class NodeHeaders {
    readonly #node: http.IncomingHttpHeaders
    #real: Headers | undefined
    constructor(node: http.IncomingHttpHeaders) {
      this.#node = node
    }
    [REAL]() {
      return (this.#real ??= headersFrom(this.#node))
    }
    get(name: string) {
      return this.#real ? this.#real.get(name) : nodeValue(this.#node, name.toLowerCase())
    }
    has(name: string) {
      return this.#real ? this.#real.has(name) : nodeValue(this.#node, name.toLowerCase()) !== null
    }
    getSetCookie() {
      if (this.#real) return this.#real.getSetCookie()
      const value = this.#node['set-cookie']
      return Array.isArray(value) ? [...value] : typeof value === 'string' ? [value] : []
    }
    set(name: string, value: string) {
      this[REAL]().set(name, value)
    }
    append(name: string, value: string) {
      this[REAL]().append(name, value)
    }
    delete(name: string) {
      this[REAL]().delete(name)
    }
    *entries(): IterableIterator<[string, string]> {
      if (this.#real) {
        yield* this.#real.entries()
        return
      }
      for (const name of Object.keys(this.#node).sort()) {
        const value = this.#node[name]
        if (name === 'set-cookie' && Array.isArray(value)) for (const one of value) yield [name, one]
        else if (typeof value === 'string' || Array.isArray(value)) yield [name, nodeValue(this.#node, name)!]
      }
    }
    *keys(): IterableIterator<string> {
      for (const [name] of this.entries()) yield name
    }
    *values(): IterableIterator<string> {
      for (const [, value] of this.entries()) yield value
    }
    forEach(callback: (value: string, name: string, parent: Headers) => void, thisArg?: unknown) {
      for (const [name, value] of this.entries()) callback.call(thisArg, value, name, this as unknown as Headers)
    }
    [Symbol.iterator]() {
      return this.entries()
    }
  }
  passFor(NodeHeaders, Headers)
  return NodeHeaders
})()

/** The client's going away, as a signal made when the handler first reads it (a request that never does: none) */
class Departure {
  #controller: AbortController | undefined
  #gone = false
  get signal() {
    if (!this.#controller) {
      this.#controller = new AbortController()
      if (this.#gone) this.#controller.abort()
    }
    return this.#controller.signal
  }
  leave() {
    this.#gone = true
    this.#controller?.abort()
  }
}

/**
 * What `toNodeListener` gives a handler for an IncomingMessage: a Request (`instanceof Request`) that reads Node's
 * as the handler asks, instead of building fetch's Request for every request (its URL parsed again, its headers
 * copied, a signal following the client's: about a tenth of a small request's time). Its URL, method, headers,
 * signal and body are its own; the body readers (`text()`, `json()`, …), `clone()` and any other member go to a
 * fetch Request made then. Pass it on whole as `new Request(request.url, request)`: `fetch(request)` and
 * `new Request(request)` take only fetch's own
 */
const NodeRequest = /* @__PURE__ */ (() => {
  class NodeRequest {
    readonly #req: http.IncomingMessage
    readonly #departure: { readonly signal: AbortSignal }
    readonly #method: string
    readonly #url: string
    #headers: Headers | undefined
    #body: NodeBody | null | undefined
    #real: Request | undefined
    constructor(req: http.IncomingMessage, departure: { readonly signal: AbortSignal }) {
      this.#req = req
      this.#departure = departure
      this.#method = methodOf(req)
      this.#url = urlOf(req)
    }
    get method() {
      return this.#method
    }
    get url() {
      return this.#url
    }
    get headers(): Headers {
      return (this.#headers ??= new NodeHeaders(this.#req.headers) as unknown as Headers)
    }
    get signal() {
      return this.#departure.signal
    }
    /** The body as a stream the handler reads on demand: a method with one (POST: the render service's endpoint) */
    #own() {
      if (this.#body === undefined) {
        this.#body = this.#method === 'GET' || this.#method === 'HEAD' ? null : bodyOf(this.#req)
      }
      return this.#body
    }
    get body() {
      return this.#real ? this.#real.body : (this.#own()?.stream ?? null)
    }
    get bodyUsed() {
      return this.#real ? this.#real.bodyUsed : (this.#body?.disturbed() ?? false)
    }
    // What fetch's Request has for one made from a URL with a method, headers, a signal and a body
    get cache() {
      return 'default'
    }
    get credentials() {
      return 'same-origin'
    }
    get destination() {
      return ''
    }
    get duplex() {
      return 'half'
    }
    get integrity() {
      return ''
    }
    get isHistoryNavigation() {
      return false
    }
    get isReloadNavigation() {
      return false
    }
    get keepalive() {
      return false
    }
    get mode() {
      return 'cors'
    }
    get redirect() {
      return 'follow'
    }
    get referrer() {
      return 'about:client'
    }
    get referrerPolicy() {
      return ''
    }
    [REAL]() {
      if (!this.#real) {
        const body = this.#own()?.stream ?? null
        // A stream body needs `duplex: 'half'` (fetch's Request, which the DOM types do not list yet)
        this.#real = new Request(this.#url, {
          method: this.#method,
          headers: this.headers,
          signal: this.signal,
          ...(body && { body, duplex: 'half' }),
        } as RequestInit)
      }
      return this.#real
    }
    async arrayBuffer() {
      return this[REAL]().arrayBuffer()
    }
    async blob() {
      return this[REAL]().blob()
    }
    async bytes() {
      return this[REAL]().bytes()
    }
    async formData() {
      return this[REAL]().formData()
    }
    async json(): Promise<unknown> {
      return this[REAL]().json()
    }
    async text() {
      return this[REAL]().text()
    }
    clone() {
      return this[REAL]().clone()
    }
  }
  passFor(NodeRequest, Request)
  return NodeRequest
})()

/**
 * The Request for an IncomingMessage (`NodeRequest`): its URL from the `Host` header (https on a TLS socket), its
 * headers as Node joined them (one `Cookie`), `signal` (else one that never aborts), and for a method with a body
 * the body as a stream the handler reads on demand. A `TypeError` for a method fetch has no Request for
 */
export const toRequest = (req: http.IncomingMessage, signal?: AbortSignal): Request =>
  new NodeRequest(req, signal ? { signal } : new Departure()) as unknown as Request

/**
 * Writes a Response to a ServerResponse: the status, the headers with their usual spelling (every
 * `Set-Cookie` on its own), then the body (none for HEAD, 204 and 304): the bytes a `bytesResponse` holds at once
 * with their `Content-Length`, any other body as it streams, waiting for the socket to drain. A client that goes away
 * cancels the body
 */
export const writeResponse = async (response: Response, req: http.IncomingMessage, res: http.ServerResponse) => {
  const raw: string[] = []
  let sized = false
  for (const [name, value] of response.headers) {
    if (name === 'set-cookie') continue
    raw.push(headerName(name), value)
    if (name === 'content-length' || name === 'transfer-encoding') sized = true
  }
  for (const cookie of response.headers.getSetCookie()) raw.push('Set-Cookie', cookie)
  const body = response.body
  if (!body || req.method === 'HEAD' || response.status === 204 || response.status === 304) {
    res.writeHead(response.status, raw)
    res.end()
    await body?.cancel().catch(() => {})
    return
  }
  // Bytes the server held (a file, a map, JSON, a rewritten page): written as they are in one `end`, with their length.
  // Through the body's stream they took a reader, a promise per read and a copy of the bytes (undici's), and went out
  // chunked
  const bytes = heldBytes(response)
  if (bytes) {
    if (!sized) raw.push('Content-Length', String(bytes.byteLength))
    res.writeHead(response.status, raw)
    if (!res.destroyed) res.end(bytes)
    return
  }
  // A body something read already (a handler reading its own response): no reader can take it. Thrown before the head
  // goes out, so the listener answers 500 (a reader asked for here threw where nothing caught it: the client hung)
  if (body.locked) throw new TypeError('The response body was read before it could be sent')
  res.writeHead(response.status, raw)
  const reader = body.getReader()
  const gone = () => {
    reader.cancel().catch(() => {})
  }
  res.once('close', gone)
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (res.destroyed) return
      if (!res.write(value)) {
        await new Promise<void>((resolve) => {
          const go = () => {
            res.off('drain', go)
            res.off('close', go)
            resolve()
          }
          res.once('drain', go)
          res.once('close', go)
        })
      }
    }
    if (!res.destroyed) res.end()
  } catch {
    // The body failed (or was cancelled): the response cannot be finished
    res.destroy()
  } finally {
    res.off('close', gone)
  }
}

/**
 * A `node:http` request listener for a fetch handler: `http.createServer(toNodeListener(handler))`. Errors
 * the handler throws are a 500 (and logged)
 */
export const toNodeListener =
  (handler: FetchHandler) =>
  (req: http.IncomingMessage, res: http.ServerResponse): void => {
    // The client gone before the response ended: the request's signal aborts (made only if the handler reads it)
    const departure = new Departure()
    res.once('close', () => {
      if (!res.writableFinished) departure.leave()
    })
    void (async () => {
      let request: Request
      try {
        request = new NodeRequest(req, departure) as unknown as Request
      } catch {
        // A method fetch has no Request for (TRACE, CONNECT): not one Mariner answers
        res.writeHead(405).end()
        return
      }
      let response: Response
      try {
        const address = req.socket?.remoteAddress
        response = await handler(request, address ? { address } : undefined)
      } catch (error) {
        console.error('[mariner]', error)
        if (!res.headersSent) res.writeHead(500).end()
        return
      }
      try {
        await writeResponse(response, req, res)
      } catch (error) {
        console.error('[mariner]', error)
        if (!res.headersSent) res.writeHead(500).end()
        else res.destroy()
      }
    })()
  }
