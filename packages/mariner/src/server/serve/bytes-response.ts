import { bytesOf } from '../utils/sha256'
import { passFor, REAL } from './look-alike'

// The handler's answers over a body in memory (a file, an import map, a cargo module, JSON, a page the proxy rewrote,
// or no body: a 304, a 405) as a look-alike of fetch's Response (`look-alike.ts`), so a Node adapter writes them from
// what they hold (`node-adapter.ts` `writeResponse`: the status, the headers, the bytes in one `end` with their length).
// undici's Response, made for each of them, copied the body's bytes, built a stream over them and copied the headers:
// about a tenth of a cold page view's CPU, for a stream nothing reads. Anything else asked of one (its body, `text()`,
// `clone()`, …) goes to a fetch Response made then; and every server that is not the node adapter gets a fetch
// Response (`fetchResponse`, at the handler's end): Workers, Bun, Deno and Nitro need their own. No imports of Node

/** The mark a handler's context carries from a server that writes look-alikes itself (`toNodeListener`) */
export const WRITES_HELD = Symbol('mariner.writes-held')

export type WritesHeld = { readonly [WRITES_HELD]?: true }

/** True for a context from a server that writes look-alikes itself */
export const writesHeld = (context: unknown) =>
  typeof context === 'object' && context !== null && (context as WritesHeld)[WRITES_HELD] === true

const HeldResponse = /* @__PURE__ */ (() => {
  class HeldResponse {
    readonly #bytes: Uint8Array | null
    readonly #status: number
    readonly #statusText: string
    readonly #headers: Headers
    #real: Response | undefined
    constructor(bytes: Uint8Array | null, status: number, statusText: string, headers: Headers) {
      this.#bytes = bytes
      this.#status = status
      this.#statusText = statusText
      this.#headers = headers
    }
    /** The bytes a look-alike holds (null: no body) while nothing read its body; undefined for anything else */
    static held(response: object): Uint8Array | null | undefined {
      if (!(#bytes in response)) return undefined
      const real = response.#real
      return real && (real.bodyUsed || real.body?.locked) ? undefined : response.#bytes
    }
    /** A fetch Response with the same status, headers (as they are now) and body */
    static fetchResponse(response: Response): Response {
      if (!(#bytes in response)) return response
      const real = response.#real
      const init = { status: response.#status, statusText: response.#statusText, headers: response.#headers }
      // Its body untouched: the bytes again (a read or locked body throws, as wrapping it would)
      if (!real || !(real.bodyUsed || real.body?.locked)) return new Response(response.#bytes as BodyInit | null, init)
      return new Response(real.body, init)
    }
    get status() {
      return this.#status
    }
    get statusText() {
      return this.#statusText
    }
    get ok() {
      return this.#status >= 200 && this.#status <= 299
    }
    /** The headers it was made with, as they are: one object for its life (never copied into a real one's) */
    get headers() {
      return this.#headers
    }
    // What fetch's Response has for one made from a body and an init
    get type(): ResponseType {
      return 'default'
    }
    get url() {
      return ''
    }
    get redirected() {
      return false
    }
    get body() {
      return this.#bytes === null ? null : this[REAL]().body
    }
    get bodyUsed() {
      return this.#real?.bodyUsed ?? false
    }
    [REAL]() {
      return (this.#real ??= new Response(this.#bytes as BodyInit | null, {
        status: this.#status,
        statusText: this.#statusText,
        headers: this.#headers,
      }))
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
    clone(): Response {
      const real = this.#real
      if (!real) {
        return new HeldResponse(this.#bytes, this.#status, this.#statusText, new Headers(this.#headers)) as never
      }
      const init = { status: this.#status, statusText: this.#statusText, headers: new Headers(this.#headers) }
      return new Response(real.clone().body, init)
    }
  }
  passFor(HeldResponse, Response)
  return HeldResponse
})()

/**
 * A response over a body in memory (a string as UTF-8; null: none), a look-alike of fetch's Response
 * (`instanceof Response`). Its headers are `init.headers` itself when that is a Headers (the caller's for this one
 * response: changed later, the response's change too), else a Headers made from it. As fetch does, a string's response
 * says `Content-Type: text/plain;charset=UTF-8` when its headers name no type
 */
export const bytesResponse = (body: Uint8Array | string | null, init: ResponseInit): Response => {
  const headers = init.headers instanceof Headers ? init.headers : new Headers(init.headers)
  if (typeof body === 'string' && !headers.has('content-type')) headers.set('content-type', 'text/plain;charset=UTF-8')
  const bytes = body === null ? null : bytesOf(body)
  return new HeldResponse(bytes, init.status ?? 200, init.statusText ?? '', headers) as unknown as Response
}

/**
 * The bytes a `bytesResponse` holds while its body is untouched (not read, not locked to a reader), null for one with
 * no body; undefined for any other response, whose body is read as usual. A module of its own, so the handler's and
 * the adapter's are one class: a response from another copy of it is only written the usual way
 */
export const heldBody = (response: Response): Uint8Array | null | undefined => HeldResponse.held(response)

/** A fetch Response for any response (a `bytesResponse` made into one): what the handler gives other servers */
export const fetchResponse = (response: Response): Response => HeldResponse.fetchResponse(response)
