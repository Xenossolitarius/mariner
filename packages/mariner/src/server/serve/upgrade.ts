import http from 'node:http'
import https from 'node:https'
import type { Socket } from 'node:net'
import type { Duplex } from 'node:stream'
import { HOP_BY_HOP, PROXY_HEADER, type SiteRoute } from '../proxy/options'
import { upgradeWanted, urlOf } from './node-adapter'

// WebSockets through Mariner in front of a site (`sail serve --proxy`, `sail dev --proxy`, `toNodeUpgrade`;
// experimental). fetch has no upgrade, so a WebSocket's handshake to a path of the site's goes there with Node's own
// client (`node:http`, `node:https`, or the site's Unix socket), and once the site switched protocols the visitor's
// connection and the site's are joined both ways: a tunnel, Mariner reads none of the frames. What the site answers in
// place of a switch (a 401, a 404) goes back to the visitor as it came. Any other request with `Upgrade` (a path of
// Mariner's, or another protocol such as h2c) is the plain request it also is: the server's `shouldUpgradeCallback`
// (`wants`) leaves it to Node, and where Node has no such callback this listener answers it through the plain listener

/** How long the site has to answer a WebSocket's handshake, in ms; then the visitor gets a 502 */
export const UPGRADE_TIMEOUT = 30_000

/** A server's `upgrade` listener, with what tells which requests it takes and what ends its tunnels */
export type UpgradeListener = {
  (req: http.IncomingMessage, socket: Duplex, head: Buffer): void
  /**
   * Whether a request with `Upgrade` is one this listener takes: a WebSocket to a path of the site's. As the server's
   * `shouldUpgradeCallback`, Node answers every other one as the plain request it also is
   */
  wants: (req: http.IncomingMessage) => boolean
  /** Ends every tunnel and handshake open, and answers later handshakes 503: the server is stopping */
  close: () => void
}

/** The names a message's `Connection` lists, with the hop-by-hop ones: never sent on */
const dropped = (connection: string | undefined) => {
  const names = new Set<string>(HOP_BY_HOP)
  for (const name of connection?.split(',') ?? []) if (name.trim()) names.add(name.trim().toLowerCase())
  return names
}

/** The headers of the handshake for the site, as Node's client takes them (a flat list, in the visitor's order) */
const siteHeaders = (req: http.IncomingMessage, host: string, visitor: URL) => {
  const drop = dropped(req.headers.connection)
  const raw = req.rawHeaders
  const headers: string[] = ['Host', host]
  const forwardedFor: string[] = []
  let forwardedHost = false
  let forwardedProto = false
  for (let index = 0; index < raw.length; index += 2) {
    const name = raw[index]!
    const value = raw[index + 1]!
    const lower = name.toLowerCase()
    if (drop.has(lower) || lower === 'host' || lower === PROXY_HEADER) continue
    if (lower === 'x-forwarded-for') {
      forwardedFor.push(value)
      continue
    }
    if (lower === 'x-forwarded-host') forwardedHost = true
    if (lower === 'x-forwarded-proto') forwardedProto = true
    headers.push(name, value)
  }
  // As the proxy's pages: the host and protocol the visitor asked, unless something in front set them, its address
  if (!forwardedHost) headers.push('X-Forwarded-Host', visitor.host)
  if (!forwardedProto) headers.push('X-Forwarded-Proto', visitor.protocol.slice(0, -1))
  const address = req.socket?.remoteAddress
  if (address) forwardedFor.push(address)
  if (forwardedFor.length > 0) headers.push('X-Forwarded-For', forwardedFor.join(', '))
  headers.push('Connection', 'Upgrade', 'Upgrade', req.headers.upgrade ?? 'websocket', 'Mariner-Proxy', '1')
  return headers
}

/** A response on the upgrade's socket (Node's own writer: its framing, `Connection: close`), the socket ended after */
const responseOn = (req: http.IncomingMessage, socket: Duplex) => {
  const res = new http.ServerResponse(req)
  res.shouldKeepAlive = false
  res.assignSocket(socket as Socket)
  res.once('finish', () => {
    res.detachSocket(socket as Socket)
    socket.end()
  })
  return res
}

/** Mariner's own short answer on the upgrade's socket */
const answer = (req: http.IncomingMessage, socket: Duplex, status: number, headers: string[] = []) => {
  if (socket.destroyed) return
  responseOn(req, socket)
    .writeHead(status, [...headers, 'Content-Length', '0'])
    .end()
}

/**
 * The `upgrade` listener of a server in front of `site` (undefined: none, every request with `Upgrade` answered as a
 * plain one): `plain` is the server's request listener. `label` names its log lines, `timeout` is the site's time to
 * answer a handshake (ms)
 */
export const createUpgradeListener = ({
  site,
  plain,
  label = 'proxy',
  timeout = UPGRADE_TIMEOUT,
}: {
  site: SiteRoute | undefined
  plain: http.RequestListener
  label?: string
  timeout?: number
}): UpgradeListener => {
  /** What ends each handshake and tunnel open */
  const open = new Set<() => void>()
  let closed = false
  const wants = (req: http.IncomingMessage) => upgradeWanted(site, req)

  const forward = (req: http.IncomingMessage, socket: Duplex, head: Buffer, site: SiteRoute) => {
    const visitor = new URL(urlOf(req))
    const origin = site.socket === undefined ? new URL(site.origin) : undefined
    const secure = origin?.protocol === 'https:'
    const outgoing = (secure ? https : http).request({
      method: req.method ?? 'GET',
      path: visitor.pathname + visitor.search,
      // On a socket the site gets the visitor's host, as the proxy's pages do
      headers: siteHeaders(req, origin?.host ?? visitor.host, visitor),
      // Its own connection: an upgraded one never goes back to a pool
      agent: false,
      ...(origin
        ? { hostname: origin.hostname.replace(/^\[(.*)\]$/, '$1'), port: origin.port || (secure ? 443 : 80) }
        : { socketPath: site.socket }),
    })
    let settled = false
    const end = () => {
      open.delete(end)
      outgoing.destroy()
      socket.destroy()
    }
    open.add(end)
    const fail = (error: Error) => {
      if (settled) return
      settled = true
      open.delete(end)
      outgoing.destroy()
      if (socket.destroyed) return
      console.error(
        `[mariner] ${label} ${req.method} ${visitor.pathname}: ${site.origin} did not answer the WebSocket:`,
        error,
      )
      answer(req, socket, 502)
    }
    // The visitor gone before the site answered (its end too: a server's sockets stay half open), the handshake dropped
    const gone = () => {
      if (settled) return
      settled = true
      end()
    }
    socket.once('end', gone)
    socket.once('close', gone)
    outgoing.setTimeout(timeout, () => fail(new Error(`no answer in ${timeout} ms`)))
    outgoing.on('error', fail)
    // The site refused the switch: its answer (a 401, a 404, a page) goes back as it came, then the connection ends
    outgoing.on('response', (refusal) => {
      settled = true
      open.delete(end)
      outgoing.setTimeout(0)
      if (socket.destroyed) {
        refusal.destroy()
        return
      }
      const drop = dropped(refusal.headers.connection)
      const headers: string[] = []
      const raw = refusal.rawHeaders
      for (let index = 0; index < raw.length; index += 2) {
        if (!drop.has(raw[index]!.toLowerCase())) headers.push(raw[index]!, raw[index + 1]!)
      }
      const res = responseOn(req, socket)
      res.writeHead(refusal.statusCode ?? 502, refusal.statusMessage, headers)
      refusal.on('error', () => socket.destroy())
      refusal.pipe(res)
    })
    // The site switched: its answer's head to the visitor as it came, then both ways as the bytes come
    outgoing.on('upgrade', (switched, upstream, upstreamHead) => {
      settled = true
      open.delete(end)
      if (closed || socket.destroyed) {
        upstream.destroy()
        socket.destroy()
        return
      }
      let lines = `HTTP/1.1 ${switched.statusCode} ${switched.statusMessage}\r\n`
      const raw = switched.rawHeaders
      for (let index = 0; index < raw.length; index += 2) lines += `${raw[index]}: ${raw[index + 1]}\r\n`
      socket.write(`${lines}\r\n`)
      if (upstreamHead.length > 0) socket.write(upstreamHead)
      if (head.length > 0) upstream.write(head)
      upstream.setTimeout(0)
      upstream.setNoDelay(true)
      ;(socket as Partial<Socket>).setNoDelay?.(true)
      ;(socket as Partial<Socket>).setTimeout?.(0)
      const close = () => {
        open.delete(close)
        socket.destroy()
        upstream.destroy()
      }
      open.add(close)
      upstream.on('error', close)
      socket.on('error', close)
      upstream.on('close', close)
      socket.on('close', close)
      upstream.pipe(socket)
      socket.pipe(upstream)
    })
    outgoing.end()
  }

  const listener = (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    // Node leaves an upgrade's socket to its listener: an error (the visitor gone) is no crash
    socket.on('error', () => socket.destroy())
    if (site && wants(req)) {
      if (closed) answer(req, socket, 503, ['Retry-After', '1'])
      else forward(req, socket, head, site)
      return
    }
    // A plain request (a Node without `shouldUpgradeCallback` hands this listener every one with `Upgrade`): answered
    // by the server's listener, the connection closed after. A body is past reading here (Node parsed none)
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      answer(req, socket, 400)
      return
    }
    plain(req, responseOn(req, socket))
  }

  return Object.assign(listener, {
    wants,
    close: () => {
      closed = true
      for (const end of [...open]) end()
    },
  })
}
