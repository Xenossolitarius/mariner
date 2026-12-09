import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { MarinerHandler } from './handler'
import { createMarinerHandler } from './mariner-handler'
import { headerName } from './node-adapter'
import {
  loadAppBundles,
  createServeServer,
  CACHE_IMMUTABLE,
  CACHE_REVALIDATE,
  serveHandlerOptions,
  type ServeOptions,
} from './serve'

vi.mock('node:http', () => ({
  default: {
    createServer: vi.fn().mockReturnValue({ listen: vi.fn(), once: vi.fn() }),
  },
}))

import http from 'node:http'
import { CARGO_INLINE_LINE, CARGO_INLINE_MARKER } from '../../constants'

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

/** The handler `sail serve` runs for these options */
const handlerFor = (serveOptions: ServeOptions) => createMarinerHandler(serveHandlerOptions(serveOptions))

/** A response as the tests read it: its headers spelled as `sail serve` sends them, its body (none: undefined) */
const read = async (response: Response) => {
  const headers: Record<string, string> = {}
  for (const [name, value] of response.headers) headers[headerName(name)] = value
  return { status: response.status, headers, body: response.body ? await response.text() : undefined }
}

/** One request to a new handler */
const request = async (url: string, method = 'GET', serveOptions = options()) => {
  const handler = handlerFor(serveOptions)
  try {
    return await read(await handler(new Request(`http://localhost${url}`, { method })))
  } finally {
    handler.close()
  }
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

describe('the handler sail serve runs', () => {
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

  it('never serves an app`s built cargo.js: it is server code', async () => {
    const urls = [
      '/app1/cargo.js',
      '/broken/cargo.js',
      '/app1/cargo.js?t=1',
      '/app1/x%2f..%2fcargo.js',
      '/app1%2fcargo.js',
      '/broken/..%2fapp1/cargo.js',
    ]
    for (const url of urls) {
      const res = await request(url)
      expect(res.status, url).toBe(404)
      expect(res.body ?? '', url).not.toContain('export const cargo')
    }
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

  describe('cargo data (runtime cargo)', () => {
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

  describe('inline cargo', () => {
    const inlineDist = path.join(root, 'dist-inline')
    const inline = (overrides: Partial<ServeOptions> = {}) => options({ distDir: inlineDist, ...overrides })
    const body = `export const navigator = { cargo: __MARINER_CARGO__ }\nconst text = "${CARGO_INLINE_MARKER}"\n`
    const manifest = JSON.stringify({ entry: 'navigator.js', files: ['lazy-Ab12.js'], integrity: {}, cargo: 'inline' })

    beforeAll(() => {
      write(path.join(inlineDist, 'app1/navigator.js'), `${CARGO_INLINE_LINE}${body}`)
      write(path.join(inlineDist, 'app1/lazy-Ab12.js'), 'export {}')
      write(
        path.join(inlineDist, 'app1/cargo.js'),
        'export const cargo = async () => ({ run: (globalThis.inlineRuns = (globalThis.inlineRuns ?? 0) + 1), html: "</script><!--", line: "a\u2028b" })',
      )
      write(path.join(inlineDist, 'app1/mariner-manifest.json'), manifest)
      write(path.join(inlineDist, 'broken/navigator.js'), `${CARGO_INLINE_LINE}export const navigator = {}\n`)
      write(path.join(inlineDist, 'broken/cargo.js'), 'export const cargo = async () => ({ big: 1n })')
      write(path.join(inlineDist, 'broken/mariner-manifest.json'), manifest)
      // An app built with build cargo whose code happens to start like an inline one: served as it is
      write(path.join(inlineDist, 'built/navigator.js'), `${CARGO_INLINE_LINE}export {}\n`)
      write(path.join(inlineDist, 'built/cargo.js'), 'export const cargo = async () => ({ never: true })')
      write(
        path.join(inlineDist, 'built/mariner-manifest.json'),
        JSON.stringify({ entry: 'navigator.js', files: [], cargo: 'build' }),
      )
    })

    const data = (code: string) => {
      const first = code.split('\n')[0]
      expect(first.startsWith('const __MARINER_CARGO__=')).toBe(true)
      return JSON.parse(first.slice('const __MARINER_CARGO__='.length, -1)) as Record<string, unknown>
    }

    it('puts the data the cargo returns for this request on the first line of navigator.js; never cached', async () => {
      const res = await request('/app1/navigator.js', 'GET', inline())
      expect(res.status).toBe(200)
      expect(res.headers['Content-Type']).toBe('application/javascript; charset=utf-8')
      expect(res.headers['Cache-Control']).toBe('no-store')
      expect(res.headers.Vary).toBe('Origin, Cookie, Mariner-Release')
      expect(res.headers.ETag).toBeUndefined()
      expect(data(res.body!)).toMatchObject({ html: '</script><!--', line: 'a\u2028b' })
      // The code after the first line is as built, the marker's text in it too
      expect(res.body!.slice(res.body!.indexOf('\n') + 1)).toBe(body)
      // A valid JavaScript literal: U+2028 escaped, as engines before ES2019 end a line there
      expect(res.body!.split('\n')[0]).toContain('a\\u2028b')
    })

    it('runs the cargo again for every request', async () => {
      const first = data((await request('/app1/navigator.js', 'GET', inline())).body!).run as number
      const second = data((await request('/app1/navigator.js', 'GET', inline())).body!).run as number
      expect(second).toBeGreaterThan(first)
    })

    it('gives null when the cargo fails or returns what JSON cannot hold', async () => {
      const res = await request('/broken/navigator.js', 'GET', inline())
      expect(res.status).toBe(200)
      expect(res.body!.split('\n')[0]).toBe('const __MARINER_CARGO__=null;')
    })

    it('answers HEAD with the headers alone, without running the cargo', async () => {
      const before = (globalThis as { inlineRuns?: number }).inlineRuns
      const res = await request('/app1/navigator.js', 'HEAD', inline())
      expect(res.status).toBe(200)
      expect(res.body).toBeUndefined()
      expect(res.headers['Cache-Control']).toBe('no-store')
      expect((globalThis as { inlineRuns?: number }).inlineRuns).toBe(before)
    })

    it("leaves an app built with another mode as it is, and the app's hashed chunks immutable", async () => {
      const built = await request('/built/navigator.js', 'GET', inline())
      expect(built.body).toBe(`${CARGO_INLINE_LINE}export {}\n`)
      expect(built.headers['Cache-Control']).toBe(CACHE_REVALIDATE)
      expect((await request('/app1/lazy-Ab12.js', 'GET', inline())).headers['Cache-Control']).toBe(CACHE_IMMUTABLE)
      // No cargo-data.js for inline or build cargo: only runtime cargo has one
      expect((await request('/app1/cargo-data.js', 'GET', inline())).status).toBe(404)
      expect((await request('/built/cargo-data.js', 'GET', inline())).status).toBe(404)
    })

    it('under a rootBase too', async () => {
      const res = await request('/cdn/app1/navigator.js', 'GET', inline({ rootBase: 'cdn' }))
      expect(res.headers['Cache-Control']).toBe('no-store')
      expect(data(res.body!)).toHaveProperty('run')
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

  /** A request the preview pages answer */
  const previewRequest = async (handler: MarinerHandler, url: string) => {
    const answer = await read(await handler(new Request(`http://localhost${url}`)))
    return { ...answer, body: answer.body ?? '' }
  }
  const handlers: MarinerHandler[] = []
  const previewHandler = (serveOptions: ServeOptions) => {
    const handler = handlerFor(serveOptions)
    handlers.push(handler)
    return handler
  }
  afterAll(() => {
    for (const handler of handlers) handler.close()
  })

  it('are off by default: a production server serves the build only', async () => {
    expect((await request('/_preview')).status).toBe(404)
    expect((await request('/_preview/app1')).status).toBe(404)
  })

  it('show the built apps as islands, without importmap.js in a linked build', async () => {
    const handler = previewHandler(withPreview())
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
    const handler = previewHandler(withPreview({ distDir: live, rootBase: 'live' }))
    const page = await previewRequest(handler, '/live/_preview')
    expect(page.body).toContain('<head>\n<script src="/live/importmap.js"></script>')
  })

  it('show the last run of a cargo served per request (none before one), and say which apps have none', async () => {
    write(path.join(dist, 'built-cargo/navigator.js'), 'export const navigator = {}')
    write(path.join(dist, 'built-cargo/mariner-manifest.json'), JSON.stringify({ files: [], cargo: 'build' }))
    write(path.join(dist, 'page-cargo/navigator.js'), 'export const navigator = {}')
    write(path.join(dist, 'page-cargo/mariner-manifest.json'), JSON.stringify({ files: [], cargo: 'page' }))
    const handler = previewHandler(withPreview())
    const cargo = async (app: string) => JSON.parse((await previewRequest(handler, `/_preview/@cargo/${app}`)).body)

    expect(await cargo('app1')).toEqual({ cargo: true, run: null })
    await handler(new Request('http://localhost/app1/cargo-data.js'))
    expect(await cargo('app1')).toEqual({
      cargo: true,
      run: { data: { server: true, count: 42 }, ms: expect.any(Number), at: expect.any(Number) },
    })
    await handler(new Request('http://localhost/broken/cargo-data.js'))
    expect((await cargo('broken')).run).toMatchObject({ data: null, error: 'db down' })
    expect(await cargo('built-cargo')).toEqual({ cargo: 'build' })
    // The page gives it: no run, no cargo-data.js
    expect(await cargo('page-cargo')).toEqual({ cargo: 'page' })
    expect((await handler(new Request('http://localhost/page-cargo/cargo-data.js'))).status).toBe(404)
    expect(await cargo('app2')).toEqual({ cargo: false })
    fs.rmSync(path.join(dist, 'built-cargo'), { recursive: true })
    fs.rmSync(path.join(dist, 'page-cargo'), { recursive: true })
  })

  it('leave an app whose manifest lists no navigator export out of the page of every app', async () => {
    const libs = path.join(root, 'dist-libs')
    write(path.join(libs, 'ui/navigator.js'), 'export const navigator = {}')
    write(path.join(libs, 'ui/mariner-manifest.json'), JSON.stringify({ files: [], exports: ['navigator'] }))
    write(path.join(libs, 'lib/navigator.js'), 'export const store = {}')
    write(path.join(libs, 'lib/mariner-manifest.json'), JSON.stringify({ files: [], exports: ['store'] }))
    write(path.join(libs, 'old/navigator.js'), 'export const navigator = {}')
    const handler = previewHandler(withPreview({ distDir: libs }))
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

  it("maps each of sail serve's options to the handler's, under the same name", () => {
    const files = {
      files: expect.objectContaining({ read: expect.any(Function) }),
      cargo: expect.any(Function),
      serverModules: expect.any(Function),
    }
    expect(serveHandlerOptions(options())).toEqual({ ...files, rootBase: '', overrides: false })
    expect(
      serveHandlerOptions(
        options({
          rootBase: 'cdn',
          overrides: true,
          overrideSecret: 's3cret',
          releaseTtl: 0,
          preview: true,
          previewTemplate: '/site/host.html',
          releaseIndex: true,
          render: { origin: 'https://cdn.example.com', timeout: 1500, secret: 'r3nder' },
          proxy: { origin: 'http://localhost:8000', mode: 'in-order', base: '/shop', timeout: 1500 },
        }),
      ),
    ).toEqual({
      ...files,
      rootBase: 'cdn',
      overrides: true,
      overrideSecret: 's3cret',
      releaseTtl: 0,
      releaseIndex: true,
      preview: { template: '/site/host.html' },
      render: { origin: 'https://cdn.example.com', timeout: 1500, secret: 'r3nder' },
      proxy: { origin: 'http://localhost:8000', mode: 'in-order', base: '/shop', timeout: 1500 },
    })
    expect(serveHandlerOptions(options({ preview: true })).preview).toEqual({})
  })
})
