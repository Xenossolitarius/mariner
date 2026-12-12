import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import express, { type Express } from 'express'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { formModule } from '../helm/react-router-form.fixture'
import type { RenderIslandsInput } from '../server/render/call'
import type { RenderCallOptions, ServerModule } from '../server/render/service'
import { createMarinerRenderer, type MarinerRendererOptions } from '../server/render/renderer'
import { renderScope } from '../server/render/scope'
import { type BundledFile, bundledFiles } from '../server/serve/files'
import { contentTag } from '../server/utils/sha256'
import { cargoScript, type ExpressRenderer, islandTag, mariner, type MarinerExpressOptions } from './index'

// `mariner-fe/express`: the helpers' output (the packages' contract, byte for byte) and the middleware in a real
// Express app with EJS views, rendering through `createMarinerRenderer` over a bundled dist dir (no server of its own)

type Ejs = { __express: (file: string, data: object, done: (error: Error | null, html?: string) => void) => void }
const ejs = createRequire(import.meta.url)('ejs') as Ejs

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
 * shop: runtime cargo (a run per page view); tags: cargo mode page (the page's script, else null); form: a React Router
 * app whose `/contact` has an action (`formModule`)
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

/** Helm of the page view being rendered, as an app's code has it */
const pageHelm = (app: string) =>
  (globalThis as unknown as Record<symbol, { forApp: (app: string) => { navigate: (to: string) => unknown } }>)[
    Symbol.for('mariner.helm')
  ]!.forApp(app)

const navigatorOf = (app: string) => ({
  navigator: {
    render: async (props: Record<string, unknown>, context: { id?: string }) => {
      if (props.fail) throw new Error(`${app} failed on purpose`)
      if (typeof props.go === 'string') pageHelm(app).navigate(props.go)
      const scope = renderScope()
      return {
        html: `<p class="${app}">${String(props.name)} cargo=${JSON.stringify(scope?.cargo?.[app] ?? null)} base=${scope?.base ?? '-'} #${context.id ?? ''}</p>`,
      }
    },
  },
})

/** What the form's action was given */
const forms: string[] = []

const rendererOptions = (): MarinerRendererOptions => ({
  files: bundledFiles(table(DIST)),
  cargo: async () => ({ cargo: () => ({ from: 'run' }) }),
  serverModules: async (file) =>
    (file.startsWith('form/') ? formModule('form', forms) : navigatorOf(file.split('/')[0]!)) as ServerModule,
  rootBase: 'mfe',
  releaseTtl: 0,
})

const PAGE = `<!doctype html>
<html><head><title>Shop</title><%- mariner.runtime() %><%- mariner.cargo('tags', { from: 'page' }) %></head>
<body><%- mariner.island('shop', { name: title }, { id: 'shop-1', fallback: '<p>loading</p>' }) %>
<%- mariner.island('tags', { name: 'tags' }, { id: 'tags-1' }) %>
<%- mariner.island('promo', null, { ssr: false }) %></body></html>`

let views: string
beforeAll(() => {
  views = mkdtempSync(path.join(tmpdir(), 'mariner-express-'))
  writeFileSync(path.join(views, 'page.ejs'), PAGE)
  writeFileSync(path.join(views, 'plain.ejs'), '<!doctype html><p>no islands</p>')
})
afterAll(() => rmSync(views, { recursive: true, force: true }))

type Call = { input: RenderIslandsInput; options?: RenderCallOptions; streamed: boolean }

/** An Express app with the middleware and the test's routes, listening on a free port */
const started: (() => Promise<void>)[] = []
const start = async (options: MarinerExpressOptions = {}, renderer?: ExpressRenderer) => {
  const real = createMarinerRenderer(rendererOptions())
  const calls: Call[] = []
  const spy: ExpressRenderer = renderer ?? {
    renderIslands: (input, callOptions) => {
      calls.push({ input, ...(callOptions && { options: callOptions }), streamed: false })
      return real.renderIslands(input, callOptions)
    },
    renderIslandsStream: (input, callOptions) => {
      calls.push({ input, ...(callOptions && { options: callOptions }), streamed: true })
      return real.renderIslandsStream(input, callOptions)
    },
  }
  const app: Express = express()
  app.engine('ejs', ejs.__express)
  app.set('view engine', 'ejs')
  app.set('views', views)
  app.use(mariner({ rootBase: 'mfe', renderer: spy, ...options }))
  app.all('/', (_req, res) => {
    res.setHeader('Content-Security-Policy', "script-src 'nonce-abc' 'strict-dynamic'")
    res.setHeader('Cache-Control', 'private, max-age=60')
    res.cookie('session', 'one')
    res.render('page', { title: '"Ahoy" & co' })
  })
  app.all('/stream', (_req, res) => {
    res.setHeader('Mariner-Stream', 'in-order')
    res.cookie('session', 'two')
    res.render('page', { title: 'streamed' })
  })
  app.get('/based', (_req, res) => {
    res.setHeader('Mariner-Base', '/based')
    res.render('page', { title: 'based' })
  })
  app.all('/guarded', (req, res) => {
    if (typeof req.query.redirects === 'string') res.setHeader('Mariner-Island-Redirects', req.query.redirects)
    if (req.query.stream) res.setHeader('Mariner-Stream', 'in-order')
    res.setHeader('Cache-Control', 'public, max-age=60')
    res.cookie('session', 'three')
    const island = islandTag('shop', { go: '/login?next=%2Fguarded' }, { fallback: 'wait' })
    res.send(`<!doctype html><body>${island}</body>`)
  })
  // The contact page, behind whatever body parser its path names
  const contact: express.RequestHandler = (req, res) => {
    if (typeof req.query.actions === 'string') res.setHeader('Mariner-Island-Actions', req.query.actions)
    if (req.query.stream) res.setHeader('Mariner-Stream', 'in-order')
    res.cookie('session', 'four')
    res.send(`<!doctype html><head></head><body>${islandTag('form', {}, { fallback: 'wait' })}</body>`)
  }
  const parsers: Record<string, express.RequestHandler[]> = {
    none: [],
    fields: [express.urlencoded({ extended: true })],
    text: [express.text({ type: 'application/x-www-form-urlencoded' })],
    raw: [
      express.urlencoded({
        extended: true,
        verify: (req, _res, buffer) => void Object.assign(req, { rawBody: buffer }),
      }),
    ],
    // A multipart parser, as multer leaves the request: its body read, the files apart
    drained: [
      (req, _res, next) => {
        req.resume()
        req.once('end', () => {
          req.body = { message: 'hi' }
          next()
        })
      },
    ],
  }
  // The app's URL is `/contact` whatever the parser's path: Express's own rewriting leaves `originalUrl`
  for (const [name, handlers] of Object.entries(parsers)) {
    app.all(
      '/contact',
      (req, _res, next) => (req.headers['x-parser'] === name ? next() : next('route')),
      ...handlers,
      contact,
    )
  }
  app.get('/plain', (_req, res) => res.render('plain'))
  app.get('/json', (_req, res) => res.json({ html: '<mariner-island ssr name="shop"></mariner-island>' }))
  app.get('/missing', (_req, res) => res.status(404).render('page', { title: 'missing' }))
  app.get('/bytes', (_req, res) => res.send(Buffer.from('<mariner-island ssr name="shop"></mariner-island>')))
  app.get('/mfe/shop/navigator.js', (_req, res) => res.send('the app, not Mariner'))
  const server = app.listen(0)
  await new Promise<void>((resolve) => server.once('listening', () => resolve()))
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  started.push(close)
  return { url, calls }
}

afterEach(async () => {
  vi.restoreAllMocks()
  forms.length = 0
  await Promise.all(started.splice(0).map((close) => close()))
})

/** An attribute's value as the browser reads it */
const unescaped = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|#39);/g, (_all, name: string) =>
    name === 'amp' ? '&' : name === 'lt' ? '<' : name === 'gt' ? '>' : name === 'quot' ? '"' : "'",
  )

describe('islandTag and cargoScript', () => {
  it('writes the tag the packages write: ssr first, the props JSON escaped in the attribute, the fallback as given', () => {
    const props = { q: `"a" <b> & 'c'`, line: 'x\u2028y\u2029z', ok: 'čšž ⛵' }
    const tag = islandTag('catalog', props, {
      id: 'c-1',
      loading: 'visible',
      timeout: 500,
      src: '/x.js?a=1&b=2',
      fallback: '<p>Loading…</p>',
      attributes: { class: 'big', hidden: true, gone: false, none: null, name: 'twice', 'data-x': 3 },
    })
    expect(tag).toBe(
      '<mariner-island ssr name="catalog" props="{&quot;q&quot;:&quot;\\&quot;a\\&quot; &lt;b&gt; &amp; &#39;c&#39;&quot;,' +
        '&quot;line&quot;:&quot;x\\u2028y\\u2029z&quot;,&quot;ok&quot;:&quot;čšž ⛵&quot;}" id="c-1" ' +
        'src="/x.js?a=1&amp;b=2" loading="visible" timeout="500" class="big" hidden data-x="3"><p>Loading…</p></mariner-island>',
    )
    const attribute = /props="([^"]*)"/.exec(tag)![1]!
    expect(JSON.parse(unescaped(attribute))).toEqual(props)
    expect(islandTag('promo', null, { ssr: false })).toBe('<mariner-island name="promo"></mariner-island>')
    expect(islandTag('a"b', {})).toBe('<mariner-island ssr name="a&quot;b" props="{}"></mariner-island>')
  })

  it('refuses a name that is no app, props that are no object and an attribute name it cannot write', () => {
    expect(() => islandTag('', {})).toThrow(TypeError)
    expect(() => islandTag('shop', [] as unknown as Record<string, unknown>)).toThrow(/names and values/)
    expect(() => islandTag('shop', {}, { attributes: { 'on click': 'x' } })).toThrow(/no attribute name/)
    expect(() => cargoScript('', {})).toThrow(TypeError)
  })

  it('writes the cargo script as the render service does: < and the line separators as JSON escapes', () => {
    const script = cargoScript('cart', { note: '</script><b>', line: 'a\u2028b', ok: 'ž' }, 'n"1')
    expect(script).toBe(
      '<script type="application/json" data-mariner="cargo" data-app="cart" nonce="n&#34;1">' +
        '{"note":"\\u003c/script>\\u003cb>","line":"a\\u2028b","ok":"ž"}</script>',
    )
    expect(JSON.parse(/>(\{.*\})</.exec(script)![1]!)).toEqual({ note: '</script><b>', line: 'a\u2028b', ok: 'ž' })
    expect(cargoScript('cart', null)).toBe(
      '<script type="application/json" data-mariner="cargo" data-app="cart">null</script>',
    )
  })
})

describe('the middleware', () => {
  it('renders a view’s ssr islands in one call: each HTML in place, the head part before </head>, the headers merged', async () => {
    const { url, calls } = await start()
    const response = await fetch(`${url}/`, { headers: { cookie: 'visitor=1', 'accept-language': 'hr' } })
    expect(response.status).toBe(200)
    const html = await response.text()
    // Per-request cargo: no-store; the page's private kept
    expect(response.headers.get('cache-control')).toBe('no-store, private')
    expect(response.headers.get('vary')).toBeNull()
    expect(response.headers.getSetCookie()).toEqual([expect.stringMatching(/^session=one;/)])
    expect(response.headers.get('content-length')).toBe(String(Buffer.byteLength(html)))

    expect(html).toContain('<script type="module" async src="/mfe/mariner-island.js" nonce="abc"></script>')
    const head = html.slice(0, html.indexOf('</head>'))
    expect(head).toContain('href="/mfe/shop/style-Cc22Cc22.css"')
    expect(head).toMatch(
      /<script type="application\/json" data-mariner="cargo" data-app="shop" nonce="abc">\{"from":"run"\}/,
    )
    expect(html).toMatch(
      /<mariner-island ssr name="shop" props="[^"]*" id="shop-1" src="\/mfe\/shop\/navigator\.js"><p class="shop">"Ahoy" & co cargo=\{"from":"run"\} base=- #shop-1<\/p><\/mariner-island>/,
    )
    // The page's own cargo script: the render's value, not embedded again
    expect(html).toContain('<p class="tags">tags cargo={"from":"page"} base=- #tags-1</p>')
    expect(html.match(/data-app="tags"/g)).toHaveLength(1)
    // The client-only island left alone
    expect(html).toContain('<mariner-island name="promo"></mariner-island>')

    expect(calls).toHaveLength(1)
    const [call] = calls
    expect(call!.streamed).toBe(false)
    expect(call!.options).toMatchObject({ context: false })
    expect(call!.input.islands).toEqual([
      { app: 'shop', props: { name: '"Ahoy" & co' }, id: 'shop-1' },
      { app: 'tags', props: { name: 'tags' }, id: 'tags-1' },
    ])
    expect(call!.input.request).toMatchObject({
      url: `${url}/`,
      headers: { cookie: 'visitor=1', 'accept-language': 'hr' },
    })
    expect(call!.input.nonce).toBe('abc')
    expect(call!.input.cargo).toEqual({ tags: { from: 'page' } })
  })

  it('takes the page base from the options, a response’s Mariner-Base over it (never sent on)', async () => {
    const { url } = await start({ base: '/shop' })
    const html = await (await fetch(`${url}/`)).text()
    expect(html).toContain('base=/shop #shop-1')
    const based = await fetch(`${url}/based`)
    expect(based.headers.get('mariner-base')).toBeNull()
    expect(await based.text()).toContain('base=/based #shop-1')
  })

  it('leaves alone what is no 200 HTML page with islands, and HEAD', async () => {
    const { url, calls } = await start()
    expect(await (await fetch(`${url}/plain`)).text()).toBe('<!doctype html><p>no islands</p>')
    const json = await fetch(`${url}/json`)
    expect(json.headers.get('content-type')).toMatch(/^application\/json/)
    expect(await json.json()).toEqual({ html: '<mariner-island ssr name="shop"></mariner-island>' })
    const missing = await fetch(`${url}/missing`)
    expect(missing.status).toBe(404)
    expect(await missing.text()).toContain('<mariner-island ssr name="shop" props=')
    expect(await (await fetch(`${url}/bytes`)).text()).toBe('<mariner-island ssr name="shop"></mariner-island>')
    const head = await fetch(`${url}/`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(calls).toEqual([])
  })

  it("answers an island's redirect 302 with islandRedirects, or a page's Mariner-Island-Redirects; not a streamed page", async () => {
    const ask = async (url: string, path: string, init: RequestInit = {}) =>
      fetch(`${url}${path}`, { redirect: 'manual', ...init })
    const off = await start()
    const page = await ask(off.url, '/guarded')
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('>wait</mariner-island>')
    expect((await ask(off.url, '/guarded?redirects=1')).status).toBe(302)

    const on = await start({ islandRedirects: true })
    const response = await ask(on.url, '/guarded')
    expect(response.status).toBe(302)
    expect(response.headers.get('location')).toBe('/login?next=%2Fguarded')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('set-cookie')).toBe('session=three; Path=/')
    for (const name of ['content-type', 'etag', 'mariner-island-redirects']) {
      expect(response.headers.get(name), name).toBeNull()
    }
    expect(await response.text()).toBe('')
    expect((await ask(on.url, '/guarded', { method: 'POST' })).status).toBe(302)
    const kept = await ask(on.url, '/guarded?redirects=0')
    expect(kept.status).toBe(200)
    expect(kept.headers.get('mariner-island-redirects')).toBeNull()
    const streamed = await ask(on.url, '/guarded?stream=1')
    expect(streamed.status).toBe(200)
    expect(await streamed.text()).toContain('wait')
    // Behind Mariner in front: what the option says, for the proxy to do
    const proxied = await ask(on.url, '/guarded', { headers: { 'mariner-proxy': '1' } })
    expect(proxied.status).toBe(200)
    expect(proxied.headers.get('mariner-island-redirects')).toBe('1')
  })

  /** A form as a browser sends it from the page's own site */
  const sendForm = (url: string, body: BodyInit, parser = 'none', path = '/contact') =>
    fetch(`${url}${path}`, {
      method: 'POST',
      body,
      redirect: 'manual',
      headers: {
        'X-Parser': parser,
        Origin: url,
        ...(typeof body === 'string' && { 'Content-Type': 'application/x-www-form-urlencoded' }),
      },
    })

  it("islandActions: a form runs its route's action, whichever way its body was read; the cookies after the app's", async () => {
    const { url } = await start({ islandActions: true, mode: 'any-order' })
    for (const parser of ['none', 'fields', 'text', 'raw']) {
      const response = await sendForm(url, 'message=a+b&message=%C4%8D', parser)
      expect(response.status, parser).toBe(200)
      expect(await response.text(), parser).toContain('guest: got a b+č')
      expect(response.headers.getSetCookie(), parser).toEqual(['session=four; Path=/', 'flash=sent; Path=/'])
      expect(response.headers.get('cache-control'), parser).toBe('no-store')
    }
    expect(forms).toEqual(['a b+č', 'a b+č', 'a b+č', 'a b+č'])
    const fields = new FormData()
    fields.append('message', 'hi')
    fields.append('file', new File(['text'], 'a.txt'))
    expect(await (await sendForm(url, fields)).text()).toContain('guest: got hi a.txt: text')
  })

  it("answers 303 where the action sends the visitor, with islandRedirects off; a page's Mariner-Island-Actions", async () => {
    const on = await start({ islandActions: true })
    const moved = await sendForm(on.url, 'go=%2Fcontact')
    expect(moved.status).toBe(303)
    expect(moved.headers.get('location')).toBe('/contact')
    expect(moved.headers.getSetCookie()).toEqual(['session=four; Path=/', 'flash=sent; Path=/'])
    expect(moved.headers.get('content-type')).toBeNull()
    expect(await moved.text()).toBe('')
    const own = await sendForm(on.url, 'message=hi', 'none', '/contact?actions=0')
    expect(own.headers.get('mariner-island-actions')).toBeNull()
    expect(await own.text()).toContain('guest: nothing sent')
    const off = await start()
    expect(await (await sendForm(off.url, 'message=hi')).text()).toContain('guest: nothing sent')
    expect(await (await sendForm(off.url, 'message=hi', 'none', '/contact?actions=1')).text()).toContain('got hi')
    expect(forms).toEqual(['go /contact', 'hi'])
    // Behind Mariner in front the proxy has the form: told what the app chose
    const proxied = await fetch(`${on.url}/contact`, { headers: { 'Mariner-Proxy': '1', 'X-Parser': 'none' } })
    expect(proxied.headers.get('mariner-island-actions')).toBe('1')
  })

  it("a form a parser read whole, another site's, a GET: the page as without one, said once", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { url } = await start({ islandActions: true })
    const fields = new FormData()
    fields.append('message', 'hi')
    for (let i = 0; i < 2; i++) expect(await (await sendForm(url, fields, 'drained')).text()).toContain('nothing sent')
    expect(warn.mock.calls.map(([line]) => line as string)).toEqual([
      expect.stringContaining('a form was read before its page was sent'),
    ])
    warn.mockClear()
    const evil = await fetch(`${url}/contact`, {
      method: 'POST',
      body: new URLSearchParams({ message: 'hi' }),
      headers: { 'X-Parser': 'none', Origin: 'https://evil.test' },
    })
    expect(await evil.text()).toContain('guest: nothing sent')
    expect(warn.mock.calls[0]?.[0]).toContain('a form another site sent (https://evil.test)')
    expect(forms).toEqual([])
  })

  it('renders nothing behind Mariner in front (Mariner-Proxy: 1): the page as the view made it, its base said', async () => {
    const { url, calls } = await start({ base: '/shop', mode: 'in-order' })
    const response = await fetch(`${url}/`, { headers: { 'mariner-proxy': '1' } })
    expect(response.headers.get('mariner-base')).toBe('/shop')
    expect(response.headers.get('mariner-stream')).toBe('in-order')
    const html = await response.text()
    expect(html).toContain('<mariner-island ssr name="shop" props=')
    expect(html).toContain('<p>loading</p>')
    expect(calls).toEqual([])
  })

  it('sends the page with its islands left to the browser when the call cannot be made', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const failing: ExpressRenderer = {
      renderIslands: () => Promise.reject(new Error('down')),
      renderIslandsStream: () => {
        throw new Error('down')
      },
    }
    const { url } = await start({}, failing)
    const response = await fetch(`${url}/`)
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).not.toContain('<mariner-island ssr')
    expect(html).toContain('<mariner-island name="shop" props=')
    expect(html).toContain('<p>loading</p>')
    expect(response.headers.get('cache-control')).toBe('private, max-age=60')
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[mariner\] express \/: islands left to the browser: shop \(the render call failed: down\); tags/,
      ),
    )
  })

  it('streams a page in order when its response says so: the islands in place as their apps finish, no-store', async () => {
    const { url, calls } = await start()
    const response = await fetch(`${url}/stream`)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store, private')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('mariner-stream')).toBeNull()
    expect(response.headers.get('content-length')).toBeNull()
    const cookies = response.headers.getSetCookie()
    expect(cookies[0]).toMatch(/^session=two;/)
    expect(cookies[1]).toMatch(/^mariner_seed=/)
    const html = await response.text()
    expect(html).toMatch(/<mariner-island ssr name="shop"[^>]*><p class="shop">streamed cargo=\{"from":"run"\}/)
    expect(html).toContain('<mariner-swap hidden></mariner-swap>')
    expect(html).toContain('<p class="tags">tags cargo={"from":"page"}')
    expect(calls.every((call) => call.streamed)).toBe(true)
    // A POST goes buffered: a streamed mode is for a GET
    const posted = await fetch(`${url}/stream`, { method: 'POST' })
    expect(posted.headers.get('x-accel-buffering')).toBeNull()
    expect(posted.headers.get('mariner-stream')).toBeNull()
    expect(await posted.text()).toMatch(/<\/head>[^]*<p class="shop">streamed cargo=/)
  })

  it('streams in any order from the options: every island first with its fallback, the results before </body>', async () => {
    const { url } = await start({ mode: 'any-order' })
    const html = await (await fetch(`${url}/`)).text()
    const body = html.indexOf('</body>')
    expect(html).toMatch(/<mariner-island stream name="shop"[^>]* id="shop-1"><p>loading<\/p><\/mariner-island>/)
    const result = html.indexOf('<template data-mariner-result="shop">')
    expect(result).toBeGreaterThan(html.indexOf('<mariner-island name="promo">'))
    expect(result).toBeLessThan(body)
  })

  it('makes its own renderer from the options, and serves the build under the root with serve', async () => {
    const app: Express = express()
    app.engine('ejs', ejs.__express)
    app.set('view engine', 'ejs')
    app.set('views', views)
    const middleware = mariner({ ...rendererOptions(), serve: true })
    app.use(middleware)
    app.get('/', (_req, res) => res.render('page', { title: 'own' }))
    app.get('/mfe/shop/navigator.js', (_req, res) => res.send('the app, not Mariner'))
    const server = app.listen(0)
    await new Promise<void>((resolve) => server.once('listening', () => resolve()))
    started.push(
      () =>
        new Promise<void>((resolve) => {
          middleware.close()
          server.closeAllConnections()
          server.close(() => resolve())
        }),
    )
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    expect(await (await fetch(`${url}/`)).text()).toContain('<p class="shop">own cargo={"from":"run"}')
    const navigator = await fetch(`${url}/mfe/shop/navigator.js`)
    expect(navigator.status).toBe(200)
    expect(await navigator.text()).toBe('export const navigator = "shop"\n')
    expect((await fetch(`${url}/mfe/nothing.js`)).status).toBe(404)
  })

  it('refuses options it cannot use', () => {
    expect(() => mariner({ mode: 'later' as 'buffered' })).toThrow(/buffered, in-order or any-order/)
    expect(() => mariner({ base: 'shop' })).toThrow(/a path starting with/)
    expect(() => mariner({ serve: true })).toThrow(/serve needs a rootBase/)
  })
})
