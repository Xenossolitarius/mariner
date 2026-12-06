import type http from 'node:http'

/**
 * Lets any page load the files (navigators are imported cross-origin by design). Answers a CORS
 * preflight itself: returns true when the request is handled.
 */
export const handleCors = (req: http.IncomingMessage, res: http.ServerResponse) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', '*')
  res.setHeader('Access-Control-Allow-Headers', '*')
  if (req.method !== 'OPTIONS') return false
  res.writeHead(204).end()
  return true
}

/**
 * CORS for `sail serve`, whose answers may depend on cookies (a canary, an override): a request with an
 * `Origin` gets it back with `Access-Control-Allow-Credentials: true` (a credentialed request refuses `*`),
 * one without keeps `*`; every answer varies by `Origin`. A preflight gets `GET, HEAD` (all the server
 * answers) and the headers it asks for (the `Mariner-Release` header from another origin), and private network access when it asks (a public
 * page loading from a server on the local network). Returns true when it answered the request (a preflight)
 */
export const handleCredentialedCors = (req: http.IncomingMessage, res: http.ServerResponse) => {
  const origin = req.headers?.origin
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('Access-Control-Allow-Credentials', 'true')
  } else {
    res.setHeader('Access-Control-Allow-Origin', '*')
  }
  res.setHeader('Vary', 'Origin')
  if (req.method !== 'OPTIONS') return false
  res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD')
  const headers = req.headers?.['access-control-request-headers']
  res.setHeader('Access-Control-Allow-Headers', headers ?? '*')
  if (req.headers?.['access-control-request-private-network'] === 'true') {
    res.setHeader('Access-Control-Allow-Private-Network', 'true')
  }
  res.setHeader('Access-Control-Max-Age', '600')
  res.writeHead(204).end()
  return true
}

/** Starts listening; resolves once the server accepts connections, rejects when it cannot (EADDRINUSE…) */
export const listen = (server: http.Server, port: number, hostname: string) =>
  new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, hostname, () => {
      server.off('error', reject)
      resolve()
    })
  })
