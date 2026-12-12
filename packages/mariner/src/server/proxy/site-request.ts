import { HOP_BY_HOP, PROXY_HEADER } from './options'

// The headers of a request Mariner sends on to the site: a page's (`proxy.ts`) and a WebSocket's handshake where the
// platform carries it (the Nitro module: `nitro/websockets.ts`). No imports of Node: Workers run it too

const HOP_BY_HOP_NAMES: ReadonlySet<string> = new Set(HOP_BY_HOP)

/** The names of a message's connection headers (and those its `Connection` names): never sent on */
export const connectionHeaders = (headers: Headers): ReadonlySet<string> => {
  const listed = headers.get('connection')
  // Nearly every message names none: the shared set, nothing made per request
  if (!listed) return HOP_BY_HOP_NAMES
  const names = new Set<string>(HOP_BY_HOP)
  for (const name of listed.split(',')) if (name.trim()) names.add(name.trim().toLowerCase())
  return names
}

/**
 * The visitor's headers for the site: no connection headers, `Host` or `Accept-Encoding`; `X-Forwarded-Host` and
 * `-Proto` as the visitor asked (`url`), unless something in front set them, `-For` with the visitor's address, and
 * `Mariner-Proxy: 1`
 */
export const siteRequestHeaders = (request: Pick<Request, 'headers'>, url: URL, address: string | undefined) => {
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
  headers.set(PROXY_HEADER, '1')
  return headers
}
