import type { IncomingMessage, RequestListener } from 'node:http'
import type { Duplex } from 'node:stream'
import type { SiteRoute } from '../server/proxy/options'
import { siteRequestHeaders } from '../server/proxy/site-request'

// The site's WebSockets through the Nitro module's proxy (experimental). Nitro answers a WebSocket's handshake by
// asking its app for crossws hooks (`features.websocket`, which the module turns on with `proxy`), so the route gives
// it these for a path of the site's. Three ways to the site, by what the server can do: on Node's own server the raw
// connection, joined to the site's as `sail serve --proxy` joins it (`serve/upgrade.ts`: no frame read, what the site
// refuses goes back as it came); on Workers the platform's fetch, which answers a handshake with the site's WebSocket;
// elsewhere (Bun, Deno, Node's middleware) crossws's own proxy, frame by frame. Only types come from Node here

/** What a server gives a WebSocket's handshake of crossws (Node's: the raw connection, with srvx's request) */
type HandshakeRequest = Request & {
  ip?: string
  runtime?: { node?: { req: IncomingMessage; upgrade?: { socket: Duplex; head: Buffer } } }
}

/** What Mariner reads of a crossws peer */
type PeerLike = {
  request: Pick<Request, 'url' | 'headers'>
  remoteAddress?: string | undefined
  close?: (code?: number, reason?: string) => void
}

type Hook = (...args: never[]) => unknown

/** crossws's hooks, as Nitro takes them from a route */
export type WebSocketHooks = { upgrade: (request: Request) => unknown } & Partial<
  Record<'open' | 'message' | 'close' | 'error', Hook>
>

/** crossws's `createWebSocketProxy` (the generated code gives it: the module resolves Nitro's) */
export type CreateWebSocketProxy = (options: {
  target: (peer: PeerLike) => URL
  headers: (peer: PeerLike) => Record<string, string>
}) => Partial<Record<keyof WebSocketHooks, Hook>>

/** The tunnel's module (`nitro/upgrade.ts`), imported on the first WebSocket */
export type LoadUpgrade = () => Promise<{
  createUpgradeListener: (options: { site: SiteRoute; plain: RequestListener }) => {
    (req: IncomingMessage, socket: Duplex, head: Buffer): void
    close: () => void
  }
}>

/** A WebSocket's close code when its server goes away */
const GOING_AWAY = 1001

/** Where crossws (and h3) look for a request's hooks when a middleware made its response again */
const HOOKS = Symbol.for('crossws.hooks')

/** A WebSocket's handshake */
export const isHandshake = (request: Request) =>
  request.method === 'GET' && request.headers.get('upgrade')?.trim().toLowerCase() === 'websocket'

/**
 * What a route answers a handshake with: a `426` that carries the hooks (a server that took it as a plain request
 * sends the `426`), the request carrying them too
 */
export const handshakeAnswer = (request: Request, hooks: WebSocketHooks) => {
  try {
    const carrier = request as unknown as { [HOOKS]?: unknown; context?: { [HOOKS]?: unknown } }
    carrier[HOOKS] = hooks
    if (carrier.context) carrier.context[HOOKS] = hooks
  } catch {
    // A request nothing can be set on: the response alone carries them
  }
  const response = new Response('WebSocket upgrade is required.', { status: 426, headers: { Upgrade: 'websocket' } })
  return Object.assign(response, { crossws: hooks })
}

/** The handshake's headers for the site: the visitor's and the forwarded ones; each connection has its own handshake */
const handshakeHeaders = (request: Pick<Request, 'headers'>, url: URL, address: string | undefined) => {
  const headers = siteRequestHeaders(request, url, address)
  for (const name of ['key', 'version', 'extensions', 'accept']) headers.delete(`sec-websocket-${name}`)
  return headers
}

/** The hooks that pass a site's WebSockets on, and what ends those open when the server stops */
export const siteWebSockets = ({
  site,
  loadUpgrade,
  createWebSocketProxy,
}: {
  site: SiteRoute
  loadUpgrade?: LoadUpgrade
  createWebSocketProxy?: CreateWebSocketProxy
}) => {
  const target = (url: URL) => new URL(url.pathname + url.search, site.origin)
  let tunnel: ReturnType<Awaited<ReturnType<LoadUpgrade>>['createUpgradeListener']> | undefined
  let stopped = false

  const frames = createWebSocketProxy?.({
    target: (peer) => {
      const url = target(new URL(peer.request.url))
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
      return url
    },
    headers: (peer) => {
      const headers = handshakeHeaders(peer.request, new URL(peer.request.url), peer.remoteAddress)
      // crossws offers the site the visitor's subprotocols itself
      headers.delete('sec-websocket-protocol')
      return Object.fromEntries(headers)
    },
  })

  // The visitors' WebSockets crossws's proxy passes on, open now: a server that stops ends them itself (Bun's waits
  // for them up to srvx's deadline)
  const peers = new Set<PeerLike>()
  const end = (peer: PeerLike) => peer.close?.(GOING_AWAY, 'The server is stopping')
  const call = (hook: Hook | undefined, ...args: unknown[]) =>
    (hook as ((...all: unknown[]) => unknown) | undefined)?.(...args)

  const hooks: WebSocketHooks = {
    ...frames,
    ...(frames && {
      open: (peer: PeerLike) => {
        if (stopped) return end(peer)
        peers.add(peer)
        return call(frames.open, peer)
      },
      close: (peer: PeerLike, details: unknown) => {
        peers.delete(peer)
        return call(frames.close, peer, details)
      },
      error: (peer: PeerLike, error: unknown) => {
        peers.delete(peer)
        return call(frames.error, peer, error)
      },
    }),
    upgrade: async (request: HandshakeRequest) => {
      const node = request.runtime?.node
      if (loadUpgrade && node?.upgrade) {
        const { socket, head } = node.upgrade
        // Until the tunnel's module is in: an error (the visitor gone) is no crash
        socket.on('error', () => socket.destroy())
        const { createUpgradeListener } = await loadUpgrade()
        if (!tunnel) {
          tunnel = createUpgradeListener({
            site,
            // Never asked: only a WebSocket to a path of the site's comes here
            plain: (_req, res) => void res.writeHead(404).end(),
          })
          if (stopped) tunnel.close()
        }
        tunnel(node.req, socket, head)
        return { handled: true }
      }
      if ('WebSocketPair' in globalThis) {
        const url = new URL(request.url)
        const headers = handshakeHeaders(request, url, request.ip)
        headers.set('upgrade', 'websocket')
        try {
          // The site's answer as it is: its WebSocket with a 101, or what it answers instead
          return await fetch(target(url), { headers, redirect: 'manual' })
        } catch (error) {
          console.error(`[mariner] proxy GET ${url.pathname}: ${site.origin} did not answer the WebSocket:`, error)
          return new Response(null, { status: 502 })
        }
      }
      if (!frames) return new Response(null, { status: 501 })
      return (frames.upgrade as WebSocketHooks['upgrade'] | undefined)?.(request)
    },
  }
  return {
    hooks,
    /** Ends every WebSocket open here, and refuses later ones: the server is stopping */
    close: () => {
      stopped = true
      tunnel?.close()
      for (const peer of peers) end(peer)
    },
  }
}
