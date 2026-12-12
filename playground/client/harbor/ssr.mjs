/**
 * `pnpm client:harbor:ssr`: Harbor rendered on the server (experimental), with Mariner in front of its page, as a site
 * that already has a backend puts it (the Proxy guide). Two servers:
 *
 * - The site (`--site-port`, default 8084): Harbor's page as a backend serves it, never rendering an app itself:
 *   `index.html` for every path of the shop with its islands marked `ssr` and Mariner's root at `/harbor/` (the
 *   `#harbor-mariner` tag's `src`: the page and Mariner share one origin), `/` redirected to `/catalog` (no app has a
 *   route at the root), and `under-the-hood.js`.
 * - Mariner in front of it (`--port`, default 8083: open this one). `/harbor/…` is Mariner's (the import map, the
 *   island runtime, the apps); every other path goes to the site, and each page's `ssr` islands are rendered on the way
 *   back: each app's HTML in its island, its stylesheet, cargo and state in the head, hydrated in the browser.
 *   By default a production build: `sail build -n header,promo,catalog,orders,help,chaos --rootBase harbor` from
 *   `playground/` (the built CLI: build mariner-fe first) into `playground/dist/harbor`, then
 *   `sail serve --proxy <site> --rootBase harbor`; `--no-build` serves what is there. `--dev`: `sail dev --proxy`
 *   over the apps' sources instead (Vite's HMR on the page; `pnpm dev` may run beside it).
 *
 * `--mode in-order` or `any-order` streams the pages (`--proxy-mode`), `buffered` (default) renders each page whole.
 * The showcase, a static host, has its HTML from the build instead (`sail build --prerender`).
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'

const here = import.meta.dirname
const playground = path.resolve(here, '../..')
const cli = path.resolve(playground, '../packages/mariner/bin/index.mjs')
const ROOT_BASE = 'harbor'
const APPS = ['header', 'promo', 'catalog', 'orders', 'help', 'chaos']
const args = process.argv.slice(2)
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback)
const port = Number(option('--port', 8083))
const sitePort = Number(option('--site-port', 8084))
const mode = option('--mode', 'buffered')
const dev = args.includes('--dev')
const site = `http://localhost:${sitePort}`

/**
 * Harbor's page as this site serves it: the same file `pnpm client:harbor` serves, with Mariner on the page's own
 * origin (under `/harbor/`) and every island `ssr`, so Mariner in front renders it. Read per request: an edit shows
 * on the next load
 */
const page = () =>
  fs
    .readFileSync(path.join(here, 'index.html'), 'utf8')
    .replace('src="http://localhost:3000/importmap.js"', () => `src="/${ROOT_BASE}/importmap.js"`)
    .replaceAll('<mariner-island name="', '<mariner-island ssr name="')

const answer = (response, status, headers, body) => {
  response.writeHead(status, headers)
  response.end(body)
}

const siteServer = http.createServer((request, response) => {
  const { pathname } = new URL(request.url ?? '/', site)
  if (request.method !== 'GET' && request.method !== 'HEAD') return answer(response, 405, { Allow: 'GET, HEAD' })
  if (pathname === '/') return answer(response, 302, { Location: '/catalog', 'Cache-Control': 'no-cache' })
  if (pathname === '/under-the-hood.js') {
    const code = fs.readFileSync(path.join(here, 'under-the-hood.js'))
    return answer(response, 200, { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-cache' }, code)
  }
  // A file this site does not have (favicon.ico): not a page
  if (/\.\w+$/.test(pathname)) return answer(response, 404, { 'Content-Type': 'text/plain' }, 'Not found')
  // Every other path is a page of the shop: the apps' routes decide what each island shows
  answer(response, 200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' }, page())
})

const run = (command, commandArgs, options) => spawn(process.execPath, [cli, command, ...commandArgs], options)

if (!dev && !args.includes('--no-build')) {
  fs.rmSync(path.join(playground, 'dist', ROOT_BASE), { recursive: true, force: true })
  const built = spawnSync(process.execPath, [cli, 'build', '-n', APPS.join(','), '--rootBase', ROOT_BASE], {
    cwd: playground,
    stdio: 'inherit',
    env: { ...process.env, CI: '1' },
  })
  if (built.status !== 0) process.exit(built.status ?? 1)
}

await new Promise((listening) => siteServer.listen(sitePort, 'localhost', listening))
console.log(`Harbor's site (the page, not rendered): ${site}`)

const proxy = ['--proxy', site, '--proxy-mode', mode, '--rootBase', ROOT_BASE, '--port', String(port)]
// `CI`: no prompt, and a busy port is an error (not the next one): the URL below is the one it answers
const mariner = dev
  ? // The types stay `pnpm dev`'s: this session writes nothing into the workspace
    run('dev', ['-n', APPS.join(','), '--no-types', ...proxy], {
      cwd: playground,
      stdio: 'inherit',
      env: { ...process.env, CI: '1' },
    })
  : run('serve', ['--dist', 'dist', ...proxy], { cwd: playground, stdio: 'inherit', env: { ...process.env, CI: '1' } })
console.log(
  `Harbor, rendered on the server (${dev ? 'sail dev' : 'sail serve'}, ${mode}): http://localhost:${port}/catalog`,
)

const stop = (signal) => {
  mariner.kill(signal)
  siteServer.close()
  siteServer.closeAllConnections()
}
process.on('SIGINT', () => stop('SIGINT'))
process.on('SIGTERM', () => stop('SIGTERM'))
mariner.on('exit', (code) => {
  siteServer.close()
  siteServer.closeAllConnections()
  process.exitCode = code ?? 0
})
