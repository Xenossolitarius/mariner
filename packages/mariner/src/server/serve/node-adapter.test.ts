import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { bytesResponse } from './bytes-response'
import { headerName, toNodeListener, type FetchHandler } from './node-adapter'
import { createServeServer, listening, stopServer } from './serve'

// Through node:http for real: the adapter alone, then `sail serve` (the handler behind it)

type Answer = { status: number; raw: string[]; headers: http.IncomingHttpHeaders; body: string }

/** One request, the path sent as it is (no URL normalized on the way): status, raw headers, body */
const call = (port: number, pathname: string, options: http.RequestOptions = {}, body?: string | Buffer) =>
  new Promise<Answer>((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', path: pathname, ...options }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          raw: res.rawHeaders,
          headers: res.headers,
          body: Buffer.concat(chunks).toString(),
        }),
      )
    })
    req.on('error', reject)
    req.end(body)
  })

const listen = async (server: http.Server) => {
  if (!server.listening) await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return (server.address() as AddressInfo).port
}

const close = (server: http.Server) =>
  new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })

describe('headerName', () => {
  it('spells a header as Node sends the ones set by name', () => {
    expect(headerName('access-control-allow-origin')).toBe('Access-Control-Allow-Origin')
    expect(headerName('etag')).toBe('ETag')
    expect(headerName('set-cookie')).toBe('Set-Cookie')
    expect(headerName('vary')).toBe('Vary')
  })
})

describe('toNodeListener', () => {
  let server: http.Server
  let port: number
  let seen: Request | undefined
  let cancelled = false
  /** `/hold`: whether its signal aborted; `/late`: its signal, first read after the client left */
  let held: Promise<boolean> | undefined
  let late: Promise<AbortSignal> | undefined
  const handler: FetchHandler = async (request) => {
    seen = request
    const { pathname } = new URL(request.url)
    if (pathname === '/cookies') {
      const headers = new Headers({ 'Content-Type': 'text/plain', ETag: '"abc"' })
      headers.append('Set-Cookie', 'a=1; Path=/')
      headers.append('Set-Cookie', 'b=2; Path=/; HttpOnly')
      return new Response('two cookies', { headers })
    }
    if (pathname === '/stream') {
      let i = 0
      const body = new ReadableStream<Uint8Array>({
        pull: async (controller) => {
          await new Promise((resolve) => setTimeout(resolve, 5))
          if (i === 3) controller.close()
          else controller.enqueue(new TextEncoder().encode(`chunk${i++};`))
        },
      })
      return new Response(body, { headers: { 'Content-Type': 'text/plain' } })
    }
    if (pathname === '/forever') {
      const body = new ReadableStream<Uint8Array>({
        start: (controller) => controller.enqueue(new TextEncoder().encode('data: hello\n\n')),
        cancel: () => {
          cancelled = true
        },
      })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    }
    if (pathname === '/hold') {
      const { signal } = request
      held = new Promise((resolve) => {
        signal.addEventListener('abort', () => resolve(true), { once: true })
        setTimeout(() => resolve(false), 1000)
      })
      await held
      return new Response('held')
    }
    if (pathname === '/late') {
      late = new Promise((resolve) => setTimeout(() => resolve(request.signal), 100))
      await late
      return new Response('late')
    }
    if (pathname === '/used') {
      const before = request.bodyUsed
      const text = await request.text()
      return new Response(`${before} ${request.bodyUsed} ${text}`)
    }
    if (pathname === '/echo') {
      const text = await request.text()
      return new Response(`${request.method} ${text.length} ${text.slice(0, 20)}`, {
        headers: { 'Content-Type': 'text/plain' },
      })
    }
    if (pathname === '/limited') {
      // Reads the first chunk only, then refuses the rest (as the render endpoint does past its limit)
      const reader = request.body!.getReader()
      await reader.read()
      await reader.cancel()
      return new Response('too large', { status: 413 })
    }
    if (pathname === '/held') return bytesResponse('héllo bytes', { headers: { 'Content-Type': 'text/plain' } })
    if (pathname === '/held-sized') {
      return bytesResponse('sized', { headers: { 'Content-Type': 'text/plain', 'Content-Length': '5' } })
    }
    if (pathname === '/held-read') {
      const response = bytesResponse('read already', { headers: { 'Content-Type': 'text/plain' } })
      await response.text()
      return response
    }
    if (pathname === '/held-wrapped') {
      const response = bytesResponse('wrapped', { headers: { 'Content-Type': 'text/plain' } })
      return new Response(response.body, response)
    }
    if (pathname === '/not-modified') return new Response(null, { status: 304, headers: { ETag: '"abc"' } })
    if (pathname === '/throws') throw new Error('boom')
    return new Response('body', { headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'no-cache' } })
  }

  beforeAll(async () => {
    server = http.createServer(toNodeListener(handler))
    port = await listen(server)
  })

  afterAll(async () => {
    await close(server)
  })

  it('writes the status and headers with their usual spelling, every Set-Cookie on its own', async () => {
    const answer = await call(port, '/cookies')
    expect(answer.status).toBe(200)
    expect(answer.body).toBe('two cookies')
    const names = answer.raw.filter((_, i) => i % 2 === 0)
    expect(names).toEqual(expect.arrayContaining(['Content-Type', 'ETag', 'Set-Cookie']))
    expect(answer.headers['set-cookie']).toEqual(['a=1; Path=/', 'b=2; Path=/; HttpOnly'])
  })

  it('streams a body as it comes, chunked', async () => {
    const answer = await call(port, '/stream')
    expect(answer.body).toBe('chunk0;chunk1;chunk2;')
    expect(answer.headers['transfer-encoding']).toBe('chunked')
  })

  it('writes the bytes a bytesResponse holds at once, with their length, not chunked', async () => {
    const held = await call(port, '/held')
    expect(held.body).toBe('héllo bytes')
    expect(held.headers['content-length']).toBe(String(Buffer.byteLength('héllo bytes')))
    expect(held.headers['transfer-encoding']).toBeUndefined()
    expect(held.raw.filter((_, i) => i % 2 === 0)).toContain('Content-Length')
    // A length the response says itself is the one sent, once
    const sized = await call(port, '/held-sized')
    expect(sized.body).toBe('sized')
    expect(sized.raw.filter((value) => value.toLowerCase() === 'content-length')).toHaveLength(1)
    // A body the handler read is not sent again from the bytes (a 500, as for a handler that throws); a response made
    // over the body streams it
    const read = await call(port, '/held-read')
    expect(read.status).toBe(500)
    expect(read.body).toBe('')
    const wrapped = await call(port, '/held-wrapped')
    expect(wrapped.body).toBe('wrapped')
    expect(wrapped.headers['transfer-encoding']).toBe('chunked')
    const head = await call(port, '/held', { method: 'HEAD' })
    expect(head.body).toBe('')
  })

  it('answers HEAD and 304 without a body', async () => {
    const head = await call(port, '/plain', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.body).toBe('')
    expect(head.headers['cache-control']).toBe('no-cache')
    const notModified = await call(port, '/not-modified')
    expect(notModified.status).toBe(304)
    expect(notModified.body).toBe('')
  })

  it('gives the handler the URL from the Host header and the headers as Node joined them', async () => {
    await call(port, '/plain?x=1', { headers: { Host: 'example.test:8080', Cookie: 'a=1', 'X-Custom': 'yes' } })
    expect(seen!.url).toBe('http://example.test:8080/plain?x=1')
    expect(seen!.headers.get('cookie')).toBe('a=1')
    expect(seen!.headers.get('x-custom')).toBe('yes')
  })

  it("gives a Request read from Node's as the handler asks, as fetch's Request has it", async () => {
    await call(port, '/plain?x=1', { headers: { Host: 'example.test', Cookie: 'a=1', 'X-B': 'two', 'X-A': 'one' } })
    const request = seen!
    expect(request).toBeInstanceOf(Request)
    expect(Object.prototype.toString.call(request)).toBe('[object Request]')
    expect(request.method).toBe('GET')
    expect(request.headers).toBeInstanceOf(Headers)
    expect(request.headers.get('X-A')).toBe('one')
    expect(request.headers.has('x-b')).toBe(true)
    // Names Object.prototype has are no headers
    expect(request.headers.get('constructor')).toBeNull()
    expect(request.headers.has('toString')).toBe(false)
    expect(request.signal.aborted).toBe(false)
    expect(request.body).toBeNull()
    expect(request.bodyUsed).toBe(false)
    // Taken as a RequestInit: fetch's Request for the same, member for member
    const real = new Request(request.url, request)
    expect([...request.headers]).toEqual([...real.headers])
    expect([...request.headers.keys()]).toEqual([...real.headers.keys()])
    const members = ['cache', 'credentials', 'destination', 'integrity', 'keepalive', 'mode', 'redirect', 'referrer']
    for (const key of [...members, 'referrerPolicy', 'isHistoryNavigation', 'isReloadNavigation', 'duplex']) {
      expect((request as unknown as Record<string, unknown>)[key], key).toEqual(
        (real as unknown as Record<string, unknown>)[key],
      )
    }
    const forEach: string[] = []
    request.headers.forEach((value, name) => forEach.push(`${name}=${value}`))
    expect(forEach).toEqual([...real.headers].map(([name, value]) => `${name}=${value}`))
    // A change makes fetch's Headers, which it reads from then on; clone() is fetch's Request
    request.headers.set('x-a', 'changed')
    expect(request.headers.get('x-a')).toBe('changed')
    expect(request.headers.get('x-b')).toBe('two')
    const clone = request.clone()
    expect(clone.headers.get('x-a')).toBe('changed')
    expect(clone.url).toBe('http://example.test/plain?x=1')
  })

  it("reads a body for the handler and says it was used; a Host fetch's Request refuses gives localhost", async () => {
    expect((await call(port, '/used', { method: 'POST' }, 'sent')).body).toBe('false true sent')
    await call(port, '/plain', { headers: { Host: 'user:secret@example.test' } })
    expect(seen!.url).toBe('http://localhost/plain')
  })

  it('aborts the signal when the client goes away, also one the handler reads only after it left', async () => {
    const leave = (path: string) =>
      new Promise<void>((resolve) => {
        const req = http.request({ port, host: '127.0.0.1', path })
        req.on('error', () => {})
        req.end()
        setTimeout(() => {
          req.destroy()
          resolve()
        }, 30)
      })
    await leave('/hold')
    expect(await held).toBe(true)
    await leave('/late')
    expect((await late)!.aborted).toBe(true)
  })

  it('passes a POST body through as a stream the handler reads, and none for GET', async () => {
    expect((await call(port, '/echo', { method: 'POST' }, '{"islands":[]}')).body).toBe('POST 14 {"islands":[]}')
    // A body larger than a socket read, in chunks
    const large = 'x'.repeat(3 * 1024 * 1024)
    expect((await call(port, '/echo', { method: 'POST' }, large)).body).toBe(`POST ${large.length} ${'x'.repeat(20)}`)
    expect((await call(port, '/echo', { method: 'PUT' }, 'put')).body).toBe('PUT 3 put')
    expect((await call(port, '/echo', { method: 'POST' })).body).toBe('POST 0 ')
    expect((await call(port, '/echo')).body).toBe('GET 0 ')
    expect(seen!.body).toBeNull()
  })

  it('lets a body the handler stops reading flow away, and the connection goes on', async () => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    try {
      const refused = await call(port, '/limited', { method: 'POST', agent }, 'y'.repeat(4 * 1024 * 1024))
      expect(refused.status).toBe(413)
      expect(refused.body).toBe('too large')
      const next = await call(port, '/echo', { method: 'POST', agent }, 'after')
      expect(next.body).toBe('POST 5 after')
    } finally {
      agent.destroy()
    }
  })

  it('cancels the body when the client goes away', async () => {
    cancelled = false
    await new Promise<void>((resolve) => {
      const req = http.request({ port, host: '127.0.0.1', path: '/forever' }, (res) => {
        res.once('data', () => {
          req.destroy()
          resolve()
        })
      })
      req.end()
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(cancelled).toBe(true)
  })

  it('answers 500 when the handler throws, and 405 for a method fetch has no Request for', async () => {
    const errors: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => errors.push(args)
    try {
      expect((await call(port, '/throws')).status).toBe(500)
    } finally {
      console.error = original
    }
    expect(errors).toHaveLength(1)
    expect((await call(port, '/plain', { method: 'TRACE' })).status).toBe(405)
  })
})

describe('sail serve over node:http', () => {
  let root: string
  let server: http.Server
  let port: number
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), content)
  }

  beforeAll(async () => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-serve-http-')))
    write('secret.txt', 'top secret')
    write('dist/app1/navigator.js', 'export const navigator = {}\n')
    write('dist/app1/chunk-Ab12.js', 'export {}\n')
    write(
      'dist/app1/mariner-manifest.json',
      JSON.stringify({ entry: 'navigator.js', files: ['chunk-Ab12.js'], exports: ['navigator'], cargo: 'runtime' }),
    )
    write('dist/app1/cargo.js', 'export const cargo = async () => ({ served: "over http" })\n')
    const created = createServeServer({
      distDir: path.join(root, 'dist'),
      rootBase: '',
      port: 0,
      hostname: '127.0.0.1',
    })
    server = created.server
    port = await listen(server)
  })

  afterAll(async () => {
    await close(server)
    fs.rmSync(root, { recursive: true, force: true })
  })

  it('serves navigator.js with its headers spelled as before, and a 304 for the tag the browser has', async () => {
    const answer = await call(port, '/app1/navigator.js', { headers: { Origin: 'http://localhost:4174' } })
    expect(answer.status).toBe(200)
    expect(answer.body).toBe('export const navigator = {}\n')
    const names = answer.raw.filter((_, i) => i % 2 === 0)
    expect(names).toEqual(
      expect.arrayContaining([
        'Access-Control-Allow-Origin',
        'Access-Control-Allow-Credentials',
        'Vary',
        'Content-Type',
        'Cache-Control',
        'ETag',
      ]),
    )
    expect(answer.headers).toMatchObject({
      'access-control-allow-origin': 'http://localhost:4174',
      'access-control-allow-credentials': 'true',
      vary: 'Origin, Cookie, Mariner-Release',
      'cache-control': 'no-cache',
      'content-type': 'application/javascript; charset=utf-8',
    })
    const again = await call(port, '/app1/navigator.js', { headers: { 'If-None-Match': answer.headers.etag! } })
    expect(again.status).toBe(304)
    expect(again.body).toBe('')
    expect((await call(port, '/app1/chunk-Ab12.js')).headers['cache-control']).toBe(
      'public, max-age=31536000, immutable',
    )
  })

  it('runs runtime cargo per request, never cached', async () => {
    const answer = await call(port, '/app1/cargo-data.js')
    expect(answer.body).toBe('export default {"served":"over http"};\n')
    expect(answer.headers['cache-control']).toBe('no-store')
  })

  it('never serves a file outside dist, whatever the raw path says', async () => {
    for (const raw of [
      '/app1/../../secret.txt',
      '/../secret.txt',
      '/app1/%2e%2e/%2e%2e/secret.txt',
      '/..%2fsecret.txt',
    ]) {
      const answer = await call(port, raw)
      expect(answer.status, raw).toBe(404)
      expect(answer.body, raw).not.toContain('top secret')
    }
  })

  it('answers a preflight, refuses other methods, and HEAD has no body', async () => {
    const preflight = await call(port, '/app1/navigator.js', {
      method: 'OPTIONS',
      headers: { Origin: 'https://www.example.com', 'Access-Control-Request-Headers': 'mariner-release' },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers['access-control-allow-headers']).toBe('mariner-release')
    expect(preflight.headers['access-control-max-age']).toBe('600')
    expect((await call(port, '/app1/navigator.js', { method: 'POST' })).status).toBe(405)
    const head = await call(port, '/app1/navigator.js', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.body).toBe('')
    expect(head.headers.etag).toMatch(/^"[\w-]{8}"$/)
  })
})

describe.skipIf(process.platform === 'win32')('sail serve on a Unix socket', () => {
  let root: string
  beforeAll(() => {
    root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'msv-')))
    fs.mkdirSync(path.join(root, 'dist/app1'), { recursive: true })
    fs.writeFileSync(path.join(root, 'dist/app1/navigator.js'), 'export const navigator = {}\n')
  })
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

  it('answers on the socket and the port alike, one handler; the stop closes both and removes the file', async () => {
    const socketPath = path.join(root, 'both.sock')
    const { server, servers, handler } = createServeServer({
      distDir: path.join(root, 'dist'),
      rootBase: '',
      port: 0,
      hostname: '127.0.0.1',
      socket: { path: socketPath, mode: 0o600 },
    })
    await listening(servers)
    expect(servers).toHaveLength(2)
    expect(server).toBe(servers[0])
    const port = (server.address() as AddressInfo).port
    expect(fs.lstatSync(socketPath).mode & 0o777).toBe(0o600)
    const overSocket = await call(0, '/app1/navigator.js', { socketPath, headers: { Host: 'localhost' } })
    const overPort = await call(port, '/app1/navigator.js')
    expect(overSocket.status).toBe(200)
    expect(overSocket.body).toBe(overPort.body)
    expect(overSocket.headers.etag).toBe(overPort.headers.etag)
    await stopServer(servers, handler)
    expect(servers.every((one) => !one.listening)).toBe(true)
    expect(fs.existsSync(socketPath)).toBe(false)
  })

  it('listens on the socket alone without a port', async () => {
    const socketPath = path.join(root, 'alone.sock')
    const { servers, handler } = createServeServer({
      distDir: path.join(root, 'dist'),
      rootBase: 'mfe',
      hostname: 'localhost',
      socket: { path: socketPath },
    })
    await listening(servers)
    expect(servers).toHaveLength(1)
    expect(servers[0]!.address()).toBe(socketPath)
    expect(fs.lstatSync(socketPath).mode & 0o777).toBe(0o660)
    const health = await call(0, '/mfe/_mariner/health', { socketPath, headers: { Host: 'localhost' } })
    expect(health.status).toBe(200)
    expect(JSON.parse(health.body)).toEqual({ status: 'ok' })
    await stopServer(servers, handler)
    expect(fs.existsSync(socketPath)).toBe(false)
  })

  it('needs a port, a socket or both', () => {
    expect(() => createServeServer({ distDir: path.join(root, 'dist'), rootBase: '', hostname: 'localhost' })).toThrow(
      'a port, a socket, or both',
    )
  })
})
