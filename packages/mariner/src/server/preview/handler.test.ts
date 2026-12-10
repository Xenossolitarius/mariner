import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import {
  createPreviewHandler,
  PREVIEW_NO_PLACEHOLDER,
  renderFailure,
  ssrParam,
  templateVersion,
  type PreviewHandler,
  type PreviewHandlerOptions,
  type PreviewRenderer,
} from './handler'
import type { PreviewIsland } from './page'

let dir: string
let server: http.Server
let handler: PreviewHandler
let origin: string

const template = () => path.join(dir, 'mariner.host.html')

const start = async (overrides: Partial<PreviewHandlerOptions> = {}) => {
  handler = createPreviewHandler({
    root: '',
    mode: 'dev',
    apps: () => ['app1', 'app2'],
    importMap: () => true,
    template: template(),
    readPanel: async () => 'export const panel = 1',
    cargo: (app) => (app === 'app1' ? { cargo: true, run: { data: { n: 1 }, ms: 3, at: 1 } } : { cargo: false }),
    interval: 20,
    ...overrides,
  })
  server = http.createServer((req, res) => {
    if (!handler.handle(req, res)) res.writeHead(418).end('not mine')
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-preview-')))
})
afterEach(async () => {
  handler.close()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  fs.rmSync(dir, { recursive: true, force: true })
})

/** The first `data:` line of an event stream, or `null` when none comes in time */
const nextEvent = async (response: Response, ms = 3000) => {
  const reader = response.body!.getReader()
  const decoder = new TextDecoder()
  let text = ''
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), ms))
  const read = (async () => {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return null
      text += decoder.decode(value)
      const match = /^data: (.*)$/m.exec(text)
      if (match) return match[1]
    }
  })()
  const result = await Promise.race([read, timeout])
  await reader.cancel()
  return result
}

describe('createPreviewHandler', () => {
  it('answers the page of every app, of some, and of one; 404 naming the apps there are for unknown ones', async () => {
    await start()
    const all = await fetch(`${origin}/_preview`)
    expect(all.status).toBe(200)
    expect(all.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const html = await all.text()
    expect(html).toContain('name="app1"')
    expect(html).toContain('name="app2"')
    expect(html).toContain('<script src="/importmap.js"></script>')

    const some = await (await fetch(`${origin}/_preview?apps=app2`)).text()
    expect(some).toContain('name="app2"')
    expect(some).not.toContain('name="app1"')

    const unknown = await fetch(`${origin}/_preview?apps=app1,nope`)
    expect(unknown.status).toBe(404)
    expect(await unknown.text()).toContain('<code>nope</code>')
    expect((await fetch(`${origin}/_preview/nope`)).status).toBe(404)
  })

  it('leaves an app with no navigator to mount out of the page of every app, not out of its own', async () => {
    await start({ mounts: (app) => app !== 'app2' })
    const all = await (await fetch(`${origin}/_preview`)).text()
    expect(all).toContain('name="app1"')
    expect(all).not.toContain('name="app2"')
    // The panel still links it
    expect(all).toContain('&#34;available&#34;:[&#34;app1&#34;,&#34;app2&#34;]')
    expect(await (await fetch(`${origin}/_preview/app2`)).text()).toContain('name="app2"')
  })

  it("answers a route below a page with that page, its path the panel's Helm base; @all and a list of apps too", async () => {
    await start()
    const helmBase = (html: string) => /&#34;helmBase&#34;:&#34;([^&]*)&#34;/.exec(html)?.[1]
    const one = await (await fetch(`${origin}/_preview/app1/shop/42?tab=reviews`)).text()
    expect(one).toContain('name="app1"')
    expect(one).not.toContain('name="app2"')
    expect(helmBase(one)).toBe('/_preview/app1')
    const some = await (await fetch(`${origin}/_preview/app2,app1/cart`)).text()
    expect([...some.matchAll(/<mariner-island id="[^"]+" name="([^"]+)"/g)].map((match) => match[1])).toEqual([
      'app2',
      'app1',
    ])
    expect(helmBase(some)).toBe('/_preview/app2,app1')
    const all = await (await fetch(`${origin}/_preview/@all/x`)).text()
    expect(all).toContain('name="app1"')
    expect(all).toContain('name="app2"')
    expect(helmBase(all)).toBe('/_preview/@all')
    // The old forms: the page of every app or of some, its base where the panel moves the URL
    expect(helmBase(await (await fetch(`${origin}/_preview`)).text())).toBe('/_preview/@all')
    expect(helmBase(await (await fetch(`${origin}/_preview?apps=app2`)).text())).toBe('/_preview/app2')
    expect((await fetch(`${origin}/_preview/app1,nope/x`)).status).toBe(404)
  })

  it('leaves other URLs and methods to the server', async () => {
    await start()
    expect((await fetch(`${origin}/app1/navigator.js`)).status).toBe(418)
    expect((await fetch(`${origin}/_preview`, { method: 'POST' })).status).toBe(418)
    const head = await fetch(`${origin}/_preview/app1`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
  })

  it('renders the template, read per request, and warns once per version of one without a placeholder', async () => {
    const warn = vi.fn()
    await start({ warn, watch: false })
    fs.writeFileSync(template(), '<html><head></head><body><nav>Site</nav></body></html>')
    expect(await (await fetch(`${origin}/_preview`)).text()).toContain('<nav>Site</nav>\n<mariner-island')
    await fetch(`${origin}/_preview/app1`)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(PREVIEW_NO_PLACEHOLDER(template()))
    expect(PREVIEW_NO_PLACEHOLDER(template())).toBe(
      'mariner.host.html has no <!-- mariner --> placeholder: the islands go at the end of <body>',
    )

    fs.writeFileSync(template(), '<html><head></head><body><nav>Site</nav><main><!-- mariner --></main></body></html>')
    expect(await (await fetch(`${origin}/_preview`)).text()).toContain('<main>\n<mariner-island')
    expect(warn).toHaveBeenCalledTimes(1)
    // Another version without one: said again
    fs.writeFileSync(template(), '<html><body>Other</body></html>')
    await fetch(`${origin}/_preview`)
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it("serves the template folder's files under @host, and nothing else of the folder", async () => {
    await start({ watch: false })
    fs.mkdirSync(path.join(dir, 'css'))
    fs.writeFileSync(path.join(dir, 'css', 'site.css'), 'body { color: red }')
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=1')
    fs.writeFileSync(path.join(dir, 'server.ts'), 'secret')

    const css = await fetch(`${origin}/_preview/@host/css/site.css`)
    expect(css.status).toBe(200)
    expect(css.headers.get('content-type')).toMatch(/^text\/css/)
    expect(css.headers.get('cache-control')).toBe('no-cache')
    expect(await css.text()).toBe('body { color: red }')

    fs.writeFileSync(path.join(dir, 'config.json'), '{ "SECRET": 1 }')
    fs.writeFileSync(path.join(dir, 'site.js'), 'console.log("site")')

    for (const file of ['.env', 'server.ts', 'missing.css', '..%2Fx.css', 'config.json', 'site.js']) {
      const response = await fetch(`${origin}/_preview/@host/${file}`)
      expect(response.status, file).toBe(404)
      expect(await response.text()).not.toContain('SECRET')
    }

    // A script the template names is served
    fs.writeFileSync(
      template(),
      '<html><head><script src="site.js"></script></head><body><!-- mariner --></body></html>',
    )
    const script = await fetch(`${origin}/_preview/@host/site.js`)
    expect(script.headers.get('content-type')).toBe('application/javascript; charset=utf-8')
    expect(await script.text()).toBe('console.log("site")')
    expect((await fetch(`${origin}/_preview/@host/config.json`)).status).toBe(404)
  })

  it('serves the panel module, or a 404 naming the build when it is not built', async () => {
    await start()
    const panel = await fetch(`${origin}/_preview/@panel.js`)
    expect(panel.headers.get('content-type')).toBe('application/javascript; charset=utf-8')
    expect(await panel.text()).toBe('export const panel = 1')
    handler.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))

    await start({ readPanel: () => Promise.reject(new Error('ENOENT')) })
    const missing = await fetch(`${origin}/_preview/@panel.js`)
    expect(missing.status).toBe(404)
    expect(await missing.text()).toContain('pnpm build in packages/mariner')
  })

  it("answers an app's cargo as JSON, never cached", async () => {
    await start()
    const response = await fetch(`${origin}/_preview/@cargo/app1`)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({ cargo: true, run: { data: { n: 1 }, ms: 3, at: 1 } })
    expect(await (await fetch(`${origin}/_preview/@cargo/app2`)).json()).toEqual({ cargo: false })
  })

  it('tells open previews to reload: on reload(), and when the template or a file it served changes', async () => {
    await start()
    const first = await fetch(`${origin}/_preview/@events`)
    expect(first.headers.get('content-type')).toBe('text/event-stream')
    const event = nextEvent(first)
    // The stream is open once its first bytes (`retry:`) came: then reload
    await new Promise((resolve) => setTimeout(resolve, 50))
    handler.reload()
    expect(await event).toBe('reload')

    // The template appears (it was watched before it existed)
    const second = nextEvent(await fetch(`${origin}/_preview/@events`))
    await new Promise((resolve) => setTimeout(resolve, 50))
    fs.writeFileSync(template(), '<!-- mariner -->')
    expect(await second).toBe('reload')

    // A file served from its folder changes
    fs.writeFileSync(path.join(dir, 'site.css'), 'a {}')
    await fetch(`${origin}/_preview/@host/site.css`)
    const third = nextEvent(await fetch(`${origin}/_preview/@events`))
    await new Promise((resolve) => setTimeout(resolve, 50))
    const later = new Date(Date.now() + 5000)
    fs.writeFileSync(path.join(dir, 'site.css'), 'b {}')
    fs.utimesSync(path.join(dir, 'site.css'), later, later)
    expect(await third).toBe('reload')
  })

  it('reloads no page rendered from the template as it is now: only those with another version', async () => {
    await start()
    // A preview watches the template (it does not exist yet), as the first page of a dev server does
    await fetch(`${origin}/_preview/app1`)
    fs.writeFileSync(template(), '<p>v1</p><!-- mariner -->')
    // A page rendered after the save, before the watcher's next poll: it has v1 already
    const html = await (await fetch(`${origin}/_preview/app1`)).text()
    const version = templateVersion('<p>v1</p><!-- mariner -->')
    expect(html).toContain(`&#34;template&#34;:&#34;${version}&#34;`)
    const current = nextEvent(await fetch(`${origin}/_preview/@events?v=${version}`), 400)
    const older = nextEvent(await fetch(`${origin}/_preview/@events?v=${templateVersion(null)}`))
    expect(await older).toBe('reload')
    expect(await current).toBeNull()

    // Written again as it was: nothing to reload; changed: the page reloads
    const same = nextEvent(await fetch(`${origin}/_preview/@events?v=${version}`), 3000)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const later = new Date(Date.now() + 5000)
    fs.writeFileSync(template(), '<p>v2</p><!-- mariner -->')
    fs.utimesSync(template(), later, later)
    expect(await same).toBe('reload')
  })

  it('watches nothing with watch: false', async () => {
    await start({ watch: false })
    const events = nextEvent(await fetch(`${origin}/_preview/@events`), 400)
    await new Promise((resolve) => setTimeout(resolve, 50))
    fs.writeFileSync(template(), '<!-- mariner -->')
    expect(await events).toBeNull()
  })

  it('is under /{rootBase}, and in serve mode leaves importmap.js out without one', async () => {
    await start({ root: '/live', mode: 'serve', importMap: () => false })
    expect((await fetch(`${origin}/_preview`)).status).toBe(418)
    const html = await (await fetch(`${origin}/live/_preview/app1`)).text()
    expect(html).not.toContain('importmap.js')
    expect(html).toContain('<script type="module" src="/live/mariner-island.js"></script>')
  })
})

/** The panel's settings in a page */
const panelConfig = (html: string) =>
  JSON.parse(
    /<mariner-preview-panel config="([^"]*)"/
      .exec(html)![1]
      .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code))),
  )

describe('createPreviewHandler — server rendering (sail dev)', () => {
  /** app1 renders on the server: each island's HTML names its id; app2 does not */
  const renderer = (overrides: Partial<PreviewRenderer> = {}) => {
    const views: PreviewIsland[][] = []
    const options: PreviewRenderer = {
      enabled: true,
      renders: (app) => app === 'app1',
      render: async (islands, { nonce }) => {
        views.push(islands)
        return {
          head: `<link rel="stylesheet" href="/app1.css"${nonce ? ` nonce="${nonce}"` : ''}>`,
          islands: new Map(islands.map((island) => [island.id, { html: `<b>${island.id}</b>`, ms: 4 }])),
        }
      },
      ...overrides,
    }
    return { options, views }
  }

  it("puts each island's server HTML in it with ssr, the head part in <head>, and the renders in the panel", async () => {
    const { options, views } = renderer()
    await start({ renderer: options })
    const html = await (await fetch(`${origin}/_preview/app1,app2`)).text()
    expect(views).toEqual([[{ id: 'mariner-preview-app1-1', name: 'app1', props: {}, attributes: { ssr: '' } }]])
    expect(html).toContain(
      '<mariner-island id="mariner-preview-app1-1" name="app1" data-mariner-preview="app1" ssr><b>mariner-preview-app1-1</b></mariner-island>',
    )
    // The other app: as before
    expect(html).toContain(
      '<mariner-island id="mariner-preview-app2-1" name="app2" data-mariner-preview="app2"><p>Loading app2…</p></mariner-island>',
    )
    const head = html.slice(0, html.indexOf('</head>'))
    expect(head.indexOf('<link rel="stylesheet" href="/app1.css">')).toBeGreaterThan(head.indexOf('mariner-island.js'))
    expect(panelConfig(html).ssr).toEqual({
      on: true,
      apps: ['app1'],
      renders: { 'mariner-preview-app1-1': { ms: 4 } },
    })
  })

  it('renders every island of a page view at once: ?instances=n of each app', async () => {
    const { options, views } = renderer()
    await start({ renderer: options })
    const html = await (await fetch(`${origin}/_preview/app1,app2?instances=2`)).text()
    expect(views.map((islands) => islands.map((island) => island.id))).toEqual([
      ['mariner-preview-app1-1', 'mariner-preview-app1-2'],
    ])
    expect(html).toContain('id="mariner-preview-app2-2"')
    // At most 8, at least 1
    expect(
      (await (await fetch(`${origin}/_preview/app2?instances=50`)).text()).match(/<mariner-island /g),
    ).toHaveLength(8)
    expect((await (await fetch(`${origin}/_preview/app2?instances=x`)).text()).match(/<mariner-island /g)).toHaveLength(
      1,
    )
  })

  it("leaves a failed render's island its fallback (it mounts), and says why to the panel", async () => {
    const { options } = renderer({
      render: async (islands) => ({
        head: '',
        islands: new Map(islands.map((island) => [island.id, { ms: 2, error: 'boom', note: 'app1 uses vue-router' }])),
      }),
    })
    await start({ renderer: options })
    const html = await (await fetch(`${origin}/_preview/app1`)).text()
    expect(html).toContain(
      '<mariner-island id="mariner-preview-app1-1" name="app1" data-mariner-preview="app1"><p>Loading app1…</p></mariner-island>',
    )
    expect(panelConfig(html).ssr.renders).toEqual({
      'mariner-preview-app1-1': {
        ms: 2,
        error: 'boom. app1 uses vue-router. The island fell back to rendering in the browser',
      },
    })
  })

  it('?ssr=0 and ?ssr=1 override the default; a page without such apps and HEAD render nothing', async () => {
    const on = renderer()
    await start({ renderer: on.options })
    const off = await (await fetch(`${origin}/_preview/app1?ssr=0`)).text()
    expect(off).not.toContain(' ssr>')
    expect(panelConfig(off).ssr).toEqual({ on: false, apps: ['app1'], renders: {} })
    expect(panelConfig(await (await fetch(`${origin}/_preview/app2`)).text()).ssr).toBeUndefined()
    expect((await fetch(`${origin}/_preview/app1`, { method: 'HEAD' })).status).toBe(200)
    expect(on.views).toEqual([])
    handler.close()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))

    const offByDefault = renderer({ enabled: false })
    await start({ renderer: offByDefault.options })
    expect(panelConfig(await (await fetch(`${origin}/_preview/app1`)).text()).ssr.on).toBe(false)
    expect(await (await fetch(`${origin}/_preview/app1?ssr=1`)).text()).toContain(' ssr><b>')
    expect(offByDefault.views).toHaveLength(1)
  })

  it("gives the render the template's CSP nonce", async () => {
    fs.writeFileSync(
      template(),
      '<html><head><meta property="csp-nonce" nonce="abc"></head><body><!-- mariner --></body></html>',
    )
    const { options } = renderer()
    await start({ renderer: options })
    expect(await (await fetch(`${origin}/_preview/app1`)).text()).toContain(
      '<link rel="stylesheet" href="/app1.css" nonce="abc">',
    )
  })

  it("gives the render the page's request and base, puts its attributes on the island and its cookies on the page (sail serve)", async () => {
    const requests: unknown[] = []
    const { options } = renderer({
      render: async (islands, { request, base }) => {
        requests.push(request, base)
        return {
          head: '',
          islands: new Map(
            islands.map((island) => [
              island.id,
              { html: '<b>v1</b>', ms: 1, attributes: { src: '/app1/navigator-v1.js', ssr: '' } },
            ]),
          ),
          cookies: ['mariner_seed=s1; Max-Age=60; Path=/', 'other=1; Path=/'],
        }
      },
    })
    await start({ renderer: options })
    const response = await fetch(`${origin}/_preview/app1?instances=1`, {
      headers: { Cookie: 'mariner_release=app1@v1', 'Mariner-Release': 'app1@v1', 'X-Forwarded-Proto': 'https' },
    })
    expect(response.headers.getSetCookie()).toEqual(['mariner_seed=s1; Max-Age=60; Path=/', 'other=1; Path=/'])
    expect(await response.text()).toContain(
      '<mariner-island id="mariner-preview-app1-1" name="app1" data-mariner-preview="app1" src="/app1/navigator-v1.js" ssr><b>v1</b></mariner-island>',
    )
    expect(requests).toEqual([
      {
        url: `${origin.replace('http:', 'https:')}/_preview/app1?instances=1`,
        headers: expect.objectContaining({ cookie: 'mariner_release=app1@v1', 'mariner-release': 'app1@v1' }),
      },
      // The page's Helm base: the route is the path under it
      '/_preview/app1',
    ])
  })

  it('reads ?ssr= as on unless 0, false, off or no', () => {
    expect([null, '0', 'false', 'OFF', 'no', '1', '', 'yes'].map(ssrParam)).toEqual([
      null,
      false,
      false,
      false,
      false,
      true,
      true,
      true,
    ])
    expect(renderFailure({ ms: 1, error: 'x' })).toBe('x. The island fell back to rendering in the browser')
  })

  it('tells the panel a kept render and one that differs for the same inputs (ssr: { cache })', async () => {
    const { options } = renderer({
      render: async (islands) => ({
        head: '',
        islands: new Map(
          islands.map((island, i) => [
            island.id,
            i === 0 ? { html: '<b>kept</b>', ms: 1, cached: true as const } : { html: '<b>x</b>', ms: 2, varies: 'v' },
          ]),
        ),
      }),
    })
    await start({ renderer: options })
    const html = await (await fetch(`${origin}/_preview/app1?instances=2`)).text()
    expect(panelConfig(html).ssr.renders).toEqual({
      'mariner-preview-app1-1': { ms: 1, cached: true },
      'mariner-preview-app1-2': { ms: 2, varies: 'v' },
    })
  })
})
