import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RenderIslandsInput, RenderIslandsResult } from '../render/call'
import { PAGE_MAX_BODY } from '../render/endpoint'
import { renderScope } from '../render/scope'
import { type BundledFile, bundledFiles } from '../serve/files'
import { createHandler, type MarinerHandlerOptions } from '../serve/handler'
import { contentTag } from '../utils/sha256'
import { checkPageInput, createPageEndpoint, type PageAnswer, renderPage } from './page-endpoint'

// The page endpoint: a backend's page posted whole and answered as the proxy answers a buffered page. The handler over
// a bundled dist dir (the proxy's tests' apps), and the endpoint over a render function of the test's

const manifest = (app: string, cargo: string | null) => ({
  version: 1,
  name: app,
  entry: 'navigator.js',
  exports: ['navigator'],
  files: ['server-Ss11Ss11.mjs', 'style-Cc22Cc22.css'],
  integrity: {},
  navigators: [],
  shared: {},
  cargo,
  links: 'pinned',
  ssr: { server: 'server-Ss11Ss11.mjs', css: ['style-Cc22Cc22.css'] },
})

/** shop: runtime cargo; tags: cargo mode page */
const DIST: Record<string, string> = {
  'shop/navigator.js': 'export const navigator = "shop"\n',
  'shop/mariner-manifest.json': JSON.stringify(manifest('shop', 'runtime')),
  'shop/cargo.mjs': 'export const cargo = () => ({})\n',
  'shop/server-Ss11Ss11.mjs': 'export const navigator = {}\n',
  'shop/style-Cc22Cc22.css': '.shop{}',
  'tags/navigator.js': 'export const navigator = "tags"\n',
  'tags/mariner-manifest.json': JSON.stringify(manifest('tags', 'page')),
  'tags/server-Ss11Ss11.mjs': 'export const navigator = {}\n',
  'tags/style-Cc22Cc22.css': '.tags{}',
}

const table = (files: Record<string, string>): Record<string, BundledFile> =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      { size: text.length, etag: contentTag(text), load: async () => ({ default: text }) },
    ]),
  )

const navigatorOf = (app: string) => ({
  navigator: {
    render: async (props: Record<string, unknown>, context: { id?: string }) => {
      if (props.fail) throw new Error(`${app} failed on purpose`)
      const scope = renderScope()
      return {
        html: `<p class="${app}">${String(props.name)} cargo=${JSON.stringify(scope?.cargo?.[app] ?? null)} base=${scope?.base ?? '-'} #${context.id ?? ''}</p>`,
      }
    },
  },
})

/** The handler with the render endpoint (and so the page endpoint), and a site's page to proxy for comparison */
const served = (options: Partial<MarinerHandlerOptions> = {}, site?: (request: Request) => Response) => {
  const runs: string[] = []
  const handler = createHandler(
    {
      files: bundledFiles(table(DIST)),
      cargo: async (file) => ({
        cargo: () => {
          runs.push(file)
          return { from: 'run' }
        },
      }),
      serverModules: async (file) => navigatorOf(file.split('/')[0]!),
      rootBase: 'mfe',
      releaseTtl: 0,
      render: true,
      ...(site && { proxy: { origin: 'http://site.test', fetch: async (request) => site(request) } }),
      ...options,
    },
    { render: () => import('../render/handler-part'), proxy: () => import('./handler-part') },
  )
  const post = (body: unknown, headers: Record<string, string> = {}, method = 'POST') =>
    handler(
      new Request('http://localhost/mfe/_mariner/page', {
        method,
        ...(method !== 'GET' && method !== 'HEAD' && { body: typeof body === 'string' ? body : JSON.stringify(body) }),
        headers: { 'Content-Type': 'application/json', ...headers },
      }),
    )
  const page = async (body: unknown, headers: Record<string, string> = {}) => {
    const response = await post(body, headers)
    expect(response.status, await response.clone().text()).toBe(200)
    return (await response.json()) as PageAnswer
  }
  return { handler, post, page, runs }
}

const PAGE = `<!doctype html><html><head><title>Shop</title></head><body>
<h1>Shop é</h1>
<mariner-island ssr name="shop" props='{"name":"Bob"}' id="one"><p>loading</p></mariner-island>
<mariner-island ssr name="shop"><script type="application/json">{"name":"Al"}</script>loading</mariner-island>
<mariner-island name="shop" props='{"name":"client"}'>client only</mariner-island>
</body></html>`

const REQUEST = { url: 'https://shop.test/shop', headers: { 'accept-language': 'de' } }

afterEach(() => {
  vi.restoreAllMocks()
})

describe('the page endpoint: a posted page', () => {
  it("answers the page as the proxy's buffered page: the same HTML, the headers to set, the islands", async () => {
    const pageHeaders = { 'cache-control': 'public, max-age=60', vary: 'Accept-Language' }
    const { handler, page, runs } = served(
      {},
      () =>
        new Response(PAGE, {
          headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': pageHeaders['cache-control'] },
        }),
    )
    const answer = await page({ html: PAGE, request: REQUEST, headers: pageHeaders })
    const proxied = await (await handler(new Request('http://localhost/shop'))).text()
    expect(answer.html).toBe(proxied)
    expect(answer.html).toContain(
      '<mariner-island ssr name="shop" props=\'{"name":"Bob"}\' id="one" src="/mfe/shop/navigator.js"><p class="shop">Bob cargo={"from":"run"} base=- #one</p></mariner-island>',
    )
    expect(answer.html).toContain('<h1>Shop é</h1>')
    expect(answer.html.indexOf('data-mariner-css="shop"')).toBeLessThan(answer.html.indexOf('</head>'))
    // Runtime cargo: the page is the request's, nothing to add to its Vary
    expect(answer.headers).toEqual({ 'cache-control': 'no-store' })
    expect(answer.cookies).toEqual([])
    expect(answer.islands).toEqual([{ app: 'shop', id: 'one' }, { app: 'shop' }])
    expect(answer.rendered).toBe(true)
    expect(runs).toEqual(['shop/cargo.mjs', 'shop/cargo.mjs'])
  })

  it("answers JSON never stored, with no CORS; Cache-Control the strictest, Vary's missing names", async () => {
    const tags = '<body><mariner-island ssr name="tags" props=\'{"name":"T"}\'></mariner-island></body>'
    const { post, page } = served()
    const response = await post({ html: tags, request: {} }, { Origin: 'https://page.test' })
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('access-control-allow-origin')).toBeNull()
    // No per-request cargo: no-cache, the seed's cookie to vary by
    expect(((await response.json()) as PageAnswer).headers).toEqual({ 'cache-control': 'no-cache', vary: 'Cookie' })
    const own = await page({
      html: tags,
      request: {},
      headers: { 'cache-control': 'private, max-age=60', vary: 'Accept-Encoding, cookie' },
    })
    expect(own.headers).toEqual({ 'cache-control': 'no-cache, private' })
    expect((await served({ overrides: true }).page({ html: tags, request: {} })).headers).toEqual({
      'cache-control': 'no-cache',
      vary: 'Cookie, Mariner-Release',
    })
  })

  it("takes the page's cargo scripts (no run, no second script), the base and the CSP nonce", async () => {
    const cargo = '<script type="application/json" data-mariner="cargo" data-app="tags">{"tag":"<b>"}</script>'
    const html = `<html><head>${cargo}</head><body><mariner-island ssr name="tags" props='{"name":"T"}'></mariner-island></body></html>`
    const { page, runs } = served()
    const answer = await page({
      html,
      request: REQUEST,
      base: '/docs',
      headers: { 'content-security-policy': "script-src 'nonce-abc123' 'strict-dynamic'" },
    })
    expect(answer.html).toContain('<p class="tags">T cargo={"tag":"<b>"} base=/docs #</p>')
    expect(answer.html.match(/data-mariner="cargo"/g)).toHaveLength(1)
    expect(answer.html).toMatch(/<link rel="stylesheet" [^>]* nonce="abc123">/)
    expect(runs).toEqual([])
  })

  it('a page with nothing to render: rendered false, the page as posted, no headers', async () => {
    const { page } = served()
    for (const html of ['<p>no island</p>', '<mariner-island name="shop">client</mariner-island> é']) {
      expect(await page({ html, request: {} })).toEqual({
        html,
        headers: {},
        cookies: [],
        islands: [],
        rendered: false,
      })
    }
  })

  it('the islands that cannot render: ssr removed, their fallbacks kept, why in islands, the others rendered', async () => {
    const html = `<head></head><body>
<mariner-island ssr name="gone" id="g">fallback a</mariner-island>
<mariner-island ssr name="shop" props='{"fail":true}'>fallback b</mariner-island>
<mariner-island ssr name="shop" props="nope" id="n">fallback c</mariner-island>
<mariner-island ssr name="shop" props-from="p">fallback d</mariner-island>
<script type="application/json" id="p">{"name":"from"}</script></body>`
    const answer = await served().page({ html, request: {} })
    expect(answer.html).toContain('<mariner-island name="gone" id="g">fallback a</mariner-island>')
    expect(answer.html).toContain(
      '<mariner-island name="shop" props=\'{"fail":true}\' src="/mfe/shop/navigator.js">fallback b</mariner-island>',
    )
    expect(answer.html).toContain('<mariner-island name="shop" props="nope" id="n">fallback c</mariner-island>')
    expect(answer.html).toContain('<p class="shop">from cargo={"from":"run"} base=- #</p></mariner-island>')
    expect(answer.islands).toEqual([
      { app: 'gone', id: 'g', error: expect.any(String) },
      { app: 'shop', error: expect.stringContaining('failed on purpose') },
      { app: 'shop', id: 'n', error: expect.stringContaining('the props attribute is not JSON') },
      { app: 'shop' },
    ])
  })
})

describe('the page endpoint: its checks', () => {
  it('is 404 without the render endpoint, any method', async () => {
    const { post } = served({ render: false })
    for (const method of ['POST', 'GET']) expect((await post({}, {}, method)).status).toBe(404)
  })

  it("answers the render endpoint's 405 and 401, then 413, then 400 naming what is wrong", async () => {
    const { post } = served({ render: { secret: 's3cret' } })
    const get = await post({}, {}, 'GET')
    expect(get.status).toBe(405)
    expect(get.headers.get('allow')).toBe('POST')
    const anonymous = await post({ html: '', request: {} })
    expect(anonymous.status).toBe(401)
    expect(anonymous.headers.get('www-authenticate')).toBe('Bearer realm="mariner"')
    const auth = { Authorization: 'Bearer s3cret' }
    expect((await post({ html: '<p></p>', request: {} }, auth)).status).toBe(200)
    expect((await post('x', { ...auth, 'Content-Length': String(PAGE_MAX_BODY + 1) })).status).toBe(413)
    const bad = async (body: unknown) => {
      const response = await post(body, auth)
      expect(response.status, JSON.stringify(body)).toBe(400)
      expect(response.headers.get('cache-control')).toBe('no-store')
      return ((await response.json()) as { error: string }).error
    }
    expect(await bad('{')).toMatch(/not JSON/)
    expect(await bad([])).toMatch(/an object/)
    expect(await bad({ request: {} })).toMatch(/^html/)
    expect(await bad({ html: '' })).toMatch(/^request/)
    expect(await bad({ html: '', request: { headers: { cookie: 1 } } })).toMatch(/^request\.headers/)
    expect(await bad({ html: '', request: {}, headers: { etag: '"x"' } })).toMatch(/cache-control, .* only \(etag/)
    expect(await bad({ html: '', request: {}, headers: { vary: 1 } })).toMatch(/headers\.vary: a string/)
    expect(await bad({ html: '', request: {}, base: 'docs' })).toMatch(/^base/)
  })

  it('checks a posted page as the render endpoint checks its request and base', () => {
    expect(checkPageInput({ html: 'x', request: { url: 'https://a.test/' }, base: '' })).toEqual({
      html: 'x',
      request: { url: 'https://a.test/' },
      base: '',
    })
    expect(() => checkPageInput({ html: 'x', request: { url: 1 } })).toThrow(TypeError)
  })
})

describe('the page endpoint: its call', () => {
  const ISLAND = '<head></head><body><mariner-island ssr name="a" id="x">fallback</mariner-island></body>'

  it("one call: the request's signal, no context token, the timeout given", async () => {
    const result: RenderIslandsResult = {
      islands: [{ app: 'a', id: 'x', html: '<b>a</b>', attributes: { ssr: '', src: '/a.js' }, ms: 1, cached: true }],
      head: '<link data-a>',
      context: '',
      cacheControl: 'no-cache',
      cookies: ['mariner_seed=s; Path=/'],
    }
    const render = vi.fn(async (_input: RenderIslandsInput, _options: unknown) => result)
    const endpoint = createPageEndpoint({ render, timeout: 900 })
    const controller = new AbortController()
    const response = await endpoint(
      new Request('http://localhost/_mariner/page', {
        method: 'POST',
        body: JSON.stringify({ html: ISLAND, request: { url: 'https://a.test/' } }),
        signal: controller.signal,
      }),
    )
    const [input, options] = render.mock.calls[0]!
    expect(input).toEqual({ islands: [{ app: 'a', id: 'x' }], request: { url: 'https://a.test/' } })
    expect(options).toMatchObject({ timeout: 900, context: false })
    expect((options as { signal: AbortSignal }).signal).toBeInstanceOf(AbortSignal)
    expect(await response.json()).toEqual({
      html: '<head><link data-a></head><body><mariner-island ssr name="a" id="x" src="/a.js"><b>a</b></mariner-island></body>',
      headers: { 'cache-control': 'no-cache', vary: 'Cookie' },
      cookies: ['mariner_seed=s; Path=/'],
      islands: [{ app: 'a', id: 'x', cached: true }],
      rendered: true,
    })
  })

  it('a call that fails: every island without ssr, its fallback kept, the error in islands, no headers', async () => {
    const answer = await renderPage({ html: ISLAND, request: {} }, async () => {
      throw new Error('the service is down')
    })
    expect(answer).toEqual({
      html: '<head></head><body><mariner-island name="a" id="x">fallback</mariner-island></body>',
      headers: {},
      cookies: [],
      islands: [{ app: 'a', id: 'x', error: 'the render call failed: the service is down' }],
      rendered: true,
    })
  })
})
