import { Agent, type Dispatcher, interceptors, request as ask } from 'undici'

// The proxy's client on Node (`sail serve --proxy`, `createMarinerHandler({ proxy })`, `sail dev --proxy`): undici's
// `request()`, the engine of Node's own fetch without fetch's standard layers (its Request, Response and Headers
// steps), behind fetch's shape (`(Request) => Promise<Response>`), so the proxy stays Node-free. Through
// `createMarinerHandler` and `toNodeListener`, about 46 µs of CPU per proxied request (an 8 KB page or file, passed
// through or read whole) against about 74 with fetch. The connections, timeouts and decoding are undici's

/**
 * The site's connections, kept open between requests (one pool per process, as fetch's), the bodies decoded as fetch
 * decodes them: error pages too (`skipErrorResponses`), no size limit; the decoded codings leave `Content-Encoding`
 * and `Content-Length`. HTTP/1.1, as a site's reverse proxy speaks it: undici 8 would offer h2 to an https site
 */
const dispatcher = new Agent({ allowH2: false }).compose(interceptors.decompress({ skipErrorResponses: false }))

/**
 * A site's on a Unix domain socket (`--proxy unix:/run/site.sock`), one per path in the process: the same, every
 * connection to the socket whatever the URL's host (the visitor's, sent as `Host`)
 */
const socketDispatchers = new Map<string, Dispatcher>()
const socketDispatcher = (socketPath: string) => {
  let kept = socketDispatchers.get(socketPath)
  if (!kept) {
    kept = new Agent({ allowH2: false, connect: { socketPath } }).compose(
      interceptors.decompress({ skipErrorResponses: false }),
    )
    socketDispatchers.set(socketPath, kept)
  }
  return kept
}

/** Statuses whose responses have no body */
const NO_BODY = new Set([204, 205, 304])

/** The answer's headers as fetch's: every value of a name that came more than once (each `Set-Cookie` apart) */
const headersOf = (headers: Record<string, string | string[] | undefined>) => {
  const answer = new Headers()
  for (const name in headers) {
    const value = headers[name]
    if (value === undefined) continue
    try {
      if (Array.isArray(value)) for (const one of value) answer.append(name, one)
      else answer.append(name, value)
    } catch {
      // A value fetch's Headers refuses: left out, as fetch would not have it
    }
  }
  return answer
}

/** How much of a body is read ahead of its reader (bytes) */
const READ_AHEAD = 65_536
/** The queuing strategy of every body (one object, not one per request) */
const READ_STRATEGY = { highWaterMark: READ_AHEAD, size: (chunk: Uint8Array) => chunk.byteLength }

/**
 * The body as a web stream of plain `Uint8Array` views, read ahead up to `READ_AHEAD` bytes, then paused until its
 * reader asks. Not undici's own `body.body`: cancelled before a read, it leaves the response (and its connection)
 * held until the site ends it; cancelling this one destroys it, and undici closes the connection
 */
const webBody = (body: Dispatcher.ResponseData['body']) => {
  let finished = false
  return new ReadableStream<Uint8Array>(
    {
      start: (controller) => {
        body.on('data', (chunk: Buffer) => {
          if (finished) return
          controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength))
          if ((controller.desiredSize ?? 0) <= 0) body.pause()
        })
        body.once('end', () => {
          if (finished) return
          finished = true
          controller.close()
        })
        body.once('error', (error) => {
          if (finished) return
          finished = true
          controller.error(error)
        })
      },
      pull: () => {
        body.resume()
      },
      cancel: (reason) => {
        finished = true
        body.destroy(reason instanceof Error ? reason : undefined)
      },
    },
    READ_STRATEGY,
  )
}

/**
 * The site's answer to a request, as fetch gives it: its status and headers, the body decoded (none for `HEAD` and
 * 204, 205, 304), redirects not followed (what the proxy asks for). No status text: `request()` has none, and the
 * client gets the status's own. The request's signal aborts it, its body too; a network failure rejects
 */
export const nodeFetch = (request: Request): Promise<Response> => fetchWith(request, dispatcher)

/** `nodeFetch` toward a site on the Unix domain socket at `socketPath` (the request's URL names its `Host`) */
export const nodeSocketFetch = (socketPath: string) => {
  const through = socketDispatcher(socketPath)
  return (request: Request): Promise<Response> => fetchWith(request, through)
}

const fetchWith = async (request: Request, through: Dispatcher): Promise<Response> => {
  const { statusCode, headers, body } = await ask(request.url, {
    method: request.method as Dispatcher.HttpMethod,
    headers: request.headers as unknown as Dispatcher.RequestOptions['headers'],
    // A web stream is an async iterable of bytes: undici streams it
    body: request.body as unknown as Dispatcher.RequestOptions['body'],
    signal: request.signal,
    dispatcher: through,
  })
  if (request.method === 'HEAD' || NO_BODY.has(statusCode)) {
    await body.dump()
    return new Response(null, { status: statusCode, headers: headersOf(headers) })
  }
  return new Response(webBody(body), { status: statusCode, headers: headersOf(headers) })
}
