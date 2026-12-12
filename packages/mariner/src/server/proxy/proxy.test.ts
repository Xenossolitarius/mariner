import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createStorage } from 'unstorage'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formModule } from '../../helm/react-router-form.fixture'
import { contentTag } from '../utils/sha256'
import { renderScope } from '../render/scope'
import { type BundledFile, bundledFiles, type MarinerFiles } from '../serve/files'
import { createHandler, type MarinerHandlerOptions } from '../serve/handler'
import type { RenderIslandsInput } from '../render/call'
import type { RenderService, ServerModule } from '../render/service'
import { nodeSocketFetch } from '../serve/node-fetch'
import { proxySettings } from './options'
import { pageRedirect, redirectLocation } from './buffered'
import { createProxy, strictestCache } from './proxy'

// Mariner in front of the page: the handler over a bundled dist dir, the site's server a fetch function of the test's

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

/**
 * shop: runtime cargo; tags: cargo mode page; both rendered by the test's server module. form: a React Router app whose
 * `/contact` has an action (`formModule`)
 */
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

/** What a render waits for (by the island's props `wait`), released by the test */
const gates = new Map<string, Promise<void>>()

/** Helm of the page view being rendered, as an app's code has it */
const pageHelm = (app: string) =>
  (globalThis as unknown as Record<symbol, { forApp: (app: string) => { navigate: (to: string) => unknown } }>)[
    Symbol.for('mariner.helm')
  ]!.forApp(app)

const navigatorOf = (app: string) => ({
  navigator: {
    render: async (props: Record<string, unknown>, context: { id?: string }) => {
      if (typeof props.wait === 'string') await gates.get(props.wait)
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

type Origin = (request: Request) => Response | Promise<Response>

const proxied = (origin: Origin, options: Partial<MarinerHandlerOptions> = {}, proxy: Record<string, unknown> = {}) => {
  const asked: Request[] = []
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
      proxy: {
        origin: 'http://site.test',
        fetch: async (request) => {
          asked.push(request)
          return origin(request)
        },
        ...proxy,
      },
      ...options,
    },
    { render: () => import('../render/handler-part'), proxy: () => import('./handler-part') },
  )
  const get = (path: string, init: RequestInit = {}) => handler(new Request(`http://localhost${path}`, init))
  return { handler, get, asked, runs, forms }
}

const html = (body: string, headers: Record<string, string> = {}) =>
  new Response(body, { headers: { 'Content-Type': 'text/html; charset=utf-8', ...headers } })

const PAGE = `<!doctype html><html><head><title>Shop</title></head><body>
<h1>Shop</h1>
<mariner-island ssr name="shop" props='{"name":"Bob"}' id="one"><p>loading</p></mariner-island>
<mariner-island ssr name="shop"><script type="application/json">{"name":"Al"}</script>loading</mariner-island>
<mariner-island name="shop" props='{"name":"client"}'>client only</mariner-island>
</body></html>`

/** A page cut every 7 bytes (in a tag, an attribute, a character) */
const chunked = (text: string) =>
  new ReadableStream<Uint8Array>({
    start: (controller) => {
      const bytes = new TextEncoder().encode(text)
      for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.slice(at, at + 7))
      controller.close()
    },
  })

/** A page the test sends as it goes: `write` a part, `end` it */
const controlled = () => {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const stream = new ReadableStream<Uint8Array>({ start: (given) => (controller = given) })
  const encoder = new TextEncoder()
  return { stream, write: (text: string) => controller.enqueue(encoder.encode(text)), end: () => controller.close() }
}

/** A response's text as it arrives: `text` so far, `until(part)` once it holds it, `done` at its end */
const receiving = (response: Response) => {
  const state = { text: '', done: false }
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  const finished = (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      state.text += decoder.decode(value, { stream: true })
    }
    state.done = true
  })()
  const until = async (part: string) => {
    while (!state.text.includes(part)) {
      if (state.done) throw new Error(`the response ended without ${part}: ${state.text}`)
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
  }
  return { state, until, finished }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

afterEach(() => {
  vi.restoreAllMocks()
  gates.clear()
})

describe('the proxy: what passes through', () => {
  it("forwards every request outside the root as it came, with the proxy's headers; answers the root itself", async () => {
    const { get, asked } = proxied((request) =>
      Response.json(
        { path: new URL(request.url).pathname, body: request.body ? 'yes' : 'no' },
        {
          headers: {
            'Mariner-Stream': 'in-order',
            'Mariner-Base': '/x',
            'X-Own': 'kept',
            Connection: 'x-drop',
            'X-Drop': '1',
          },
        },
      ),
    )
    const response = await get('/api/cart?id=1', {
      method: 'POST',
      body: 'a=1',
      headers: {
        Cookie: 'sid=1',
        'Accept-Encoding': 'gzip',
        Connection: 'keep-alive, x-hop',
        'X-Hop': '1',
        Host: 'shop.test',
      },
    })
    expect(await response.json()).toEqual({ path: '/api/cart', body: 'yes' })
    expect(response.headers.get('x-own')).toBe('kept')
    for (const name of ['mariner-stream', 'mariner-base', 'connection', 'x-drop'])
      expect(response.headers.get(name)).toBeNull()
    const [request] = asked
    expect(request!.url).toBe('http://site.test/api/cart?id=1')
    expect(request!.method).toBe('POST')
    expect(request!.redirect).toBe('manual')
    expect(request!.headers.get('cookie')).toBe('sid=1')
    expect(request!.headers.get('accept-encoding')).toBe('identity')
    expect(request!.headers.get('mariner-proxy')).toBe('1')
    expect(request!.headers.get('x-forwarded-host')).toBe('localhost')
    expect(request!.headers.get('x-forwarded-proto')).toBe('http')
    expect(request!.headers.get('x-hop')).toBeNull()

    // Mariner's own paths never reach the site
    expect(await (await get('/mfe/shop/navigator.js')).text()).toBe('export const navigator = "shop"\n')
    expect((await get('/mfe')).status).toBe(404)
    expect(asked).toHaveLength(1)
    // `/mfex` is the site's
    await get('/mfex')
    expect(asked).toHaveLength(2)
  })

  it('passes redirects, errors, HTML of other methods and non-HTML through untouched; 502 when the site is down', async () => {
    const { get, handler } = proxied((request) => {
      const path = new URL(request.url).pathname
      if (path === '/old') return new Response(null, { status: 302, headers: { Location: '/new' } })
      if (path === '/missing') return html(PAGE.replace('Shop', 'Not found'), { 'X-Status': '404' }).clone()
      return new Response(PAGE, { headers: { 'Content-Type': 'text/plain' } })
    })
    const redirect = await get('/old')
    expect(redirect.status).toBe(302)
    expect(redirect.headers.get('location')).toBe('/new')
    expect(await (await get('/plain')).text()).toBe(PAGE)
    expect(await (await get('/plain', { method: 'HEAD' })).text()).toBe('')

    const failing = proxied(() => {
      throw new Error('ECONNREFUSED')
    })
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await failing.get('/')).status).toBe(502)
    expect(error).toHaveBeenCalled()
    handler.close()
  })

  it('leaves a 404 page, a page in another charset and one past maxBody as they came', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { get } = proxied(
      (request) => {
        const path = new URL(request.url).pathname
        if (path === '/missing') return new Response(PAGE, { status: 404, headers: { 'Content-Type': 'text/html' } })
        if (path === '/latin')
          return new Response(PAGE, { headers: { 'Content-Type': 'text/html; charset=iso-8859-1' } })
        return html(PAGE + ' '.repeat(2000), { ETag: '"big"' })
      },
      {},
      { maxBody: 1000 },
    )
    const missing = await get('/missing')
    expect(missing.status).toBe(404)
    expect(await missing.text()).toBe(PAGE)
    expect(await (await get('/latin')).text()).toBe(PAGE)
    const big = await get('/big')
    expect(await big.text()).toBe(PAGE + ' '.repeat(2000))
    expect(big.headers.get('etag')).toBe('"big"')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('maxBody'))
  })
})

describe('the proxy on Deno, whose fetch leaves a body as the site encoded it', () => {
  afterEach(() => vi.unstubAllGlobals())
  const gzipped = (body: string, type: string) =>
    new Response(new Uint8Array(zlib.gzipSync(body)), { headers: { 'Content-Type': type, 'Content-Encoding': 'gzip' } })

  it('decodes a page and renders its islands, and any other answer it sends on', async () => {
    vi.stubGlobal('Deno', {})
    const { get } = proxied((request) =>
      request.url.endsWith('.json') ? gzipped('{"a":1}', 'application/json') : gzipped(PAGE, 'text/html'),
    )
    const page = await get('/')
    expect(page.headers.get('content-encoding')).toBeNull()
    expect(await page.text()).toContain('<p class="shop">Bob')
    const data = await get('/data.json')
    expect(data.headers.get('content-encoding')).toBeNull()
    expect(await data.json()).toEqual({ a: 1 })
  })

  it('leaves the header of a coding it cannot decode: the bytes are still in it', async () => {
    vi.stubGlobal('Deno', {})
    const headers = { 'Content-Type': 'text/css', 'Content-Encoding': 'gzip, made-up' }
    const { get } = proxied(() => new Response('bytes', { headers }))
    const response = await get('/site.css')
    expect(response.headers.get('content-encoding')).toBe('gzip, made-up')
    expect(await response.text()).toBe('bytes')
  })
})

describe('the proxy: buffered pages', () => {
  it("renders the page's ssr islands in one call: HTML and attributes in place, the head, the strictest caching", async () => {
    const { get, runs } = proxied(() =>
      html(PAGE, {
        'Cache-Control': 'public, max-age=60',
        ETag: '"page"',
        'Content-Length': String(PAGE.length),
        Vary: 'Accept-Language',
      }),
    )
    const response = await get('/shop', { headers: { 'Accept-Language': 'de' } })
    const page = await response.text()
    expect(page).toContain('<link rel="stylesheet" href="/mfe/shop/style-Cc22Cc22.css" data-mariner-css="shop">')
    expect(page).toContain(
      '<script type="application/json" data-mariner="cargo" data-app="shop">{"from":"run"}</script>',
    )
    expect(page.indexOf('data-mariner-css')).toBeLessThan(page.indexOf('</head>'))
    expect(page).toContain(
      '<mariner-island ssr name="shop" props=\'{"name":"Bob"}\' id="one" src="/mfe/shop/navigator.js"><p class="shop">Bob cargo={"from":"run"} base=- #one</p></mariner-island>',
    )
    // The props script stays, the fallback goes
    expect(page).toContain(
      '<mariner-island ssr name="shop" src="/mfe/shop/navigator.js"><script type="application/json">{"name":"Al"}</script><p class="shop">Al cargo={"from":"run"} base=- #</p></mariner-island>',
    )
    expect(page).toContain('<mariner-island name="shop" props=\'{"name":"client"}\'>client only</mariner-island>')
    expect(runs).toEqual(['shop/cargo.mjs'])
    // Runtime cargo: the page is the request's
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('etag')).toBeNull()
    expect(response.headers.get('content-length')).toBeNull()
    expect(response.headers.get('vary')).toBe('Accept-Language')
  })

  it("takes the page's embedded cargo for the call (no run, no second script) and the origin's Mariner-Base", async () => {
    const cargo = '<script type="application/json" data-mariner="cargo" data-app="tags">{"tag":"<b>"}</script>'
    const page = `<html><head>${cargo}</head><body><mariner-island ssr name="tags" props='{"name":"T"}'></mariner-island></body></html>`
    const { get, runs } = proxied(() => html(page, { 'Mariner-Base': '/docs' }))
    const out = await (await get('/docs/a')).text()
    expect(out).toContain('<p class="tags">T cargo={"tag":"<b>"} base=/docs #</p>')
    expect(out.match(/data-mariner="cargo"/g)).toHaveLength(1)
    expect(runs).toEqual([])
  })

  it('a page with nothing to render goes out as it came, byte for byte, its validators kept', async () => {
    const page = '<html><body><mariner-island name="shop">client</mariner-island>  é</body></html>'
    const { get } = proxied(() => html(page, { ETag: '"same"', 'Cache-Control': 'public, max-age=60' }))
    const response = await get('/')
    expect(await response.text()).toBe(page)
    expect(response.headers.get('etag')).toBe('"same"')
    expect(response.headers.get('cache-control')).toBe('public, max-age=60')
  })

  it('an island that cannot render loses ssr and keeps its fallback; the others render; props-from is followed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const page = `<head></head><body>
<mariner-island ssr name="gone">fallback a</mariner-island>
<mariner-island ssr name="shop" props='{"fail":true}'>fallback b</mariner-island>
<mariner-island ssr name="shop" props="nope">fallback c</mariner-island>
<mariner-island ssr name="shop" props-from="p">fallback d</mariner-island>
<script type="application/json" id="p">{"name":"from"}</script></body>`
    const { get } = proxied(() => html(page))
    const out = await (await get('/')).text()
    expect(out).toContain('<mariner-island name="gone">fallback a</mariner-island>')
    expect(out).toContain(
      '<mariner-island name="shop" props=\'{"fail":true}\' src="/mfe/shop/navigator.js">fallback b</mariner-island>',
    )
    expect(out).toContain('<mariner-island name="shop" props="nope">fallback c</mariner-island>')
    expect(out).toContain('<p class="shop">from cargo={"from":"run"} base=- #</p></mariner-island>')
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/islands left to the browser: .*the props attribute is not JSON/),
    )
  })

  it("puts the head after <body> when the page has no </head>; the nonce of the page's policy on it", async () => {
    const page = '<body class="x"><mariner-island ssr name="shop"></mariner-island></body>'
    const { get } = proxied(() =>
      html(page, { 'Content-Security-Policy': "script-src 'nonce-abc123' 'strict-dynamic'; style-src 'nonce-abc123'" }),
    )
    const out = await (await get('/')).text()
    expect(out).toMatch(/^<body class="x"><link rel="stylesheet" [^>]* nonce="abc123">/)
  })
})

describe("the proxy: an island's redirect (islandRedirects)", () => {
  const going = (to: string, more = '') =>
    `<html><head></head><body><mariner-island ssr name="shop" props='{"name":"first"}'>a</mariner-island>${more}<mariner-island ssr name="tags" props='{"go":"${to}"}'>wait</mariner-island></body></html>`

  it("off by default: the page goes out, the island's fallback in place for its app to navigate", async () => {
    const { get } = proxied(() => html(going('/login')))
    const response = await get('/account')
    expect(response.status).toBe(200)
    expect(await response.text()).toContain('>wait</mariner-island>')
  })

  it("on: a 302 to the island's target with the site's other headers and cookies, never stored, no body", async () => {
    const { get } = proxied(
      () =>
        html(going('/login?next=%2Faccount#form'), {
          'Cache-Control': 'public, max-age=60',
          'Set-Cookie': 'session=1',
          ETag: '"page"',
          'Last-Modified': 'Mon, 07 Dec 2026 00:00:00 GMT',
          'Content-Length': '500',
          'X-Frame-Options': 'DENY',
          'Mariner-Base': '',
        }),
      {},
      { islandRedirects: true },
    )
    const response = await get('/account')
    expect(response.status).toBe(302)
    expect(Object.fromEntries(response.headers)).toEqual({
      location: '/login?next=%2Faccount#form',
      'cache-control': 'no-store',
      'set-cookie': 'session=1',
      'x-frame-options': 'DENY',
    })
    expect(await response.text()).toBe('')
  })

  it("the page's Mariner-Island-Redirects wins over the option, and never reaches the visitor", async () => {
    const asks = (value: string, islandRedirects: boolean) =>
      proxied(() => html(going('/login'), { 'Mariner-Island-Redirects': value }), {}, { islandRedirects }).get(
        '/account',
      )
    expect((await asks('1', false)).status).toBe(302)
    expect((await asks('true', false)).status).toBe(302)
    const off = await asks('0', true)
    expect(off.status).toBe(200)
    expect(off.headers.get('mariner-island-redirects')).toBeNull()
    expect((await asks('false', true)).status).toBe(200)
    expect((await asks('perhaps', true)).status).toBe(302)
  })

  it('a streamed page goes out: its status is sent before its islands render', async () => {
    for (const mode of ['in-order', 'any-order']) {
      const { get } = proxied(() => html(going('/login'), { 'Mariner-Stream': mode }), {}, { islandRedirects: true })
      const response = await get('/account')
      expect(response.status, mode).toBe(200)
      expect(await response.text(), mode).toContain('wait')
    }
  })

  it("names where to: a path on the page's origin, another site's URL, nothing for the page itself", () => {
    const at = 'https://shop.test/account?tab=1'
    expect(redirectLocation('https://shop.test/login?a=b#c', at)).toBe('/login?a=b#c')
    expect(redirectLocation('/login', at)).toBe('/login')
    expect(redirectLocation('https://id.test/sign-in', at)).toBe('https://id.test/sign-in')
    expect(redirectLocation('http://shop.test/login', at)).toBe('http://shop.test/login')
    // The page itself, its hash aside (a server never sees one): the visitor would come back for ever
    expect(redirectLocation('https://shop.test/account?tab=1', at)).toBeUndefined()
    expect(redirectLocation('https://shop.test/account?tab=1#top', at)).toBeUndefined()
    expect(redirectLocation('https://shop.test/account?tab=2', at)).toBe('/account?tab=2')
    // `//host` in a Location is another host's: one slash
    expect(redirectLocation('https://shop.test//evil.test/x', at)).toBe('/evil.test/x')
    expect(redirectLocation('https://shop.test/\\evil.test/x', at)).toBe('/evil.test/x')
    expect(redirectLocation('javascript:alert(1)', at)).toBeUndefined()
    expect(redirectLocation('https://', at)).toBeUndefined()
    // A header's characters only
    expect(redirectLocation('/é\r\nSet-Cookie: a=1', at)).toBe('/%C3%A9Set-Cookie:%20a=1')
    // A call that gave no URL
    expect(redirectLocation('/login?a=b')).toBe('/login?a=b')
    expect(redirectLocation('https://id.test/')).toBe('https://id.test/')
    expect(
      pageRedirect(
        [{}, { redirect: at }, { redirect: 'https://shop.test/b' }, { redirect: 'https://shop.test/c' }],
        at,
      ),
    ).toEqual({ location: '/b', status: 302 })
    expect(pageRedirect([{}, { redirect: at }], at)).toBeUndefined()
    // Where a form's action sent the visitor: before any other, the page itself too, with the others off
    const sent = { redirect: at, submitted: true as const }
    expect(pageRedirect([{ redirect: '/b' }, sent], at)).toEqual({ location: '/account?tab=1', status: 303 })
    expect(pageRedirect([{ redirect: '/b' }, sent], at, false)).toEqual({ location: '/account?tab=1', status: 303 })
    expect(pageRedirect([{ redirect: '/b' }, { submitted: true }], at, false)).toBeUndefined()
  })
})

describe("the proxy: a form an app's action takes (islandActions)", () => {
  const page = (headers: Record<string, string> = {}) =>
    html(`<html><head></head><body><mariner-island ssr name="form">wait</mariner-island></body></html>`, headers)
  const FORM = { 'Content-Type': 'application/x-www-form-urlencoded', Origin: 'http://localhost' }
  const send = (body: BodyInit, headers: Record<string, string> = FORM): RequestInit => ({
    method: 'POST',
    body,
    headers,
  })

  it('off by default: the form goes to the site, its page passes through untouched, no action', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { get, asked, forms } = proxied(() => page())
    const response = await get('/contact', send('message=hi'))
    expect(await response.text()).toContain('<mariner-island ssr name="form">wait')
    expect(await asked[0]!.text()).toBe('message=hi')
    expect(forms).toEqual([])
    // A page asking for it says what is missing, once
    const asking = proxied(() => page({ 'Mariner-Island-Actions': '1' }))
    const passed = await asking.get('/contact', send('message=hi'))
    expect(passed.headers.get('mariner-island-actions')).toBeNull()
    expect(asking.forms).toEqual([])
    expect(warn.mock.calls.map(([line]) => line as string)).toEqual([
      expect.stringContaining("does nothing without the proxy's islandActions (--island-actions)"),
    ])
  })

  it("on: the site gets the form, then the page's app runs its action: its data, its cookies after the site's", async () => {
    const { get, asked, forms } = proxied(
      () => page({ 'Set-Cookie': 'site=1', 'Cache-Control': 'public, max-age=60', ETag: '"p"' }),
      {},
      { islandActions: true, mode: 'any-order' },
    )
    const response = await get('/contact', send('message=hi'))
    expect(response.status).toBe(200)
    const body = await response.text()
    expect(body).toContain('guest: got hi')
    expect(body).toContain('"actionData":{"contact":{"text":"got hi"}}')
    // Buffered whatever the mode: the cookies are headers
    expect(body).not.toContain('mariner-swap')
    expect(response.headers.getSetCookie()).toEqual(['site=1', 'flash=sent; Path=/'])
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('etag')).toBeNull()
    expect(asked[0]!.method).toBe('POST')
    expect(await asked[0]!.text()).toBe('message=hi')
    expect(forms).toEqual(['hi'])
    // A GET of the same page runs none
    expect(await (await get('/contact')).text()).toContain('guest: nothing sent')
    expect(forms).toEqual(['hi'])
  })

  it('answers 303 where the action sends the visitor, the page itself too, with islandRedirects off; the cookies with it', async () => {
    const { get } = proxied(() => page({ 'Set-Cookie': 'site=1' }), {}, { islandActions: true })
    for (const to of ['/contact/1', '/contact']) {
      const response = await get('/contact', send(`go=${encodeURIComponent(to)}`))
      expect(response.status, to).toBe(303)
      expect(response.headers.get('location'), to).toBe(to)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.getSetCookie()).toEqual(['site=1', 'flash=sent; Path=/'])
      expect(await response.text()).toBe('')
    }
  })

  it('takes a multipart form with a file, byte for byte', async () => {
    const { get, asked, forms } = proxied(() => page(), {}, { islandActions: true })
    const fields = new FormData()
    fields.append('message', 'čšž')
    fields.append('file', new File(['bytes \u0000'], 'a.bin'))
    const response = await get('/contact', { method: 'POST', body: fields, headers: { Origin: 'http://localhost' } })
    expect(await response.text()).toContain('guest: got čšž a.bin: bytes ')
    expect(forms).toEqual(['čšž a.bin: bytes \u0000'])
    expect((await asked[0]!.formData()).get('message')).toBe('čšž')
  })

  it("never for another site's form: its page as for a GET, the visitor's cookies do no harm", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { get, forms } = proxied(() => page(), {}, { islandActions: true })
    const response = await get('/contact', send('message=hi', { ...FORM, Origin: 'https://evil.test' }))
    expect(await response.text()).toContain('guest: nothing sent')
    expect(forms).toEqual([])
    expect(warn.mock.calls[0]?.[0]).toContain('a form another site sent (https://evil.test)')
  })

  it("leaves alone what is not a page's form: the site's own (Mariner-Island-Actions: 0), JSON, another status", async () => {
    const answers: Record<string, () => Response> = {
      '/contact': () => page({ 'Mariner-Island-Actions': '0' }),
      '/json': () => page(),
      '/denied': () => new Response('<mariner-island ssr name="form">', { status: 419 }),
    }
    const { get, forms } = proxied((request) => answers[new URL(request.url).pathname]!(), {}, { islandActions: true })
    const own = await get('/contact', send('message=hi'))
    expect(await own.text()).toContain('<mariner-island ssr name="form">wait')
    expect(own.headers.get('mariner-island-actions')).toBeNull()
    expect(await (await get('/json', send('{}', { 'Content-Type': 'application/json' }))).text()).toContain('>wait<')
    expect((await get('/denied', send('message=hi'))).status).toBe(419)
    expect(forms).toEqual([])
  })

  it('sends a form past maxBody to the site alone, whole', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { get, asked, forms } = proxied(() => page(), {}, { islandActions: true, maxBody: 200 })
    const response = await get('/contact', send(`message=${'x'.repeat(500)}`))
    expect(await response.text()).toContain('>wait<')
    expect(await asked[0]!.text()).toBe(`message=${'x'.repeat(500)}`)
    expect(forms).toEqual([])
    expect(warn.mock.calls[0]?.[0]).toContain('a form past 200 bytes goes to the site alone')
  })

  it('checks the option: a boolean', () => {
    expect(() => proxySettings({ origin: 'http://site.test', islandActions: 'yes' as unknown as boolean })).toThrow(
      'proxy.islandActions: a boolean',
    )
  })
})

describe('the proxy: pages streamed in order', () => {
  it('sends what precedes an island at once and each island in place once rendered, with its head part and marker', async () => {
    let release!: () => void
    gates.set('g', new Promise<void>((resolve) => (release = resolve)))
    const page = `<html><head><title>t</title></head><body><h1>Top</h1>
<mariner-island ssr name="shop" props='{"name":"A","wait":"g"}'>a</mariner-island>
<p>between</p>
<mariner-island ssr name="shop" props='{"name":"B"}' id="b">b</mariner-island>
<mariner-island ssr name="gone">g</mariner-island>
<footer>end</footer></body></html>`
    const { get } = proxied(() => html(page, { 'Mariner-Stream': 'in-order', 'Cache-Control': 'public, max-age=60' }))
    const response = await get('/')
    expect(response.headers.get('cache-control')).toBe('no-store, private')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('mariner-stream')).toBeNull()
    const seedCookie = response.headers.getSetCookie().find((cookie) => cookie.startsWith('mariner_seed='))
    expect(seedCookie).toMatch(/^mariner_seed=[\w-]+; Max-Age=2592000; Path=\/; SameSite=Lax; HttpOnly$/)

    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let received = ''
    // Up to the first island, then the start part (its stylesheet and module), before its render ended
    while (!received.includes('modulepreload')) received += decoder.decode((await reader.read()).value)
    expect(received).toContain('<h1>Top</h1>')
    expect(received).not.toContain('<p class="shop">')
    release()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      received += decoder.decode(value)
    }
    expect(received).toContain('<link rel="stylesheet" href="/mfe/shop/style-Cc22Cc22.css" data-mariner-css="shop">')
    expect(received).toContain(
      '<link rel="modulepreload" href="/mfe/shop/navigator.js"><template data-mariner-result="shop">',
    )
    expect(received).toMatch(
      /<template data-mariner-result="shop"><script type="application\/json" data-mariner="cargo" data-app="shop">\{"from":"run"\}<\/script><\/template><mariner-swap hidden><\/mariner-swap><mariner-island ssr name="shop" props='\{"name":"A","wait":"g"\}' id="mariner-1" src="\/mfe\/shop\/navigator.js"><p class="shop">A cargo=\{"from":"run"\} base=- #mariner-1<\/p><\/mariner-island><mariner-swap hidden><\/mariner-swap>\n<p>between<\/p>/,
    )
    // The second island came in the next call, carrying the context: no second cargo or stylesheet
    expect(received).toContain(
      `<mariner-island ssr name="shop" props='{"name":"B"}' id="b" src="/mfe/shop/navigator.js"><p class="shop">B cargo={"from":"run"} base=- #b</p></mariner-island><mariner-swap hidden></mariner-swap>`,
    )
    expect(received.match(/data-mariner-css/g)).toHaveLength(1)
    expect(received.match(/data-mariner="cargo"/g)).toHaveLength(1)
    // An app it cannot render: its fallback, no ssr (the id the call needed kept), its marker
    expect(received).toContain(
      '<mariner-island name="gone" id="mariner-2">g</mariner-island><mariner-swap hidden></mariner-swap>',
    )
    expect(received).toContain('<footer>end</footer></body></html>')
  })

  it('takes the seed cookie the visitor has; props-from islands and a page cut anywhere', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const page = `<html><head></head><body><mariner-island ssr name="shop" props-from="p">x</mariner-island><mariner-island ssr name="tags" props='{"name":"T"}'>t</mariner-island><script type="application/json" id="p">{}</script></body></html>`
    const { get } = proxied(
      () => new Response(chunked(page), { headers: { 'Content-Type': 'text/html', 'Mariner-Stream': 'in-order' } }),
    )
    const response = await get('/', { headers: { Cookie: 'mariner_seed=abc' } })
    expect(response.headers.getSetCookie()).toEqual([])
    const out = await response.text()
    // The start part (its stylesheet and module) before the island it is for
    expect(out).toContain(
      '<mariner-island name="shop" props-from="p">x</mariner-island><link rel="stylesheet" href="/mfe/tags/style-Cc22Cc22.css" data-mariner-css="tags">\n<link rel="modulepreload" href="/mfe/tags/navigator.js"><mariner-island ssr name="tags"',
    )
    expect(out).toContain('<p class="tags">T cargo=null base=- #mariner-1</p>')
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('props-from is read in buffered mode only'))
  })

  it("streams in order when the options say so, the page's own Mariner-Stream: buffered winning", async () => {
    const page = '<body><mariner-island ssr name="shop" props=\'{"name":"S"}\'></mariner-island></body>'
    const { get } = proxied(
      (request) => html(page, new URL(request.url).pathname === '/b' ? { 'Mariner-Stream': 'buffered' } : {}),
      {},
      { mode: 'in-order', base: '/opt' },
    )
    const streamed = await get('/s')
    expect(streamed.headers.get('cache-control')).toBe('no-store, private')
    expect(await streamed.text()).toContain('base=/opt #mariner-1</p></mariner-island><mariner-swap hidden>')
    const buffered = await get('/b')
    expect(buffered.headers.get('cache-control')).toBe('no-store')
    expect(await buffered.text()).not.toContain('mariner-swap')
  })

  /** A service whose island's HTML comes in parts: the shell, then each piece, the second once `gate` resolved */
  const inParts = (gate: Promise<void>, end: 'last' | 'error' | 'lost') => {
    const inputs: RenderIslandsInput[] = []
    const service = {
      renderIslands: async () => {
        throw new Error('unused')
      },
      renderIslandsStream: async function* (input: RenderIslandsInput) {
        inputs.push(input)
        const id = input.islands[0]!.id!
        yield { type: 'start' as const, head: '' }
        const island = { app: 'shop', id, html: '<p>shell</p>', attributes: { src: '/s.js', ssr: '' }, ms: 1 }
        yield { type: 'app' as const, app: 'shop', islands: [{ ...island, rest: true as const }], head: '', markup: '' }
        yield { type: 'rest' as const, app: 'shop', id, html: '<div hidden id="S:0">part</div>' }
        await gate
        yield { type: 'rest' as const, app: 'shop', id, html: '<script>$RC()</script>' }
        if (end === 'lost') throw new Error('gone')
        yield {
          type: 'rest' as const,
          app: 'shop',
          id,
          html: '',
          last: true as const,
          ...(end === 'error' && { error: 'no harbour' }),
        }
        yield { type: 'end' as const, context: 'c', cacheControl: 'no-store', cookies: [] }
      },
      close: async () => {},
    }
    const proxy = createProxy({
      settings: proxySettings({
        origin: 'http://site.test',
        mode: 'in-order',
        fetch: async () =>
          html('<body><h1>Top</h1><mariner-island ssr name="shop">a</mariner-island><footer>end</footer></body>'),
      }),
      service: async () => service as unknown as RenderService,
      overrides: false,
    })
    return { proxy, inputs }
  }

  it("an island's HTML in parts (React's Suspense parts): its pieces after its marker, what follows after the last", async () => {
    let release!: () => void
    const { proxy, inputs } = inParts(new Promise<void>((resolve) => (release = resolve)), 'last')
    const received = receiving(await proxy(new Request('http://localhost/')))
    await received.until('part</div>')
    // The island and its marker (it hydrates at its shell), its first piece; the page held until its last
    expect(received.state.text).toBe(
      '<body><h1>Top</h1><mariner-island ssr name="shop" id="mariner-1" src="/s.js"><p>shell</p></mariner-island><mariner-swap hidden></mariner-swap><div hidden id="S:0">part</div>',
    )
    await pause(20)
    expect(received.state.text).not.toContain('<footer>')
    release()
    await received.finished
    expect(received.state.text).toBe(
      '<body><h1>Top</h1><mariner-island ssr name="shop" id="mariner-1" src="/s.js"><p>shell</p></mariner-island><mariner-swap hidden></mariner-swap><div hidden id="S:0">part</div><script>$RC()</script><footer>end</footer></body>',
    )
    // An in-order call asks for the parts
    expect(inputs[0]).toMatchObject({ inOrder: true })
  })

  it('a rest that failed or never ended: what came stays, the page goes on, one warning line', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    for (const end of ['error', 'lost'] as const) {
      const { proxy } = inParts(Promise.resolve(), end)
      const out = await (await proxy(new Request('http://localhost/'))).text()
      expect(out).toContain('</mariner-island><mariner-swap hidden></mariner-swap><div hidden id="S:0">part</div>')
      expect(out).toMatch(/<script>\$RC\(\)<\/script><footer>end<\/footer><\/body>$/)
    }
    const lines = warn.mock.calls.map(([text]) => String(text))
    expect(lines.some((line) => line.includes('shop: no harbour'))).toBe(true)
    expect(lines.some((line) => line.includes('shop (gone)'))).toBe(true)
  })
})

describe('the proxy: pages streamed in any order', () => {
  it('sends each ssr island at once as a stream island, and each result before the last </body> as it ends', async () => {
    let release!: () => void
    gates.set('g', new Promise<void>((resolve) => (release = resolve)))
    const origin = controlled()
    origin.write(`<html><head><title>t</title></head><body><h1>Top</h1>
<table><tr><td><mariner-island ssr name="shop" props='{"name":"A","wait":"g"}'>a</mariner-island></td></tr></table>
<ul><li><mariner-island ssr="" name="tags" props='{"name":"T"}' id="t">t</mariner-island></li></ul>
<p>after</p>`)
    const { get } = proxied(
      () =>
        new Response(origin.stream, {
          headers: { 'Content-Type': 'text/html', 'Mariner-Stream': 'any-order', 'Cache-Control': 'public' },
        }),
    )
    const response = await get('/')
    expect(response.headers.get('cache-control')).toBe('no-store, private')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('mariner-stream')).toBeNull()
    expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith('mariner_seed='))).toBe(true)
    const received = receiving(response)
    await received.until('<p>after</p>')
    // Each island at once, its app's early head (stylesheet and module) before it, `ssr` now `stream`, an id given
    expect(received.state.text).toContain(
      `<td><link rel="stylesheet" href="/mfe/shop/style-Cc22Cc22.css" data-mariner-css="shop">\n<link rel="modulepreload" href="/mfe/shop/navigator.js"><mariner-island stream name="shop" props='{"name":"A","wait":"g"}' id="mariner-1">a</mariner-island></td>`,
    )
    expect(received.state.text).toContain(
      `<li><link rel="stylesheet" href="/mfe/tags/style-Cc22Cc22.css" data-mariner-css="tags">\n<link rel="modulepreload" href="/mfe/tags/navigator.js"><mariner-island stream name="tags" props='{"name":"T"}' id="t">t</mariner-island></li>`,
    )
    // tags rendered, but no result goes out before the page's body ended: never mid-page
    await pause(30)
    expect(received.state.text).not.toContain('data-mariner-result')
    origin.write('</body>')
    await pause(30)
    expect(received.state.text).not.toContain('data-mariner-result')
    origin.write('</html>')
    origin.end()
    await received.until('<mariner-swap hidden></mariner-swap>')
    expect(received.state.text).toContain(
      '<p>after</p><template data-mariner-result="tags"><template data-mariner-island="t" src="/mfe/tags/navigator.js" ssr><p class="tags">T cargo=null base=- #t</p></template></template><mariner-swap hidden></mariner-swap>',
    )
    // shop's render still runs: the end of the page waits for it
    expect(received.state.text).not.toContain('</body>')
    release()
    await received.finished
    expect(received.state.text).toMatch(
      /<mariner-swap hidden><\/mariner-swap><template data-mariner-result="shop"><script type="application\/json" data-mariner="cargo" data-app="shop">\{"from":"run"\}<\/script><template data-mariner-island="mariner-1" src="\/mfe\/shop\/navigator.js" ssr><p class="shop">A cargo=\{"from":"run"\} base=- #mariner-1<\/p><\/template><\/template><mariner-swap hidden><\/mariner-swap><\/body><\/html>$/,
    )
    expect(received.state.text.match(/data-mariner-css/g)).toHaveLength(2)
  })

  it('puts the results after an island past a </body>, at the end of a page without one; a page cut anywhere', async () => {
    const past = `<body><mariner-island ssr name="shop" props='{"name":"S"}'>s</mariner-island></body>
<mariner-island ssr name="tags" props='{"name":"T"}'>t</mariner-island><p>tail</p>`
    const open = `<p>x</p><mariner-island ssr name="shop" props='{"name":"S"}' id="mariner-1">s</mariner-island><mariner-island ssr name="shop" props='{"name":"U"}'>u</mariner-island><p>tail</p>`
    const { get } = proxied(
      (request) =>
        new Response(chunked(new URL(request.url).pathname === '/past' ? past : open), {
          headers: { 'Content-Type': 'text/html' },
        }),
      {},
      { mode: 'any-order' },
    )
    const pastOut = await (await get('/past')).text()
    expect(pastOut).toContain('</body>\n<link rel="stylesheet" href="/mfe/tags/style-Cc22Cc22.css"')
    expect(pastOut).toMatch(
      /<mariner-island stream name="tags" props='\{"name":"T"\}' id="mariner-2">t<\/mariner-island><p>tail<\/p>(<template data-mariner-result="(shop|tags)">.*?<mariner-swap hidden><\/mariner-swap>){2}$/,
    )
    const openOut = await (await get('/open')).text()
    // The page's own mariner-1 skipped; the second island of shop goes in a call after the first, with its context
    expect(openOut).toContain(
      `<mariner-island stream name="shop" props='{"name":"U"}' id="mariner-2">u</mariner-island>`,
    )
    expect(openOut).toMatch(/<p>tail<\/p><template data-mariner-result="shop">.*<mariner-swap hidden><\/mariner-swap>$/)
    expect(openOut).toContain('<p class="shop">S cargo={"from":"run"} base=- #mariner-1</p>')
    expect(openOut).toContain('<p class="shop">U cargo={"from":"run"} base=- #mariner-2</p>')
    expect(openOut.match(/data-mariner="cargo"/g)).toHaveLength(1)
  })

  it('islands that fail: no HTML in their result, those it cannot send mount at once; Mariner-Stream: true', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const page = `<body><mariner-island ssr name="shop" props='{"name":"F","fail":true}'>f</mariner-island><mariner-island ssr name="gone">g</mariner-island><mariner-island ssr name="shop" props='{bad'>b</mariner-island><mariner-island ssr name="tags" id="d" props='{"name":"1"}'>1</mariner-island><mariner-island ssr name="tags" id="d">2</mariner-island></body>`
    const { get } = proxied(() => html(page, { 'Mariner-Stream': 'true' }))
    const out = await (await get('/')).text()
    // Its render failed: the result gives the pinned src and no HTML (the island mounts over its fallback at the swap)
    expect(out).toContain(
      `<mariner-island stream name="shop" props='{"name":"F","fail":true}' id="mariner-1">f</mariner-island>`,
    )
    expect(out).toContain('<template data-mariner-island="mariner-1" src="/mfe/shop/navigator.js"></template>')
    // An app it cannot render: a result with nothing in it
    expect(out).toContain('<mariner-island stream name="gone" id="mariner-2">g</mariner-island>')
    expect(out).toContain('<template data-mariner-island="mariner-2"></template>')
    // Islands it cannot send: neither ssr nor stream, as the page wrote them
    expect(out).toContain(`<mariner-island name="shop" props='{bad'>b</mariner-island>`)
    expect(out).toContain('<mariner-island name="tags" id="d">2</mariner-island>')
    expect(out).toMatch(/<mariner-swap hidden><\/mariner-swap><\/body>$/)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('islands left to the browser'))
    const line = warn.mock.calls.map(([text]) => String(text)).find((text) => text.includes('left to the browser'))!
    expect(line).toContain('shop: shop failed on purpose')
    expect(line).toContain("is the page's twice")
  })

  it('a call that fails before its early head: its islands mount at once; after it: they wait for the runtime', async () => {
    const error = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const service = {
      renderIslands: async () => {
        throw new Error('unused')
      },
      renderIslandsStream: async function* (input: RenderIslandsInput) {
        if (input.islands[0]!.app === 'early') throw new Error('no service')
        yield { type: 'start' as const, head: '' }
        throw new Error('lost')
      },
      close: async () => {},
    }
    const proxy = createProxy({
      settings: proxySettings({
        origin: 'http://site.test',
        mode: 'any-order',
        fetch: async () =>
          html(
            '<body><mariner-island ssr name="early">e</mariner-island><mariner-island ssr name="late">l</mariner-island></body>',
          ),
      }),
      service: async () => service as unknown as RenderService,
      overrides: false,
    })
    const out = await (await proxy(new Request('http://localhost/'))).text()
    expect(out).toBe(
      '<body><mariner-island name="early">e</mariner-island><mariner-island stream name="late" id="mariner-2">l</mariner-island></body>',
    )
    expect(error).toHaveBeenCalledWith(
      expect.stringMatching(/early \(no service\).*late \(lost\)|late \(lost\).*early \(no service\)/),
    )
  })
})

describe('the proxy: a page whose bytes are no UTF-8', () => {
  // windows-1252, said only by its meta tag (no charset in its Content-Type): é is 0xE9, à 0xE0. The page's bytes go
  // out as they came; the HTML written in is UTF-8 (Zoë's ë: C3 AB, read as windows-1252 Ã«)
  const page = Uint8Array.from(
    `<html><head><meta charset="windows-1252"><title>Caf\xe9</title></head><body><p>\xe9t\xe9</p>` +
      `<mariner-island ssr name="shop" props='{"name":"Zo\\u00eb"}' id="one"><p>\xe0 venir</p></mariner-island>` +
      `<p>fin \xe9</p></body></html>`,
    (char) => char.charCodeAt(0),
  )
  /** The page cut every 5 bytes */
  const chunks = () =>
    new ReadableStream<Uint8Array>({
      start: (controller) => {
        for (let at = 0; at < page.length; at += 5) controller.enqueue(page.slice(at, at + 5))
        controller.close()
      },
    })
  const windows1252 = new TextDecoder('windows-1252')
  const replacement = (bytes: Uint8Array) =>
    bytes.some((byte, at) => byte === 0xef && bytes[at + 1] === 0xbf && bytes[at + 2] === 0xbd)

  it.each(['buffered', 'in-order', 'any-order'])(
    '%s: the page byte for byte, the rendered HTML in UTF-8',
    async (mode) => {
      const { get } = proxied(
        () => new Response(chunks(), { headers: { 'Content-Type': 'text/html', 'Mariner-Stream': mode } }),
      )
      const out = new Uint8Array(await (await get('/')).arrayBuffer())
      expect(replacement(out)).toBe(false)
      const text = windows1252.decode(out)
      expect(text).toContain('<title>Caf\xe9</title>')
      expect(text).toContain('<p>\xe9t\xe9</p>')
      expect(text).toContain('<p>fin \xe9</p>')
      expect(text).toContain('<p class="shop">Zo\xc3\xab cargo={"from":"run"} base=- #one</p>')
      if (mode === 'any-order') expect(text).toContain('<p>\xe0 venir</p>')
      else expect(text).not.toContain('\xe0 venir')
    },
  )
})

describe('the proxy: a visitor who leaves a streamed page', () => {
  it.each(['in-order', 'any-order'])(
    '%s: the calls end, nothing more is written, nothing is thrown (the server goes on)',
    async (mode) => {
      // A call ending after the reader went away once wrote into the closed stream: an unhandled rejection, which
      // ended the process of `sail serve --proxy`
      const unhandled: unknown[] = []
      const note = (reason: unknown) => unhandled.push(reason)
      process.on('unhandledRejection', note)
      const warn = vi.spyOn(console, 'warn')
      const error = vi.spyOn(console, 'error')
      try {
        let release!: () => void
        gates.set('g', new Promise<void>((resolve) => (release = resolve)))
        const origin = controlled()
        origin.write(`<html><head></head><body><h1>Top</h1>
<mariner-island ssr name="shop" props='{"name":"A","wait":"g"}'>a</mariner-island>
<p>after</p>`)
        const { get } = proxied(
          () => new Response(origin.stream, { headers: { 'Content-Type': 'text/html', 'Mariner-Stream': mode } }),
        )
        const left = new AbortController()
        const response = await get('/', { signal: left.signal })
        const reader = response.body!.getReader()
        expect(new TextDecoder().decode((await reader.read()).value)).toContain('<h1>Top</h1>')
        // What toNodeListener does when the connection closes: the request's signal, then the body cancelled
        left.abort()
        await reader.cancel()
        // The site's body is cancelled; the render the call waited for ends now, its result going nowhere
        expect(() => origin.write('</body></html>')).toThrow()
        release()
        await pause(30)
        expect(unhandled).toEqual([])
        // No island went to the browser: no line about it, no error
        expect(warn).not.toHaveBeenCalled()
        expect(error).not.toHaveBeenCalled()
      } finally {
        process.off('unhandledRejection', note)
      }
    },
  )
})

describe('the proxy: whole pages kept', () => {
  // keep: no cargo, its renders kept 30 s by the region cookie (`ssr: { cache }`); tags: no policy
  const KEEP = {
    ...DIST,
    'keep/navigator.js': 'export const navigator = "keep"\n',
    'keep/mariner-manifest.json': JSON.stringify({
      ...manifest('keep', null),
      ssr: {
        server: 'server-Ss11Ss11.mjs',
        css: ['style-Cc22Cc22.css'],
        cache: { maxAge: 30, vary: { cookies: ['region'] } },
      },
    }),
    'keep/server-Ss11Ss11.mjs': 'export const navigator = {}\n',
    'keep/style-Cc22Cc22.css': '.keep{}',
  }
  const page = (apps: string[]) =>
    `<html><head></head><body>${apps.map((app, i) => `<mariner-island ssr name="${app}" props='{"name":"${app}${i}"}'>wait</mariner-island>`).join('')}</body></html>`
  const keeping = (
    origin: Origin = () =>
      html(page(['keep', 'keep']), { 'Cache-Control': 'public, s-maxage=60', Vary: 'Accept-Language' }),
    proxy: Record<string, unknown> = {},
  ) => proxied(origin, { files: bundledFiles(table(KEEP)) }, proxy)

  it('answers a page the site lets shared caches keep and whose apps keep their renders from the cache', async () => {
    const { handler, get, asked } = keeping()
    const first = await get('/shop?q=1')
    const body = await first.text()
    expect(body).toContain('<p class="keep">keep0 cargo=null base=- #</p>')
    expect(first.headers.get('cache-control')).toBe('no-cache')
    expect(first.headers.get('age')).toBeNull()
    const second = await get('/shop?q=1')
    expect(await second.text()).toBe(body)
    expect(asked).toHaveLength(1)
    expect(second.headers.get('age')).toBe('0')
    expect(second.headers.get('cache-control')).toBe('no-cache')
    expect(second.headers.get('vary')).toBe(first.headers.get('vary'))
    expect(second.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(handler.pageCacheStats()).toMatchObject({ hits: 1, misses: 1, entries: 1 })
    // Another query is another page
    await get('/shop?q=2')
    expect(asked).toHaveLength(2)
  })

  it("keys the page by the headers the site's Vary names and the request parts the apps' vary names", async () => {
    const { get, asked } = keeping()
    await get('/', { headers: { 'Accept-Language': 'de', Cookie: 'region=eu; session=1' } })
    await get('/', { headers: { 'Accept-Language': 'de', Cookie: 'region=eu; session=2' } })
    expect(asked).toHaveLength(1)
    await get('/', { headers: { 'Accept-Language': 'fr', Cookie: 'region=eu' } })
    expect(asked).toHaveLength(2)
    await get('/', { headers: { 'Accept-Language': 'de', Cookie: 'region=us' } })
    expect(asked).toHaveLength(3)
  })

  it('asks the site again for a request wanting a fresh page, and keeps nothing for one with Authorization', async () => {
    const { get, asked } = keeping()
    await get('/')
    await get('/', { headers: { 'Cache-Control': 'no-cache' } })
    expect(asked).toHaveLength(2)
    await get('/')
    expect(asked).toHaveLength(2)
    await get('/a', { headers: { Authorization: 'Bearer x' } })
    await get('/a', { headers: { Authorization: 'Bearer x' } })
    await get('/b', { method: 'HEAD' })
    await get('/b', { method: 'HEAD' })
    expect(asked).toHaveLength(6)
  })

  it('keeps nothing the site keeps to itself, an app that keeps no renders, a failed island, per-request cargo', async () => {
    const cases: [string, Origin][] = [
      ['private', () => html(page(['keep']), { 'Cache-Control': 'private, max-age=60' })],
      ['no lifetime', () => html(page(['keep']), { 'Cache-Control': 'public' })],
      ['a cookie', () => html(page(['keep']), { 'Cache-Control': 'public, max-age=60', 'Set-Cookie': 's=1' })],
      ['no policy', () => html(page(['keep', 'tags']), { 'Cache-Control': 'public, max-age=60' })],
      ['runtime cargo', () => html(page(['shop']), { 'Cache-Control': 'public, max-age=60' })],
      [
        'a failure',
        () =>
          html(`<body><mariner-island ssr name="keep" props='{"fail":true}'>x</mariner-island></body>`, {
            'Cache-Control': 'public, max-age=60',
          }),
      ],
    ]
    for (const [name, origin] of cases) {
      const { get, asked, handler } = keeping(origin)
      await (await get('/')).text()
      await (await get('/')).text()
      expect(asked, name).toHaveLength(2)
      expect(handler.pageCacheStats()?.entries, name).toBe(0)
    }
  })

  it("keeps no page whose island redirects, the visitor's 302 or the page itself", async () => {
    for (const islandRedirects of [true, false]) {
      const { get, asked, handler } = keeping(
        () =>
          html(`<body><mariner-island ssr name="keep" props='{"go":"/login"}'>x</mariner-island></body>`, {
            'Cache-Control': 'public, max-age=60',
          }),
        { islandRedirects },
      )
      expect((await get('/')).status).toBe(islandRedirects ? 302 : 200)
      await get('/')
      expect(asked).toHaveLength(2)
      expect(handler.pageCacheStats()?.entries).toBe(0)
    }
  })

  it('answers a page another process kept from the store they share: the site asked once for both', async () => {
    const storage = createStorage()
    const one = keeping(undefined, { cache: { store: storage } })
    const two = keeping(undefined, { cache: { store: storage } })
    const first = await one.get('/shop?q=1')
    const body = await first.text()
    // The store's writes are not waited for
    await new Promise((resolve) => setTimeout(resolve, 10))
    const second = await two.get('/shop?q=1')
    expect(await second.text()).toBe(body)
    expect(second.headers.get('age')).not.toBeNull()
    expect(one.asked.length + two.asked.length).toBe(1)
    expect(two.handler.pageCacheStats()).toMatchObject({ hits: 1, misses: 0, store: { hits: 2, failures: 0 } })
    expect((await storage.getKeys()).sort()).toEqual([
      expect.stringMatching(/^mariner:page:v1:d:/),
      expect.stringMatching(/^mariner:page:v1:p:/),
    ])
    // Its own copy now: the next answer comes from the process
    await two.get('/shop?q=1')
    expect(two.handler.pageCacheStats()).toMatchObject({ hits: 2, store: { hits: 2 } })
  })

  it("lets a process's page views asking while the page renders wait for it (with a store): one render", async () => {
    let release!: () => void
    gates.set('kept', new Promise<void>((resolve) => (release = resolve)))
    const waiting = `<html><head></head><body><mariner-island ssr name="keep" props='{"name":"keep","wait":"kept"}'>w</mariner-island></body></html>`
    const origin = () => html(waiting, { 'Cache-Control': 'public, max-age=60' })
    const { get, asked, handler } = keeping(origin, { cache: { store: createStorage() } })
    // The first page view's descriptor makes the others find its flight
    const first = get('/')
    await new Promise((resolve) => setTimeout(resolve, 20))
    const others = [get('/'), get('/')]
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()
    const bodies = await Promise.all([first, ...others].map(async (answer) => (await answer).text()))
    expect(new Set(bodies).size).toBe(1)
    expect(bodies[0]).toContain('<p class="keep">keep cargo=null')
    expect(asked).toHaveLength(1)
    expect(handler.pageCacheStats()).toMatchObject({ misses: 1 })
    gates.delete('kept')
  })

  describe.each(['in-order', 'any-order'])('streamed %s', (mode) => {
    /** Two apps' worth of calls: the first island alone in its chunk, so `keep` renders in two calls */
    const PARTS = [
      `<html><head><title>t</title></head><body><h1>Ü</h1><mariner-island ssr name="keep" id="a" props='{"name":"A"}'>wait</mariner-island>`,
      `<p>between</p><mariner-island ssr name="other" id="b" props='{"name":"B"}'>wait</mariner-island>`,
      `<mariner-island ssr name="keep" id="c" props='{"name":"C"}'>wait</mariner-island><footer>end</footer></body></html>`,
    ]
    const OTHER = {
      ...KEEP,
      'other/navigator.js': 'export const navigator = "other"\n',
      'other/mariner-manifest.json': KEEP['keep/mariner-manifest.json'].replaceAll('"keep"', '"other"'),
      'other/server-Ss11Ss11.mjs': 'export const navigator = {}\n',
      'other/style-Cc22Cc22.css': '.other{}',
    }
    const CACHED = { 'Cache-Control': 'public, s-maxage=60', Vary: 'Accept-Language', ETag: '"site"', 'X-Shop': 'yes' }
    const streaming = (
      body: () => BodyInit,
      headers: Record<string, string> = {},
      proxy: Record<string, unknown> = {},
      options: Partial<MarinerHandlerOptions> = {},
    ) =>
      proxied(
        () =>
          new Response(body(), {
            headers: { 'Content-Type': 'text/html; charset=utf-8', 'Mariner-Stream': mode, ...CACHED, ...headers },
          }),
        { files: bundledFiles(table(OTHER)), ...options },
        proxy,
      )
    /** The page a part at a time, each a turn of the event loop after the one before */
    const parts = () => {
      const { stream, write, end } = controlled()
      void (async () => {
        for (const part of PARTS) {
          write(part)
          await pause(5)
        }
        end()
      })()
      return stream
    }
    const keptOne = (handler: ReturnType<typeof proxied>['handler']) =>
      vi.waitFor(() => expect(handler.pageCacheStats()?.entries).toBe(1))

    it('keeps the page once it went out, as its buffered form: the next visitor gets it whole, the site not asked', async () => {
      const { handler, get, asked } = streaming(parts)
      const first = await get('/shop', { headers: { 'Accept-Language': 'de' } })
      expect(first.headers.get('cache-control')).toBe('no-store, private')
      expect(first.headers.getSetCookie()).toHaveLength(1)
      expect(await first.text()).toContain('<mariner-swap hidden>')
      await keptOne(handler)

      const second = await get('/shop', { headers: { 'Accept-Language': 'de' } })
      const kept = await second.text()
      expect(asked).toHaveLength(1)
      expect(second.headers.get('age')).toBe('0')
      expect(second.headers.get('cache-control')).toBe('no-cache')
      expect(second.headers.get('vary')).toBe('Accept-Language, Cookie')
      expect(second.headers.get('x-shop')).toBe('yes')
      for (const name of ['etag', 'x-accel-buffering', 'set-cookie', 'mariner-stream']) {
        expect(second.headers.get(name), name).toBeNull()
      }
      expect(handler.pageCacheStats()).toMatchObject({ hits: 1, misses: 1 })

      // What the buffered page is, but for the modules the early heads preload
      const buffered = await streaming(() => PARTS.join(''), { 'Mariner-Stream': 'buffered' }).get('/shop')
      const plain = (text: string) => text.replaceAll(/<link rel="modulepreload"[^>]*>/g, '').replaceAll('\n', '')
      expect(plain(kept)).toBe(plain(await buffered.text()))
      expect(kept.match(/rel="modulepreload"/g)).toHaveLength(2)

      // Another language is another page
      await (await get('/shop', { headers: { 'Accept-Language': 'fr' } })).text()
      expect(asked).toHaveLength(2)
    })

    it('keeps the ids it gave the islands without one: their HTML was rendered with them', async () => {
      const { handler, get } = streaming(() => page(['keep', 'keep']))
      await (await get('/')).text()
      await keptOne(handler)
      const kept = await (await get('/')).text()
      for (const [i, id] of ['mariner-1', 'mariner-2'].entries()) {
        expect(kept).toMatch(
          new RegExp(`<mariner-island ssr name="keep"[^>]* id="${id}"[^>]*><p class="keep">keep${i} [^<]*#${id}</p>`),
        )
      }
      expect(kept).not.toContain('mariner-swap')
      expect(kept).not.toMatch(/ stream[ >]/)
    })

    it('shares it with another process through the store', async () => {
      const storage = createStorage()
      const one = streaming(parts, {}, { cache: { store: storage } })
      const two = streaming(parts, {}, { cache: { store: storage } })
      await (await one.get('/')).text()
      await keptOne(one.handler)
      await pause(10)
      expect(await (await two.get('/')).text()).toContain('<p class="keep">C cargo=null')
      expect(two.asked).toHaveLength(0)
    })

    it('keeps nothing it may not: the site, an app without a policy, its own cargo, a failure, a redirect, its size', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const island = (props: string) =>
        `<body><mariner-island ssr name="keep" props='${props}'>x</mariner-island></body>`
      const cases: [string, string, Record<string, string>?, Record<string, unknown>?][] = [
        ['private', page(['keep']), { 'Cache-Control': 'private, max-age=60' }],
        ['a cookie', page(['keep']), { 'Set-Cookie': 's=1' }],
        ['no policy', page(['keep', 'tags'])],
        ['runtime cargo', page(['keep', 'shop'])],
        ['a failure', island('{"fail":true}')],
        ['a redirect', island('{"go":"/login"}')],
        ['bad props', island('[1]')],
        ['no island', '<body><mariner-island name="keep">x</mariner-island></body>'],
        ['past maxBody', page(['keep']), {}, { maxBody: 60 }],
        ['no cache', page(['keep']), {}, { cache: false }],
      ]
      for (const [name, body, headers, proxy] of cases) {
        const { get, asked, handler } = streaming(() => body, headers, proxy)
        for (let i = 0; i < 2; i++) {
          await (await get('/')).text()
          await pause(5)
        }
        expect(asked, name).toHaveLength(2)
        expect(handler.pageCacheStats()?.entries ?? 0, name).toBe(0)
      }
      // A request that keeps nothing
      const { get, handler } = streaming(() => page(['keep']))
      await (await get('/', { headers: { Authorization: 'Bearer x' } })).text()
      await pause(5)
      expect(handler.pageCacheStats()?.entries).toBe(0)
    })

    it("keeps it for what is left of the site's time, the stream's own taken off; a store told whole seconds", async () => {
      const storage = createStorage()
      const set = vi.spyOn(storage, 'setItem')
      const origin = controlled()
      const headers = { 'Cache-Control': 'public, s-maxage=1' }
      const { handler, get, asked } = streaming(() => (asked.length > 1 ? PARTS.join('') : origin.stream), headers, {
        cache: { store: storage },
      })
      origin.write(PARTS[0]!)
      const first = await get('/')
      await pause(400)
      for (const part of PARTS.slice(1)) origin.write(part)
      origin.end()
      await first.text()
      await keptOne(handler)
      expect(set.mock.calls.map(([, , options]) => (options as { ttl: number }).ttl)).toContain(1)
      await (await get('/')).text()
      expect(asked).toHaveLength(1)
      // 400 ms of its second went by while it streamed
      await pause(650)
      await (await get('/')).text()
      expect(asked).toHaveLength(2)
    })

    it("keeps no page whose app has per-request cargo, though it keeps its renders: the call's end part says so", async () => {
      const cargo = OTHER['keep/mariner-manifest.json'].replace('"cargo":null', '"cargo":"runtime"')
      const files = { ...OTHER, 'keep/mariner-manifest.json': cargo, 'keep/cargo.mjs': 'export const cargo = 1' }
      const { handler, get, runs } = streaming(() => page(['keep']), {}, {}, { files: bundledFiles(table(files)) })
      expect(await (await get('/')).text()).toContain('cargo={"from":"run"}')
      await pause(10)
      expect(runs).toHaveLength(1)
      expect(handler.pageCacheStats()?.entries).toBe(0)
    })

    it('keeps no page a visitor left', async () => {
      const origin = controlled()
      const { get, handler } = streaming(() => origin.stream)
      origin.write(PARTS[0]!)
      const left = await get('/')
      await left.body!.cancel()
      await pause(10)
      expect(handler.pageCacheStats()?.entries).toBe(0)
    })

    it.each([true, false])(
      'an app released again while the page went out: %s, the page kept only when not',
      async (again) => {
        let live = bundledFiles(table(OTHER))
        const files: MarinerFiles = {
          read: (file) => live.read(file),
          stat: (file) => live.stat(file),
          list: (dir) => live.list(dir),
        }
        const origin = controlled()
        const { get, handler } = streaming(() => origin.stream, {}, {}, { files })
        origin.write(PARTS[0]!)
        const received = receiving(await get('/'))
        await received.until(mode === 'in-order' ? '<p class="keep">A' : '<mariner-island stream')
        if (again) {
          // Live now: another server module of keep's
          live = bundledFiles(
            table({
              ...OTHER,
              'keep/mariner-manifest.json': OTHER['keep/mariner-manifest.json'].replaceAll('Ss11Ss11', 'Ss33Ss33'),
              'keep/server-Ss33Ss33.mjs': 'export {}',
            }),
          )
        }
        for (const part of PARTS.slice(1)) origin.write(part)
        origin.end()
        await received.finished
        await pause(10)
        expect(received.state.text).toContain('<p class="keep">C cargo=null')
        expect(handler.pageCacheStats()?.entries).toBe(again ? 0 : 1)
      },
    )
  })

  it('takes a store object for the page cache; refuses anything else', () => {
    const storage = createStorage()
    expect(proxySettings({ origin: 'http://a.test', cache: { store: storage, storeTimeout: 20 } }).cache).toEqual({
      maxSize: 64 * 1024 * 1024,
      store: storage,
      storeTimeout: 20,
    })
    expect(() => proxySettings({ origin: 'http://a.test', cache: { store: 'redis://x' as never } })).toThrow(
      'proxy.cache.store: an unstorage storage (getItem, setItem)',
    )
    expect(() => proxySettings({ origin: 'http://a.test', cache: { store: storage, storeTimeout: 0 } })).toThrow(
      'proxy.cache.storeTimeout',
    )
  })

  it('keeps nothing with cache: false; its size checked', async () => {
    const { get, asked, handler } = keeping(undefined, { cache: false })
    await get('/')
    await get('/')
    expect(asked).toHaveLength(2)
    expect(handler.pageCacheStats()).toBeUndefined()
    expect(() => proxySettings({ origin: 'http://a.test', cache: { maxSize: 10 } })).toThrow('proxy.cache.maxSize')
    expect(() => proxySettings({ origin: 'http://a.test', cache: { size: 10 } as never })).toThrow('no option size')
    expect(proxySettings('http://a.test').cache).toEqual({ maxSize: 64 * 1024 * 1024 })
  })
})

describe('the proxy: its options', () => {
  it('needs a rootBase, an origin without a path, a known mode and the render part', () => {
    const files = bundledFiles(table(DIST))
    const serverModules = async () => ({})
    const parts = { render: () => import('../render/handler-part'), proxy: () => import('./handler-part') }
    expect(() => createHandler({ files, serverModules, proxy: 'http://site.test' }, parts)).toThrow('needs a rootBase')
    expect(() => createHandler({ files, serverModules, rootBase: 'm', proxy: 'http://site.test/app' }, parts)).toThrow(
      'an origin has no path',
    )
    expect(() => createHandler({ files, serverModules, rootBase: 'm', proxy: 'ftp://site.test' }, parts)).toThrow(
      'an http or https origin',
    )
    expect(() =>
      createHandler(
        { files, serverModules, rootBase: 'm', proxy: { origin: 'http://a.test', mode: 'sideways' as 'in-order' } },
        parts,
      ),
    ).toThrow('proxy.mode')
    expect(() => proxySettings({ origin: 'http://a.test', islandRedirects: 'yes' as unknown as boolean })).toThrow(
      'proxy.islandRedirects: a boolean',
    )
    expect(proxySettings('http://a.test').islandRedirects).toBe(false)
    expect(() => createHandler({ files, serverModules, rootBase: 'm', proxy: 'http://a.test' }, {})).toThrow(
      'needs createMarinerHandler',
    )
    expect(() => createHandler({ files, rootBase: 'm', proxy: 'http://a.test' }, parts)).toThrow('needs serverModules')
  })

  it('takes a site on a Unix socket as unix:{path}: not with fetch, not without a client toward it', () => {
    expect(proxySettings('unix:/run/site.sock')).toMatchObject({
      origin: 'unix:/run/site.sock',
      socket: '/run/site.sock',
    })
    expect(proxySettings({ origin: 'unix: rel/site.sock ' })).toMatchObject({ origin: 'unix:rel/site.sock' })
    expect(proxySettings('http://a.test')).not.toHaveProperty('socket')
    expect(() => proxySettings('unix:')).toThrow("proxy.origin: unix: and the site's socket")
    expect(() => proxySettings({ origin: 'unix:/run/site.sock', fetch: async () => new Response() })).toThrow(
      'proxy.fetch: not with a unix: origin',
    )
    // fetch would ask the visitor's host over the network
    expect(() =>
      createProxy({
        settings: proxySettings('unix:/run/site.sock'),
        service: async () => ({}) as RenderService,
        overrides: false,
      }),
    ).toThrow("unix:/run/site.sock needs Node's client")
  })

  it('takes the stricter Cache-Control', () => {
    expect(strictestCache(null, 'no-cache')).toBe('no-cache')
    expect(strictestCache('public, max-age=60', 'no-cache')).toBe('no-cache')
    expect(strictestCache('private, max-age=60', 'no-store')).toBe('no-store, private')
    expect(strictestCache('no-store', 'no-cache')).toBe('no-store')
    expect(strictestCache('private, no-cache', 'no-cache')).toBe('private, no-cache')
  })
})

describe('the proxy: a site on a Unix socket (unix:{path})', () => {
  it("asks the socket with the visitor's Host and X-Forwarded-*, renders its pages; 502 while nothing answers there", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mps-'))
    const socketPath = path.join(dir, 'site.sock')
    const seen: http.IncomingHttpHeaders[] = []
    const site = http.createServer((req, res) => {
      seen.push(req.headers)
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(PAGE)
    })
    const handler = createHandler(
      {
        files: bundledFiles(table(DIST)),
        cargo: async () => ({ cargo: () => ({ from: 'run' }) }),
        serverModules: async (file) => navigatorOf(file.split('/')[0]!),
        rootBase: 'mfe',
        releaseTtl: 0,
        proxy: `unix:${socketPath}`,
      },
      {
        render: () => import('../render/handler-part'),
        proxy: () => import('./handler-part'),
        originFetch: async (socket) => (socket === undefined ? undefined : nodeSocketFetch(socket)),
      },
    )
    try {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      expect((await handler(new Request('https://shop.example/catalog'))).status).toBe(502)
      expect(String(error.mock.calls[0]![0])).toContain(`unix:${socketPath} did not answer`)

      await new Promise<void>((resolve) => site.listen(socketPath, resolve))
      const response = await handler(
        new Request('https://shop.example/catalog?x=1', { headers: { 'X-Forwarded-For': '10.0.0.1' } }),
        { address: '10.0.0.2' },
      )
      const text = await response.text()
      expect(response.status).toBe(200)
      expect(text).toContain('<p class="shop">Bob cargo={"from":"run"} base=- #one</p>')
      // The visitor's host (the socket speaks plain HTTP: the visitor's scheme as X-Forwarded-Proto only)
      expect(seen).toHaveLength(1)
      expect(seen[0]).toMatchObject({
        host: 'shop.example',
        'x-forwarded-host': 'shop.example',
        'x-forwarded-proto': 'https',
        'x-forwarded-for': '10.0.0.1, 10.0.0.2',
        'mariner-proxy': '1',
      })
    } finally {
      site.closeAllConnections()
      await new Promise((resolve) => site.close(resolve))
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
