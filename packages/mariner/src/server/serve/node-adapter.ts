import type http from 'node:http'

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

/**
 * An IncomingMessage's body as a stream read on demand (`highWaterMark` 0: nothing is read before the handler
 * asks), the message paused between reads. A body the handler leaves unread stays in the socket for Node to drain
 * after the response; one it cancels (too large) is let flow away
 */
const bodyOf = (req: http.IncomingMessage) => {
  let started = false
  let finished = false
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
  return new ReadableStream<Uint8Array>(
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
        done()
        req.resume()
      },
    },
    { highWaterMark: 0 },
  )
}

/**
 * The Request for an IncomingMessage: its URL from the `Host` header (https on a TLS socket), its headers as
 * Node joined them (one `Cookie`), an abort when the client goes away, and for a method with a body (POST: the
 * render service's endpoint) the body as a stream the handler reads on demand
 */
export const toRequest = (req: http.IncomingMessage, signal?: AbortSignal) => {
  const protocol = (req.socket as { encrypted?: boolean } | undefined)?.encrypted ? 'https' : 'http'
  const target = req.url || '/'
  let url: URL
  try {
    url = target.startsWith('/')
      ? new URL(`${protocol}://${req.headers.host ?? 'localhost'}${target}`)
      : new URL(target)
  } catch {
    // An unreadable Host header (or target): the path, on localhost
    url = new URL(target.startsWith('/') ? target : '/', `${protocol}://localhost`)
  }
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue
    try {
      if (Array.isArray(value)) for (const one of value) headers.append(name, one)
      else headers.append(name, value)
    } catch {
      // A value fetch's Headers refuses: left out
    }
  }
  const method = req.method ?? 'GET'
  if (method === 'GET' || method === 'HEAD') return new Request(url, { method, headers, signal })
  // A stream body needs `duplex: 'half'` (fetch's Request, which the DOM types do not list yet)
  return new Request(url, { method, headers, signal, body: bodyOf(req), duplex: 'half' } as RequestInit)
}

/**
 * Writes a Response to a ServerResponse: the status, the headers with their usual spelling (every
 * `Set-Cookie` on its own), then the body as it streams (none for HEAD, 204 and 304), waiting for the socket
 * to drain. A client that goes away cancels the body
 */
export const writeResponse = async (response: Response, req: http.IncomingMessage, res: http.ServerResponse) => {
  const raw: string[] = []
  for (const [name, value] of response.headers) if (name !== 'set-cookie') raw.push(headerName(name), value)
  for (const cookie of response.headers.getSetCookie()) raw.push('Set-Cookie', cookie)
  res.writeHead(response.status, raw)
  const body = response.body
  if (!body || req.method === 'HEAD' || response.status === 204 || response.status === 304) {
    res.end()
    await body?.cancel().catch(() => {})
    return
  }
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
    const controller = new AbortController()
    res.once('close', () => {
      if (!res.writableFinished) controller.abort()
    })
    void (async () => {
      let request: Request
      try {
        request = toRequest(req, controller.signal)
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
      await writeResponse(response, req, res)
    })()
  }
