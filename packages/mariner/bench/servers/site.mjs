// The bench's site (packages/mariner/bench): static pages whose islands Mariner renders in front of it, as Laravel's
// proxy mode leaves them. `node site.mjs --port <n> --root /bench [--delay <ms>]` (or BENCH_SITE_DELAY_MS: every
// answer held that long, to check that the bench catches a slower site).
//
// `/three`, `/ten`, `/slow` (the slow app first), `/heavy`, `/medium` and `/mixed` (the heavy
// apps): buffered; `/{page}/in-order` and `/{page}/any-order` the same page
// with `Mariner-Stream`; `/client`, `/client-slow` the islands without `ssr`; `/data.json` JSON. Every page is made
// once, at the start. `/kept/three?v=N` and `/kept/heavy?v=N` (the cached scenarios'): the page's islands with props
// that differ by N, and with `--cargo <dir>` (the bench build's `dist/{rootBase}`) the light apps' cargo embedded as a
// backend embeds it, each app's built cargo run once (the same values in every page: what the render cache keys on);
// made when first asked
import http from 'node:http'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  cargoScript,
  HEAVY,
  JSON_BODY,
  MEDIUM,
  MIXED,
  pageHtml,
  slowIslands,
  TEN,
  THREE,
  variedIslands,
} from '../lib/pages.mjs'

const args = process.argv.slice(2)
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const port = Number(option('--port', '4970'))
const root = option('--root', '/bench')
const slow = Number(option('--slow', '600'))
const delay = Number(option('--delay', process.env.BENCH_SITE_DELAY_MS ?? '0'))
const cargoDir = option('--cargo', undefined)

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

/** The cached scenarios' pages: their islands, and whether they carry the light apps' cargo */
const KEPT = { three: { islands: THREE, cargo: true }, heavy: { islands: HEAVY, cargo: false } }
/** At most this many variants of each (the k6 plan asks a few hundred) */
const VARIANTS = 10_000

/** The light apps' cargo scripts, each app's built cargo run once */
let cargoScripts
const lightCargo = () =>
  (cargoScripts ??= Promise.all(
    [...new Set(THREE.map((island) => island.app))].map(async (app) => {
      const module = await import(pathToFileURL(path.join(cargoDir, app, 'cargo.mjs')).href)
      return cargoScript(app, await module.cargo())
    }),
  ).then((scripts) => scripts.join('')))

const keptPages = new Map()
const keptPage = async (name, variant) => {
  const key = `${name}:${variant}`
  let html = keptPages.get(key)
  if (html === undefined) {
    const page = KEPT[name]
    html = pageHtml({
      islands: variedIslands(page.islands, variant),
      ssr: true,
      root,
      title: `Mariner bench · kept ${name}`,
      cargo: page.cargo && cargoDir ? await lightCargo() : '',
    })
    keptPages.set(key, html)
  }
  return html
}

const answerKept = async (response, name, query) => {
  const variant = Number(new URLSearchParams(query).get('v') ?? '0')
  if (!KEPT[name] || !Number.isInteger(variant) || variant < 0 || variant >= VARIANTS) {
    response.writeHead(404, { 'Content-Type': 'text/plain' })
    response.end('not found')
    return
  }
  const html = await keptPage(name, variant)
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
  response.end(html)
}

const answer = (request, response) => {
  const [pathname, query = ''] = (request.url ?? '/').split('?')
  if (pathname.startsWith('/kept/')) {
    answerKept(response, pathname.slice('/kept/'.length), query).catch((error) => {
      console.error(`bench site: ${pathname}: ${error instanceof Error ? error.message : String(error)}`)
      if (!response.headersSent) response.writeHead(500, { 'Content-Type': 'text/plain' })
      response.end('failed')
    })
    return
  }
  if (pathname === '/data.json') {
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache' })
    response.end(JSON_BODY)
    return
  }
  const route = routes.get(pathname)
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
