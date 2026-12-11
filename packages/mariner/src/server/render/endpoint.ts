import { bytesResponse } from '../serve/bytes-response'
import { MIME_TYPES } from '../utils/mime'
import { base64url, constantTimeEqual, sha256 } from '../utils/sha256'
import { checkRenderInput, type RenderIslandsInput, type RenderIslandsResult } from './call'
import { checkStreamInput, type RenderStreamPart } from './stream'

// Server rendering (experimental): the render endpoint, `POST /{rootBase}/_mariner/render`, a backend's call for its
// page's islands. The same answer from `sail serve --render` (the serve handler, over the render service) and from
// `sail dev` (over its dev renderer): JSON in (`RenderIslandsInput`), JSON out (`RenderIslandsResult`), the result's
// `Cache-Control`; with `Accept: application/x-ndjson`, the call streamed: a start line (the stylesheets and modules
// to load before any render), a line per app as it finishes, then an end line. Server to server: it sends no CORS headers, so no page of a browser reads its answers. No imports of Node (the
// serve handler imports it, bundled for Workers too)

/** The most islands one call of the render endpoint may ask for */
export const RENDER_MAX_ISLANDS = 64
/** The largest body the render endpoint reads, in bytes (2 MiB) */
export const RENDER_MAX_BODY = 2 * 1024 * 1024
/** The largest body the page endpoint (`POST /{rootBase}/_mariner/page`) reads, in bytes (8 MiB: a page as JSON) */
export const PAGE_MAX_BODY = 8 * 1024 * 1024

/** What a caller asks for to get the call streamed: the start line, one JSON line per app as it finishes, the end line */
export const RENDER_STREAM_TYPE = 'application/x-ndjson'

export type RenderEndpointOptions = {
  /** Renders a checked input: the render service's `renderIslands`, or `sail dev`'s */
  render: (input: RenderIslandsInput) => Promise<RenderIslandsResult>
  /**
   * Streams a checked input (every island with its `id`): the render service's `renderIslandsStream`, or `sail dev`'s.
   * `signal` aborts when the client goes away
   */
  stream: (
    input: RenderIslandsInput,
    signal: AbortSignal,
  ) => AsyncIterableIterator<RenderStreamPart> | Promise<AsyncIterableIterator<RenderStreamPart>>
  /** The secret a caller sends as `Authorization: Bearer <secret>`, else 401. None: whoever reaches it may call it */
  secret?: string
}

const encoder = new TextEncoder()
const decoder = new TextDecoder()

/** A problem as the endpoints answer it: `{ error }`, never stored */
export const endpointProblem = (status: number, error: string, headers: Record<string, string> = {}) =>
  bytesResponse(JSON.stringify({ error }), {
    status,
    headers: { 'Content-Type': MIME_TYPES['.json'], 'Cache-Control': 'no-store', ...headers },
  })
const problem = endpointProblem

/**
 * The checks every server-to-server endpoint makes first (the render endpoint's and the page endpoint's): `405` with
 * `Allow: POST` for another method; with a `secret`, `401` and `WWW-Authenticate` without the right `Authorization:
 * Bearer <secret>` (compared as hashes, in constant time). Undefined: the request may go on (its body unread)
 */
export const endpointGate = (secretText: string | undefined) => {
  // A caller's secret is compared as a hash: the same length, whatever was sent
  const secret = secretText ? base64url(sha256(secretText)) : null
  const authorized = (header: string | null) => {
    const token = /^Bearer +(\S+) *$/i.exec(header ?? '')?.[1]
    return token !== undefined && constantTimeEqual(base64url(sha256(token)), secret!)
  }
  return async (request: Request): Promise<Response | undefined> => {
    if (request.method !== 'POST') {
      await request.body?.cancel().catch(() => {})
      return new Response(null, { status: 405, headers: { Allow: 'POST' } })
    }
    if (secret && !authorized(request.headers.get('authorization'))) {
      await request.body?.cancel().catch(() => {})
      return problem(401, 'Authorization: Bearer <secret> (SAIL_RENDER_SECRET) is missing or wrong', {
        'WWW-Authenticate': 'Bearer realm="mariner"',
      })
    }
    return undefined
  }
}

/**
 * The endpoint's answer to a request at its path (any method): `405` with `Allow: POST` for another method; with a
 * `secret`, `401` and `WWW-Authenticate` without the right `Authorization: Bearer <secret>` (compared as hashes, in
 * constant time); `413` for a body over {@link RENDER_MAX_BODY}; `400` naming what is wrong for a body that is not
 * JSON, more than {@link RENDER_MAX_ISLANDS} islands or an input `checkRenderInput` refuses; else `200` with the
 * result as JSON and its `Cache-Control`. A rejection of `render` rejects (the server's `500`). With `Accept:
 * application/x-ndjson`, every island needs its `id` (else `400`), and the `200` streams the call: the start line
 * (`RenderStreamStart`), a line per app as it finishes (`RenderStreamApp`), then the end line (`RenderStreamEnd`),
 * `no-store`; a failure after the first byte ends
 * the body without the end line, and a client that goes away cancels the renders
 */
export const createRenderEndpoint = (options: RenderEndpointOptions) => {
  const gate = endpointGate(options.secret)

  return async (request: Request): Promise<Response> => {
    const refused = await gate(request)
    if (refused) return refused
    const text = await readBody(request, RENDER_MAX_BODY)
    if (text === null) return problem(413, `the body is larger than ${RENDER_MAX_BODY} bytes`)
    let input: unknown
    try {
      input = JSON.parse(text)
    } catch {
      return problem(400, 'the body is not JSON: { islands: [{ app, props?, id? }], request?, context?, nonce? }')
    }
    const islands = (input as { islands?: unknown } | null)?.islands
    if (Array.isArray(islands) && islands.length > RENDER_MAX_ISLANDS) {
      return problem(400, `islands: at most ${RENDER_MAX_ISLANDS} in one call (${islands.length} given)`)
    }
    const streamed = (request.headers.get('accept') ?? '').toLowerCase().includes(RENDER_STREAM_TYPE)
    let checked: RenderIslandsInput
    try {
      checked = streamed ? checkStreamInput(input) : checkRenderInput(input)
    } catch (error) {
      if (error instanceof TypeError) return problem(400, error.message)
      throw error
    }
    if (streamed) return ndjson(await options.stream(checked, request.signal))
    const result = await options.render(checked)
    return bytesResponse(JSON.stringify(result), {
      status: 200,
      headers: { 'Content-Type': MIME_TYPES['.json'], 'Cache-Control': result.cacheControl },
    })
  }
}

/**
 * The parts as NDJSON, pulled one at a time (backpressure: a slow reader holds the next line); a cancel (the client
 * gone) ends the iterator, which cancels the renders. Never stored, and told to proxies not to be buffered
 */
const ndjson = (parts: AsyncIterableIterator<RenderStreamPart>) => {
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await parts.next()
      if (done) controller.close()
      else controller.enqueue(encoder.encode(`${JSON.stringify(value)}\n`))
    },
    async cancel() {
      await parts.return?.()
    },
  })
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': `${RENDER_STREAM_TYPE}; charset=utf-8`,
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    },
  })
}

/**
 * A request's body as bytes, read up to `limit` bytes: null past it (a `Content-Length` over it is not read at all),
 * the rest of the body left unread. One chunk (the usual body) is given as it came, no copy
 */
export const readBodyBytes = async (request: Request, limit: number): Promise<Uint8Array | null> => {
  if (Number(request.headers.get('content-length') ?? 0) > limit) {
    await request.body?.cancel().catch(() => {})
    return null
  }
  if (!request.body) return new Uint8Array(0)
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > limit) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  if (chunks.length === 1) return chunks[0]!
  const bytes = new Uint8Array(size)
  let at = 0
  for (const chunk of chunks) {
    bytes.set(chunk, at)
    at += chunk.byteLength
  }
  return bytes
}

/**
 * A request's body as text, read up to `limit` bytes: null past it (a `Content-Length` over it is not read at all),
 * the rest of the body left unread
 */
export const readBody = async (request: Request, limit: number): Promise<string | null> => {
  const bytes = await readBodyBytes(request, limit)
  return bytes === null ? null : decoder.decode(bytes)
}
