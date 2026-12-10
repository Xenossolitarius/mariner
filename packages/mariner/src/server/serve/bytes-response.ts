import { bytesOf } from '../utils/sha256'

// A response whose body the server already holds in memory (a file, an import map, the render endpoint's JSON, a page
// the proxy rewrote), made so a Node adapter writes those bytes as they are (`node-adapter.ts` `writeResponse`): their
// length as `Content-Length` and one `end(bytes)`, never through the body's stream. undici builds a stream for every
// `Response` with a body, and reading it copies the bytes into a new array, one read promise at a time, sent chunked.
// It stays a plain `Response`: any other runtime, and code that reads or wraps it, gets its body as usual. No imports
// of Node (the handler and the proxy run on Workers too)

/** The bytes each response was made from, while it lives */
const held = new WeakMap<Response, Uint8Array>()

/**
 * A `Response` over a body in memory (a string as UTF-8), its bytes noted for `heldBytes`. As fetch does, a string's
 * response says `Content-Type: text/plain;charset=UTF-8` when its headers name no type
 */
export const bytesResponse = (body: Uint8Array | string | null, init: ResponseInit): Response => {
  if (body === null) return new Response(null, init)
  const bytes = bytesOf(body)
  const response = new Response(bytes as Uint8Array<ArrayBuffer>, init)
  if (typeof body === 'string' && !response.headers.has('content-type')) {
    response.headers.set('content-type', 'text/plain;charset=UTF-8')
  }
  held.set(response, bytes)
  return response
}

/**
 * The bytes `bytesResponse` made a response from, while its body is untouched (not read, not locked to a reader); else
 * undefined, and the body is read as any other. A module of its own, so the handler's and the adapter's are one map: a
 * response from another copy of it is only written the usual way
 */
export const heldBytes = (response: Response): Uint8Array | undefined => {
  const bytes = held.get(response)
  return bytes && !response.bodyUsed && !response.body?.locked ? bytes : undefined
}
