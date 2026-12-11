import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { Worker } from 'node:worker_threads'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDevRenderer, type DevRenderTarget } from '../dev/render'
import { proxySettings } from '../proxy/options'
import { type BundledFile, bundledFiles } from '../serve/files'
import { createHandler } from '../serve/handler'
import { toNodeListener } from '../serve/node-adapter'
import { contentTag } from '../utils/sha256'
import { createRenderEndpoint } from './endpoint'

// A streamed call's first byte before its renders: a render is synchronous work on the server's thread, and Node writes
// a response's chunks once the task that wrote them ended. The render service takes a turn of the event loop after a
// streamed call's start part (`service.ts` `started`), so what was written before the renders (the render endpoint's
// start line; a streamed page up to its first island) goes out first. Each island here busy-waits BUSY_MS on the
// server's thread; the visitor is a worker thread (its own event loop), noting when the first bytes arrived. `sail dev`'s
// renderer (`createDevRenderer`) takes the same turn: its render endpoint, page endpoint and proxy last.

const BUSY_MS = 50

const manifest = (app: string) => ({
  version: 1,
  name: app,
  entry: 'navigator.js',
  exports: ['navigator'],
  files: ['server-Ss11Ss11.mjs'],
  integrity: {},
  navigators: [],
  shared: {},
  cargo: null,
  links: 'pinned',
  ssr: { server: 'server-Ss11Ss11.mjs' },
})

const DIST: Record<string, string> = {
  'table/navigator.js': 'export const navigator = "table"\n',
  'table/mariner-manifest.json': JSON.stringify(manifest('table')),
  'table/server-Ss11Ss11.mjs': 'export const navigator = {}\n',
}

const table = (files: Record<string, string>): Record<string, BundledFile> =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      { size: text.length, etag: contentTag(text), load: async () => ({ default: text }) },
    ]),
  )

/** Wall-clock time, ms (comparable across threads) */
const now = () => performance.timeOrigin + performance.now()

/** Each render's busy span on the server's thread */
const renders: { start: number; end: number }[] = []

const busyNavigator = {
  navigator: {
    render: async (props: Record<string, unknown>) => {
      const start = now()
      while (now() - start < BUSY_MS) {
        // Synchronous work: the event loop waits
      }
      renders.push({ start, end: now() })
      return { html: `<table data-rows="${String(props.rows)}"></table>` }
    },
  },
}

const PAGE = `<!doctype html><html><head><title>Rows</title></head><body>
<h1>Before the island</h1>
<mariner-island ssr name="table" props='{"rows":500}' id="rows"><p>loading</p></mariner-island>
<p>After the island</p>
</body></html>`

/** The site's page, streamed in the order its query names */
const site = async (request: Request) =>
  new Response(PAGE, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Mariner-Stream': new URL(request.url).searchParams.get('mode')!,
    },
  })

const handler = createHandler(
  {
    files: bundledFiles(table(DIST)),
    serverModules: async () => busyNavigator,
    rootBase: 'mfe',
    releaseTtl: 0,
    render: true,
    proxy: {
      origin: 'http://site.test',
      fetch: async (request) => site(request),
    },
  },
  { render: () => import('./handler-part'), proxy: () => import('../proxy/handler-part') },
)

/** `sail dev`'s renderer over a fake Vite server whose navigator is the busy one */
const devTarget: DevRenderTarget = {
  navigator: '/table/navigator.ts',
  vite: {
    config: { base: '/mfe/table/' },
    environments: {
      ssr: {
        runner: { import: async () => busyNavigator },
        moduleGraph: {
          getModulesByFile: () =>
            new Set([{ id: '/table/navigator.ts', url: '/navigator.ts', importedModules: new Set() }]),
        },
      },
    },
  },
}
const devRenderer = createDevRenderer({
  enabled: true,
  renders: () => true,
  target: (app) => (app === 'table' ? devTarget : undefined),
  origin: 'http://localhost:3000',
  root: '/mfe',
})

/** Its endpoints and proxy as `sail dev` makes them (`dev.ts`): no releases, no secret */
const devHandler = (() => {
  const render = createRenderEndpoint({
    render: (input) => devRenderer.renderIslands(input),
    stream: (input, signal) => devRenderer.renderIslandsStream(input, { signal }),
  })
  const parts = Promise.all([import('../proxy/page-endpoint'), import('../proxy/proxy')]).then(
    ([{ createPageEndpoint }, { createProxy }]) => ({
      page: createPageEndpoint({
        render: (input, callOptions) => devRenderer.renderIslands(input, callOptions),
        service: () => Promise.resolve(devRenderer),
        releases: false,
      }),
      proxy: createProxy({
        settings: proxySettings({ origin: 'http://site.test', fetch: site }),
        service: async () => devRenderer,
        overrides: false,
        releases: false,
      }),
    }),
  )
  return async (request: Request) => {
    const { pathname } = new URL(request.url)
    if (pathname === '/mfe/_mariner/render') return render(request)
    const { page, proxy } = await parts
    return pathname === '/mfe/_mariner/page' ? page(request) : proxy(request)
  }
})()

let server: http.Server
let port: number
let devServer: http.Server
let devPort: number

const listening = async (listener: http.RequestListener) => {
  const one = http.createServer(listener)
  await new Promise<void>((resolve) => one.listen(0, '127.0.0.1', resolve))
  return [one, (one.address() as AddressInfo).port] as const
}

beforeAll(async () => {
  ;[server, port] = await listening(toNodeListener(handler))
  ;[devServer, devPort] = await listening(toNodeListener(devHandler))
})

afterAll(async () => {
  for (const one of [server, devServer]) {
    one.closeAllConnections()
    await new Promise<void>((resolve) => one.close(() => resolve()))
  }
})

type Asked = { method: string; path: string; headers: Record<string, string>; body?: string }
type Received = { status: number; first: number; firstText: string; body: string }

/** The visitor, on a thread of its own: when the first bytes of the answer's body came, and the whole body */
const VISITOR = `
const { parentPort, workerData } = require('node:worker_threads')
const http = require('node:http')
const now = () => performance.timeOrigin + performance.now()
const { port, method, path, headers, body } = workerData
const request = http.request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
  let first
  let firstText = ''
  const chunks = []
  response.on('data', (chunk) => {
    if (first === undefined) {
      first = now()
      firstText = chunk.toString()
    }
    chunks.push(chunk)
  })
  response.on('end', () =>
    parentPort.postMessage({ status: response.statusCode, first, firstText, body: Buffer.concat(chunks).toString() }),
  )
})
request.on('error', (error) => parentPort.postMessage({ error: String(error) }))
request.end(body)
`

const visit = (asked: Asked, at = port) =>
  new Promise<Received>((resolve, reject) => {
    const worker = new Worker(VISITOR, { eval: true, workerData: { port: at, ...asked } })
    worker.once('message', (message: Received & { error?: string }) => {
      void worker.terminate()
      if (message.error) reject(new Error(message.error))
      else resolve(message)
    })
    worker.once('error', reject)
  })

/** The same request answered in process (no socket): the bytes a visitor must get */
const inProcess = async (asked: Asked, answer: (request: Request) => Promise<Response> = handler) => {
  const response = await answer(
    new Request(`http://localhost${asked.path}`, {
      method: asked.method,
      headers: asked.headers,
      ...(asked.body !== undefined && { body: asked.body }),
    }),
  )
  return response.text()
}

const ASKED: Record<string, Asked> = {
  'the render endpoint, NDJSON': {
    method: 'POST',
    path: '/mfe/_mariner/render',
    headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
    body: JSON.stringify({ islands: [{ app: 'table', id: 'rows', props: { rows: 500 } }], seed: 'abc' }),
  },
  'the pipe, in order': {
    method: 'POST',
    path: '/mfe/_mariner/page',
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'mariner-url': 'https://shop.test/rows',
      'mariner-stream': 'in-order',
      cookie: 'mariner_seed=abc',
    },
    body: PAGE,
  },
  'the pipe, in any order': {
    method: 'POST',
    path: '/mfe/_mariner/page',
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'mariner-url': 'https://shop.test/rows',
      'mariner-stream': 'any-order',
      cookie: 'mariner_seed=abc',
    },
    body: PAGE,
  },
  'the proxy, in order': { method: 'GET', path: '/rows?mode=in-order', headers: { cookie: 'mariner_seed=abc' } },
  'the proxy, in any order': { method: 'GET', path: '/rows?mode=any-order', headers: { cookie: 'mariner_seed=abc' } },
}

/** A render's time in the NDJSON lines (`ms`) differs from call to call */
const timeless = (text: string) => text.replace(/"ms":\d+/g, '"ms":0')

const SERVERS = [
  { name: 'the render service', port: () => port, answer: handler },
  { name: "sail dev's renderer", port: () => devPort, answer: devHandler },
]

describe.each(SERVERS)('a streamed call: its first bytes go out before its renders ($name)', (one) => {
  for (const [name, asked] of Object.entries(ASKED)) {
    it(`${name}: the first part arrives while the island renders, the bytes as in process`, async () => {
      // Warm: the server module imported, the release chosen
      await inProcess(asked, one.answer)
      renders.length = 0
      const received = await visit(asked, one.port())
      expect(received.status).toBe(200)
      expect(renders).toHaveLength(1)
      // The visitor read the first part while the server's thread was still busy with the render
      expect(received.first).toBeLessThan(renders[0]!.end)
      if (asked.path.endsWith('/render')) expect(received.firstText).toMatch(/^\{"type":"start"/)
      else {
        expect(received.firstText).toContain('<h1>Before the island</h1>')
        expect(received.firstText).not.toContain('<table')
      }
      // The NDJSON lines carry the HTML as JSON strings
      expect(received.body).toMatch(/<table data-rows=\\?"500\\?"><\/table>/)
      expect(timeless(received.body)).toBe(timeless(await inProcess(asked, one.answer)))
    })
  }
})
