import { describe, it, expect, afterEach, vi } from 'vitest'
import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import WebSocket, { WebSocketServer } from 'ws'
import { SITE, type SiteRoute } from '../proxy/options'
import { toNodeListener } from './node-adapter'
import { toNodeUpgrade } from './node-upgrade'
import { createUpgradeListener, type UpgradeListener } from './upgrade'

// WebSockets through Mariner in front of a site: a real site (`ws`, as a site's live reload or socket.io would answer),
// a `node:http` server with the upgrade listener in front of it, and real clients

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const acceptOf = (key: string) =>
  createHash('sha1')
    .update(key + GUID)
    .digest('base64')

/** A text frame as a server sends it (unmasked, under 126 bytes) */
const serverFrame = (text: string) => Buffer.concat([Buffer.from([0x81, Buffer.byteLength(text)]), Buffer.from(text)])

/** A text frame as a client sends it (masked, under 126 bytes) */
const clientFrame = (text: string) => {
  const mask = randomBytes(4)
  const payload = Buffer.from(text)
  return Buffer.concat([
    Buffer.from([0x81, 0x80 | payload.length]),
    mask,
    Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]!)),
  ])
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
})

const closed = (server: net.Server) =>
  new Promise<void>((resolve) => {
    server.close(() => resolve())
    ;(server as http.Server).closeAllConnections?.()
  })

/** Waits until `check` holds (a second at most) */
const until = async (check: () => boolean) => {
  for (let tries = 0; tries < 100 && !check(); tries++) await new Promise((resolve) => setTimeout(resolve, 10))
  expect(check()).toBe(true)
}

type Handshake = { url: string; headers: http.IncomingHttpHeaders }

/** The site: echoes on any path but `/refused` (a 403 with a body), `/hang` (no answer) and `/greet` */
const startSite = async (at?: string) => {
  const handshakes: Handshake[] = []
  const open = new Set<Duplex>()
  const wss = new WebSocketServer({ noServer: true, perMessageDeflate: true })
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.end(`site ${req.url}`)
  })
  server.on('upgrade', (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    // Open until Mariner lets go: its end (a server's sockets stay half open) or close
    open.add(socket)
    socket.once('end', () => {
      open.delete(socket)
      socket.destroy()
    })
    socket.once('close', () => open.delete(socket))
    socket.on('error', () => {})
    handshakes.push({ url: req.url ?? '', headers: req.headers })
    const pathname = (req.url ?? '').split('?')[0]
    if (pathname === '/refused') {
      socket.end(
        'HTTP/1.1 403 Forbidden\r\nContent-Type: text/plain\r\nX-Reason: closed\r\nContent-Length: 6\r\n\r\nno way',
      )
      return
    }
    if (pathname === '/hang') return
    if (pathname === '/greet') {
      // The switch and a first frame in one write: bytes after the answer's head
      const key = req.headers['sec-websocket-key']!
      socket.write(
        Buffer.concat([
          Buffer.from(
            'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
              `Sec-WebSocket-Accept: ${acceptOf(key)}\r\n\r\n`,
          ),
          serverFrame('hello'),
        ]),
      )
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.on('message', (data, binary) => ws.send(data as Buffer, { binary }))
    })
  })
  await new Promise<void>((resolve) => (at ? server.listen(at, resolve) : server.listen(0, '127.0.0.1', resolve)))
  cleanups.push(async () => {
    for (const socket of open) socket.destroy()
    wss.close()
    await closed(server)
  })
  const port = at ? 0 : (server.address() as AddressInfo).port
  return { server, port, handshakes, open, origin: `http://127.0.0.1:${port}` }
}

/** The site's paths: all but /mfe/ */
const routeTo = (origin: string, socket?: string): SiteRoute => ({
  origin,
  ...(socket !== undefined && { socket }),
  forSite: (href) => !new URL(href).pathname.startsWith('/mfe/'),
})

/** The plain listener: what answers every request that is no tunnel */
const plain: http.RequestListener = (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' })
  res.end(`plain ${req.method} ${req.url}`)
}

/** Mariner's server in front: with `shouldUpgradeCallback` unless `callback: false` (a Node without it) */
const startFront = async (
  site: SiteRoute | undefined,
  { callback = true, timeout }: { callback?: boolean; timeout?: number } = {},
) => {
  const upgrade = createUpgradeListener({ site, plain, ...(timeout !== undefined && { timeout }) })
  const server = http.createServer(callback ? { shouldUpgradeCallback: upgrade.wants } : {}, plain)
  server.on('upgrade', upgrade)
  return listening(server, upgrade)
}

const listening = async (server: http.Server, upgrade: UpgradeListener) => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => {
    upgrade.close()
    await closed(server)
  })
  const port = (server.address() as AddressInfo).port
  return { server, upgrade, port, url: `ws://127.0.0.1:${port}` }
}

const opened = (url: string, options?: WebSocket.ClientOptions) =>
  new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(url, options)
    cleanups.push(() => ws.terminate())
    ws.once('open', () => resolve(ws))
    ws.on('error', reject)
  })

const message = (ws: WebSocket) =>
  new Promise<{ text: string; bytes: Buffer; binary: boolean }>((resolve) =>
    ws.once('message', (data, binary) => {
      const bytes = data as Buffer
      resolve({ text: bytes.toString(), bytes, binary })
    }),
  )

/** A handshake the server answers without switching: its status, headers and body */
const refusal = (url: string) =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const ws = new WebSocket(url)
    cleanups.push(() => ws.terminate())
    ws.on('error', reject)
    ws.once('open', () => reject(new Error('it switched')))
    ws.once('unexpected-response', (request, response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => (body += chunk))
      response.on('end', () => {
        resolve({ status: response.statusCode ?? 0, headers: response.headers, body })
        request.destroy()
      })
    })
  })

/** A request with `Upgrade` that is answered as a plain one */
const plainAnswer = (port: number, pathname: string, headers: http.OutgoingHttpHeaders, method = 'GET') =>
  new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const request = http.request({ host: '127.0.0.1', port, path: pathname, method, headers, agent: false })
    request.on('error', reject)
    request.on('upgrade', () => reject(new Error('it switched')))
    request.on('response', (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => (body += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }))
    })
    request.end(method === 'GET' ? undefined : 'a body')
  })

const WEBSOCKET = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13' }

describe('WebSockets through Mariner in front of a site', () => {
  it('joins the visitor and the site both ways once the site switched', async () => {
    const site = await startSite()
    const front = await startFront(routeTo(site.origin))
    const ws = await opened(`${front.url}/live?room=1`, {
      headers: { Cookie: 'session=abc', 'X-Forwarded-For': '10.0.0.1' },
    })
    ws.send('ping')
    expect((await message(ws)).text).toBe('ping')
    ws.send(Buffer.from([1, 2, 3]))
    const binary = await message(ws)
    expect(binary.binary).toBe(true)
    expect([...binary.bytes]).toEqual([1, 2, 3])
    // More than one read on either side
    const big = 'x'.repeat(2_000_000)
    ws.send(big)
    expect((await message(ws)).text).toBe(big)
    // The site's answer came as it was: its extension negotiated end to end
    expect(ws.extensions).toBe('permessage-deflate')

    const [seen] = site.handshakes
    expect(seen!.url).toBe('/live?room=1')
    expect(seen!.headers).toMatchObject({
      host: `127.0.0.1:${site.port}`,
      connection: 'Upgrade',
      upgrade: 'websocket',
      'sec-websocket-version': '13',
      cookie: 'session=abc',
      'x-forwarded-host': `127.0.0.1:${front.port}`,
      'x-forwarded-proto': 'http',
      'x-forwarded-for': '10.0.0.1, 127.0.0.1',
      'mariner-proxy': '1',
    })
    expect(seen!.headers['sec-websocket-key']).toMatch(/^[A-Za-z0-9+/]{22}==$/)
    expect(seen!.headers['sec-websocket-extensions']).toContain('permessage-deflate')
  })

  it('passes on what the visitor sent after its handshake and what the site sent after its switch', async () => {
    const site = await startSite()
    const front = await startFront(routeTo(site.origin))

    // The site's first frame in the same write as its 101
    // (listened for before it opens: `ws` reads a frame that came with the 101 before an await after `open` resumes)
    const greeted = new WebSocket(`${front.url}/greet`)
    cleanups.push(() => greeted.terminate())
    expect((await message(greeted)).text).toBe('hello')

    // The visitor's first frame in the same write as its handshake: Node gives it as the upgrade's head
    const key = randomBytes(16).toString('base64')
    const socket = net.connect(front.port, '127.0.0.1')
    cleanups.push(() => void socket.destroy())
    let answer = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => (answer = Buffer.concat([answer, chunk])))
    socket.write(
      Buffer.concat([
        Buffer.from(
          `GET /live HTTP/1.1\r\nHost: 127.0.0.1:${front.port}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
            `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${key}\r\n\r\n`,
        ),
        clientFrame('early'),
      ]),
    )
    await until(() => answer.includes(serverFrame('early')))
    const head = answer.subarray(0, answer.indexOf('\r\n\r\n')).toString()
    expect(head).toMatch(/^HTTP\/1\.1 101 Switching Protocols\r\n/)
    expect(head).toContain(`Sec-WebSocket-Accept: ${acceptOf(key)}`)
    expect(answer.subarray(answer.indexOf('\r\n\r\n') + 4)).toEqual(serverFrame('early'))
  })

  it("gives the visitor the site's answer when it does not switch", async () => {
    const site = await startSite()
    const front = await startFront(routeTo(site.origin))
    const refused = await refusal(`${front.url}/refused`)
    expect(refused.status).toBe(403)
    expect(refused.body).toBe('no way')
    expect(refused.headers['x-reason']).toBe('closed')
    expect(refused.headers['content-type']).toBe('text/plain')
    expect(refused.headers.connection).toBe('close')
  })

  it('answers 502 when the site does not answer, and logs it', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    // A port nothing listens on
    const gone = net.createServer()
    await new Promise<void>((resolve) => gone.listen(0, '127.0.0.1', resolve))
    const port = (gone.address() as AddressInfo).port
    await closed(gone)
    const front = await startFront(routeTo(`http://127.0.0.1:${port}`))
    expect((await refusal(`${front.url}/live`)).status).toBe(502)
    expect(error).toHaveBeenCalledWith(
      `[mariner] proxy GET /live: http://127.0.0.1:${port} did not answer the WebSocket:`,
      expect.any(Error),
    )

    // Nor in time
    const site = await startSite()
    const slow = await startFront(routeTo(site.origin), { timeout: 100 })
    expect((await refusal(`${slow.url}/hang`)).status).toBe(502)
    expect(error).toHaveBeenLastCalledWith(
      `[mariner] proxy GET /hang: ${site.origin} did not answer the WebSocket:`,
      expect.objectContaining({ message: 'no answer in 100 ms' }),
    )
    // The site's half of the handshake let go
    await until(() => site.open.size === 0)
  })

  it('lets the site go when the visitor leaves during the handshake', async () => {
    const site = await startSite()
    const front = await startFront(routeTo(site.origin))
    const socket = net.connect(front.port, '127.0.0.1')
    socket.on('error', () => {})
    socket.write(
      `GET /hang HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n` +
        `Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\n\r\n`,
    )
    await until(() => site.open.size === 1)
    socket.destroy()
    await until(() => site.open.size === 0)
  })

  it("answers a request with Upgrade to Mariner's paths, or for another protocol, as the plain request it is", async () => {
    const site = await startSite()
    const front = await startFront(routeTo(site.origin))
    const key = { 'Sec-WebSocket-Key': randomBytes(16).toString('base64') }
    expect((await plainAnswer(front.port, '/mfe/live', { ...WEBSOCKET, ...key })).body).toBe('plain GET /mfe/live')
    expect(
      (await plainAnswer(front.port, '/page', { Connection: 'Upgrade, HTTP2-Settings', Upgrade: 'h2c' })).body,
    ).toBe('plain GET /page')
    expect(site.handshakes).toEqual([])

    // A server in front of no site: every one
    const alone = await startFront(undefined)
    expect((await plainAnswer(alone.port, '/live', { ...WEBSOCKET, ...key })).body).toBe('plain GET /live')
  })

  it('answers them itself where Node has no shouldUpgradeCallback', async () => {
    const site = await startSite()
    // Without the callback Node gives the listener every request with Upgrade
    const front = await startFront(routeTo(site.origin), { callback: false })
    const key = { 'Sec-WebSocket-Key': randomBytes(16).toString('base64') }
    const answer = await plainAnswer(front.port, '/mfe/live', { ...WEBSOCKET, ...key })
    expect(answer.body).toBe('plain GET /mfe/live')
    expect(answer.headers.connection).toBe('close')
    // A body is past reading there
    expect((await plainAnswer(front.port, '/mfe/form', { Connection: 'Upgrade', Upgrade: 'h2c' }, 'POST')).status).toBe(
      400,
    )
    // The site's WebSockets still go there
    const ws = await opened(`${front.url}/live`)
    ws.send('still')
    expect((await message(ws)).text).toBe('still')
  })

  it('ends every tunnel on close and answers later handshakes 503', async () => {
    const site = await startSite()
    const front = await startFront(routeTo(site.origin))
    const ws = await opened(`${front.url}/live`)
    const ended = new Promise<void>((resolve) => ws.once('close', () => resolve()))
    front.upgrade.close()
    await ended
    await until(() => site.open.size === 0)
    const later = await refusal(`${front.url}/live`)
    expect(later.status).toBe(503)
    expect(later.headers['retry-after']).toBe('1')
    // Plain requests go on until the server closes
    expect((await plainAnswer(front.port, '/mfe/x', {})).body).toBe('plain GET /mfe/x')
  })

  it("reaches a site on a Unix socket, with the visitor's host", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mws-'))
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    const socketPath = path.join(dir, 'site.sock')
    const site = await startSite(socketPath)
    const front = await startFront(routeTo(`unix:${socketPath}`, socketPath))
    const ws = await opened(`${front.url}/live`)
    ws.send('over a socket')
    expect((await message(ws)).text).toBe('over a socket')
    expect(site.handshakes[0]!.headers.host).toBe(`127.0.0.1:${front.port}`)
  })

  it('takes only WebSockets to the site’s paths', () => {
    const upgrade = createUpgradeListener({ site: routeTo('http://site.test'), plain })
    const request = (url: string, upgradeHeader?: string) =>
      ({ url, headers: { host: 'mariner.test', upgrade: upgradeHeader }, socket: {} }) as http.IncomingMessage
    expect(upgrade.wants(request('/live', 'websocket'))).toBe(true)
    expect(upgrade.wants(request('/live', 'WebSocket'))).toBe(true)
    expect(upgrade.wants(request('/live', 'h2c, websocket'))).toBe(true)
    expect(upgrade.wants(request('/live', 'h2c'))).toBe(false)
    expect(upgrade.wants(request('/live'))).toBe(false)
    expect(upgrade.wants(request('/mfe/live', 'websocket'))).toBe(false)
    expect(createUpgradeListener({ site: undefined, plain }).wants(request('/live', 'websocket'))).toBe(false)
  })
})

describe('toNodeUpgrade', () => {
  it("tunnels a handler's site WebSockets and leaves the rest to its listener", async () => {
    const site = await startSite()
    const handler = Object.assign(
      async (request: Request) => new Response(`handler ${new URL(request.url).pathname}`),
      {
        [SITE]: routeTo(site.origin),
      },
    )
    const upgrade = toNodeUpgrade(handler)
    const server = http.createServer({ shouldUpgradeCallback: upgrade.wants }, toNodeListener(handler))
    server.on('upgrade', upgrade)
    const front = await listening(server, upgrade)
    const ws = await opened(`${front.url}/live`)
    ws.send('through the handler')
    expect((await message(ws)).text).toBe('through the handler')
    const key = { 'Sec-WebSocket-Key': randomBytes(16).toString('base64') }
    expect((await plainAnswer(front.port, '/mfe/live', { ...WEBSOCKET, ...key })).body).toBe('handler /mfe/live')

    const ended = new Promise<void>((resolve) => ws.once('close', () => resolve()))
    upgrade.close()
    await ended
  })

  it('takes none for a handler in front of no site', () => {
    const upgrade = toNodeUpgrade(async () => new Response('handler'))
    const request = { url: '/live', headers: { host: 'a', upgrade: 'websocket' }, socket: {} } as http.IncomingMessage
    expect(upgrade.wants(request)).toBe(false)
  })
})
