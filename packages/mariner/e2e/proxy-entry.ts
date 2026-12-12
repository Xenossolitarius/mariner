/**
 * E2E helper for proxy.e2e.ts (Mariner in front of the page, server rendering, experimental): the built CLI's
 * `sail serve --proxy` on port 4911 in front of a site of its own on port 4912, a Laravel-like origin whose pages hold
 * `<mariner-island … ssr>` tags with their fallbacks, as the `mariner` middleware's proxy mode leaves them. Mariner
 * serves the ssr project's build (ssr-entry.ts: the workspace in the temp dir, `dist/e2e-ssr`; it waits until that
 * project's server answers, which it does once the build is done) under `/e2e-ssr/`, and every other path is the site's.
 *
 * The site's pages and answers:
 *
 * - `/`: vue-shop and react-app islands (buffered), the origin's own cookie, `ETag` and `Cache-Control`;
 * - `/page-cargo`: page-ssr and vue-shop islands with the page's cargo scripts in its head (the call's cargo, no run);
 * - `/broken`: vue-broken (it throws on the server) between vue-shop and react-app;
 * - `/canary`: canary-app (a 50% canary: the seed cookie for a new visitor, after the site's own cookie);
 * - `/stream`: `Mariner-Stream: in-order`, the island runtime `async`; vue-shop, then the page held 1.2 s (`#held`
 *   after it), then vue-broken and react-app; `window.domReady` the time of `DOMContentLoaded`;
 * - `/parts`: `Mariner-Stream: in-order` and a strict CSP (its nonce on the page's scripts): react-app with a Suspense
 *   part 1.8 s slow (`later`), its HTML in parts, then `#after`; `window.parts` when its fallback, its part and
 *   `#after` were first in the page, `window.violations` the CSP's;
 * - `/any`: `Mariner-Stream: any-order`, the island runtime `async`; plain-ssr rendering 1.5 s (`delay`), vue-shop in a
 *   table cell, react-app in a list item, then the page's tail held 800 ms (`#tail`); `window.arrived` each island's
 *   and the tail's arrival as parsed (time, `stream`), `window.colors` each island's first element's color at its
 *   `mariner-island:mount`;
 * - `/routed/gone`: `Mariner-Base: /routed`, `Mariner-Island-Redirects: 1` (none with `?redirects=0`), react-routes,
 *   whose loader redirects to `/routed/orders`, the same page at that route;
 * - `/contact`: react-routes at its route with a form and an action (`--island-actions`), `#site` what the site got (the
 *   method and the body), `Mariner-Island-Actions: 0` with `?own`; `/orders`, where the action may send the visitor;
 * - `/routed/item/1`: `Mariner-Base: /routed`, vue-routes at its route (the page base for the browser in a script);
 * - `/kept`: `Cache-Control: public, s-maxage=60`, kept-plain (its renders kept, no cargo): the proxy keeps the page
 *   whole; `/kept/in-order` and `/kept/any-order` the same page streamed in that order, its tail held 300 ms: kept
 *   once it went out; `/kept-hits` (JSON) how often the site was asked for one of the three;
 * - `/data.json` (JSON with an `ETag`), `/old` (a 302 to `/`), `/missing` (a 404 page with an `ssr` island),
 *   `POST /echo` (the method, the body and the headers the origin got, as JSON);
 * - a WebSocket on `/live` (e2e/site-websocket.ts: a greeting with what the site saw of the handshake, then an echo).
 *
 * Every page records `mariner:error`, `mariner-island:error` and `mariner-island:mount` with their time
 * (`window.events`). SIGTERM (playwright.config.ts) stops both servers; the workspace is ssr-entry.ts's.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { siteWebSocket } from './site-websocket'
import { PROXY_E2E, SSR_E2E } from './ssr-workspace'

const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
const cli = path.join(monorepoRoot, 'packages/mariner/bin/index.mjs')
const { workspace, rootBase, port } = SSR_E2E
const root = `/${rootBase}`

// The build is the ssr project's: its server opens its port once the build is done
for (let tries = 0; ; tries++) {
  const answered = await fetch(`http://localhost:${port}${root}/importmap.js`).then(
    (response) => response.ok,
    () => false,
  )
  if (answered) break
  if (tries > 1800) throw new Error(`the ssr project's server (port ${port}) never answered: it builds the workspace`)
  await sleep(100)
}
if (!fs.existsSync(path.join(workspace, 'dist', rootBase))) throw new Error(`no build in ${workspace}`)

/** What every page records: the events, each with its time */
const RECORDER = `<script>
window.events = []
for (const type of ['mariner:error', 'mariner-island:error', 'mariner-island:mount']) {
  addEventListener(type, (event) => {
    const island = event.target.closest ? event.target.closest('mariner-island') : null
    window.events.push({
      type,
      island: island ? island.id : null,
      phase: event.detail && event.detail.phase,
      info: event.detail && event.detail.info,
      hydrated: event.detail && event.detail.hydrated,
      message: String(event.detail && event.detail.error ? event.detail.error.message : ''),
      at: performance.now(),
    })
  }, true)
}
addEventListener('DOMContentLoaded', () => (window.domReady = performance.now()))
</script>`

/**
 * A page in any order: each island and the tail as the parser adds them (`window.arrived`: time, `stream`), and
 * each island's first element's color at its mount (`window.colors`: styled when its HTML came)
 */
const ARRIVALS = `<script>
window.arrived = {}
window.colors = {}
new MutationObserver((records) => {
  for (const record of records) for (const node of record.addedNodes) {
    if (node.nodeType !== 1 || !node.id || window.arrived[node.id]) continue
    window.arrived[node.id] = { at: performance.now(), stream: node.hasAttribute('stream') }
  }
}).observe(document.documentElement, { childList: true, subtree: true })
addEventListener('mariner-island:mount', (event) => {
  const island = event.target.closest('mariner-island')
  const first = island && island.firstElementChild
  if (first) window.colors[island.id] = getComputedStyle(first).color
}, true)
</script>`

/**
 * A page with react-app's HTML in parts (`window.parts`): when its Suspense fallback, its part (anywhere: it comes
 * after the island) and what follows it (#after) were first in the page, and the CSP violations (`window.violations`)
 */
const PARTS = `<script>
window.parts = {}
window.violations = []
addEventListener('securitypolicyviolation', (event) => window.violations.push(event.violatedDirective))
const seen = (key, yes) => { if (yes && !window.parts[key]) window.parts[key] = performance.now() }
new MutationObserver(() => {
  const island = document.getElementById('react')
  seen('fallback', island && [...island.querySelectorAll('span')].some((span) => span.textContent === 'loading'))
  // The part as it arrives, in React's hidden segment after the island (revealed in it a frame later)
  seen('part', document.querySelector('.later'))
  seen('after', document.getElementById('after'))
}).observe(document.documentElement, { childList: true, subtree: true, characterData: true })
</script>`

/** The page's head and body, the island runtime from Mariner's root (`async` for a streamed page) */
const page = (body: string, { head = '', async = false } = {}) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>proxied</title>${RECORDER}${head}` +
  `<script src="${root}/importmap.js"></script>` +
  `<script type="module"${async ? ' async' : ''} src="${root}/mariner-island.js"></script></head>` +
  `<body><main>${body}</main></body></html>`

/** An island as the middleware's proxy mode leaves it: `ssr`, its props, its fallback */
const island = (app: string, id: string, props?: Record<string, unknown>) =>
  `<mariner-island name="${app}" id="${id}" ssr${props ? ` props='${JSON.stringify(props)}'` : ''}>` +
  `<p class="fallback">loading ${app}</p></mariner-island>`

const cargoScript = (app: string, data: unknown) =>
  `<script type="application/json" data-mariner="cargo" data-app="${app}">${JSON.stringify(data)}</script>`

const html = (response: http.ServerResponse, body: string, headers: http.OutgoingHttpHeaders = {}, status = 200) => {
  response.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', ...headers })
  response.end(body)
}

/** How often the site was asked for `/kept` or a streamed one (the proxy keeps them whole) */
let keptHits = 0

const site = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://localhost:${PROXY_E2E.site}`)
  switch (url.pathname) {
    case '/kept':
      keptHits++
      return html(response, page(island('kept-plain', 'kept', { title: 'Kept <whole>' })), {
        'Cache-Control': 'public, s-maxage=60',
      })
    case '/kept/in-order':
    case '/kept/any-order': {
      keptHits++
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'public, s-maxage=60',
        'Mariner-Stream': url.pathname.slice('/kept/'.length),
      })
      const whole = page(island('kept-plain', 'kept', { title: 'Kept <whole>' }) + '<!--hold--><p id="tail">tail</p>', {
        async: true,
      })
      const [top, rest] = whole.split('<!--hold-->')
      response.write(top)
      setTimeout(() => response.end(rest), 300)
      return
    }
    case '/kept-hits':
      response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      response.end(JSON.stringify({ hits: keptHits }))
      return
    case '/':
      return html(
        response,
        page(
          island('vue-shop', 'shop', { name: 'Ada' }) +
            '<p id="between">the site</p>' +
            island('react-app', 'react', { title: 'Hello' }),
        ),
        { 'Set-Cookie': 'site_session=abc; Path=/', ETag: '"home-1"', 'Cache-Control': 'private, max-age=60' },
      )
    case '/page-cargo':
      return html(
        response,
        page(island('page-ssr', 'who') + island('vue-shop', 'shop', { name: 'Ada' }), {
          head:
            cargoScript('page-ssr', { user: 'Ada <the backend>' }) +
            cargoScript('vue-shop', { greeting: 'cargo from the page', run: 0 }),
        }),
      )
    case '/broken':
      return html(
        response,
        page(
          island('vue-shop', 'shop', { name: 'Ada' }) + island('vue-broken', 'broken') + island('react-app', 'react'),
        ),
      )
    case '/canary':
      return html(response, page(island('canary-app', 'canary')), { 'Set-Cookie': 'site_session=abc; Path=/' })
    case '/stream': {
      // In order: what follows an island waits for its render; the site itself holds the end of the page a while
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Mariner-Stream': 'in-order' })
      const whole = page(
        island('vue-shop', 'shop', { name: 'Ada' }) +
          '<p id="held">held</p><!--hold-->' +
          island('vue-broken', 'broken') +
          island('react-app', 'react', { title: 'Hello' }),
        { async: true },
      )
      const [top, rest] = whole.split('<!--hold-->')
      response.write(top)
      setTimeout(() => response.end(rest), 1200)
      return
    }
    case '/parts': {
      // In order, react-app's HTML in parts: its shell, then its Suspense part 1.8 s later; a strict CSP whose nonce
      // the proxy gives React's scripts; what follows the island (#after) waits for the part
      const nonce = 'e2e-parts'
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Mariner-Stream': 'in-order',
        'Content-Security-Policy': `script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'nonce-${nonce}'`,
      })
      response.end(
        page(island('react-app', 'react', { title: 'Parts', later: 1800 }) + '<p id="after">after</p>', {
          async: true,
          head: PARTS,
        }).replaceAll('<script', `<script nonce="${nonce}"`),
      )
      return
    }
    case '/any': {
      // Any order: each island at once with its fallback, the results before </body>; the site holds its tail a while
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Mariner-Stream': 'any-order' })
      const whole = page(
        island('plain-ssr', 'slow', { title: 'Slow', delay: 1500 }) +
          `<table><tr><td>${island('vue-shop', 'shop', { name: 'Ada' })}</td></tr></table>` +
          `<ul><li>${island('react-app', 'react', { title: 'Hello' })}</li></ul>` +
          '<!--hold--><p id="tail">tail</p>',
        { async: true, head: ARRIVALS },
      )
      const [top, rest] = whole.split('<!--hold-->')
      response.write(top)
      setTimeout(() => response.end(rest), 800)
      return
    }
    case '/routed/gone':
    case '/routed/orders':
      return html(
        response,
        page(island('react-routes', 'orders'), {
          head: '<script>window.__MARINER__ = { helm: { base: "/routed" } }</script>',
        }),
        {
          'Mariner-Base': '/routed',
          'Set-Cookie': 'site_session=abc; Path=/',
          ...(url.searchParams.get('redirects') !== '0' && { 'Mariner-Island-Redirects': '1' }),
        },
      )
    case '/contact':
    case '/orders': {
      let body = ''
      request.setEncoding('utf-8')
      request.on('data', (chunk: string) => (body += chunk))
      request.on('end', () =>
        html(
          response,
          page(`${island('react-routes', 'contact')}<p id="site">the site got ${request.method} ${body}</p>`),
          {
            'Set-Cookie': 'site_session=abc; Path=/',
            ...(url.searchParams.has('own') && { 'Mariner-Island-Actions': '0' }),
          },
        ),
      )
      return
    }
    case '/routed/item/1':
      return html(
        response,
        page(island('vue-routes', 'routes'), {
          head: '<script>window.__MARINER__ = { helm: { base: "/routed" } }</script>',
        }),
        { 'Mariner-Base': '/routed' },
      )
    case '/data.json':
      response.writeHead(200, { 'Content-Type': 'application/json', ETag: '"data-1"' })
      response.end(JSON.stringify({ island: '<mariner-island name="vue-shop" ssr></mariner-island>' }))
      return
    case '/old':
      response.writeHead(302, { Location: '/' })
      response.end()
      return
    case '/missing':
      return html(response, page(island('vue-shop', 'shop')), {}, 404)
    case '/echo': {
      let body = ''
      request.setEncoding('utf-8')
      request.on('data', (chunk: string) => (body += chunk))
      request.on('end', () => {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ method: request.method, body, headers: request.headers }))
      })
      return
    }
    default:
      response.writeHead(404, { 'Content-Type': 'text/plain' })
      response.end('not found')
  }
})
const live = siteWebSocket(site)
await new Promise<void>((resolve) => site.listen(PROXY_E2E.site, 'localhost', resolve))

// Mariner in front: the built CLI, as a user runs it
const proxy = spawn(
  process.execPath,
  [
    cli,
    'serve',
    '--proxy',
    `http://localhost:${PROXY_E2E.site}`,
    '--rootBase',
    rootBase,
    '--dist',
    path.join(workspace, 'dist'),
    '--port',
    String(PROXY_E2E.proxy),
    '--island-actions',
  ],
  { cwd: workspace, env: { ...process.env, CI: '1', NO_COLOR: '1', NODE_ENV: undefined }, stdio: 'inherit' },
)
proxy.once('exit', (code) => {
  if (code !== null && code !== 0) console.error(`sail serve --proxy exited with ${code}`)
})

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    proxy.kill('SIGTERM')
    live.close()
    site.close()
    setTimeout(() => process.exit(0), 500).unref()
  })
}
