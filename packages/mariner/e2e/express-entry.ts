/**
 * E2E helper for express.e2e.ts (`mariner-fe/express`, server rendering, experimental): an Express app on port 4913
 * whose EJS views write islands with `res.locals.mariner`, rendered in its own process by the built package's
 * middleware over the ssr project's build (ssr-entry.ts: the workspace in the temp dir, `dist/e2e-ssr`; it waits until
 * that project's server answers, which it does once the build is done). With `serve`, the same app serves the build
 * under `/e2e-ssr/`: the islands' `src` and the head's URLs are root-relative, the page's own origin.
 *
 * The app's pages:
 *
 * - `/`: vue-shop and react-app (buffered), the app's own cookie and `Cache-Control`;
 * - `/csp`: the same under a strict CSP with Trusted Types (the nonce `e2e-express` in the header, as helmet sets
 *   it): the runtime's and the cargo scripts' nonce from it, `window.violations` the CSP's;
 * - `/stream`: `Mariner-Stream: in-order` (the route's header), vue-shop, vue-broken (it throws on the server) and
 *   react-app;
 * - `/any`: the same in any order, react-app in a list item;
 * - `/cargo`: page-ssr and vue-shop with their cargo from the view (`mariner.cargo`): no run;
 * - `/routed/gone`: `Mariner-Base: /routed`, `Mariner-Island-Redirects: 1`, react-routes, whose loader redirects to
 *   `/routed/orders`, the same page at that route;
 * - `/contact`: react-routes at its route with a form and an action (`islandActions`), behind `express.urlencoded()`;
 *   `/orders`, where the action may send the visitor.
 *
 * Every page records `mariner:error`, `mariner-island:error` and `mariner-island:mount` (`window.events`). SIGTERM
 * (playwright.config.ts) stops the app and removes its views; the workspace is ssr-entry.ts's.
 */
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import express from 'express'
import { mariner, type MarinerLocals } from 'mariner-fe/express'
import { EXPRESS_E2E, SSR_E2E } from './ssr-workspace'

const { workspace, rootBase, port } = SSR_E2E

// The build is the ssr project's: its server opens its port once the build is done
for (let tries = 0; ; tries++) {
  const answered = await fetch(`http://localhost:${port}/${rootBase}/importmap.js`).then(
    (response) => response.ok,
    () => false,
  )
  if (answered) break
  if (tries > 1800) throw new Error(`the ssr project's server (port ${port}) never answered: it builds the workspace`)
  await sleep(100)
}
const dist = path.join(workspace, 'dist')
if (!fs.existsSync(path.join(dist, rootBase))) throw new Error(`no build in ${workspace}`)

/** What every page records: the events */
const RECORDER = `window.events = []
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
    })
  }, true)
}
window.violations = []
addEventListener('securitypolicyviolation', (event) => window.violations.push(event.violatedDirective + ' ' + event.blockedURI))`

const views = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-e2e-express-'))
const LAYOUT_TOP = `<!doctype html><html><head><meta charset="utf-8"><title>express</title>
<script<%= nonce ? ' nonce=' + nonce : '' %>><%- recorder %></script><%- mariner.runtime() %><%- head || '' %></head><body><main>`
const LAYOUT_END = '</main></body></html>'
const write = (name: string, body: string) =>
  fs.writeFileSync(path.join(views, `${name}.ejs`), LAYOUT_TOP + body + LAYOUT_END)
write(
  'home',
  `<%- mariner.island('vue-shop', { name: 'Ada' }, { id: 'shop', fallback: '<p class="fallback">loading the shop</p>' }) %>
<p id="between">the app</p>
<%- mariner.island('react-app', { title: 'Hello' }, { id: 'react', fallback: '<p class="fallback">loading react</p>' }) %>`,
)
write(
  'stream',
  `<%- mariner.island('vue-shop', { name: 'Ada' }, { id: 'shop', fallback: '<p class="fallback">loading the shop</p>' }) %>
<%- mariner.island('vue-broken', {}, { id: 'broken', fallback: '<p class="fallback">loading broken</p>' }) %>
<ul><li><%- mariner.island('react-app', { title: 'Hello' }, { id: 'react', fallback: '<p class="fallback">loading react</p>' }) %></li></ul>`,
)
write(
  'cargo',
  `<%- mariner.island('page-ssr', null, { id: 'who' }) %>
<%- mariner.island('vue-shop', { name: 'Ada' }, { id: 'shop' }) %>`,
)
write('routed', `<%- mariner.island('react-routes', {}, { id: 'orders', fallback: 'loading the orders' }) %>`)

type Ejs = { __express: (file: string, data: object, done: (error: Error | null, html?: string) => void) => void }
const ejs = createRequire(import.meta.url)('ejs') as Ejs

const app = express()
app.engine('ejs', ejs.__express)
app.set('view engine', 'ejs')
app.set('views', views)
app.use(mariner({ dist, rootBase, serve: true, islandActions: true }))
app.use((_req, res, next) => {
  res.locals.recorder = RECORDER
  res.locals.nonce = ''
  res.locals.head = ''
  next()
})
app.get('/', (_req, res) => {
  res.setHeader('Cache-Control', 'private, max-age=60')
  res.cookie('app_session', 'abc')
  res.render('home')
})
app.get('/csp', (_req, res) => {
  res.setHeader(
    'Content-Security-Policy',
    "script-src 'nonce-e2e-express' 'strict-dynamic'; style-src 'nonce-e2e-express'; " +
      "require-trusted-types-for 'script'; trusted-types mariner vue",
  )
  res.locals.nonce = 'e2e-express'
  res.render('home')
})
app.get('/stream', (_req, res) => {
  res.setHeader('Mariner-Stream', 'in-order')
  res.render('stream')
})
app.get('/any', (_req, res) => {
  res.setHeader('Mariner-Stream', 'any-order')
  res.render('stream')
})
app.get('/cargo', (_req, res) => {
  const helpers = res.locals.mariner as MarinerLocals
  res.locals.head =
    helpers.cargo('page-ssr', { user: 'Ada <the app>' }) +
    helpers.cargo('vue-shop', { greeting: 'cargo from the view', run: 0 })
  res.render('cargo')
})

app.get(['/routed/gone', '/routed/orders'], (_req, res) => {
  res.setHeader('Mariner-Base', '/routed')
  res.setHeader('Mariner-Island-Redirects', '1')
  res.cookie('app_session', 'abc')
  res.render('routed')
})

app.all(['/contact', '/orders'], express.urlencoded({ extended: false }), (_req, res) => {
  res.cookie('app_session', 'abc')
  res.render('routed')
})

const server = app.listen(EXPRESS_E2E.port, 'localhost')
await new Promise<void>((resolve) => server.once('listening', () => resolve()))
console.log(`[express-entry] http://localhost:${EXPRESS_E2E.port}`)

const stop = () => {
  server.closeAllConnections()
  server.close()
  fs.rmSync(views, { recursive: true, force: true })
  process.exit(0)
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
