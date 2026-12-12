import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getHmrPortBase } from './defaults'
import {
  createHandler,
  createNavServer,
  createDevServer,
  devCargoMode,
  devCargoModes,
  getServerUrl,
  mountsNavigator,
  type AppRoute,
} from './dev'
import type { DevServerOptions } from '../options'
import type { MarinerProject } from '../../setup'
import { Readable } from 'node:stream'
import type { RenderIslandsInput, RenderIslandsResult } from '../render/call'
import { createRenderEndpoint } from '../render/endpoint'
import { createPageEndpoint } from '../proxy/page-endpoint'

vi.mock('vite', async (importOriginal) => {
  const { EventEmitter } = await import('node:events')
  return {
    // The dev logger is built on Vite's own createLogger
    createLogger: (await importOriginal<typeof import('vite')>()).createLogger,
    createServer: vi.fn(async () => ({
      middlewares: vi.fn(),
      config: { base: '/test' },
      watcher: new EventEmitter(),
      ws: { send: vi.fn() },
      close: vi.fn().mockResolvedValue(undefined),
    })),
  }
})

vi.mock('node:http', () => ({
  default: {
    createServer: vi.fn(() => ({
      listen: vi.fn((_p: number, _h: string, cb: () => void) => cb()),
      on: vi.fn(),
      once: vi.fn(),
      off: vi.fn(),
      close: vi.fn((cb: () => void) => cb()),
      closeAllConnections: vi.fn(),
    })),
  },
}))

vi.mock('./https', () => ({
  startHTTPSServer: vi.fn(async () => ({ close: vi.fn((cb: () => void) => cb()), closeAllConnections: vi.fn() })),
}))

vi.mock('../../setup/utils', () => ({
  loadMarinerConfigFile: vi.fn(),
}))

// An ssr app's SSR environment plugins (server rendering): none here, the Vite server is a stub
vi.mock('./render-plugins', () => ({
  devRenderPlugins: vi.fn(() => []),
  browserOnly: vi.fn(<P>(plugin: P) => plugin),
}))

vi.mock('../plugins/resolve-virtual-navigators', () => ({
  resolveVirtualNavigators: vi.fn().mockReturnValue({ name: 'mock-plugin' }),
}))

vi.mock('./fleet', async () => {
  const { EventEmitter } = await import('node:events')
  return {
    createFleetNavServers: vi.fn().mockResolvedValue([
      {
        name: 'app1',
        fleet: 'shared-vue',
        base: '/app1',
        navigator: 'navigator.ts',
        vite: { middlewares: vi.fn(), watcher: new EventEmitter(), ws: { send: vi.fn() }, close: vi.fn() },
        viteBase: '/_fleet/shared-vue/app1',
        fleetBase: '/_fleet/shared-vue',
      },
    ]),
  }
})

import { createServer as createViteServer } from 'vite'
import http from 'node:http'
import { startHTTPSServer } from './https'
import { createFleetNavServers } from './fleet'
import { loadMarinerConfigFile } from '../../setup/utils'
import type { DevEvent } from './events'

beforeEach(() => {
  vi.clearAllMocks()
})

function mockReq(url: string, method = 'GET'): IncomingMessage {
  return { url, method } as IncomingMessage
}

function mockRes() {
  const listeners: Record<string, () => void> = {}
  const end = vi.fn()
  const res = {
    statusCode: 200,
    setHeader: vi.fn().mockReturnThis(),
    writeHead: vi.fn().mockReturnValue({ end }),
    end,
    once: vi.fn((event: string, listener: () => void) => (listeners[event] = listener)),
    /** The response is done: what Node does once it is sent */
    close: () => listeners.close?.(),
  }
  return res as unknown as ServerResponse & {
    setHeader: ReturnType<typeof vi.fn>
    writeHead: ReturnType<typeof vi.fn>
    once: ReturnType<typeof vi.fn>
    close: () => void
  } & { end: ReturnType<typeof vi.fn> }
}

function mockRoute(base: string, navigator = 'navigator.ts'): AppRoute {
  return {
    name: base.split('/').pop()!,
    base,
    navigator,
    vite: { middlewares: vi.fn() } as unknown as AppRoute['vite'],
    viteBase: '',
  }
}

/** An app of a shared fleet: its own route, its files on the fleet's Vite under `viteBase` */
function mockFleetRoute(
  base: string,
  viteBase: string,
  fleetBase: string,
  vite = { middlewares: vi.fn() } as unknown as AppRoute['vite'],
): AppRoute {
  return {
    name: base.split('/').pop()!,
    fleet: fleetBase.split('/').pop(),
    base,
    navigator: 'navigator.ts',
    vite,
    viteBase,
    fleetBase,
  }
}

describe('createHandler', () => {
  describe('CORS', () => {
    it('sets CORS headers on every response', () => {
      const handler = createHandler([mockRoute('/app1')])
      const req = mockReq('/app1/navigator.js')
      const res = mockRes()

      handler(req, res)

      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Origin', '*')
      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Methods', '*')
      expect(res.setHeader).toHaveBeenCalledWith('Access-Control-Allow-Headers', '*')
    })

    it('responds 204 to OPTIONS preflight requests', () => {
      const handler = createHandler([mockRoute('/app1')])
      const req = mockReq('/app1/foo', 'OPTIONS')
      const res = mockRes()

      handler(req, res)

      expect(res.writeHead).toHaveBeenCalledWith(204)
    })

    it('does not forward OPTIONS to Vite middleware', () => {
      const route = mockRoute('/app1')
      const handler = createHandler([route])
      const req = mockReq('/app1/foo', 'OPTIONS')

      handler(req, mockRes())

      expect(route.vite.middlewares).not.toHaveBeenCalled()
    })
  })

  describe('routing', () => {
    it('matches request to the correct app route by URL prefix', () => {
      const app1 = mockRoute('/app1')
      const app2 = mockRoute('/app2')
      const handler = createHandler([app1, app2])

      handler(mockReq('/app2/src/main.ts'), mockRes())

      expect(app2.vite.middlewares).toHaveBeenCalled()
      expect(app1.vite.middlewares).not.toHaveBeenCalled()
    })

    it('returns 404 for unmatched routes', () => {
      const handler = createHandler([mockRoute('/app1')])
      const res = mockRes()

      handler(mockReq('/unknown/file.js'), res)

      expect(res.writeHead).toHaveBeenCalledWith(404)
    })

    it('returns 404 for root path', () => {
      const handler = createHandler([mockRoute('/app1')])
      const res = mockRes()

      handler(mockReq('/'), res)

      expect(res.writeHead).toHaveBeenCalledWith(404)
    })

    it('handles missing req.url as /', () => {
      const handler = createHandler([mockRoute('/app1')])
      const res = mockRes()
      const req = { method: 'GET' } as IncomingMessage

      handler(req, res)

      expect(res.writeHead).toHaveBeenCalledWith(404)
    })
  })

  describe('URL rewriting', () => {
    it('strips the base path from the URL', () => {
      const route = mockRoute('/app1')
      const handler = createHandler([route])
      const req = mockReq('/app1/src/App.vue')

      handler(req, mockRes())

      expect(req.url).toBe('/src/App.vue')
      expect(route.vite.middlewares).toHaveBeenCalled()
    })

    it('rewrites /navigator.js to the actual navigator file', () => {
      const route = mockRoute('/shared', 'navigator.ts')
      const handler = createHandler([route])
      const req = mockReq('/shared/navigator.js')

      handler(req, mockRes())

      expect(req.url).toBe('/navigator.ts')
    })

    it('rewrites navigator.js for JS projects', () => {
      const route = mockRoute('/js-test', 'navigator.js')
      const handler = createHandler([route])
      const req = mockReq('/js-test/navigator.js')

      handler(req, mockRes())

      expect(req.url).toBe('/navigator.js')
    })

    it('does not rewrite non-navigator paths', () => {
      const route = mockRoute('/app1')
      const handler = createHandler([route])
      const req = mockReq('/app1/src/main.ts')

      handler(req, mockRes())

      expect(req.url).toBe('/src/main.ts')
    })

    it('sets url to / when request matches base exactly', () => {
      const route = mockRoute('/app1')
      const handler = createHandler([route])
      const req = mockReq('/app1')

      handler(req, mockRes())

      expect(req.url).toBe('/')
    })
  })

  describe('rootBase routing', () => {
    it('matches routes with rootBase prefix', () => {
      const route = mockRoute('/cdn/app1')
      const handler = createHandler([route])
      const req = mockReq('/cdn/app1/navigator.js')

      handler(req, mockRes())

      expect(req.url).toBe('/navigator.ts')
      expect(route.vite.middlewares).toHaveBeenCalled()
    })
  })

  describe('request log', () => {
    it('reports each answered request, labeled with who answered it, while the log is on', () => {
      const onEvent = vi.fn<(event: DevEvent) => void>()
      let on = true
      const fleet = mockFleetRoute('/app2', '/_fleet/shared-vue/app2', '/_fleet/shared-vue')
      const handler = createHandler([mockRoute('/app1'), fleet], { onEvent, requestLog: () => on })

      const res = mockRes()
      handler(mockReq('/app1/navigator.js'), res)
      expect(onEvent).not.toHaveBeenCalled() // once the response is done
      res.close()
      expect(onEvent).toHaveBeenCalledWith({
        type: 'request',
        source: 'app1',
        method: 'GET',
        url: '/app1/navigator.js',
        target: '/navigator.ts',
        status: 200,
        ms: expect.any(Number),
      })

      const fleetRes = mockRes()
      handler(mockReq('/_fleet/shared-vue/@vite/client'), fleetRes)
      fleetRes.close()
      expect(onEvent).toHaveBeenLastCalledWith(
        expect.objectContaining({ source: 'shared-vue', url: '/_fleet/shared-vue/@vite/client', target: undefined }),
      )

      const missing = mockRes()
      handler(mockReq('/nope'), missing)
      missing.statusCode = 404
      missing.close()
      expect(onEvent).toHaveBeenLastCalledWith(expect.objectContaining({ source: 'mariner', status: 404 }))

      // Turned off: nothing more, and no listener on the response
      on = false
      const quiet = mockRes()
      handler(mockReq('/app1/src/main.ts'), quiet)
      expect(quiet.once).not.toHaveBeenCalled()
      expect(onEvent).toHaveBeenCalledTimes(3)
    })

    it('reports nothing without a listener', () => {
      const res = mockRes()
      createHandler([mockRoute('/app1')], { requestLog: () => true })(mockReq('/app1/src/main.ts'), res)
      expect(res.once).not.toHaveBeenCalled()
    })
  })

  describe('dev index page', () => {
    const index = { paths: ['/cdn/', '/cdn'], render: () => '<h1>Mariner dev</h1>' }

    it('answers GET and HEAD at its paths with the page, uncached', () => {
      for (const url of ['/cdn/', '/cdn', '/cdn/?x=1']) {
        const res = mockRes()
        createHandler([mockRoute('/cdn/app1')], { index })(mockReq(url), res)
        expect(res.writeHead, url).toHaveBeenCalledWith(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        })
        expect(res.end).toHaveBeenCalledWith('<h1>Mariner dev</h1>')
      }

      const head = mockRes()
      createHandler([], { index })(mockReq('/cdn/', 'HEAD'), head)
      expect(head.end).toHaveBeenCalledWith(undefined)
    })

    it('leaves other paths and methods to the 404', () => {
      for (const [url, method] of [
        ['/', 'GET'],
        ['/cdn/index.html', 'GET'],
        ['/cdn/', 'POST'],
      ]) {
        const res = mockRes()
        createHandler([], { index })(mockReq(url, method), res)
        expect(res.writeHead, `${method} ${url}`).toHaveBeenCalledWith(404)
      }
    })
  })

  describe('island runtime', () => {
    const island = (read = vi.fn().mockResolvedValue('export const island = 1')) => ({
      path: '/cdn/mariner-island.js',
      read,
    })

    it('answers GET and HEAD at its path with the runtime as JavaScript, revalidated', async () => {
      const res = mockRes()
      createHandler([mockRoute('/cdn/app1')], { island: island() })(mockReq('/cdn/mariner-island.js?v=1'), res)
      await vi.waitFor(() => expect(res.end).toHaveBeenCalled())
      expect(res.writeHead).toHaveBeenCalledWith(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
      })
      expect(res.end).toHaveBeenCalledWith('export const island = 1')

      const head = mockRes()
      createHandler([], { island: island() })(mockReq('/cdn/mariner-island.js', 'HEAD'), head)
      await vi.waitFor(() => expect(head.end).toHaveBeenCalledWith(undefined))
    })

    it('is 404 with a hint when the runtime is not built', async () => {
      const res = mockRes()
      const read = vi.fn().mockRejectedValue(new Error('ENOENT'))
      createHandler([], { island: island(read) })(mockReq('/cdn/mariner-island.js'), res)
      await vi.waitFor(() => expect(res.end).toHaveBeenCalled())
      expect(res.writeHead).toHaveBeenCalledWith(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      expect(String(res.end.mock.calls[0][0])).toContain('build mariner-fe')
    })

    it('never takes an app route: an app named mariner-island keeps its URLs', () => {
      const app = mockRoute('/cdn/mariner-island')
      const read = vi.fn()
      createHandler([app], { island: island(read) })(mockReq('/cdn/mariner-island/navigator.js'), mockRes())
      expect(app.vite.middlewares).toHaveBeenCalledOnce()
      expect(read).not.toHaveBeenCalled()
    })

    it('other methods fall through to the 404', () => {
      const res = mockRes()
      const read = vi.fn()
      createHandler([], { island: island(read) })(mockReq('/cdn/mariner-island.js', 'POST'), res)
      expect(read).not.toHaveBeenCalled()
      expect(res.writeHead).toHaveBeenCalledWith(404)
    })
  })

  describe('release choice (_mariner/choice)', () => {
    it('answers that every app loads its navigator.js: dev has no releases', () => {
      const res = mockRes()
      createHandler([mockRoute('/cdn/app1')], { choice: { path: '/cdn/_mariner/choice' } })(
        mockReq('/cdn/_mariner/choice'),
        res,
      )
      expect(res.writeHead).toHaveBeenCalledWith(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      expect(JSON.parse(String(res.end.mock.calls[0][0]))).toEqual({ version: 1, entries: {}, releases: {} })
    })
  })

  describe('prerendered files ({app}/prerendered/{name}.html)', () => {
    const asked = (url: string, method = 'GET') => {
      const route = mockRoute('/cdn/app1')
      const answer = vi.fn(async () => ({ status: 200, type: 'text/html; charset=utf-8', body: '<p>app</p>' }))
      const res = mockRes()
      const prerendered = { renders: (app: string) => app === route.name, answer }
      createHandler([route, { ...mockRoute('/cdn/app2'), name: 'client-only' }], { prerendered })(
        mockReq(url, method),
        res,
      )
      return { res, answer, route }
    }

    it("answers an ssr app's, rendered when asked for and kept by no cache", async () => {
      const { res, answer, route } = asked('/cdn/app1/prerendered/shop-42.html?x=1')
      await vi.waitFor(() => expect(res.end).toHaveBeenCalledWith('<p>app</p>'))
      expect(answer).toHaveBeenCalledWith(route.name, { name: 'shop-42', extension: 'html' })
      expect(res.writeHead).toHaveBeenCalledWith(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      const head = asked('/cdn/app1/prerendered/shop-42.json', 'HEAD')
      await vi.waitFor(() => expect(head.res.end).toHaveBeenCalledWith(undefined))
    })

    it("leaves the app's other URLs, and an app without ssr, to Vite", () => {
      for (const [url, method] of [
        ['/cdn/app1/prerendered/a.css', 'GET'],
        ['/cdn/app1/src/prerendered/a.html', 'GET'],
        ['/cdn/app1/prerendered/a.html', 'POST'],
        ['/cdn/app2/prerendered/a.html', 'GET'],
      ]) {
        expect(asked(url, method).answer, url).not.toHaveBeenCalled()
      }
    })
  })

  describe('route lookup (_mariner/route)', () => {
    const answered = async (url: string, method = 'GET') => {
      const res = mockRes()
      const answer = vi.fn(async (query: URLSearchParams) =>
        query.has('url') ? { status: 200, body: `{"asked":"${query.get('url')}"}` } : { status: 400, body: '{}' },
      )
      createHandler([mockRoute('/cdn/app1')], { route: { path: '/cdn/_mariner/route', answer } })(
        mockReq(url, method),
        res,
      )
      await vi.waitFor(() => expect(res.end).toHaveBeenCalled())
      return { res, answer }
    }

    it('answers the running apps` lookup with its status and JSON, kept by no cache', async () => {
      const { res } = await answered('/cdn/_mariner/route?url=%2Fshop%2F42%3Fa%3D1&base=/docs')
      expect(res.writeHead).toHaveBeenCalledWith(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      expect(res.end).toHaveBeenCalledWith('{"asked":"/shop/42?a=1"}')
      const bad = await answered('/cdn/_mariner/route')
      expect(bad.res.writeHead).toHaveBeenCalledWith(400, expect.anything())
      const head = await answered('/cdn/_mariner/route?url=/shop', 'HEAD')
      expect(head.res.end).toHaveBeenCalledWith(undefined)
    })

    it('takes no other path or method', async () => {
      for (const [url, method] of [
        ['/cdn/_mariner/routes?url=/shop', 'GET'],
        ['/cdn/_mariner/route?url=/shop', 'POST'],
      ]) {
        const { res, answer } = await answered(url, method)
        expect(answer, url).not.toHaveBeenCalled()
        expect(res.writeHead).toHaveBeenCalledWith(404)
      }
    })
  })

  describe('render endpoint (_mariner/render)', () => {
    /** A request as node:http gives it: its body a stream */
    const nodeReq = (url: string, method: string, body?: string) =>
      Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(body)]), {
        url,
        method,
        headers: { host: 'localhost:3000', ...(body !== undefined && { 'content-type': 'application/json' }) },
        socket: {},
      }) as unknown as IncomingMessage

    /** A response that collects what the adapter writes; `done` once it ended */
    const nodeRes = () => {
      let ended: () => void = () => {}
      const done = new Promise<void>((resolve) => (ended = resolve))
      const chunks: Buffer[] = []
      const res = {
        destroyed: false,
        writableFinished: false,
        setHeader: vi.fn(),
        writeHead: vi.fn(),
        write: vi.fn((chunk: Uint8Array) => chunks.push(Buffer.from(chunk))),
        end: vi.fn((chunk?: Uint8Array) => {
          if (chunk) chunks.push(Buffer.from(chunk))
          ended()
        }),
        once: vi.fn(),
        off: vi.fn(),
      }
      return { res: res as unknown as ServerResponse, mock: res, done, body: () => Buffer.concat(chunks).toString() }
    }

    const handlerOf = (render = vi.fn(async (_input: RenderIslandsInput) => RESULT)) => ({
      render,
      handler: createHandler([mockRoute('/cdn/app1')], {
        render: { path: '/cdn/_mariner/render', fetch: createRenderEndpoint({ render, stream: vi.fn() }) },
      }),
    })
    const RESULT: RenderIslandsResult = { islands: [], head: '', context: 'c', cacheControl: 'no-store', cookies: [] }

    it('answers a POST as sail serve --render does: the JSON result, no CORS (server to server)', async () => {
      const { handler, render } = handlerOf()
      const { res, mock, done, body } = nodeRes()
      handler(nodeReq('/cdn/_mariner/render', 'POST', '{"islands":[{"app":"app1"}]}'), res)
      await done
      expect(render).toHaveBeenCalledWith({ islands: [{ app: 'app1' }] })
      // The JSON as it was made, with its length (`bytesResponse`)
      expect(mock.writeHead).toHaveBeenCalledWith(200, [
        'Cache-Control',
        'no-store',
        'Content-Type',
        'application/json; charset=utf-8',
        'Content-Length',
        String(Buffer.byteLength(JSON.stringify(RESULT))),
      ])
      expect(JSON.parse(body())).toEqual(RESULT)
      expect(mock.setHeader).not.toHaveBeenCalled()
    })

    it('answers other methods 405 with Allow: POST, a preflight too, and leaves other paths alone', async () => {
      const { handler, render } = handlerOf()
      for (const method of ['GET', 'OPTIONS']) {
        const { res, mock, done } = nodeRes()
        handler(nodeReq('/cdn/_mariner/render', method), res)
        await done
        expect(mock.writeHead, method).toHaveBeenCalledWith(405, ['Allow', 'POST'])
        expect(mock.setHeader).not.toHaveBeenCalled()
      }
      const res = mockRes()
      handler(mockReq('/cdn/_mariner/rendered', 'POST'), res)
      expect(res.writeHead).toHaveBeenCalledWith(404)
      expect(render).not.toHaveBeenCalled()
    })

    it('answers the page endpoint at its path as it answers the render endpoint: before CORS, any method', async () => {
      const render = vi.fn(async (input: RenderIslandsInput) => ({
        ...RESULT,
        islands: input.islands.map(({ app }) => ({ app, html: '<b>rendered</b>', attributes: { ssr: '' }, ms: 1 })),
        head: '<link data-head>',
      }))
      const handler = createHandler([mockRoute('/cdn/app1')], {
        page: { path: '/cdn/_mariner/page', fetch: createPageEndpoint({ render }) },
      })
      const html = '<head></head><body><mariner-island ssr name="app1">fallback</mariner-island></body>'
      const { res, mock, done, body } = nodeRes()
      handler(nodeReq('/cdn/_mariner/page', 'POST', JSON.stringify({ html, request: {} })), res)
      await done
      expect(JSON.parse(body())).toMatchObject({
        html: '<head><link data-head></head><body><mariner-island ssr name="app1"><b>rendered</b></mariner-island></body>',
        headers: { 'cache-control': 'no-store' },
        rendered: true,
      })
      expect(mock.setHeader).not.toHaveBeenCalled()
      const other = nodeRes()
      handler(nodeReq('/cdn/_mariner/page', 'OPTIONS'), other.res)
      await other.done
      expect(other.mock.writeHead).toHaveBeenCalledWith(405, ['Allow', 'POST'])
      expect(other.mock.setHeader).not.toHaveBeenCalled()
    })

    it("with --proxy: every path outside the root is the site's (before CORS), the root's are Mariner's", async () => {
      const site = vi.fn(async (request: Request) => new Response(`site ${new URL(request.url).pathname}`))
      const route = mockRoute('/cdn/app1')
      const handler = createHandler([route], { proxy: { root: '/cdn', fetch: site } })
      for (const url of ['/', '/shop/1?x=2', '/cdnx', '/%E0%A4%A']) {
        const { res, mock, done, body } = nodeRes()
        handler(nodeReq(url, 'GET'), res)
        await done
        expect(body(), url).toBe(`site ${url.split('?')[0]}`)
        expect(mock.setHeader, url).not.toHaveBeenCalled()
      }
      expect(site).toHaveBeenCalledTimes(4)
      const res = mockRes()
      handler(mockReq('/cdn/app1/navigator.js'), res)
      expect(route.vite.middlewares).toHaveBeenCalled()
      handler(mockReq('/cdn/nothing'), mockRes())
      expect(site).toHaveBeenCalledTimes(4)
    })
  })

  describe('dev import map (importmap.js)', () => {
    const devClient = (render: () => string | Promise<string> = vi.fn(() => '/* client */')) => ({
      path: '/cdn/importmap.js',
      render,
    })

    it('answers GET and HEAD at its path with the script, revalidated', async () => {
      const res = mockRes()
      createHandler([mockRoute('/cdn/app1')], { devClient: devClient() })(mockReq('/cdn/importmap.js?v=2'), res)
      await vi.waitFor(() => expect(res.end).toHaveBeenCalled())
      expect(res.writeHead).toHaveBeenCalledWith(200, {
        'Content-Type': 'application/javascript; charset=utf-8',
        'Cache-Control': 'no-cache',
      })
      expect(res.end).toHaveBeenCalledWith('/* client */')

      const head = mockRes()
      const render = vi.fn(() => '/* client */')
      createHandler([], { devClient: devClient(render) })(mockReq('/cdn/importmap.js', 'HEAD'), head)
      await vi.waitFor(() => expect(head.end).toHaveBeenCalledWith(undefined))
      expect(render).not.toHaveBeenCalled()
    })

    it('waits for an async render (the routes are read from the apps first); a render that fails is a 500', async () => {
      const res = mockRes()
      createHandler([], { devClient: devClient(vi.fn(async () => '/* later */')) })(mockReq('/cdn/importmap.js'), res)
      await vi.waitFor(() => expect(res.end).toHaveBeenCalledWith('/* later */'))

      const failed = mockRes()
      const render = vi.fn(async (): Promise<string> => {
        throw new Error('no routes')
      })
      createHandler([], { devClient: devClient(render) })(mockReq('/cdn/importmap.js'), failed)
      await vi.waitFor(() => expect(failed.end).toHaveBeenCalledWith('no routes'))
      expect(failed.writeHead).toHaveBeenCalledWith(500, { 'Content-Type': 'text/plain; charset=utf-8' })
    })

    it('never takes an app route, and other methods fall through', () => {
      const app = mockRoute('/cdn/importmap')
      const render = vi.fn(() => '')
      createHandler([app], { devClient: devClient(render) })(mockReq('/cdn/importmap/navigator.js'), mockRes())
      expect(app.vite.middlewares).toHaveBeenCalledOnce()
      const res = mockRes()
      createHandler([], { devClient: devClient(render) })(mockReq('/cdn/importmap.js', 'POST'), res)
      expect(render).not.toHaveBeenCalled()
      expect(res.writeHead).toHaveBeenCalledWith(404)
    })
  })

  describe('preview pages', () => {
    it('asks the preview handler what no app, fleet or index answers', () => {
      const handle = vi.fn(() => true)
      const res = mockRes()
      createHandler([mockRoute('/app1')], { preview: { handle } })(mockReq('/_preview/app1'), res)
      expect(handle).toHaveBeenCalledOnce()
      expect(res.writeHead).not.toHaveBeenCalled()

      const missing = mockRes()
      createHandler([], { preview: { handle: () => false } })(mockReq('/nothing'), missing)
      expect(missing.writeHead).toHaveBeenCalledWith(404)
    })

    it('never takes an app route: an app named _preview keeps its URLs', () => {
      const app = mockRoute('/_preview')
      const handle = vi.fn(() => true)
      createHandler([app], { preview: { handle } })(mockReq('/_preview/navigator.js'), mockRes())
      expect(app.vite.middlewares).toHaveBeenCalledOnce()
      expect(handle).not.toHaveBeenCalled()
    })
  })

  describe('shared fleet URL rewriting', () => {
    const fleetRoute = () => mockFleetRoute('/app1', '/_fleet/shared-vue/playground/app1', '/_fleet/shared-vue')

    it('serves a fleet app at /{app}/navigator.js, like an isolated app and a build', () => {
      const route = fleetRoute()
      const req = mockReq('/app1/navigator.js')

      createHandler([route])(req, mockRes())

      expect(req.url).toBe('/_fleet/shared-vue/playground/app1/navigator.ts')
      expect(route.vite.middlewares).toHaveBeenCalled()
    })

    it("maps the app's other paths onto its files on the fleet server", () => {
      const req = mockReq('/app1/src/App.vue')

      createHandler([fleetRoute()])(req, mockRes())

      expect(req.url).toBe('/_fleet/shared-vue/playground/app1/src/App.vue')
    })

    it('maps the bare app base to its root', () => {
      const req = mockReq('/app1')

      createHandler([fleetRoute()])(req, mockRes())

      expect(req.url).toBe('/_fleet/shared-vue/playground/app1/')
    })

    it('keeps rootBase in front of both the app route and the fleet mount', () => {
      const route = mockFleetRoute('/cdn/app1', '/cdn/_fleet/shared-vue/app1', '/cdn/_fleet/shared-vue')
      const req = mockReq('/cdn/app1/navigator.js')

      createHandler([route])(req, mockRes())

      expect(req.url).toBe('/cdn/_fleet/shared-vue/app1/navigator.ts')
    })
  })

  describe('fleet-level routing', () => {
    it("forwards the fleet server's own requests (/@vite/client, deps, …) unchanged", () => {
      const route = mockFleetRoute('/app1', '/_fleet/shared-vue/playground/app1', '/_fleet/shared-vue')
      const req = mockReq('/_fleet/shared-vue/@vite/client')

      createHandler([route])(req, mockRes())

      expect(req.url).toBe('/_fleet/shared-vue/@vite/client')
      expect(route.vite.middlewares).toHaveBeenCalled()
    })

    it('routes isolated and fleet apps side by side', () => {
      const isolated = mockRoute('/app2')
      const fleet = mockFleetRoute('/shared', '/_fleet/shared-vue/playground/shared', '/_fleet/shared-vue')
      const handler = createHandler([isolated, fleet])
      const req = mockReq('/shared/navigator.js')

      handler(req, mockRes())

      expect(req.url).toBe('/_fleet/shared-vue/playground/shared/navigator.ts')
      expect(fleet.vite.middlewares).toHaveBeenCalled()
      expect(isolated.vite.middlewares).not.toHaveBeenCalled()
    })

    it('matches whole path segments: /shared does not take /shared-vue/...', () => {
      const shared = mockRoute('/shared')
      const other = mockRoute('/shared-vue')
      const req = mockReq('/shared-vue/navigator.js')

      createHandler([shared, other])(req, mockRes())

      expect(shared.vite.middlewares).not.toHaveBeenCalled()
      expect(other.vite.middlewares).toHaveBeenCalled()
      expect(req.url).toBe('/navigator.ts')
    })

    it('returns 404 when no fleet or app route matches', () => {
      const route = mockFleetRoute('/app1', '/_fleet/shared-vue/playground/app1', '/_fleet/shared-vue')
      const res = mockRes()

      createHandler([route])(mockReq('/unknown-fleet/something'), res)

      expect(res.writeHead).toHaveBeenCalledWith(404)
    })
  })
})

describe('getServerUrl', () => {
  it('returns defaults when no options specified', () => {
    const result = getServerUrl(makeOptions([]))
    expect(result).toEqual({ hostname: 'localhost', port: 3000, secure: false, origin: 'http://localhost:3000' })
  })

  it('uses custom port and hostname', () => {
    const result = getServerUrl(makeOptions([], { port: 8080, hostname: '0.0.0.0' }))
    expect(result.port).toBe(8080)
    expect(result.hostname).toBe('0.0.0.0')
  })

  it('takes the origin from --origin, else from the hostname (0.0.0.0: a network address, never 0.0.0.0)', () => {
    expect(getServerUrl(makeOptions([], { origin: 'http://192.168.1.20:3000/' })).origin).toBe(
      'http://192.168.1.20:3000',
    )
    expect(getServerUrl(makeOptions([], { hostname: '0.0.0.0', port: 8080 })).origin).toMatch(
      /^http:\/\/(?!0\.0\.0\.0)[^/]+:8080$/,
    )
  })

  it('passes through https flag', () => {
    const result = getServerUrl(makeOptions([], { https: true }))
    expect(result.secure).toBe(true)
  })
})

describe('getHmrPortBase', () => {
  it('gives each server port its own block of 100, starting at 10001 for the default port', () => {
    expect(getHmrPortBase(3000)).toBe(10001)
    expect(getHmrPortBase(3001)).toBe(10101)
    expect(getHmrPortBase(3554)).toBe(65401) // last block that fits; ports up to here are unchanged
    expect(getHmrPortBase(3555)).toBe(10001) // wraps around
  })

  it('keeps a whole block inside the valid port range for every server port', () => {
    for (let port = 1; port <= 65535; port++) {
      const base = getHmrPortBase(port)
      expect(base).toBeGreaterThanOrEqual(10001)
      expect(base + 99).toBeLessThanOrEqual(65535)
    }
  })

  it('gives common ports above the old limit distinct blocks', () => {
    const bases = [5173, 8000, 8080, 8443, 9000].map(getHmrPortBase)
    expect(new Set(bases).size).toBe(bases.length)
  })
})

function makeProject(mariner: string, navigator = 'navigator.ts'): MarinerProject {
  return {
    mariner,
    root: `/projects/${mariner}`,
    navigator,
    isJs: navigator.endsWith('.js'),
    isValid: true,
    packageJson: null,
    configFile: {
      path: `/projects/${mariner}/mariner.config.ts`,
      config: { mariner, build: { rolldownOptions: {} } } as never,
      dependencies: [],
    },
  }
}

function makeOptions(projects: MarinerProject[], overrides: Partial<DevServerOptions> = {}): DevServerOptions {
  return {
    setup: { projects, global: { fleet: null } },
    projects,
    env: { command: 'serve', mode: 'development' },
    ...overrides,
  }
}

describe('devCargoMode', () => {
  it("reads an app's cargo mode from its config: page with or without a cargo.ts, the others only with one", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-dev-cargo-'))
    const app = (name: string, cargo: unknown, file: boolean) => {
      const project = makeProject(name)
      project.root = path.join(root, name)
      fs.mkdirSync(project.root)
      if (file) fs.writeFileSync(path.join(project.root, 'cargo.ts'), 'export default () => ({})')
      project.configFile!.config = { ...project.configFile!.config, ...(cargo !== undefined && { cargo }) } as never
      return project
    }
    try {
      const page = app('page', { mode: 'page' }, false)
      const sample = app('sample', { mode: 'page' }, true)
      const runtime = app('runtime', { mode: 'runtime' }, true)
      const plain = app('plain', undefined, true)
      const none = app('none', { mode: 'inline' }, false)
      const broken = app('broken', { mode: 'nope' }, true)

      expect(devCargoMode(page)).toBe('page')
      expect(devCargoMode(sample)).toBe('page')
      expect(devCargoMode(runtime)).toBe('runtime')
      // No config mode: build, as sail build without --cargo
      expect(devCargoMode(plain)).toBe('build')
      expect(devCargoMode(none)).toBeNull()
      expect(devCargoMode(broken)).toBe('build')
      expect(devCargoMode(undefined)).toBeNull()
      // Only page apps are given to resolveCargo: the others run as build in dev
      expect(devCargoModes([page, sample, runtime, plain, none])).toEqual({ page: 'page', sample: 'page' })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('createNavServer', () => {
  it('creates a Vite server in middleware mode and returns AppRoute', async () => {
    const project = makeProject('shared')
    const opts = makeOptions([project])

    const route = await createNavServer(opts, project)

    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        appType: 'custom',
        base: '/shared',
        mode: 'development',
        configFile: false,
        root: '/projects/shared',
        server: expect.objectContaining({ middlewareMode: true }),
      }),
    )
    expect(route.base).toBe('/shared')
    expect(route.navigator).toBe('navigator.ts')
    expect(route.vite).toBeDefined()
  })

  it('includes rootBase in the base path', async () => {
    const project = makeProject('app1')
    const opts = makeOptions([project], { rootBase: 'cdn' })

    const route = await createNavServer(opts, project)

    expect(route.base).toBe('/cdn/app1')
    expect(createViteServer).toHaveBeenCalledWith(expect.objectContaining({ base: '/cdn/app1' }))
  })

  it('assigns unique HMR ports based on index', async () => {
    const project = makeProject('app3')
    const opts = makeOptions([project])

    await createNavServer(opts, project, 5)

    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({ hmr: expect.objectContaining({ port: 5 }) }),
      }),
    )
  })

  it('sets origin based on https flag', async () => {
    const project = makeProject('app1')
    const opts = makeOptions([project], { https: true })

    await createNavServer(opts, project)

    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({
          origin: 'https://localhost:3000',
          hmr: expect.objectContaining({ protocol: 'wss' }),
        }),
      }),
    )
  })
})

describe('createDevServer', () => {
  it('builds its URL and every Vite origin on --origin, while it listens on the hostname', async () => {
    const project = makeProject('app1')
    const ready = await createDevServer(
      makeOptions([project], { hostname: '0.0.0.0', port: 3005, origin: 'http://192.168.1.20:3005' }),
    )

    expect(ready.url).toBe('http://192.168.1.20:3005')
    expect(ready.indexUrl).toBe('http://192.168.1.20:3005/')
    expect(vi.mocked(createViteServer).mock.calls[0]![0]!.server).toMatchObject({ origin: 'http://192.168.1.20:3005' })
    const server = vi.mocked(http.createServer).mock.results[0].value as { listen: ReturnType<typeof vi.fn> }
    expect(server.listen).toHaveBeenCalledWith(3005, '0.0.0.0', expect.any(Function))
  })

  it('creates HTTP server in non-secure mode', async () => {
    const project = makeProject('shared')
    const opts = makeOptions([project])

    const ready = await createDevServer(opts)

    expect(http.createServer).toHaveBeenCalled()
    expect(ready).toMatchObject({
      url: 'http://localhost:3000',
      indexUrl: 'http://localhost:3000/',
      previewUrl: 'http://localhost:3000/_preview',
      renderUrl: 'http://localhost:3000/_mariner/render',
      bases: ['/shared'],
      apps: [{ name: 'shared', base: '/shared', navigator: '/shared/navigator.js' }],
    })
  })

  it('marks the apps whose config says ssr: true (server rendering), for the ready lines', async () => {
    const tides = makeProject('tides')
    tides.configFile!.config = { ...tides.configFile!.config, ssr: true }
    const ready = await createDevServer(makeOptions([makeProject('app1'), tides], { rootBase: 'cdn' }))

    expect(ready.apps).toEqual([
      { name: 'app1', base: '/cdn/app1', navigator: '/cdn/app1/navigator.js' },
      { name: 'tides', base: '/cdn/tides', navigator: '/cdn/tides/navigator.js', ssr: true },
    ])
    expect(ready.renderUrl).toBe('http://localhost:3000/cdn/_mariner/render')
  })

  it('calls startHTTPSServer in secure mode', async () => {
    const project = makeProject('shared')
    const opts = makeOptions([project], { https: true })

    const ready = await createDevServer(opts)

    expect(startHTTPSServer).toHaveBeenCalledWith(expect.any(Function), { port: 3000, hostname: 'localhost' })
    expect(http.createServer).not.toHaveBeenCalled()
    expect(ready.url).toBe('https://localhost:3000')
  })

  it("with --proxy: a WebSocket to a path of the site's is the server's upgrade (shouldUpgradeCallback, 'upgrade'), https too", async () => {
    type Wants = (request: { url: string; headers: Record<string, string>; socket: object }) => boolean
    const asked = (url: string, upgrade = 'websocket') => ({
      url,
      headers: { host: 'localhost:3000', upgrade },
      socket: {},
    })
    const proxied = { rootBase: 'cdn', proxy: 'http://localhost:8000' }
    const ready = await createDevServer(makeOptions([makeProject('app1')], proxied))

    const [options, listener] = vi.mocked(http.createServer).mock.calls[0] as unknown as [
      { shouldUpgradeCallback: Wants },
      unknown,
    ]
    expect(listener).toEqual(expect.any(Function))
    const wants = options.shouldUpgradeCallback
    expect(wants(asked('/live'))).toBe(true)
    expect(wants(asked('/cdn-other/live'))).toBe(true)
    // Mariner's own paths, and an upgrade that is no WebSocket: the plain requests they also are
    expect(wants(asked('/cdn/app1/navigator.js'))).toBe(false)
    expect(wants(asked('/cdn'))).toBe(false)
    expect(wants(asked('/live', 'h2c'))).toBe(false)
    const server = vi.mocked(http.createServer).mock.results[0].value as { on: ReturnType<typeof vi.fn> }
    expect(server.on).toHaveBeenCalledWith('upgrade', expect.any(Function))
    await ready.close()

    vi.clearAllMocks()
    const secure = await createDevServer(makeOptions([makeProject('app1')], { ...proxied, https: true }))
    expect(startHTTPSServer).toHaveBeenCalledWith(
      expect.any(Function),
      { port: 3000, hostname: 'localhost' },
      { options: { shouldUpgradeCallback: expect.any(Function) }, before: expect.any(Function) },
    )
    await secure.close()
  })

  it('creates a route for each project', async () => {
    const opts = makeOptions([makeProject('app1'), makeProject('app2'), makeProject('shared')])
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    expect(createViteServer).toHaveBeenCalledTimes(3)
  })

  it('handles fleet groups with shared mode', async () => {
    const opts = makeOptions([makeProject('app1')])
    opts.fleetGroups = [{ name: 'shared-vue', mode: 'shared', projects: [makeProject('app1'), makeProject('app2')] }]
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    expect(createFleetNavServers).toHaveBeenCalledTimes(1)
    expect(createFleetNavServers).toHaveBeenCalledWith(
      opts,
      opts.fleetGroups[0],
      10001,
      expect.objectContaining({ plugin: expect.any(Function), matches: expect.any(Function) }),
      expect.objectContaining({ scan: expect.any(Function), pageRoutes: expect.any(Function) }),
    )
  })

  it('handles fleet groups with isolated mode', async () => {
    const projects = [makeProject('app1'), makeProject('app2')]
    const opts = makeOptions(projects)
    opts.fleetGroups = [{ name: 'test', mode: 'isolated', projects }]
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    expect(createFleetNavServers).not.toHaveBeenCalled()
    expect(createViteServer).toHaveBeenCalledTimes(2)
  })

  it('handles mixed fleet groups (shared + isolated)', async () => {
    const sharedProjects = [makeProject('app1'), makeProject('app2')]
    const isolatedProjects = [makeProject('app3')]
    const opts = makeOptions([...sharedProjects, ...isolatedProjects])
    opts.fleetGroups = [
      { name: 'shared-vue', mode: 'shared', projects: sharedProjects },
      { name: 'standalone', mode: 'isolated', projects: isolatedProjects },
    ]
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    expect(createFleetNavServers).toHaveBeenCalledTimes(1)
    expect(createViteServer).toHaveBeenCalledTimes(1) // only the isolated app3
  })

  it('increments HMR port counter correctly across fleet groups', async () => {
    const sharedProjects = [makeProject('app1')]
    const isolatedProjects = [makeProject('app3'), makeProject('app4')]
    const opts = makeOptions([], { port: 3000 })
    opts.fleetGroups = [
      { name: 'shared-vue', mode: 'shared', projects: sharedProjects },
      { name: 'standalone', mode: 'isolated', projects: isolatedProjects },
    ]
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    // shared group uses port 10001, then counter becomes 10002
    // isolated group uses 10002 and 10003
    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({ hmr: expect.objectContaining({ port: 10002 }) }),
      }),
    )
    expect(createViteServer).toHaveBeenCalledWith(
      expect.objectContaining({
        server: expect.objectContaining({ hmr: expect.objectContaining({ port: 10003 }) }),
      }),
    )
  })

  it('uses valid HMR ports on a custom --port above 3555 (used to exceed 65535)', async () => {
    const opts = makeOptions([makeProject('app1'), makeProject('app2')], { port: 8080 })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await createDevServer(opts)

    const hmrPorts = vi.mocked(createViteServer).mock.calls.map(([config]) => {
      const hmr = config?.server?.hmr
      return typeof hmr === 'object' ? hmr.port : undefined
    })
    expect(hmrPorts).toEqual([getHmrPortBase(8080), getHmrPortBase(8080) + 1])
    for (const port of hmrPorts) expect(port).toBeLessThanOrEqual(65535)
  })

  it("gives every Vite server a labeled logger and no screen clearing, when there's a listener", async () => {
    const events: DevEvent[] = []
    await createDevServer(makeOptions([makeProject('app1')], { onEvent: (event) => events.push(event) }))

    const config = vi.mocked(createViteServer).mock.calls[0][0]!
    expect(config.clearScreen).toBe(false)
    config.customLogger!.info('hmr update /src/App.vue', { timestamp: true })
    config.customLogger!.warn('careful')
    expect(events).toEqual([
      { type: 'log', source: 'app1', level: 'info', message: 'hmr update /src/App.vue' },
      { type: 'log', source: 'app1', level: 'warn', message: 'careful' },
    ])
  })

  it("keeps Vite's own logger without a listener", async () => {
    await createDevServer(makeOptions([makeProject('app1')]))
    expect(vi.mocked(createViteServer).mock.calls[0][0]!.customLogger).toBeUndefined()
  })

  it('serves the dev index page at /{rootBase}/, listing the apps', async () => {
    await createDevServer(makeOptions([makeProject('app1'), makeProject('app2')], { rootBase: 'cdn' }))
    const listener = vi.mocked(http.createServer).mock.calls[0][0] as unknown as (
      req: IncomingMessage,
      res: ServerResponse,
    ) => void

    const res = mockRes()
    listener(mockReq('/cdn/'), res)

    expect(res.writeHead).toHaveBeenCalledWith(
      200,
      expect.objectContaining({ 'Content-Type': 'text/html; charset=utf-8' }),
    )
    const html = res.end.mock.calls[0][0] as string
    expect(html).toContain('http://localhost:3000/cdn/app1/navigator.js')
    expect(html).toContain('http://localhost:3000/cdn/app2/navigator.js')
    expect(html).toContain('http://localhost:3000/cdn/mariner-island.js')
  })

  it('serves the island runtime at /{rootBase}/mariner-island.js', async () => {
    await createDevServer(makeOptions([makeProject('app1')], { rootBase: 'cdn' }))
    const listener = vi.mocked(http.createServer).mock.calls[0][0] as unknown as (
      req: IncomingMessage,
      res: ServerResponse,
    ) => void

    const res = mockRes()
    listener(mockReq('/cdn/mariner-island.js', 'HEAD'), res)

    // Built or not (a 404 says to build mariner-fe), the dev server answers it, not an app's Vite server
    await vi.waitFor(() => expect(res.writeHead).toHaveBeenCalled())
    expect([200, 404]).toContain(res.writeHead.mock.calls[0][0])
    const vite = await vi.mocked(createViteServer).mock.results[0].value
    expect(vite.middlewares).not.toHaveBeenCalled()
  })

  it('serves the dev import map at /{rootBase}/importmap.js, naming every running app', async () => {
    await createDevServer(makeOptions([makeProject('app1'), makeProject('app2')], { rootBase: 'cdn' }))
    const listener = vi.mocked(http.createServer).mock.calls[0][0] as unknown as (
      req: IncomingMessage,
      res: ServerResponse,
    ) => void

    const res = mockRes()
    listener(mockReq('/cdn/importmap.js'), res)
    await vi.waitFor(() => expect(res.end).toHaveBeenCalled())
    const script = res.end.mock.calls[0][0] as string
    expect(script).toContain('var apps = ["app1","app2"]')
    // Both cores mapped for the host page; no app declares routes: no tables noted
    expect(script).toContain('imports["mariner-fe/lighthouse"] = new URL("_shared/mariner-fe@')
    expect(script).toContain('imports["mariner-fe/helm"] = new URL("_shared/mariner-fe@')
    expect(script).not.toContain('marinerPage.helm')
    expect(script).toContain('// <script src="http://localhost:3000/cdn/importmap.js"></script>')
    // No React app: no Fast Refresh preamble
    expect(script).not.toContain('$RefreshReg$')
    const vite = await vi.mocked(createViteServer).mock.results[0].value
    expect(vite.middlewares).not.toHaveBeenCalled()
  })

  it("links each app's preview page from the index, and answers them under /{rootBase}/_preview", async () => {
    const server = await createDevServer(
      makeOptions([makeProject('app1'), makeProject('app2')], {
        rootBase: 'cdn',
        previewTemplate: '/nowhere/mariner.host.html',
      }),
    )
    const listener = vi.mocked(http.createServer).mock.calls[0][0] as unknown as (
      req: IncomingMessage,
      res: ServerResponse,
    ) => void

    const index = mockRes()
    listener(mockReq('/cdn/'), index)
    const html = index.end.mock.calls[0][0] as string
    expect(html).toContain('href="/cdn/_preview/app1"')
    expect(html).toContain('href="/cdn/_preview"')
    expect(html).toContain('http://localhost:3000/cdn/importmap.js')

    const page = mockRes()
    listener(mockReq('/cdn/_preview/app2'), page)
    await vi.waitFor(() => expect(page.end).toHaveBeenCalled())
    expect(page.writeHead).toHaveBeenCalledWith(
      200,
      expect.objectContaining({ 'Content-Type': 'text/html; charset=utf-8' }),
    )
    expect(page.end.mock.calls[0][0]).toContain('<mariner-island id="mariner-preview-app2-1" name="app2"')

    const cargo = mockRes()
    listener(mockReq('/cdn/_preview/@cargo/app1'), cargo)
    expect(JSON.parse(cargo.end.mock.calls[0][0] as string)).toEqual({ cargo: false })
    await server.close()
  })

  it('turns the request log on and off', async () => {
    const events: DevEvent[] = []
    const server = await createDevServer(makeOptions([makeProject('app1')], { onEvent: (event) => events.push(event) }))
    const listener = vi.mocked(http.createServer).mock.calls[0][0] as unknown as (
      req: IncomingMessage,
      res: ServerResponse,
    ) => void
    const request = () => {
      const res = mockRes()
      listener(mockReq('/app1/navigator.js'), res)
      res.close()
    }

    expect(server.requestLog).toBe(false)
    request()
    server.setRequestLog(true)
    expect(server.requestLog).toBe(true)
    request()
    server.setRequestLog(false)
    request()

    expect(events.filter((event) => event.type === 'request')).toHaveLength(1)
  })

  it('starts with the request log on when asked (--debug)', async () => {
    const server = await createDevServer(makeOptions([makeProject('app1')], { requestLog: true }))
    expect(server.requestLog).toBe(true)
  })

  it('restarts every Vite server with the configs loaded again', async () => {
    const server = await createDevServer(makeOptions([makeProject('app1'), makeProject('app2')]))
    const first = vi.mocked(createViteServer).mock.results.map((result) => result.value as Promise<{ close: unknown }>)
    vi.mocked(loadMarinerConfigFile).mockImplementation(async (_env, root) => ({
      path: `${root}/mariner.config.ts`,
      config: { mariner: 'x', define: { RESTARTED: 'true' } },
      dependencies: [],
    }))

    await server.restart()

    for (const vite of await Promise.all(first)) expect(vite.close).toHaveBeenCalled()
    expect(loadMarinerConfigFile).toHaveBeenCalledWith(
      { command: 'serve', mode: 'development' },
      '/projects/app1',
      'silent',
    )
    expect(createViteServer).toHaveBeenCalledTimes(4)
    const restarted = vi
      .mocked(createViteServer)
      .mock.calls.slice(2)
      .map(([config]) => config)
    expect(restarted).toEqual([
      expect.objectContaining({ define: { RESTARTED: 'true' }, base: '/app1' }),
      expect.objectContaining({ define: { RESTARTED: 'true' }, base: '/app2' }),
    ])
  })

  it('restarts with a new selection: new routes for added apps, none for removed ones, fleets regrouped', async () => {
    const app1 = makeProject('app1')
    const app2 = makeProject('app2')
    const app3 = makeProject('app3')
    const server = await createDevServer(makeOptions([app1, app2]))
    expect(server.apps.map((app) => app.name)).toEqual(['app1', 'app2'])
    const listener = vi.mocked(http.createServer).mock.calls[0][0] as unknown as (
      req: IncomingMessage,
      res: ServerResponse,
    ) => void

    await server.restart({
      setup: { projects: [app1, app3], global: { fleet: { web: { apps: ['app1'], mode: 'shared' } } } },
      projects: [app1, app3],
      fleetGroups: [
        { name: 'web', mode: 'shared', projects: [app1] },
        { name: 'app3', mode: 'isolated', projects: [app3] },
      ],
    })

    // The configs came with the selection: nothing loaded again
    expect(loadMarinerConfigFile).not.toHaveBeenCalled()
    expect(createFleetNavServers).toHaveBeenCalledWith(
      expect.objectContaining({ projects: [app1, app3] }),
      expect.objectContaining({ name: 'web' }),
      getHmrPortBase(3000),
      expect.anything(),
      expect.anything(),
    )
    expect(vi.mocked(createViteServer).mock.calls.at(-1)![0]).toMatchObject({ base: '/app3' })
    expect(server.apps).toEqual([
      expect.objectContaining({ name: 'app1', fleet: 'shared-vue' }),
      expect.objectContaining({ name: 'app3', base: '/app3' }),
    ])
    expect(server.bases).toEqual(['/app1', '/app3'])
    // The removed app is not served any more; the same HTTP server serves the new one
    const gone = mockRes()
    listener(mockReq('/app2/navigator.js'), gone)
    expect(gone.writeHead).toHaveBeenCalledWith(404)
    expect(http.createServer).toHaveBeenCalledTimes(1)
  })

  it('keeps the running servers when a config does not load, naming the app', async () => {
    const server = await createDevServer(makeOptions([makeProject('app1')]))
    const vite = (await vi.mocked(createViteServer).mock.results[0].value) as { close: ReturnType<typeof vi.fn> }
    vi.mocked(loadMarinerConfigFile).mockRejectedValue(new Error('Unexpected token'))

    await expect(server.restart()).rejects.toThrow('app1: Unexpected token')
    expect(vite.close).not.toHaveBeenCalled()
    expect(createViteServer).toHaveBeenCalledTimes(1)
  })

  it('falls back to the previous configs when the new servers do not start', async () => {
    const server = await createDevServer(makeOptions([makeProject('app1')]))
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({ path: '/p', config: { mariner: 'app1' }, dependencies: [] })
    vi.mocked(createViteServer).mockRejectedValueOnce(new Error('plugin crashed'))

    await expect(server.restart()).rejects.toThrow('plugin crashed')
    // The first start, the failed one, then the previous config again
    expect(createViteServer).toHaveBeenCalledTimes(3)
    expect(vi.mocked(createViteServer).mock.calls[2][0]).toMatchObject({ base: '/app1' })
  })

  it('makes requests wait for a restart', async () => {
    const server = await createDevServer(makeOptions([makeProject('app1')]))
    const listener = vi.mocked(http.createServer).mock.calls[0][0] as unknown as (
      req: IncomingMessage,
      res: ServerResponse,
    ) => void
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({ path: '/p', config: { mariner: 'app1' }, dependencies: [] })

    const restart = server.restart()
    listener(mockReq('/app1/navigator.js'), mockRes())
    await restart
    await Promise.resolve()

    const [first, second] = (await Promise.all(vi.mocked(createViteServer).mock.results.map((r) => r.value))) as {
      middlewares: ReturnType<typeof vi.fn>
    }[]
    expect(first.middlewares).not.toHaveBeenCalled()
    expect(second.middlewares).toHaveBeenCalledTimes(1)
  })

  it('closes every Vite server and the HTTP server', async () => {
    const server = await createDevServer(makeOptions([makeProject('app1')]))
    const vite = (await vi.mocked(createViteServer).mock.results[0].value) as { close: ReturnType<typeof vi.fn> }
    const httpServer = vi.mocked(http.createServer).mock.results[0].value as unknown as {
      close: ReturnType<typeof vi.fn>
      closeAllConnections: ReturnType<typeof vi.fn>
    }

    await server.close()

    expect(vite.close).toHaveBeenCalled()
    expect(httpServer.close).toHaveBeenCalled()
    expect(httpServer.closeAllConnections).toHaveBeenCalled()
  })
})

describe('mountsNavigator', () => {
  it("reads an app's navigator source: an exported navigator, or a re-export that may hold one", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-mounts-'))
    const check = (source: string) => {
      fs.writeFileSync(path.join(root, 'navigator.ts'), source)
      return mountsNavigator({ root, navigator: 'navigator.ts' })
    }
    try {
      expect(check('export const navigator = createVueNavigator(App)')).toBe(true)
      expect(check('const navigator = {}\nexport { navigator, cargo }')).toBe(true)
      expect(check('export const pinia = createPinia()\nexport const useCounter = () => {}')).toBe(false)
      // Re-exports: followed into the files they name
      fs.mkdirSync(path.join(root, 'src'))
      fs.writeFileSync(path.join(root, 'src/index.ts'), "export * from './store.js'\nexport * from './cycle'")
      fs.writeFileSync(path.join(root, 'src/store.ts'), 'export const useCounter = () => {}')
      fs.writeFileSync(path.join(root, 'src/cycle.ts'), "export * from './index'")
      expect(check("export * from './src'")).toBe(false)
      fs.writeFileSync(path.join(root, 'src/store.ts'), 'export const navigator = {}')
      expect(check("export * from './src'")).toBe(true)
      // What it cannot follow may have one
      expect(check("export * from 'some-package'")).toBe(true)
      expect(check("export * from './missing'")).toBe(true)
      expect(mountsNavigator({ root, navigator: undefined })).toBe(false)
      // Unreadable: tried on the page all the same
      expect(mountsNavigator({ root, navigator: 'missing.ts' })).toBe(true)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
