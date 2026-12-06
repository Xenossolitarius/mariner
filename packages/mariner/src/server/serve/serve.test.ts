import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  loadAppBundles,
  createServeHandler,
  createServeServer,
  CACHE_IMMUTABLE,
  CACHE_REVALIDATE,
  type ServeOptions,
} from './serve'

vi.mock('node:http', () => ({
  default: {
    createServer: vi.fn().mockReturnValue({ listen: vi.fn() }),
  },
}))

import http from 'node:http'

// A real dist directory: app1 (with cargo, manifest, chunk, asset), app2 (no cargo, no manifest),
// a shared dir, an import map, and a secret file next to dist that must never be served.
const root = path.join(tmpdir(), `mariner-serve-test-${process.pid}-${Date.now()}`)
const dist = path.join(root, 'dist')

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

beforeAll(() => {
  write(path.join(root, 'secret.txt'), 'top secret')
  write(path.join(dist, 'app1/navigator.js'), "export * from './navigator-AbCd1234.js'\n")
  write(path.join(dist, 'app1/navigator-AbCd1234.js'), 'export const navigator = {}')
  write(path.join(dist, 'app1/chunk-x1.js'), 'export const x = 1')
  write(path.join(dist, 'app1/logo.Zz9.svg'), '<svg/>')
  write(path.join(dist, 'app1/cargo.js'), 'export const cargo = async () => ({ server: true, count: 42 })')
  write(
    path.join(dist, 'app1/mariner-manifest.json'),
    JSON.stringify({ files: ['navigator-AbCd1234.js', 'chunk-x1.js', 'logo.Zz9.svg'] }),
  )
  write(path.join(dist, 'app2/navigator.js'), 'export const navigator = {}')
  // A linked app: navigator.js is the code; a manifest that lists it never makes it immutable
  write(path.join(dist, 'linked/navigator.js'), "import '/_shared/vue@3/index-Qw12.js'\nexport const navigator = {}")
  write(path.join(dist, 'linked/lazy-Ab12.js'), 'export {}')
  write(
    path.join(dist, 'linked/mariner-manifest.json'),
    JSON.stringify({ entry: 'navigator.js', files: ['navigator.js', 'lazy-Ab12.js'], links: 'pinned' }),
  )
  write(path.join(dist, 'broken/navigator.js'), 'export {}')
  write(path.join(dist, 'broken/cargo.js'), 'export const cargo = async () => { throw new Error("db down") }')
  write(path.join(dist, 'chunks/shared-chunk.js'), 'export {}')
  write(path.join(dist, '_shared/vue@3/index.js'), "export * from './index-Qw12.js'\n")
  write(path.join(dist, '_shared/vue@3/index-Qw12.js'), 'export const createApp = () => {}')
  write(path.join(dist, '_shared/mariner-shared.json'), JSON.stringify({ files: ['vue@3/index-Qw12.js'] }))
  write(path.join(dist, 'importmap.json'), '{"imports":{}}')
  write(path.join(dist, 'mariner-island.js'), 'customElements.define("mariner-island", class {})')
})

afterAll(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

const options = (overrides: Partial<ServeOptions> = {}): ServeOptions => ({
  distDir: dist,
  rootBase: '',
  port: 3000,
  hostname: 'localhost',
  ...overrides,
})

const request = async (url: string, method = 'GET', serveOptions = options()) => {
  const headers: Record<string, string> = {}
  let status = 0
  let body: string | undefined
  const res = {
    setHeader: (name: string, value: string) => {
      headers[name] = value
    },
    writeHead: (code: number) => {
      status = code
      return {
        end: (content?: string | Buffer) => {
          body = content === undefined ? undefined : String(content)
        },
      }
    },
  } as unknown as ServerResponse
  const handler = createServeHandler(loadAppBundles(serveOptions.distDir), serveOptions)
  await handler({ url, method } as IncomingMessage, res)
  return { status, headers, body }
}

describe('loadAppBundles', () => {
  it('finds every directory with a navigator.js, with its cargo and manifest', () => {
    const bundles = loadAppBundles(dist).sort((a, b) => a.name.localeCompare(b.name))

    expect(bundles.map((b) => b.name)).toEqual(['app1', 'app2', 'broken', 'linked'])
    expect(bundles[0].cargoPath).toBe(path.join(dist, 'app1/cargo.js'))
    expect(bundles[0].manifest?.files).toContain('navigator-AbCd1234.js')
    expect(bundles[1].cargoPath).toBeNull()
    expect(bundles[1].manifest).toBeNull()
  })
})

describe('createServeHandler', () => {
  it('sets CORS headers and answers OPTIONS with 204', async () => {
    const res = await request('/app1/navigator.js', 'OPTIONS')
    expect(res.status).toBe(204)
    expect(res.headers['Access-Control-Allow-Origin']).toBe('*')
  })

  it('rejects methods other than GET and HEAD', async () => {
    expect((await request('/app1/navigator.js', 'POST')).status).toBe(405)
  })

  it('serves the navigator.js pointer as JavaScript that is always revalidated', async () => {
    const res = await request('/app1/navigator.js')
    expect(res.status).toBe(200)
    expect(res.body).toContain('navigator-AbCd1234.js')
    expect(res.headers['Content-Type']).toBe('application/javascript; charset=utf-8')
    expect(res.headers['Cache-Control']).toBe(CACHE_REVALIDATE)
  })

  it('always revalidates navigator.js, also where it is the code', async () => {
    const res = await request('/linked/navigator.js')
    expect(res.body).toContain('export const navigator')
    expect(res.headers['Cache-Control']).toBe(CACHE_REVALIDATE)
    expect((await request('/linked/lazy-Ab12.js')).headers['Cache-Control']).toBe(CACHE_IMMUTABLE)
  })

  it('marks files listed in the app manifest as immutable', async () => {
    for (const file of ['navigator-AbCd1234.js', 'chunk-x1.js', 'logo.Zz9.svg']) {
      expect((await request(`/app1/${file}`)).headers['Cache-Control']).toBe(CACHE_IMMUTABLE)
    }
    expect((await request('/app1/logo.Zz9.svg')).headers['Content-Type']).toBe('image/svg+xml')
  })

  it('serves JavaScript chunks with a JavaScript MIME type (module scripts require it)', async () => {
    const res = await request('/chunks/shared-chunk.js')
    expect(res.status).toBe(200)
    expect(res.headers['Content-Type']).toBe('application/javascript; charset=utf-8')
    expect(res.headers['Cache-Control']).toBe(CACHE_REVALIDATE) // not in any manifest
  })

  it('serves the shared dir, with its hashed modules immutable and pointers revalidated', async () => {
    expect((await request('/_shared/vue@3/index-Qw12.js')).headers['Cache-Control']).toBe(CACHE_IMMUTABLE)
    expect((await request('/_shared/vue@3/index.js')).headers['Cache-Control']).toBe(CACHE_REVALIDATE)
  })

  it('serves the import map, always revalidated', async () => {
    const res = await request('/importmap.json')
    expect(res.status).toBe(200)
    expect(res.headers['Content-Type']).toBe('application/json; charset=utf-8')
    expect(res.headers['Cache-Control']).toBe(CACHE_REVALIDATE)
  })

  it('serves the <mariner-island> runtime as JavaScript, always revalidated (a stable URL)', async () => {
    const res = await request('/mariner-island.js')
    expect(res.status).toBe(200)
    expect(res.headers['Content-Type']).toBe('application/javascript; charset=utf-8')
    expect(res.headers['Cache-Control']).toBe(CACHE_REVALIDATE)
  })

  it('returns 404 for missing files and directories', async () => {
    expect((await request('/app1/nope.js')).status).toBe(404)
    expect((await request('/app1')).status).toBe(404)
    expect((await request('/app1/')).status).toBe(404)
  })

  it('never serves files outside dist (path traversal)', async () => {
    const urls = [
      '/app1/../../secret.txt',
      '/../secret.txt',
      '/app1/%2e%2e/%2e%2e/secret.txt',
      '/app1/..%2f..%2fsecret.txt',
    ]
    for (const url of urls) {
      const res = await request(url)
      expect(res.status, url).toBe(404)
      expect(res.body ?? '', url).not.toContain('top secret')
    }
  })

  it('answers HEAD without a body', async () => {
    const res = await request('/app1/navigator.js', 'HEAD')
    expect(res.status).toBe(200)
    expect(res.body).toBeUndefined()
  })

  it('ignores query strings when resolving files', async () => {
    expect((await request('/app1/navigator.js?v=2')).status).toBe(200)
  })

  describe('cargo data (SSR builds)', () => {
    it('runs cargo per request and returns it as a module that is never cached', async () => {
      const res = await request('/app1/cargo-data.js')
      expect(res.status).toBe(200)
      expect(res.headers['Content-Type']).toBe('application/javascript; charset=utf-8')
      expect(res.headers['Cache-Control']).toBe('no-store')
      expect(res.body).toBe('export default {"server":true,"count":42};\n')
    })

    it('returns null data when the cargo function throws', async () => {
      const res = await request('/broken/cargo-data.js')
      expect(res.status).toBe(200)
      expect(res.body).toBe('export default null;\n')
    })

    it('returns 404 for apps without cargo', async () => {
      expect((await request('/app2/cargo-data.js')).status).toBe(404)
    })

    it('never puts cargo into the navigator itself', async () => {
      expect((await request('/app1/navigator.js')).body).not.toContain('server')
    })
  })

  describe('rootBase', () => {
    const withBase = options({ rootBase: 'cdn' })

    it('serves files and cargo under the base path', async () => {
      expect((await request('/cdn/app1/navigator.js', 'GET', withBase)).status).toBe(200)
      expect((await request('/cdn/app1/cargo-data.js', 'GET', withBase)).body).toContain('"count":42')
    })

    it('returns 404 outside the base path', async () => {
      expect((await request('/app1/navigator.js', 'GET', withBase)).status).toBe(404)
    })
  })
})

describe('preview pages (--preview)', () => {
  const template = path.join(root, 'mariner.host.html')
  const withPreview = (overrides: Partial<ServeOptions> = {}) =>
    options({ preview: true, previewTemplate: template, ...overrides })

  /** A request the preview handler answers: its response is written after the handler returns */
  const previewRequest = async (handler: ReturnType<typeof createServeHandler>, url: string) => {
    let status = 0
    let headers: Record<string, string> = {}
    const ended = new Promise<string>((resolve) => {
      const res = {
        headersSent: false,
        setHeader: () => {},
        writeHead: (code: number, head: Record<string, string> = {}) => {
          status = code
          headers = head
          return { end: (content?: string | Buffer) => resolve(content === undefined ? '' : String(content)) }
        },
      } as unknown as ServerResponse
      void handler({ url, method: 'GET' } as IncomingMessage, res)
    })
    const body = await ended
    return { status, headers, body }
  }

  it('are off by default: a production server serves the build only', async () => {
    expect((await request('/_preview')).status).toBe(404)
    expect((await request('/_preview/app1')).status).toBe(404)
  })

  it('show the built apps as islands, without importmap.js in a linked build', async () => {
    const handler = createServeHandler(loadAppBundles(dist), withPreview())
    const page = await previewRequest(handler, '/_preview/app1')
    expect(page.status).toBe(200)
    expect(page.headers['Content-Type']).toBe('text/html; charset=utf-8')
    expect(page.body).toContain('<mariner-island id="mariner-preview-app1-1" name="app1"')
    expect(page.body).toContain('<script type="module" src="/mariner-island.js"></script>')
    expect(page.body).not.toContain('importmap.js')
    expect(page.body).toContain('&#34;mode&#34;:&#34;serve&#34;')
    expect((await previewRequest(handler, '/_preview?apps=nope')).status).toBe(404)
    // The build's files are still served as they are
    expect((await request('/app1/navigator.js', 'GET', withPreview())).status).toBe(200)
  })

  it("load an --import-map build's importmap.js first, under the rootBase", async () => {
    const live = path.join(root, 'dist-live')
    write(path.join(live, 'app1/navigator.js'), 'export const navigator = {}')
    write(path.join(live, 'importmap.js'), '/* map */')
    const handler = createServeHandler(loadAppBundles(live), withPreview({ distDir: live, rootBase: 'live' }))
    const page = await previewRequest(handler, '/live/_preview')
    expect(page.body).toContain('<head>\n<script src="/live/importmap.js"></script>')
  })

  it("show an SSR app's last cargo run (none before a request runs it), and say which apps have none", async () => {
    write(path.join(dist, 'baked/navigator.js'), 'export const navigator = {}')
    write(path.join(dist, 'baked/mariner-manifest.json'), JSON.stringify({ files: [], cargo: 'baked' }))
    const handler = createServeHandler(loadAppBundles(dist), withPreview())
    const cargo = async (app: string) => JSON.parse((await previewRequest(handler, `/_preview/@cargo/${app}`)).body)

    expect(await cargo('app1')).toEqual({ cargo: true, run: null })
    await handler(
      { url: '/app1/cargo-data.js', method: 'GET' } as IncomingMessage,
      {
        setHeader: () => {},
        writeHead: () => ({ end: () => {} }),
      } as unknown as ServerResponse,
    )
    expect(await cargo('app1')).toEqual({
      cargo: true,
      run: { data: { server: true, count: 42 }, ms: expect.any(Number), at: expect.any(Number) },
    })
    await handler(
      { url: '/broken/cargo-data.js', method: 'GET' } as IncomingMessage,
      {
        setHeader: () => {},
        writeHead: () => ({ end: () => {} }),
      } as unknown as ServerResponse,
    )
    expect((await cargo('broken')).run).toMatchObject({ data: null, error: 'db down' })
    expect(await cargo('baked')).toEqual({ cargo: 'baked' })
    expect(await cargo('app2')).toEqual({ cargo: false })
    fs.rmSync(path.join(dist, 'baked'), { recursive: true })
  })

  it('leave an app whose manifest lists no navigator export out of the page of every app', async () => {
    const libs = path.join(root, 'dist-libs')
    write(path.join(libs, 'ui/navigator.js'), 'export const navigator = {}')
    write(path.join(libs, 'ui/mariner-manifest.json'), JSON.stringify({ files: [], exports: ['navigator'] }))
    write(path.join(libs, 'lib/navigator.js'), 'export const store = {}')
    write(path.join(libs, 'lib/mariner-manifest.json'), JSON.stringify({ files: [], exports: ['store'] }))
    write(path.join(libs, 'old/navigator.js'), 'export const navigator = {}')
    const handler = createServeHandler(loadAppBundles(libs), withPreview({ distDir: libs }))
    const page = (await previewRequest(handler, '/_preview')).body
    expect(page).toContain('name="ui"')
    expect(page).toContain('name="old"')
    expect(page).not.toContain('name="lib"')
    expect((await previewRequest(handler, '/_preview/lib')).body).toContain('name="lib"')
  })

  it('never take the URLs of an app named _preview', async () => {
    const named = path.join(root, 'dist-named')
    write(path.join(named, '_preview/navigator.js'), 'export const navigator = "mine"')
    const response = await request('/_preview/navigator.js', 'GET', withPreview({ distDir: named }))
    expect(response.status).toBe(200)
    expect(response.body).toContain('"mine"')
  })
})

describe('createServeServer', () => {
  it('creates an HTTP server and listens on the given port and hostname', () => {
    const { bundles } = createServeServer(options({ port: 4200, hostname: '0.0.0.0' }))

    expect(http.createServer).toHaveBeenCalledWith(expect.any(Function))
    const server = vi.mocked(http.createServer).mock.results[0].value as { listen: ReturnType<typeof vi.fn> }
    expect(server.listen).toHaveBeenCalledWith(4200, '0.0.0.0')
    expect(bundles).toHaveLength(4)
  })
})
