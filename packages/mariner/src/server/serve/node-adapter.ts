import type http from 'node:http'

// node:http in front of a fetch handler, written out by hand (no dependency): what `sail serve` is. Only
// types come from Node here, so the public `mariner-fe/server` entry imports nothing of it at run time

/** A fetch handler: what `createMarinerHandler` returns */
export type FetchHandler = (request: Request) => Promise<Response>

/** The canonical spelling of a header name (`content-type` → `Content-Type`; `etag` → `ETag`) */
const SPELLED: Record<string, string> = {
  etag: 'ETag',
  'www-authenticate': 'WWW-Authenticate',
  'x-xss-protection': 'X-XSS-Protection',
}
export const headerName = (name: string) =>
  SPELLED[name] ?? name.replace(/(^|-)([a-z])/g, (_, dash: string, letter: string) => dash + letter.toUpperCase())

/**
 * The Request for an IncomingMessage: its URL from the `Host` header (https on a TLS socket), its headers as
 * Node joined them (one `Cookie`), and an abort when the client goes away. No body: a Mariner handler answers
 * GET, HEAD and OPTIONS only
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
  return new Request(url, { method: req.method, headers, signal })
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
        response = await handler(request)
      } catch (error) {
        console.error('[mariner]', error)
        if (!res.headersSent) res.writeHead(500).end()
        return
      }
      await writeResponse(response, req, res)
    })()
  }
