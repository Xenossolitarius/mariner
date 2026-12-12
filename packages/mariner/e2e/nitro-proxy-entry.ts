/**
 * E2E helper for nitro-proxy.e2e.ts (mariner-fe/nitro's `proxy`, server rendering, experimental): a Nitro project in
 * a workspace of its own (the system's temp dir) whose module serves the ssr project's build (ssr-entry.ts: its
 * `dist/e2e-ssr`; it waits until that project's server answers, which it does once the build is done) under
 * `/e2e-ssr/`, every other path proxied to a site of its own on port 4922 with its pages' `ssr` islands rendered. Built
 * with `nitro build` (node preset; the server modules of every release bundled) and run from
 * `.output/server/index.mjs` on port 4921.
 *
 * The site's pages: `/` (vue-shop and react-app, buffered), `/stream` (`Mariner-Stream: in-order`, the end of the page
 * held 1 s) and `/data.json`, and a WebSocket on `/live` (e2e/site-websocket.ts); the island runtime `async`. Every page records `mariner:error`, `mariner-island:error`
 * and `mariner-island:mount` (`window.events`) and the islands' first nodes (`window.firstNodes`). SIGTERM (playwright.config.ts) stops both servers and removes the
 * workspace; the build is ssr-entry.ts's.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { NITRO_PROXY_E2E } from './nitro-workspace'
import { siteWebSocket } from './site-websocket'
import { SSR_E2E } from './ssr-workspace'

const pkgDir = path.resolve(import.meta.dirname, '..')
const { workspace, port, site } = NITRO_PROXY_E2E
const root = `/${SSR_E2E.rootBase}`

const remove = () => fs.rmSync(workspace, { recursive: true, force: true })

// The build is the ssr project's: its server opens its port once the build is done
for (let tries = 0; ; tries++) {
  const answered = await fetch(`http://localhost:${SSR_E2E.port}${root}/importmap.js`).then(
    (response) => response.ok,
    () => false,
  )
  if (answered) break
  if (tries > 1800)
    throw new Error(`the ssr project's server (port ${SSR_E2E.port}) never answered: it builds the workspace`)
  await sleep(100)
}
const dist = path.join(SSR_E2E.workspace, 'dist')
if (!fs.existsSync(path.join(dist, SSR_E2E.rootBase))) throw new Error(`no build in ${SSR_E2E.workspace}`)

/** What every page records: the events */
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
    })
  }, true)
}
</script>`

const page = (body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>nitro proxy</title>${RECORDER}` +
  `<script src="${root}/importmap.js"></script>` +
  `<script type="module" async src="${root}/mariner-island.js"></script></head>` +
  `<body><main>${body}</main></body></html>`

/** An island as the site writes it: `ssr`, its props, its fallback */
const island = (app: string, id: string, props: Record<string, unknown>) =>
  `<mariner-island name="${app}" id="${id}" ssr props='${JSON.stringify(props)}'><p class="fallback">loading ${app}</p></mariner-island>`

/** The islands, then the nodes they hold as the parser saw them (`window.firstNodes`), before any hydration */
const ISLANDS =
  island('vue-shop', 'shop', { name: 'Ada' }) +
  '<p id="between">the site</p>' +
  island('react-app', 'react', { title: 'Hello' }) +
  `<script>window.firstNodes = [...document.querySelectorAll('mariner-island > :not(script)')]</script>`

const siteServer = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://localhost:${site}`)
  if (url.pathname === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Set-Cookie': 'site_session=abc; Path=/' })
    response.end(page(ISLANDS))
    return
  }
  if (url.pathname === '/stream') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Mariner-Stream': 'in-order' })
    const [top, rest] = page(`${ISLANDS}<p id="held">held</p><!--hold-->`).split('<!--hold-->')
    response.write(top)
    setTimeout(() => response.end(rest), 1000)
    return
  }
  if (url.pathname === '/data.json') {
    response.writeHead(200, { 'Content-Type': 'application/json', ETag: '"data-1"' })
    response.end('{"from":"the site"}')
    return
  }
  response.writeHead(404, { 'Content-Type': 'text/plain' })
  response.end('not on the site')
})
const live = siteWebSocket(siteServer)
await new Promise<void>((resolve) => siteServer.listen(site, 'localhost', resolve))

// The Nitro project: its packages linked as an install would, the module over the ssr build, the site behind it
remove()
fs.mkdirSync(path.join(workspace, 'node_modules'), { recursive: true })
fs.writeFileSync(
  path.join(workspace, 'package.json'),
  '{ "name": "nitro-proxy-e2e", "private": true, "type": "module" }\n',
)
fs.symlinkSync(fs.realpathSync(path.join(pkgDir, 'node_modules/nitro')), path.join(workspace, 'node_modules/nitro'))
fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'))
const options = { dist, rootBase: SSR_E2E.rootBase, proxy: `http://localhost:${site}` }
fs.writeFileSync(
  path.join(workspace, 'nitro.config.mjs'),
  `import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  compatibilityDate: '2026-12-01',
  // Nothing installed into the workspace on demand (an install would drop its linked packages)
  deps: { install: false },
  modules: [mariner(${JSON.stringify(options)})],
})
`,
)
const nitroCli = path.join(workspace, 'node_modules/nitro/dist/cli/index.mjs')
const built = spawnSync(process.execPath, [nitroCli, 'build', '--preset', 'node'], {
  cwd: workspace,
  encoding: 'utf-8',
  env: { ...process.env, CI: '1', NO_COLOR: '1' },
})
if (built.status !== 0) {
  siteServer.close()
  remove()
  throw new Error(`nitro build failed (build mariner-fe first: pnpm build in packages/mariner):\n${built.stderr}`)
}

const server = spawn(process.execPath, [path.join(workspace, '.output/server/index.mjs')], {
  cwd: workspace,
  env: { ...process.env, PORT: String(port), HOST: 'localhost' },
  stdio: 'inherit',
})
console.log(`Nitro proxies http://localhost:${site} on http://localhost:${port}, Mariner's URLs under ${root}/`)

const stop = () => {
  server.kill('SIGKILL')
  live.close()
  siteServer.close()
  remove()
  process.exit(0)
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop)
server.on('exit', (code) => {
  live.close()
  siteServer.close()
  remove()
  process.exit(code ?? 1)
})
