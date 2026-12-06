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

/** Starts listening; resolves once the server accepts connections, rejects when it cannot (EADDRINUSE…) */
export const listen = (server: http.Server, port: number, hostname: string) =>
  new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, hostname, () => {
      server.off('error', reject)
      resolve()
    })
  })
