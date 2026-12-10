// The bench's site (packages/mariner/bench): static pages whose islands Mariner renders in front of it, as Laravel's
// proxy mode leaves them. `node site.mjs --port <n> --root /bench [--delay <ms>]` (or BENCH_SITE_DELAY_MS: every
// answer held that long, to check that the bench catches a slower site).
//
// `/three`, `/ten`, `/slow` (the slow app first), `/heavy`, `/medium` and `/mixed` (the heavy
// apps): buffered; `/{page}/in-order` and `/{page}/any-order` the same page
// with `Mariner-Stream`; `/client`, `/client-slow` the islands without `ssr`; `/data.json` JSON. Every page is made
// once, at the start
import http from 'node:http'
import { HEAVY, JSON_BODY, MEDIUM, MIXED, pageHtml, slowIslands, TEN, THREE } from '../lib/pages.mjs'

const args = process.argv.slice(2)
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const port = Number(option('--port', '4970'))
const root = option('--root', '/bench')
const slow = Number(option('--slow', '600'))
const delay = Number(option('--delay', process.env.BENCH_SITE_DELAY_MS ?? '0'))

const PAGES = { three: THREE, ten: TEN, slow: slowIslands(slow), heavy: HEAVY, medium: MEDIUM, mixed: MIXED }
const routes = new Map()
for (const [name, islands] of Object.entries(PAGES)) {
  const html = pageHtml({ islands, ssr: true, root, title: `Mariner bench · ${name}` })
  routes.set(`/${name}`, { html, mode: null })
  routes.set(`/${name}/in-order`, { html, mode: 'in-order' })
  routes.set(`/${name}/any-order`, { html, mode: 'any-order' })
}
routes.set('/client', { html: pageHtml({ islands: THREE, ssr: false, root, title: 'Mariner bench · client' }) })
routes.set('/client-slow', {
  html: pageHtml({ islands: slowIslands(slow), ssr: false, root, title: 'Mariner bench · client slow' }),
})

const answer = (request, response) => {
  const path = (request.url ?? '/').split('?')[0]
  if (path === '/data.json') {
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' })
    response.end(JSON_BODY)
    return
  }
  const route = routes.get(path)
  if (!route) {
    response.writeHead(404, { 'Content-Type': 'text/plain' })
    response.end('not found')
    return
  }
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-cache',
    ...(route.mode && { 'Mariner-Stream': route.mode }),
  })
  response.end(route.html)
}

const server = http.createServer((request, response) => {
  request.resume()
  if (delay > 0) setTimeout(() => answer(request, response), delay)
  else answer(request, response)
})
server.keepAliveTimeout = 30_000
server.listen(port, 'localhost', () => console.log(`bench site on http://localhost:${port} (delay ${delay} ms)`))
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)))
