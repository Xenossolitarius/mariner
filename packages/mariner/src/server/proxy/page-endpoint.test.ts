import { afterEach, describe, expect, it, vi } from 'vitest'
import { formModule } from '../../helm/react-router-form.fixture'
import type { RenderIslandsInput, RenderIslandsResult } from '../render/call'
import { PAGE_MAX_BODY } from '../render/endpoint'
import { renderScope } from '../render/scope'
import type { ServerModule } from '../render/service'
import { type BundledFile, bundledFiles } from '../serve/files'
import { createHandler, type MarinerHandlerOptions } from '../serve/handler'
import { contentTag } from '../utils/sha256'
import {
  checkPageInput,
  createPageEndpoint,
  ISLAND_ERRORS_HEADER,
  ISLAND_REDIRECT_HEADER,
  type PageAnswer,
  renderPage,
} from './page-endpoint'
import type { ProxyRenderer } from './proxy'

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

/** shop: runtime cargo; tags: cargo mode page; form: a React Router app whose `/contact` has an action (`formModule`) */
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
  'form/navigator.js': 'export const navigator = "form"\n',
  'form/mariner-manifest.json': JSON.stringify(manifest('form', null)),
  'form/server-Ss11Ss11.mjs': 'export const navigator = {}\n',
  'form/style-Cc22Cc22.css': '.form{}',
}

const table = (files: Record<string, string>): Record<string, BundledFile> =>
  Object.fromEntries(
    Object.entries(files).map(([file, text]) => [
      file,
      { size: text.length, etag: contentTag(text), load: async () => ({ default: text }) },
    ]),
  )

/** Helm of the page view being rendered, as an app's code has it */
const pageHelm = (app: string) =>
  (globalThis as unknown as Record<symbol, { forApp: (app: string) => { navigate: (to: string) => unknown } }>)[
    Symbol.for('mariner.helm')
  ]!.forApp(app)

const navigatorOf = (app: string) => ({
  navigator: {
    render: async (props: Record<string, unknown>, context: { id?: string }) => {
      if (props.fail) throw new Error(`${app} failed on purpose`)
      // A route guard's or a loader's redirect, as Helm's server runtime takes it
      if (typeof props.go === 'string') pageHelm(app).navigate(props.go)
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
  /** What the form's action was given */
  const forms: string[] = []
  const handler = createHandler(
    {
      files: bundledFiles(table(DIST)),
      cargo: async (file) => ({
        cargo: () => {
          runs.push(file)
          return { from: 'run' }
        },
      }),
      serverModules: async (file) =>
        (file.startsWith('form/') ? formModule('form', forms) : navigatorOf(file.split('/')[0]!)) as ServerModule,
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
  return { handler, post, page, runs, forms }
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

describe("the page endpoint: an island's redirect", () => {
  const page = (to: string) =>
    `<html><head></head><body><mariner-island ssr name="shop" props='{"name":"Bob"}'>a</mariner-island><mariner-island ssr name="tags" id="t" props='{"go":"${to}"}'>wait</mariner-island></body></html>`

  it('JSON: redirect says where to; the page is whole all the same, the island an error as before', async () => {
    const { page: posted } = served()
    const answer = await posted({ html: page('/login'), request: REQUEST })
    expect(answer.redirect).toBe('/login')
    expect(answer.html).toContain('Bob cargo=')
    expect(answer.html).toContain('>wait</mariner-island>')
    expect(answer.islands[1]).toMatchObject({ app: 'tags', id: 't', error: expect.stringContaining('/login') })
    // To another site, and to the page itself
    expect((await posted({ html: page('https://id.test/in'), request: REQUEST })).redirect).toBe('https://id.test/in')
    expect(await posted({ html: page('/shop#top'), request: REQUEST })).not.toHaveProperty('redirect')
    expect(await posted({ html: PAGE, request: REQUEST })).not.toHaveProperty('redirect')
  })

  it('the pipe: Mariner-Island-Redirect beside the page; none on a streamed page', async () => {
    const { handler } = served()
    const pipe = (headers: Record<string, string> = {}) =>
      handler(
        new Request('http://localhost/mfe/_mariner/page', {
          method: 'POST',
          body: page('/login?é=1'),
          headers: { 'Content-Type': 'text/html', 'Mariner-Url': REQUEST.url, ...headers },
        }),
      )
    const buffered = await pipe()
    expect(buffered.status).toBe(200)
    expect(buffered.headers.get(ISLAND_REDIRECT_HEADER)).toBe('/login?%C3%A9=1')
    expect(buffered.headers.get('location')).toBeNull()
    expect(await buffered.text()).toContain('>wait</mariner-island>')
    const streamed = await pipe({ 'Mariner-Stream': 'in-order' })
    expect(streamed.headers.get(ISLAND_REDIRECT_HEADER)).toBeNull()
    expect(await streamed.text()).toContain('wait')
  })
})

describe("the page endpoint: a form an app's action takes", () => {
  const html = '<html><head></head><body><mariner-island ssr name="form">wait</mariner-island></body></html>'
  const request = (body: string, headers: Record<string, string> = {}) => ({
    url: 'https://shop.test/contact',
    method: 'POST',
    body,
    headers: { 'content-type': 'application/x-www-form-urlencoded', origin: 'https://shop.test', ...headers },
  })

  it("JSON: the request's method and body: the action's data in the page, its cookies in cookies", async () => {
    const { page, forms } = served()
    const answer = await page({ html, request: request('message=hi') })
    expect(answer.html).toContain('guest: got hi')
    expect(answer.cookies).toEqual(['flash=sent; Path=/'])
    expect(answer.headers['cache-control']).toBe('no-store')
    expect(answer).not.toHaveProperty('redirect')
    expect(answer).not.toHaveProperty('submitted')
    expect(forms).toEqual(['hi'])
  })

  it('its redirect marked submitted, to the page itself too', async () => {
    const { page } = served()
    for (const to of ['/contact/1', '/contact']) {
      const answer = await page({ html, request: request(`go=${to}`) })
      expect(answer).toMatchObject({ redirect: to, submitted: true, cookies: ['flash=sent; Path=/'] })
    }
  })

  it("another site's form runs none", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { page, forms } = served()
    const answer = await page({ html, request: request('message=hi', { origin: 'https://evil.test' }) })
    expect(answer.html).toContain('guest: nothing sent')
    expect(forms).toEqual([])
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

describe('the page endpoint: a piped page', () => {
  /** The pipe's call: the page as the body, the metadata as headers */
  const piped = (headers: Record<string, string> = {}) => ({
    'Content-Type': 'text/html; charset=utf-8',
    'Mariner-Url': REQUEST.url,
    'Accept-Language': 'de',
    ...headers,
  })

  it("answers the page itself, byte for byte the JSON form's, its metadata as the answer's own headers", async () => {
    const { post, page } = served()
    const html = PAGE.replace('<h1>', '<h1 class="ü">')
    const response = await post(
      html,
      piped({ 'Mariner-Page-Cache-Control': 'public, max-age=60', 'Mariner-Page-Vary': 'Accept-Language' }),
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const json = await page({
      html,
      request: REQUEST,
      headers: { 'cache-control': 'public, max-age=60', vary: 'Accept-Language' },
    })
    expect(await response.text()).toBe(json.html)
    // Runtime cargo: no-store, the page's own Vary kept
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('vary')).toBe('Accept-Language')
    expect(response.headers.get(ISLAND_ERRORS_HEADER)).toBeNull()
    expect(response.headers.get('access-control-allow-origin')).toBeNull()

    // No per-request cargo: the strictest Cache-Control, Vary the page's and the seed's cookie
    const tags = '<body><mariner-island ssr name="tags" props=\'{"name":"T"}\'></mariner-island></body>'
    const again = await post(
      tags,
      piped({ 'Mariner-Page-Cache-Control': 'private, max-age=60', 'Mariner-Page-Vary': 'Accept-Encoding' }),
    )
    expect(again.headers.get('cache-control')).toBe('no-cache, private')
    expect(again.headers.get('vary')).toBe('Accept-Encoding, Cookie')
    expect((await served({ overrides: true }).post(tags, piped())).headers.get('vary')).toBe('Cookie, Mariner-Release')
  })

  it("renders with the visitor's headers as they came, never the call's own; the base, the nonce, the cargo", async () => {
    const render = vi.fn(async (input: RenderIslandsInput): Promise<RenderIslandsResult> => ({
      islands: input.islands.map((island) => ({ app: island.app, html: '<b>x</b>', attributes: { ssr: '' }, ms: 1 })),
      head: '',
      context: '',
      cacheControl: 'no-cache',
      cookies: ['mariner_seed=s; Path=/', 'other=1'],
    }))
    const cargo = '<script type="application/json" data-mariner="cargo" data-app="a">{"n":1}</script>'
    const response = await createPageEndpoint({ render, secret: 'k' })(
      new Request('http://localhost/_mariner/page', {
        method: 'POST',
        body: `<head>${cargo}</head><body><mariner-island ssr name="a">f</mariner-island></body>`,
        headers: piped({
          Authorization: 'Bearer k',
          Cookie: 'mariner_seed=abc; theme=dark',
          'Mariner-Release': 'a@pr-1',
          'User-Agent': 'Visitor/1',
          'Mariner-Base': '/docs',
          'Mariner-Stream': 'buffered',
          'Mariner-Page-Content-Security-Policy': "script-src 'nonce-n0nce'",
          'Mariner-Page-Etag': '"x"',
        }),
      }),
    )
    expect(response.status).toBe(200)
    expect(render.mock.calls[0]![0]).toEqual({
      islands: [{ app: 'a' }],
      request: {
        url: REQUEST.url,
        headers: {
          'accept-language': 'de',
          cookie: 'mariner_seed=abc; theme=dark',
          'mariner-release': 'a@pr-1',
          'user-agent': 'Visitor/1',
        },
      },
      base: '/docs',
      cargo: { a: { n: 1 } },
      embedded: ['a'],
      nonce: 'n0nce',
    })
    expect(response.headers.getSetCookie()).toEqual(['mariner_seed=s; Path=/', 'other=1'])
    expect(await response.text()).toBe(
      `<head>${cargo}</head><body><mariner-island ssr name="a"><b>x</b></mariner-island></body>`,
    )
  })

  it("the islands' errors in Mariner-Island-Errors (JSON, ASCII); a page with nothing to render as it came", async () => {
    const { post } = served()
    const html = `<head></head><body>
<mariner-island ssr name="gone" id="g">a</mariner-island>
<mariner-island ssr name="shop" props='{"fail":true,"name":"é"}'>b</mariner-island>
<mariner-island ssr name="shop" props='{"name":"ok"}'>c</mariner-island></body>`
    const response = await post(html, piped())
    const errors = response.headers.get(ISLAND_ERRORS_HEADER)!
    expect(errors).toMatch(/^[\x20-\x7e]+$/)
    expect(JSON.parse(errors)).toEqual([
      { app: 'gone', id: 'g', error: expect.any(String) },
      { app: 'shop', error: expect.stringContaining('failed on purpose') },
    ])
    expect(await response.text()).toContain('<p class="shop">ok cargo={"from":"run"} base=- #</p>')

    for (const plain of ['<p>no island é</p>', '<mariner-island name="shop">client</mariner-island>']) {
      const asItCame = await post(plain, piped({ 'Mariner-Page-Cache-Control': 'public, max-age=5' }))
      expect(await asItCame.text()).toBe(plain)
      expect(asItCame.headers.get('cache-control')).toBeNull()
      expect(asItCame.headers.get(ISLAND_ERRORS_HEADER)).toBeNull()
    }
  })

  it('a call that fails: the page with every island left to the browser, no Cache-Control, the errors', async () => {
    const endpoint = createPageEndpoint({
      render: async () => {
        throw new Error('the service is down')
      },
    })
    const response = await endpoint(
      new Request('http://localhost/_mariner/page', {
        method: 'POST',
        body: '<head></head><body><mariner-island ssr name="a" id="x">fallback</mariner-island></body>',
        headers: piped({ 'Mariner-Page-Cache-Control': 'public' }),
      }),
    )
    expect(await response.text()).toBe(
      '<head></head><body><mariner-island name="a" id="x">fallback</mariner-island></body>',
    )
    expect(response.headers.get('cache-control')).toBeNull()
    expect(JSON.parse(response.headers.get(ISLAND_ERRORS_HEADER)!)).toEqual([
      { app: 'a', id: 'x', error: 'the render call failed: the service is down' },
    ])
  })

  it("streams in order as the proxy's page in hand: no-store, private, the seed before the first byte", async () => {
    const site = (request: Request) =>
      new Response(PAGE, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Mariner-Stream': new URL(request.url).searchParams.get('mode')!,
          'Content-Security-Policy': "script-src 'nonce-n1'",
        },
      })
    const { handler, post } = served({}, site)
    for (const mode of ['in-order', 'any-order']) {
      const response = await post(
        PAGE,
        piped({
          'Mariner-Stream': mode,
          'Mariner-Page-Content-Security-Policy': "script-src 'nonce-n1'",
          'Mariner-Page-Cache-Control': 'public, max-age=60',
        }),
      )
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
      expect(response.headers.get('cache-control')).toBe('no-store, private')
      expect(response.headers.get('x-accel-buffering')).toBe('no')
      expect(response.headers.get('content-security-policy')).toBeNull()
      expect(response.headers.get('mariner-stream')).toBeNull()
      // The visitor's URL is https: a secure cookie
      expect(response.headers.getSetCookie()).toEqual([
        expect.stringMatching(/^mariner_seed=[^;]+; .*Path=\/;.*; Secure$/),
      ])
      const text = await response.text()
      const proxied = await (await handler(new Request(`http://localhost/shop?mode=${mode}`))).text()
      expect(text).toBe(proxied)
      expect(text).toContain('nonce="n1"')
      if (mode === 'in-order') expect(text).toContain('<p class="shop">Bob cargo={"from":"run"} base=- #one</p>')
      else expect(text).toMatch(/<mariner-island stream name="shop"/)
    }
    // A visitor with a seed keeps it
    const known = await post(PAGE, piped({ 'Mariner-Stream': 'true', Cookie: 'mariner_seed=abc' }))
    expect(known.headers.getSetCookie()).toEqual([])
    await known.text()
  })

  it('streamed with no releases (sail dev): no seed; without a renderer for it, a 400', async () => {
    const service: ProxyRenderer = {
      renderIslands: async () => {
        throw new Error('not buffered')
      },
      renderIslandsStream: async function* () {
        await Promise.resolve()
        yield { type: 'start' as const, head: '' }
        yield { type: 'end' as const, context: '', cacheControl: 'no-store', cookies: [] }
      },
    }
    const body = '<body><mariner-island ssr name="a" id="x">f</mariner-island></body>'
    const request = () =>
      new Request('http://localhost/_mariner/page', {
        method: 'POST',
        body,
        headers: piped({ 'Mariner-Stream': 'in-order' }),
      })
    const response = await createPageEndpoint({
      render: service.renderIslands,
      service: async () => service,
      releases: false,
    })(request())
    expect(response.headers.getSetCookie()).toEqual([])
    expect(await response.text()).toContain('<mariner-island name="a" id="x">f</mariner-island>')
    const without = await createPageEndpoint({ render: service.renderIslands })(request())
    expect(without.status).toBe(400)
    expect(((await without.json()) as { error: string }).error).toMatch(/^Mariner-Stream: in-order/)
  })

  it('checks its headers: 400 naming what is wrong, after the 405, 401 and 413', async () => {
    const { post } = served({ render: { secret: 's3cret' } })
    const auth = { Authorization: 'Bearer s3cret' }
    expect((await post('<p></p>', piped())).status).toBe(401)
    expect((await post('x', piped({ ...auth, 'Content-Length': String(PAGE_MAX_BODY + 1) }))).status).toBe(413)
    expect((await post('<p></p>', piped(auth))).status).toBe(200)
    expect((await post('<p></p>', piped({ ...auth, 'Content-Type': 'TEXT/HTML' }))).status).toBe(200)
    const bad = async (headers: Record<string, string>) => {
      const response = await post('<p></p>', piped({ ...auth, ...headers }))
      expect(response.status, JSON.stringify(headers)).toBe(400)
      expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
      return ((await response.json()) as { error: string }).error
    }
    expect(await bad({ 'Content-Type': 'text/html; charset=iso-8859-1' })).toMatch(/^Content-Type: .*iso-8859-1/)
    expect(await bad({ 'Mariner-Url': '' })).toMatch(/^Mariner-Url/)
    expect(await bad({ 'Mariner-Url': '/shop' })).toMatch(/^Mariner-Url/)
    expect(await bad({ 'Mariner-Url': 'ftp://a.test/' })).toMatch(/^Mariner-Url/)
    expect(await bad({ 'Mariner-Stream': 'later' })).toMatch(/^Mariner-Stream: .*later/)
    expect(await bad({ 'Mariner-Base': 'docs' })).toMatch(/^Mariner-Base/)
  })
})
