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

describe('createServeServer', () => {
  it('creates an HTTP server and listens on the given port and hostname', () => {
    const { bundles } = createServeServer(options({ port: 4200, hostname: '0.0.0.0' }))

    expect(http.createServer).toHaveBeenCalledWith(expect.any(Function))
    const server = vi.mocked(http.createServer).mock.results[0].value as { listen: ReturnType<typeof vi.fn> }
    expect(server.listen).toHaveBeenCalledWith(4200, '0.0.0.0')
    expect(bundles).toHaveLength(4)
  })
})
