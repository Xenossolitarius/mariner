import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo, Socket } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { nodeFetch, nodeSocketFetch } from './node-fetch'

// The proxy's client on Node against a real site: what fetch would give the proxy, over undici's request()

type Seen = { method: string; url: string; raw: string[]; body: string; socket: Socket }

const page = '<!doctype html><title>Café</title>' + '<p>Some text of the page.</p>'.repeat(400)

let site: http.Server
let origin: string
const seen: Seen[] = []
/** Per path, how the site answers */
const answers: Record<string, (req: http.IncomingMessage, res: http.ServerResponse) => void> = {
  '/page': (_req, res) => {
    res.writeHead(200, 'Fine', [
      ['Content-Type', 'text/html; charset=utf-8'],
      ['Set-Cookie', 'a=1; Path=/'],
      ['Set-Cookie', 'b=2; Path=/'],
      ['X-Many', 'one'],
      ['X-Many', 'two'],
    ])
    res.end(page)
  },
  '/gone': (_req, res) => {
    res.writeHead(302, { Location: '/page' })
    res.end('moved')
  },
  '/empty': (_req, res) => {
    res.writeHead(204, { 'X-Empty': 'yes' })
    res.end()
  },
  '/echo': (req, res) => {
    res.writeHead(201, { 'Content-Type': 'text/plain' })
    res.end(seen.at(-1)!.body)
  },
  '/slow': (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain' })
    res.write('first')
    // The rest never comes: the test aborts or cancels
  },
  '/big': (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' })
    res.end(Buffer.alloc(1_000_000, 7))
  },
}
for (const [coding, encode] of [
  ['gzip', (bytes: Buffer) => zlib.gzipSync(bytes)],
  ['x-gzip', (bytes: Buffer) => zlib.gzipSync(bytes)],
  ['br', (bytes: Buffer) => zlib.brotliCompressSync(bytes)],
  ['deflate', (bytes: Buffer) => zlib.deflateSync(bytes)],
  ['zstd', (bytes: Buffer) => zlib.zstdCompressSync(bytes)],
  ['gzip, br', (bytes: Buffer) => zlib.brotliCompressSync(zlib.gzipSync(bytes))],
  ['gzip, identity', (bytes: Buffer) => zlib.gzipSync(bytes)],
] as const) {
  answers[`/coded/${encodeURIComponent(coding)}`] = (_req, res) => {
    const body = encode(Buffer.from(page))
    res.writeHead(200, {
      'Content-Type': 'text/html',
      'Content-Encoding': coding,
      'Content-Length': body.byteLength,
    })
    res.end(body)
  }
}

beforeAll(async () => {
  site = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => {
      seen.push({
        method: req.method!,
        url: req.url!,
        raw: req.rawHeaders,
        body: Buffer.concat(chunks).toString(),
        socket: req.socket,
      })
      const answer = answers[new URL(req.url!, 'http://site').pathname]
      if (answer) answer(req, res)
      else res.writeHead(404).end('none')
    })
  })
  site.keepAliveTimeout = 60_000
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
})

afterAll(async () => {
  site.closeAllConnections()
  await new Promise((resolve) => site.close(resolve))
})

const headerOf = (raw: string[], name: string) => raw.filter((_, at) => at % 2 === 1 && raw[at - 1] === name)

describe('nodeFetch', () => {
  it('answers as fetch would: status, every header line, the body (no status text: the status says it)', async () => {
    const response = await nodeFetch(
      new Request(`${origin}/page?q=1`, {
        headers: [
          ['Accept', 'text/html'],
          ['X-Forwarded-For', '10.0.0.1'],
        ],
      }),
    )
    expect(response.status).toBe(200)
    expect(response.statusText).toBe('')
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.getSetCookie()).toEqual(['a=1; Path=/', 'b=2; Path=/'])
    expect(response.headers.get('x-many')).toBe('one, two')
    const reader = response.body!.getReader()
    const chunks: Uint8Array[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      expect(Object.getPrototypeOf(value)).toBe(Uint8Array.prototype)
      chunks.push(value)
    }
    expect(Buffer.concat(chunks).toString()).toBe(page)

    const asked = seen.at(-1)!
    expect(asked).toMatchObject({ method: 'GET', url: '/page?q=1' })
    expect(headerOf(asked.raw, 'host')).toEqual([new URL(origin).host])
    expect(headerOf(asked.raw, 'accept')).toEqual(['text/html'])
    expect(headerOf(asked.raw, 'x-forwarded-for')).toEqual(['10.0.0.1'])
  })

  it('keeps its connections for the next requests', async () => {
    await (await nodeFetch(new Request(`${origin}/page`))).arrayBuffer()
    let opened = 0
    const count = () => opened++
    site.on('connection', count)
    for (let i = 0; i < 5; i++) await (await nodeFetch(new Request(`${origin}/page`))).arrayBuffer()
    site.off('connection', count)
    // One after another: the connections already open are enough
    expect(opened).toBe(0)
  })

  it('leaves redirects to the caller, and has no body for HEAD, 204 and 304', async () => {
    const moved = await nodeFetch(new Request(`${origin}/gone`, { redirect: 'manual' }))
    expect(moved.status).toBe(302)
    expect(moved.headers.get('location')).toBe('/page')
    expect(await moved.text()).toBe('moved')

    const empty = await nodeFetch(new Request(`${origin}/empty`))
    expect(empty.status).toBe(204)
    expect(empty.body).toBeNull()
    expect(empty.headers.get('x-empty')).toBe('yes')

    const head = await nodeFetch(new Request(`${origin}/page`, { method: 'HEAD' }))
    expect(head.status).toBe(200)
    expect(head.body).toBeNull()
    expect(head.headers.getSetCookie()).toHaveLength(2)
  })

  it("streams a request's body, chunked unless it says its length", async () => {
    const parts = ['one ', 'two ', 'three']
    const streamed = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        const part = parts.shift()
        if (part === undefined) controller.close()
        else controller.enqueue(new TextEncoder().encode(part))
      },
    })
    const response = await nodeFetch(
      new Request(`${origin}/echo`, { method: 'POST', body: streamed, duplex: 'half' } as RequestInit),
    )
    expect(response.status).toBe(201)
    expect(await response.text()).toBe('one two three')
    expect(headerOf(seen.at(-1)!.raw, 'transfer-encoding')).toEqual(['chunked'])

    const sized = await nodeFetch(
      new Request(`${origin}/echo`, {
        method: 'PUT',
        headers: { 'Content-Length': '5' },
        body: new Blob(['sized']).stream(),
        duplex: 'half',
      } as RequestInit),
    )
    expect(await sized.text()).toBe('sized')
    expect(seen.at(-1)!.method).toBe('PUT')
    expect(headerOf(seen.at(-1)!.raw, 'content-length')).toEqual(['5'])
    expect(headerOf(seen.at(-1)!.raw, 'transfer-encoding')).toEqual([])
  })

  it('decodes the codings fetch decodes, last first; a coding it does not know leaves the body as it came', async () => {
    for (const coding of ['gzip', 'x-gzip', 'br', 'deflate', 'zstd', 'gzip, br']) {
      const response = await nodeFetch(new Request(`${origin}/coded/${encodeURIComponent(coding)}`))
      expect(await response.text(), coding).toBe(page)
      // Decoded: the coding and the length are gone
      expect(response.headers.get('content-encoding'), coding).toBeNull()
      expect(response.headers.get('content-length'), coding).toBeNull()
    }
    const unknown = await nodeFetch(new Request(`${origin}/coded/${encodeURIComponent('gzip, identity')}`))
    expect(unknown.headers.get('content-encoding')).toBe('gzip, identity')
    expect(Buffer.from(await unknown.arrayBuffer())).toEqual(zlib.gzipSync(Buffer.from(page)))
  })

  it('reads ahead of its reader only so far: a large body waits for it', async () => {
    const response = await nodeFetch(new Request(`${origin}/big`))
    const reader = response.body!.getReader()
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
    }
    expect(size).toBe(1_000_000)
  })

  it("rejects when the site does not answer, and with the signal's reason when aborted", async () => {
    const down = http.createServer()
    await new Promise<void>((resolve) => down.listen(0, '127.0.0.1', resolve))
    const port = (down.address() as AddressInfo).port
    await new Promise((resolve) => down.close(resolve))
    await expect(nodeFetch(new Request(`http://127.0.0.1:${port}/`))).rejects.toMatchObject({ code: 'ECONNREFUSED' })

    const aborted = AbortSignal.abort(new Error('gone'))
    await expect(nodeFetch(new Request(`${origin}/page`, { signal: aborted }))).rejects.toThrow('gone')

    // Aborted while the body comes: the body fails
    const controller = new AbortController()
    const response = await nodeFetch(new Request(`${origin}/slow`, { signal: controller.signal }))
    const reader = response.body!.getReader()
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('first')
    controller.abort(new Error('client gone'))
    await expect(reader.read()).rejects.toThrow()
  })

  it('cancelling the body closes the connection', async () => {
    const response = await nodeFetch(new Request(`${origin}/slow`))
    const socket = seen.at(-1)!.socket
    const closed = new Promise((resolve) => socket.once('close', resolve))
    await response.body!.cancel()
    await closed
  })

  it('asks again on a new connection when the site closed the kept one as the request went out', async () => {
    await (await nodeFetch(new Request(`${origin}/page`))).arrayBuffer()
    const kept = seen.at(-1)!.socket
    // The site drops the kept connection the next request goes out on, before answering it
    answers['/flaky'] = (req, res) => {
      if (req.socket === kept) req.socket.destroy()
      else answers['/page']!(req, res)
    }
    const response = await nodeFetch(new Request(`${origin}/flaky`))
    expect(await response.text()).toBe(page)
    expect(seen.at(-1)!.socket).not.toBe(kept)
  })
})

describe('nodeSocketFetch (a site on a Unix domain socket: --proxy unix:<path>)', () => {
  let dir: string
  let socketPath: string
  let onSocket: http.Server
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mnf-'))
    socketPath = path.join(dir, 's.sock')
    // The same site, on a socket
    onSocket = http.createServer(site.listeners('request')[0] as http.RequestListener)
    onSocket.keepAliveTimeout = 60_000
    await new Promise<void>((resolve) => onSocket.listen(socketPath, resolve))
  })
  afterAll(async () => {
    onSocket.closeAllConnections()
    await new Promise((resolve) => onSocket.close(resolve))
    fs.rmSync(dir, { recursive: true, force: true })
  })

  it("asks the socket whatever the URL's host, which it sends as Host; decodes, keeps its connections", async () => {
    const send = nodeSocketFetch(socketPath)
    const answer = await send(
      new Request('http://shop.example/page?q=1', { headers: { 'X-Forwarded-Host': 'shop.example' } }),
    )
    expect(answer.status).toBe(200)
    expect(await answer.text()).toBe(page)
    const asked = seen.at(-1)!
    expect(asked).toMatchObject({ method: 'GET', url: '/page?q=1' })
    expect(headerOf(asked.raw, 'host')).toEqual(['shop.example'])
    expect(asked.socket.remoteAddress).toBeUndefined()
    const coded = await send(new Request(`http://shop.example/coded/${encodeURIComponent('gzip, br')}`))
    expect([coded.headers.get('content-encoding'), await coded.text()]).toEqual([null, page])

    let opened = 0
    const count = () => opened++
    onSocket.on('connection', count)
    // Another client toward the same socket shares the connections (kept per host, as undici's pools are per origin)
    for (let i = 0; i < 5; i++) {
      await (await nodeSocketFetch(socketPath)(new Request('http://shop.example/page'))).arrayBuffer()
    }
    onSocket.off('connection', count)
    expect(opened).toBe(0)
  })

  it('streams a body there, and rejects when nothing answers on the socket', async () => {
    const send = nodeSocketFetch(socketPath)
    const echo = await send(new Request('http://shop.example/echo', { method: 'POST', body: 'a=1' }))
    expect([echo.status, await echo.text()]).toEqual([201, 'a=1'])
    await expect(
      nodeSocketFetch(path.join(dir, 'none.sock'))(new Request('http://shop.example/page')),
    ).rejects.toThrow()
  })
})
