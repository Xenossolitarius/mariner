import type http from 'node:http'
import type { Duplex } from 'node:stream'
import type { Page } from '@playwright/test'
import { WebSocketServer } from 'ws'

/**
 * The WebSocket of the proxy projects' sites (e2e/proxy-entry.ts, e2e/proxy-dev-entry.ts, e2e/nitro-proxy-entry.ts), as a site's live reload or
 * socket.io would answer: `/live` greets with what the site saw of the handshake (JSON: `host`, `forwardedHost`,
 * `proxy` (`Mariner-Proxy`), `cookie`) and echoes each message; a handshake to any other path is refused with a 404
 */
export const siteWebSocket = (server: http.Server) => {
  const sockets = new WebSocketServer({ noServer: true })
  server.on('upgrade', (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    socket.on('error', () => socket.destroy())
    if (new URL(request.url ?? '/', 'http://site').pathname !== '/live') {
      socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')
      return
    }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      ws.send(
        JSON.stringify({
          host: request.headers.host,
          forwardedHost: request.headers['x-forwarded-host'],
          proxy: request.headers['mariner-proxy'],
          cookie: request.headers.cookie ?? '',
        }),
      )
      ws.on('message', (data) => ws.send((data as Buffer).toString())) // a Buffer: ws's default binaryType
    })
  })
  return {
    /** Ends every WebSocket open (the server's close waits for them) */
    close: () => {
      for (const ws of sockets.clients) ws.terminate()
      sockets.close()
    },
  }
}

/** What the page's WebSocket got: the site's greeting and the echo of `ping`, or how it closed when it never opened */
export type Talk = { greeting?: Record<string, string>; echo?: string; closed?: number }

/** In the page: a WebSocket to `url` (the browser's own, with the page's cookies), greeted, then `ping` echoed */
export const talk = (page: Page, url: string) =>
  page.evaluate(
    (url) =>
      new Promise<Talk>((resolve) => {
        const socket = new WebSocket(url)
        const messages: string[] = []
        socket.onmessage = (event) => {
          messages.push(String(event.data))
          if (messages.length === 1) {
            socket.send('ping')
            return
          }
          resolve({ greeting: JSON.parse(messages[0]!) as Record<string, string>, echo: messages[1]! })
          socket.close()
        }
        socket.onclose = (event) => resolve({ closed: event.code })
      }),
    url,
  )
