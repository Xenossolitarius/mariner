import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import type { Duplex } from 'node:stream'
import zlib from 'node:zlib'
import WebSocket, { WebSocketServer } from 'ws'
import { BUN, DENO } from './runtimes'
import { startWorkerd, type Workerd } from './workerd'

// mariner-fe/nitro with server rendering (experimental), end to end: a workspace of two `ssr` apps built with the
// built CLI (vue-app: Vue, runtime cargo, scoped CSS, built once; plain-app: no framework, build cargo, built as v1
// and v2, v1 a 50% canary), a site of the test's own (node:http on a free port: pages with `ssr` islands, one streamed
// in order and one in any order by their `Mariner-Stream` header, JSON, an echo, a WebSocket), and a Nitro project
// around the dist dir with `proxy` and `render`: the node preset run (`.output/server/index.mjs`), node-cluster's two
// workers, node-middleware's behind a server of the test's own, cloudflare-module's in workerd (Cloudflare's runtime),
// bun's on Bun and deno-server's on Deno

const pkgDir = path.resolve(__dirname, '../..')
const repoRoot = path.resolve(pkgDir, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'
const SECRET = 'it-render-secret'
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV)
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

let workspace: string
let site: http.Server
let siteOrigin: string
let siteRequests: { method: string; url: string; headers: http.IncomingHttpHeaders }[] = []
/** The WebSockets the site was asked for, and their connections still open */
let siteHandshakes: { url: string; headers: http.IncomingHttpHeaders }[] = []
const siteSockets = new Set<Duplex>()
let server: ChildProcess | undefined
let origin: string
let serverOutput = ''

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const link = (name: string, target: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, 'node_modules', name)), { recursive: true })
  fs.symlinkSync(fs.realpathSync(target), path.join(workspace, 'node_modules', name), 'junction')
}

const run = (args: string[], env: Record<string, string> = {}) => {
  const result = spawnSync(process.execPath, args, {
    cwd: workspace,
    encoding: 'utf-8',
    timeout: 180_000,
    env: { ...ENV, ...env },
  })
  if (result.status !== 0) throw new Error(`${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`)
  return `${result.stdout}\n${result.stderr}`
}

/** A port nothing listens on */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo
      probe.close(() => resolve(port))
    })
  })

const APP_VUE = `<script setup lang="ts">
import { ref } from 'vue'
import { useCargo } from 'mariner-fe/navigator'
const props = defineProps<{ name?: string }>()
const cargo = useCargo<{ greeting: string } | null>()
const count = ref(0)
</script>
<template>
  <div class="vue-app">
    <p class="greeting">{{ cargo?.greeting ?? 'no cargo' }} {{ props.name }}</p>
    <button @click="count++">count {{ count }}</button>
  </div>
</template>
<style scoped>
.vue-app { color: rgb(1, 2, 3); }
</style>
`

/**
 * Its cargo, as one that asks a database: Node's built-ins by both their names, and a driver in CommonJS that extends
 * one, tries an add-on that is not installed, and has another build for browsers
 */
const CARGO = `import { createHash } from 'crypto'
import { promisify } from 'node:util'
import { Client } from 'old-driver'

export const cargo = async () => {
  const client = new Client()
  const greeting = await promisify(client.get.bind(client))('greeting')
  return createHash('sha256').update(greeting).digest('hex').length === 64 ? { greeting } : null
}
`
const OLD_DRIVER = `const EventEmitter = require('events')
const { Buffer } = require('node:buffer')
let native = null
try {
  native = require('old-driver-native')
} catch {}
exports.Client = class Client extends EventEmitter {
  get(key, callback) {
    this.once('answer', (bytes) => callback(null, bytes.toString('utf-8')))
    queueMicrotask(() => this.emit('answer', Buffer.from(native ? '' : 'cnVudGltZSBjYXJnbw==', 'base64')))
  }
}
`

/** A plain JavaScript app: its HTML a string on the server, the release it was built in */
const PLAIN_NAVIGATOR = `import { defineNavigator, escapeHtml, resolveTarget } from 'mariner-fe/navigator'

const html = (props) =>
  '<p class="plain">plain-release ' + escapeHtml(import.meta.env.MARINER_IT_RELEASE) + ' ' + escapeHtml(props.title ?? '') + '</p>'

export const navigator = defineNavigator({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    element.innerHTML = html(props)
    return { update() {}, unmount: () => element.replaceChildren() }
  },
  render: async (props = {}) => ({ html: html(props) }),
  hydrate: (target) => ({ update() {}, unmount: () => resolveTarget(target).replaceChildren() }),
})
`

/** The site's pages: islands as the `mariner` middleware's proxy mode leaves them, the island runtime from the root */
const sitePage = (islands: string) =>
  '<!doctype html><html><head><meta charset="utf-8"><title>site</title>' +
  `<script type="module" async src="/${ROOT_BASE}/mariner-island.js"></script></head>` +
  `<body><h1>the site</h1>${islands}<footer>end</footer></body></html>`
const ISLANDS =
  `<mariner-island name="vue-app" id="vue" ssr props='{"name":"Ada"}'><p>loading</p></mariner-island>` +
  `<mariner-island name="plain-app" id="plain" ssr props='{"title":"&lt;b&gt;"}'><p>loading</p></mariner-island>`

const startSite = () => {
  site = http.createServer((request, response) => {
    siteRequests.push({ method: request.method!, url: request.url!, headers: request.headers })
    const url = new URL(request.url ?? '/', 'http://site.test')
    if (url.pathname === '/') {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Set-Cookie': 'site_session=abc; Path=/',
        'Cache-Control': 'private, max-age=60',
      })
      response.end(sitePage(ISLANDS))
      return
    }
    // Compressed though the proxy asks for no encoding (`Accept-Encoding: identity`)
    if (url.pathname === '/gzip') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'gzip' })
      response.end(zlib.gzipSync(sitePage(ISLANDS)))
      return
    }
    if (url.pathname === '/stream' || url.pathname === '/any') {
      const mode = url.pathname === '/any' ? 'any-order' : 'in-order'
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Mariner-Stream': mode })
      const [top, rest] = sitePage(`${ISLANDS}<!--hold-->`).split('<!--hold-->')
      response.write(top)
      setTimeout(() => response.end(rest), 200)
      return
    }
    if (url.pathname === '/data.json') {
      response.writeHead(200, { 'Content-Type': 'application/json', ETag: '"data-1"' })
      response.end('{"island":"<mariner-island name=\\"vue-app\\" ssr></mariner-island>"}')
      return
    }
    if (url.pathname === '/echo') {
      let body = ''
      request.setEncoding('utf-8')
      request.on('data', (chunk: string) => (body += chunk))
      request.on('end', () => {
        response.writeHead(201, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ method: request.method, body, proxy: request.headers['mariner-proxy'] }))
      })
      return
    }
    response.writeHead(404, { 'Content-Type': 'text/plain' })
    response.end('not on the site')
  })
  // Its WebSocket on every path but /refused: greets with the path, echoes; of the subprotocols it speaks chat.v1
  const wss = new WebSocketServer({ noServer: true, handleProtocols: (offered) => offered.has('chat.v1') && 'chat.v1' })
  site.on('upgrade', (request: http.IncomingMessage, socket: Duplex, head: Buffer) => {
    siteHandshakes.push({ url: request.url!, headers: request.headers })
    siteSockets.add(socket)
    socket.once('close', () => siteSockets.delete(socket))
    socket.on('error', () => socket.destroy())
    if (request.url === '/refused') {
      socket.end('HTTP/1.1 403 Forbidden\r\nX-Reason: members\r\nContent-Length: 6\r\nConnection: close\r\n\r\nno way')
      return
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      ws.send(`hello ${request.url}`)
      ws.on('message', (data, isBinary) => ws.send(data as Buffer, { binary: isBinary }))
    })
  })
  return new Promise<void>((resolve) =>
    site.listen(0, '127.0.0.1', () => {
      siteOrigin = `http://127.0.0.1:${(site.address() as net.AddressInfo).port}`
      resolve()
    }),
  )
}

/** The Nitro config: the module with the proxy and the render endpoint, a cache rule over pages that keys too little */
const nitroConfig = (compatibilityDate: string) => `import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  compatibilityDate: '${compatibilityDate}',
  // Nothing installed into the workspace on demand (an install would drop its linked packages)
  deps: { install: false },
  modules: [mariner(${JSON.stringify({ dist: './dist', rootBase: ROOT_BASE, proxy: siteOrigin, render: true })})],
  routeRules: ${JSON.stringify({ '/cached/**': { cache: { maxAge: 60 } }, '/cached/open': { cache: false } })},
})
`

const nitroBuild = (preset: string, compatibilityDate = '2026-12-01') => {
  write('nitro.config.mjs', nitroConfig(compatibilityDate))
  fs.rmSync(path.join(workspace, '.output'), { recursive: true, force: true })
  return run([path.join(workspace, 'node_modules/nitro/dist/cli/index.mjs'), 'build', '--preset', preset])
}

/** Every module of a build output, as text (`server`: only the bundled server modules, chunks of their own) */
const outputCode = (dir: string, server = false) =>
  fs
    .readdirSync(dir, { recursive: true, encoding: 'utf-8' })
    .filter((file) => file.endsWith('.mjs') && fs.statSync(path.join(dir, file)).isFile())
    .filter((file) => !server || /(^|[\\/])server-[\w-]+\.mjs$/.test(file))
    .map((file) => fs.readFileSync(path.join(dir, file), 'utf-8'))

beforeAll(async () => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-nitro-render-')))
  write('package.json', '{ "name": "it-nitro-render", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
  link('vue', path.join(pkgDir, 'node_modules/vue'))
  link('nitro', path.join(pkgDir, 'node_modules/nitro'))
  link('@vitejs/plugin-vue', path.join(repoRoot, 'playground/app1/node_modules/@vitejs/plugin-vue'))

  write(
    'vue-app/mariner.config.js',
    `import vue from '@vitejs/plugin-vue'
export default { mariner: 'vue-app', ssr: true, cargo: { mode: 'runtime' }, plugins: [vue()] }
`,
  )
  write(
    'vue-app/navigator.ts',
    `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './App.vue'
export const navigator = createVueNavigator(App, { name: 'vue-app' })
`,
  )
  write('vue-app/App.vue', APP_VUE)
  write('vue-app/cargo.ts', CARGO)
  write(
    'vue-app/node_modules/old-driver/package.json',
    '{ "name": "old-driver", "main": "node.js", "browser": "web.js" }',
  )
  write('vue-app/node_modules/old-driver/node.js', OLD_DRIVER)
  write('vue-app/node_modules/old-driver/web.js', 'module.exports = {}\n')
  write('plain-app/mariner.config.js', "export default { mariner: 'plain-app', ssr: true }\n")
  write('plain-app/navigator.js', PLAIN_NAVIGATOR)

  run([cli, 'build', '--all', '--rootBase', ROOT_BASE, '--release', 'v1'], { MARINER_IT_RELEASE: 'v1' })
  run([cli, 'build', '-n', 'plain-app', '--rootBase', ROOT_BASE, '--release', 'v2'], { MARINER_IT_RELEASE: 'v2' })
  run([cli, 'promote', 'plain-app', 'v1', '--canary', '50', '--rootBase', ROOT_BASE])
  await startSite()
}, 300_000)

const stopServer = async () => {
  if (!server || server.exitCode !== null || server.signalCode !== null) return
  const exited = new Promise((resolve) => server!.once('exit', resolve))
  server.kill('SIGKILL')
  await exited
}

afterAll(async () => {
  await stopServer()
  for (const socket of siteSockets) socket.destroy()
  await new Promise((resolve) => site?.close(resolve))
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
}, 30_000)

const get = (url: string, init: RequestInit = {}) => fetch(`${origin}${url}`, { redirect: 'manual', ...init })

/** A WebSocket through the server: what came of it: its messages (`ping` and three bytes echoed), or the refusal */
type Talk = {
  protocol?: string
  messages: (string | number[])[]
  refused?: { status: number; reason: string; body: string }
}
const talk = (url: string, { protocols = [], cookie }: { protocols?: string[]; cookie?: string } = {}) =>
  new Promise<Talk>((resolve, reject) => {
    const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}${url}`, protocols, {
      headers: { ...(cookie && { Cookie: cookie }) },
    })
    const messages: Talk['messages'] = []
    const timer = setTimeout(() => {
      ws.terminate()
      reject(new Error(`no answer to ${url} in 10 s, after ${JSON.stringify(messages)}`))
    }, 10_000)
    const done = (result: Talk) => {
      clearTimeout(timer)
      resolve(result)
    }
    ws.on('message', (data, isBinary) => {
      messages.push(isBinary ? [...(data as Buffer)] : (data as Buffer).toString())
      if (messages.length === 1) ws.send('ping')
      if (messages.length === 2) ws.send(Buffer.from([1, 2, 255]))
      if (messages.length < 3) return
      done({ protocol: ws.protocol, messages })
      ws.close()
    })
    ws.on('unexpected-response', (_request, response) => {
      let body = ''
      response.setEncoding('utf-8')
      response.on('data', (chunk: string) => (body += chunk))
      response.once('end', () =>
        done({
          messages,
          refused: { status: response.statusCode!, reason: String(response.headers['x-reason']), body },
        }),
      )
    })
    ws.once('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
  })

/** An open WebSocket through the server, greeted: how it closed, once it does */
const openSocket = (url: string) =>
  new Promise<{ closed: Promise<number> }>((resolve, reject) => {
    const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}${url}`)
    const closed = new Promise<number>((done) => ws.once('close', (code) => done(code)))
    ws.once('message', () => resolve({ closed }))
    ws.once('error', reject)
  })
const ECHOED = (url: string) => [`hello ${url}`, 'ping', [1, 2, 255]]

describe('mariner-fe/nitro with proxy and render — the node preset, run', () => {
  let buildOutput: string

  beforeAll(async () => {
    buildOutput = nitroBuild('node')
    const port = await freePort()
    origin = `http://127.0.0.1:${port}`
    server = spawn(process.execPath, ['.output/server/index.mjs'], {
      cwd: workspace,
      env: { ...ENV, PORT: String(port), HOST: '127.0.0.1', SAIL_RENDER_SECRET: SECRET },
    })
    const read = (chunk: Buffer) => {
      serverOutput += chunk.toString()
    }
    server.stdout!.on('data', read)
    server.stderr!.on('data', read)
    for (let tries = 0; ; tries++) {
      if (server.exitCode !== null) throw new Error(`the server exited (${server.exitCode}):\n${serverOutput}`)
      const answered = await fetch(`${origin}/${ROOT_BASE}/mariner-island.js`).then(
        (response) => response.ok,
        () => false,
      )
      if (answered) break
      if (tries > 100) throw new Error(`the server did not start:\n${serverOutput}`)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }, 180_000)

  afterAll(stopServer, 30_000)

  it('bundles the server modules of every release, and says which route rule keeps the canary from the pages', () => {
    expect(buildOutput).toContain(
      '[mariner] Route rule /cached/** caches the pages Mariner proxies without keying the mariner_seed cookie',
    )
    // plain-app's two releases (v1 the canary, v2 live), each a chunk of its own, and vue-app's
    const serverModules = outputCode(path.join(workspace, '.output/server'), true)
    expect(serverModules).toHaveLength(3)
    expect(serverModules.every((text) => text.includes('__mariner_source__'))).toBe(true)
    expect(serverModules.filter((text) => text.includes('plain-release'))).toHaveLength(2)
  })

  it("renders a site's page as it passes: the islands' HTML in place, their CSS, the site's cookie, no-store", async () => {
    siteRequests = []
    const response = await get('/', { headers: { Cookie: 'mariner_seed=fixed-seed', 'X-Forwarded-Proto': 'https' } })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store, private')
    expect(response.headers.getSetCookie()).toEqual(['site_session=abc; Path=/'])
    const page = await response.text()
    expect(page).toContain('<h1>the site</h1>')
    expect(page).toMatch(/<p class="greeting"[^>]*>runtime cargo Ada<\/p>/)
    expect(page).toMatch(/<p class="plain">plain-release v[12] &lt;b&gt;<\/p>/)
    // Pinned to its release under Mariner's root, ready to hydrate; the stylesheet and the cargo in the head
    expect(page).toMatch(
      new RegExp(`<mariner-island name="vue-app" id="vue" ssr props='\\{"name":"Ada"\\}' src="/${ROOT_BASE}/vue-app/`),
    )
    expect(page).toMatch(new RegExp(`<link rel="stylesheet" href="/${ROOT_BASE}/vue-app/style-[\\w-]+\\.css"`))
    expect(page).toContain('data-mariner="cargo" data-app="vue-app"')
    expect(page.indexOf('data-mariner-css')).toBeLessThan(page.indexOf('</head>'))
    // The site got the request with the proxy's header and the cookies
    expect(siteRequests).toHaveLength(1)
    expect(siteRequests[0]!.headers['mariner-proxy']).toBe('1')
    expect(siteRequests[0]!.headers.cookie).toBe('mariner_seed=fixed-seed')
    expect(siteRequests[0]!.headers['x-forwarded-for']).toBe('127.0.0.1')
  })

  it("sets the canary's seed for a new visitor, and renders each side's release for its seed", async () => {
    const first = await get('/')
    const cookies = first.headers.getSetCookie()
    expect(cookies[0]).toBe('site_session=abc; Path=/')
    expect(cookies[1]).toMatch(/^mariner_seed=[\w-]+; Max-Age=2592000; Path=\/; SameSite=Lax; HttpOnly$/)
    await first.text()
    const sides = new Map<string, string>()
    for (const seed of 'abcdefghijklmnopqrstuvwxyz') {
      const page = await (await get('/', { headers: { Cookie: `mariner_seed=${seed}` } })).text()
      const release = /plain-release (v[12])/.exec(page)![1]!
      if (!sides.has(release)) sides.set(release, page)
      if (sides.size === 2) break
    }
    expect([...sides.keys()].sort()).toEqual(['v1', 'v2'])
    // Each side's island loads the code of the release it was rendered with
    const src = (page: string) => /<mariner-island name="plain-app"[^>]* src="([^"]+)"/.exec(page)![1]
    expect(src(sides.get('v1')!)).not.toBe(src(sides.get('v2')!))
    // A visitor with a seed gets none
    const again = await get('/', { headers: { Cookie: 'mariner_seed=a' } })
    expect(again.headers.getSetCookie()).toEqual(['site_session=abc; Path=/'])
  })

  it('streams a page in order when the site says so: each island in place, a swap marker after it', async () => {
    const response = await get('/stream')
    expect(response.headers.get('cache-control')).toBe('no-store, private')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('mariner-stream')).toBeNull()
    expect(response.headers.getSetCookie()[0]).toMatch(/^mariner_seed=/)
    const page = await response.text()
    expect(page).toMatch(/runtime cargo Ada<\/p>.*<\/mariner-island><mariner-swap hidden><\/mariner-swap>/s)
    expect(page).toContain('plain-release')
    expect(page).toMatch(/<footer>end<\/footer><\/body><\/html>$/)
  })

  it('streams a page in any order when the site says so: the islands at once, the results before </body>', async () => {
    const response = await get('/any')
    expect(response.headers.get('cache-control')).toBe('no-store, private')
    expect(response.headers.get('x-accel-buffering')).toBe('no')
    expect(response.headers.get('mariner-stream')).toBeNull()
    expect(response.headers.getSetCookie()[0]).toMatch(/^mariner_seed=/)
    const page = await response.text()
    // Each island waits with its fallback; each app's early head before its island
    expect(page).toMatch(/<link rel="modulepreload"[^>]*vue-app[^>]*><mariner-island name="vue-app" id="vue" stream /)
    expect(page).toContain(
      `<mariner-island name="plain-app" id="plain" stream props='{"title":"&lt;b&gt;"}'><p>loading`,
    )
    // The results after the site's last content, before </body>: one template and one marker per app
    const tail = page.slice(page.indexOf('<footer>end</footer>'))
    expect(tail).toMatch(/^<footer>end<\/footer><template data-mariner-result=/)
    for (const app of ['vue-app', 'plain-app']) {
      expect(tail.match(new RegExp(`<template data-mariner-result="${app}">`, 'g'))).toHaveLength(1)
    }
    expect(tail).toContain('runtime cargo Ada</p>')
    expect(tail).toContain('plain-release')
    expect(tail.match(/<mariner-swap hidden><\/mariner-swap>/g)).toHaveLength(2)
    expect(page).toMatch(/<mariner-swap hidden><\/mariner-swap><\/body><\/html>$/)
  })

  it('passes what is not a page through untouched', async () => {
    const data = await get('/data.json')
    expect(data.headers.get('etag')).toBe('"data-1"')
    expect(await data.text()).toBe('{"island":"<mariner-island name=\\"vue-app\\" ssr></mariner-island>"}')
    const echo = await get('/echo', { method: 'POST', body: 'hello', headers: { 'Content-Type': 'text/plain' } })
    expect(echo.status).toBe(201)
    expect(await echo.json()).toEqual({ method: 'POST', body: 'hello', proxy: '1' })
    const missing = await get('/nope')
    expect(missing.status).toBe(404)
    expect(await missing.text()).toBe('not on the site')
  })

  it("joins a WebSocket to the site's: its subprotocol, its frames, its refusal as it came; Mariner's paths are not its", async () => {
    siteHandshakes = []
    expect(await talk('/live?room=1', { protocols: ['chat.v2', 'chat.v1'], cookie: 'session=s' })).toEqual({
      protocol: 'chat.v1',
      messages: ECHOED('/live?room=1'),
    })
    expect(siteHandshakes).toHaveLength(1)
    expect(siteHandshakes[0]!.headers).toMatchObject({
      host: siteOrigin.slice('http://'.length),
      cookie: 'session=s',
      'mariner-proxy': '1',
      'x-forwarded-host': origin.slice('http://'.length),
      'x-forwarded-proto': 'http',
      'x-forwarded-for': '127.0.0.1',
    })
    expect((await talk('/refused')).refused).toEqual({ status: 403, reason: 'members', body: 'no way' })
    // Under the root: Mariner's answer to the plain request it also is, the site never asked
    const own = await talk(`/${ROOT_BASE}/importmap.js`)
    expect(own.refused).toMatchObject({ status: 200 })
    expect(own.refused!.body).toContain('mariner-import-map')
    expect(siteHandshakes.map(({ url }) => url)).toEqual(['/live?room=1', '/refused'])
    // Another protocol's Upgrade is the plain request too: the page, rendered
    const h2c = await new Promise<string>((resolve, reject) => {
      const outgoing = http.get(`${origin}/`, { headers: { Connection: 'Upgrade', Upgrade: 'h2c' } }, (response) => {
        let body = ''
        response.setEncoding('utf-8')
        response.on('data', (chunk: string) => (body += chunk))
        response.once('end', () => resolve(body))
      })
      outgoing.once('error', reject)
    })
    expect(h2c).toContain('runtime cargo Ada')
  })

  it("loses a WebSocket to a cache rule over its path (the documented limit: the rule's request has no Upgrade)", async () => {
    siteHandshakes = []
    expect((await talk('/cached/live')).refused).toMatchObject({ status: 404, body: 'not on the site' })
    expect(siteHandshakes).toEqual([])
    // `cache: false` on the path itself
    expect((await talk('/cached/open')).messages).toEqual(ECHOED('/cached/open'))
  })

  it("keeps Mariner's own URLs: its files, CORS, no server module, the render endpoint behind its secret", async () => {
    const map = await get(`/${ROOT_BASE}/importmap.js`, { headers: { Origin: 'https://host.test' } })
    expect(map.status).toBe(200)
    expect(map.headers.get('access-control-allow-origin')).toBe('https://host.test')
    const manifest = JSON.parse(
      fs.readFileSync(path.join(workspace, 'dist', ROOT_BASE, 'vue-app/mariner-manifest.json'), 'utf-8'),
    ) as { ssr: { server: string } }
    expect((await get(`/${ROOT_BASE}/vue-app/${manifest.ssr.server}`)).status).toBe(404)

    const call = (headers: Record<string, string>) =>
      get(`/${ROOT_BASE}/_mariner/render`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://evil.test', ...headers },
        body: JSON.stringify({ islands: [{ app: 'vue-app', props: { name: 'Bo' } }, { app: 'plain-app' }] }),
      })
    const refused = await call({})
    expect(refused.status).toBe(401)
    // The endpoint answers no CORS: a backend's call
    expect(refused.headers.get('access-control-allow-origin')).toBeNull()
    const answer = await call({ Authorization: `Bearer ${SECRET}`, Cookie: 'mariner_seed=a' })
    expect(answer.status).toBe(200)
    const result = (await answer.json()) as { islands: { app: string; html?: string }[]; head: string }
    expect(result.islands.map((island) => island.app)).toEqual(['vue-app', 'plain-app'])
    expect(result.islands[0]!.html).toMatch(/runtime cargo Bo/)
    expect(result.islands[1]!.html).toMatch(/plain-release v[12]/)
    expect(serverOutput).not.toContain('SAIL_RENDER_SECRET is not set')
  })

  it('answers /_mariner/health and /_mariner/ready itself: no CORS, no-store, never the site; ready once warmed', async () => {
    const asked = siteRequests.length
    const health = await get(`/${ROOT_BASE}/_mariner/health`, { headers: { Origin: 'https://host.test' } })
    expect(health.status).toBe(200)
    expect(await health.json()).toEqual({ status: 'ok' })
    expect(health.headers.get('cache-control')).toBe('no-store')
    expect(health.headers.get('access-control-allow-origin')).toBeNull()
    // A Node preset warms the server modules and cargo as it starts (the plugin): ready once that finished
    let ready = await get(`/${ROOT_BASE}/_mariner/ready`)
    for (let tries = 0; ready.status === 503 && tries < 100; tries++) {
      expect(await ready.json()).toEqual({ status: 'warming' })
      await new Promise((resolve) => setTimeout(resolve, 100))
      ready = await get(`/${ROOT_BASE}/_mariner/ready`)
    }
    expect(ready.status).toBe(200)
    expect(await ready.json()).toEqual({ status: 'ready' })
    expect(ready.headers.get('access-control-allow-origin')).toBeNull()
    const head = await get(`/${ROOT_BASE}/_mariner/ready`, { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    const posted = await get(`/${ROOT_BASE}/_mariner/health`, { method: 'POST' })
    expect(posted.status).toBe(405)
    expect(posted.headers.get('allow')).toBe('GET, HEAD')
    expect(siteRequests.length).toBe(asked)
  })

  it('ends the WebSockets open at the stop signal, so the server stops at once', async () => {
    await stopServer()
    const port = await freePort()
    origin = `http://127.0.0.1:${port}`
    let output = ''
    // As in production: srvx leaves its graceful shutdown out under CI (and TEST)
    server = spawn(process.execPath, ['.output/server/index.mjs'], {
      cwd: workspace,
      env: {
        ...ENV,
        CI: undefined,
        TEST: undefined,
        PORT: String(port),
        HOST: '127.0.0.1',
        SAIL_RENDER_SECRET: SECRET,
      },
    })
    const listening = new Promise<void>((resolve) => {
      const read = (chunk: Buffer) => {
        output += chunk.toString()
        if (output.includes('Listening on')) resolve()
      }
      server!.stdout!.on('data', read)
      server!.stderr!.on('data', read)
    })
    const exited = new Promise<number | null>((resolve) => server!.once('exit', (code) => resolve(code)))
    await Promise.race([listening, exited])
    const sockets = await Promise.all([openSocket('/one'), openSocket('/two')])
    expect(siteSockets.size).toBe(2)
    const asked = performance.now()
    server.kill('SIGTERM')
    expect(await Promise.all(sockets.map(({ closed }) => closed))).toEqual([1006, 1006])
    expect(await exited).toBe(0)
    // Well before srvx's 5 s, when it would force the connections still open
    expect(performance.now() - asked).toBeLessThan(3000)
    expect(output).toContain('Server closed successfully')
  }, 30_000)
})

describe('mariner-fe/nitro with proxy and render — the node-cluster preset, run with two workers', () => {
  /** A page on a connection of its own: the cluster hands each new connection to the next worker */
  const page = () =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const outgoing = http.request(`${origin}/`, { agent: false, timeout: 10_000 }, (response) => {
        let body = ''
        response.setEncoding('utf-8')
        response.on('data', (chunk: string) => (body += chunk))
        response.once('end', () => resolve({ status: response.statusCode ?? 0, body }))
      })
      outgoing.once('timeout', () => outgoing.destroy(new Error('no answer')))
      outgoing.once('error', reject)
      outgoing.end()
    })

  beforeAll(async () => {
    nitroBuild('node-cluster')
    serverOutput = ''
    const port = await freePort()
    origin = `http://127.0.0.1:${port}`
    // Nitro's primary (index.mjs) forks NITRO_CLUSTER_WORKERS processes, each importing worker.mjs: the module's
    // handler, its render service and its proxy, all of each worker's own
    server = spawn(process.execPath, ['.output/server/index.mjs'], {
      cwd: workspace,
      env: { ...ENV, PORT: String(port), HOST: '127.0.0.1', SAIL_RENDER_SECRET: SECRET, NITRO_CLUSTER_WORKERS: '2' },
    })
    const read = (chunk: Buffer) => {
      serverOutput += chunk.toString()
    }
    server.stdout!.on('data', read)
    server.stderr!.on('data', read)
    for (let tries = 0; !(serverOutput.includes('Worker #1') && serverOutput.includes('Worker #2')); tries++) {
      if (server.exitCode !== null) throw new Error(`the server exited (${server.exitCode}):\n${serverOutput}`)
      if (tries > 200) throw new Error(`the workers did not start:\n${serverOutput}`)
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
  }, 180_000)

  afterAll(stopServer, 30_000)

  it("renders a site's page in each worker, and stops on SIGTERM", async () => {
    expect(fs.existsSync(path.join(workspace, '.output/server/worker.mjs'))).toBe(true)
    let answered = false
    for (let tries = 0; !answered && tries < 100; tries++) {
      answered = await page().then(
        (answer) => answer.status === 200,
        () => false,
      )
      if (!answered) await new Promise((resolve) => setTimeout(resolve, 100))
    }
    // Four connections: two for each worker, each rendering the islands in place
    for (let i = 0; i < 4; i++) {
      const answer = await page()
      expect(answer.status).toBe(200)
      expect(answer.body).toMatch(/<p class="greeting"[^>]*>runtime cargo Ada<\/p>/)
      expect(answer.body).toMatch(/<p class="plain">plain-release v[12] &lt;b&gt;<\/p>/)
    }
    // A WebSocket in each worker
    expect((await talk('/live')).messages).toEqual(ECHOED('/live'))
    const sockets = [await openSocket('/one'), await openSocket('/two')]
    const exited = new Promise<number | null>((resolve) => server!.once('exit', (code) => resolve(code)))
    server!.kill('SIGTERM')
    expect(await exited).toBe(0)
    expect(await Promise.all(sockets.map(({ closed }) => closed))).toEqual([1006, 1006])
  }, 60_000)
})

describe("mariner-fe/nitro with proxy and render — the node-middleware preset, behind a server of the test's own", () => {
  beforeAll(async () => {
    nitroBuild('node-middleware')
    const port = await freePort()
    origin = `http://127.0.0.1:${port}`
    write(
      'middleware-server.mjs',
      `import http from 'node:http'
import { handleUpgrade, middleware } from './.output/server/index.mjs'
http.createServer(middleware).on('upgrade', handleUpgrade).listen(${port}, '127.0.0.1', () => console.log('listening'))
`,
    )
    server = spawn(process.execPath, ['middleware-server.mjs'], {
      cwd: workspace,
      env: { ...ENV, SAIL_RENDER_SECRET: SECRET },
    })
    let output = ''
    await new Promise<void>((resolve, reject) => {
      const read = (chunk: Buffer) => {
        output += chunk.toString()
        if (output.includes('listening')) resolve()
      }
      server!.stdout!.on('data', read)
      server!.stderr!.on('data', read)
      server!.once('exit', (code) => reject(new Error(`the server exited (${code}):\n${output}`)))
    })
  }, 180_000)

  afterAll(stopServer, 30_000)

  it("renders a site's page, and passes a WebSocket's messages on (crossws's proxy, a WebSocket to each side)", async () => {
    expect(await (await get('/')).text()).toContain('runtime cargo Ada')
    siteHandshakes = []
    // The visitor's first subprotocol is confirmed before the site is asked: offer one
    expect(await talk('/live', { protocols: ['chat.v1'], cookie: 'session=s' })).toEqual({
      protocol: 'chat.v1',
      messages: ECHOED('/live'),
    })
    expect(siteHandshakes[0]!.headers).toMatchObject({
      cookie: 'session=s',
      'sec-websocket-protocol': 'chat.v1',
      'mariner-proxy': '1',
      'x-forwarded-host': origin.slice('http://'.length),
      'x-forwarded-for': '127.0.0.1',
    })
    // What the site refuses opened already: it closes
    const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/refused`)
    expect(await new Promise((resolve) => ws.once('close', resolve))).toBe(1011)
  })
})

describe("mariner-fe/nitro with proxy and render — cloudflare-module, in Cloudflare's runtime (workerd)", () => {
  let buildOutput: string
  let worker: Workerd | undefined
  const dir = () => path.join(workspace, '.output/server')

  beforeAll(async () => {
    // A compatibility date before Workers had Node's compatibility on by default: Nitro's preset adds the flag
    buildOutput = nitroBuild('cloudflare-module', '2025-06-01')
    worker = await startWorkerd(dir(), { SAIL_RENDER_SECRET: SECRET })
    origin = worker.origin
  }, 180_000)

  afterAll(() => worker?.stop(), 30_000)

  it('bundles the server modules, with nodejs_compat in its wrangler.json and nothing that reads the file system', () => {
    expect(buildOutput).not.toContain('cloudflare.nodeCompat is off')
    const wrangler = JSON.parse(fs.readFileSync(path.join(dir(), 'wrangler.json'), 'utf-8')) as {
      compatibility_flags: string[]
    }
    expect(wrangler.compatibility_flags).toContain('nodejs_compat')
    const code = outputCode(dir())
    expect(code.some((text) => text.includes('plain-release'))).toBe(true)
    // The render scope's AsyncLocalStorage, from Workers' Node compatibility
    expect(code.some((text) => text.includes('node:async_hooks'))).toBe(true)
    expect(code.filter((text) => text.includes('node:fs'))).toEqual([])
  })

  it("renders a site's page: its cookie, the islands' HTML, the cargo; many at once, each its own", async () => {
    const response = await get('/', { headers: { Cookie: 'mariner_seed=a' } })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store, private')
    expect(response.headers.getSetCookie()).toEqual(['site_session=abc; Path=/'])
    const page = await response.text()
    expect(page).toMatch(/<p class="greeting"[^>]*>runtime cargo Ada<\/p>/)
    expect(page).toMatch(/plain-release v[12] &lt;b&gt;/)
    expect(page).toContain('data-mariner="cargo" data-app="vue-app"')
    const names = Array.from({ length: 12 }, (_, index) => `visitor-${index}`)
    const answers = await Promise.all(
      names.map(async (name) => {
        const answer = await get(`/${ROOT_BASE}/_mariner/render`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
          body: JSON.stringify({
            islands: [{ app: 'vue-app', props: { name } }],
            cargo: { 'vue-app': { greeting: name } },
          }),
        })
        return ((await answer.json()) as { islands: { html: string }[] }).islands[0]!.html
      }),
    )
    names.forEach((name, index) => expect(answers[index]).toContain(`${name} ${name}</p>`))
  })

  it('streams a page in order and in any order', async () => {
    const inOrder = await get('/stream')
    expect(inOrder.headers.get('cache-control')).toBe('no-store, private')
    const page = await inOrder.text()
    expect(page).toMatch(/runtime cargo Ada<\/p>.*<\/mariner-island><mariner-swap hidden><\/mariner-swap>/s)
    expect(page).toMatch(/<footer>end<\/footer><\/body><\/html>$/)
    const anyOrder = await (await get('/any')).text()
    const tail = anyOrder.slice(anyOrder.indexOf('<footer>end</footer>'))
    expect(tail.match(/<template data-mariner-result=/g)).toHaveLength(2)
    expect(tail).toMatch(/<mariner-swap hidden><\/mariner-swap><\/body><\/html>$/)
  })

  it("passes the site's other answers through, and answers Mariner's own URLs, the secret the Worker's variable", async () => {
    const data = await get('/data.json')
    expect(data.headers.get('etag')).toBe('"data-1"')
    expect(await data.text()).toContain('"island"')
    const echo = await get('/echo', { method: 'POST', body: 'hello', headers: { 'Content-Type': 'text/plain' } })
    expect([echo.status, await echo.json()]).toEqual([201, { method: 'POST', body: 'hello', proxy: '1' }])
    expect((await get(`/${ROOT_BASE}/importmap.js`)).status).toBe(200)
    expect((await get(`/${ROOT_BASE}/_mariner/render`, { method: 'POST', body: '{"islands":[]}' })).status).toBe(401)
    // A serverless preset warms nothing: the platform owns readiness, so /ready says what /health says
    const probe = async (name: string) => {
      const answer = await get(`/${ROOT_BASE}/_mariner/${name}`)
      return [answer.status, await answer.json()]
    }
    expect(await probe('health')).toEqual([200, { status: 'ok' }])
    expect(await probe('ready')).toEqual([200, { status: 'ready' }])
  })

  it("joins a WebSocket to the site's with the platform's fetch: its subprotocol, its frames, its refusal", async () => {
    siteHandshakes = []
    expect(await talk('/live?room=1', { protocols: ['chat.v2', 'chat.v1'], cookie: 'session=s' })).toEqual({
      protocol: 'chat.v1',
      messages: ECHOED('/live?room=1'),
    })
    expect(siteHandshakes[0]!.headers).toMatchObject({
      cookie: 'session=s',
      'mariner-proxy': '1',
      'x-forwarded-host': origin.slice('http://'.length),
    })
    expect((await talk('/refused')).refused).toEqual({ status: 403, reason: 'members', body: 'no way' })
    expect((await talk(`/${ROOT_BASE}/importmap.js`)).refused).toMatchObject({ status: 200 })
    expect(siteHandshakes).toHaveLength(2)
    expect(worker!.output()).toBe('')
  })
})

describe.each([
  { preset: 'bun', runtime: BUN, serves: 'Bun.serve' },
  { preset: 'deno-server', runtime: DENO, serves: 'Deno.serve' },
])('mariner-fe/nitro with proxy and render — the $preset preset, on $runtime.name', ({ preset, runtime, serves }) => {
  let output = ''
  let exited: Promise<number | null>

  beforeAll(async () => {
    expect(nitroBuild(preset)).not.toContain('[mariner] preview')
    const port = await freePort()
    origin = `http://127.0.0.1:${port}`
    const [command, ...args] = runtime.command()
    // As in production: srvx leaves its graceful shutdown out under CI (and TEST)
    server = spawn(command, [...args, '.output/server/index.mjs'], {
      cwd: workspace,
      env: {
        ...ENV,
        CI: undefined,
        TEST: undefined,
        PORT: String(port),
        HOST: '127.0.0.1',
        SAIL_RENDER_SECRET: SECRET,
      },
    })
    exited = new Promise((resolve) => server!.once('exit', (code) => resolve(code)))
    await new Promise<void>((resolve, reject) => {
      const read = (chunk: Buffer) => {
        output += chunk.toString()
        if (output.includes('Listening on')) resolve()
      }
      server!.stdout!.on('data', read)
      server!.stderr!.on('data', read)
      server!.once('error', reject)
      void exited.then((code) => reject(new Error(`the server exited (${code}):\n${output}`)))
    })
  }, 180_000)

  afterAll(stopServer, 30_000)

  it("serves with the runtime's own server, crossws in the output and not left to an install of the project's", () => {
    const code = outputCode(path.join(workspace, '.output/server'))
    expect(code.some((text) => text.includes(serves))).toBe(true)
    expect(code.filter((text) => /from ["']crossws["']/.test(text))).toEqual([])
  })

  it("renders a site's page, one the site compressed too", async () => {
    for (const url of ['/', '/gzip']) {
      const response = await get(url, { headers: { Cookie: 'mariner_seed=a' } })
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toMatch(/^no-store/)
      expect(response.headers.getSetCookie()).toEqual(url === '/' ? ['site_session=abc; Path=/'] : [])
      const page = await response.text()
      expect(page).toMatch(/<p class="greeting"[^>]*>runtime cargo Ada<\/p>/)
      expect(page).toMatch(/plain-release v[12] &lt;b&gt;/)
      expect(page).toMatch(/<footer>end<\/footer><\/body><\/html>$/)
    }
  })

  it('streams a page in order and in any order', async () => {
    const inOrder = await get('/stream')
    expect(inOrder.headers.get('cache-control')).toBe('no-store, private')
    const page = await inOrder.text()
    expect(page).toMatch(/runtime cargo Ada<\/p>.*<\/mariner-island><mariner-swap hidden><\/mariner-swap>/s)
    expect(page).toMatch(/<footer>end<\/footer><\/body><\/html>$/)
    const anyOrder = await (await get('/any')).text()
    const tail = anyOrder.slice(anyOrder.indexOf('<footer>end</footer>'))
    expect(tail.match(/<template data-mariner-result=/g)).toHaveLength(2)
    expect(tail).toMatch(/<mariner-swap hidden><\/mariner-swap><\/body><\/html>$/)
  })

  it("passes the site's other answers through, and answers Mariner's own URLs; each render its own cargo", async () => {
    const data = await get('/data.json')
    expect(data.headers.get('etag')).toBe('"data-1"')
    const echo = await get('/echo', { method: 'POST', body: 'hello', headers: { 'Content-Type': 'text/plain' } })
    expect([echo.status, await echo.json()]).toEqual([201, { method: 'POST', body: 'hello', proxy: '1' }])
    expect((await get(`/${ROOT_BASE}/importmap.js`)).status).toBe(200)
    const render = `/${ROOT_BASE}/_mariner/render`
    expect((await get(render, { method: 'POST', body: '{"islands":[]}' })).status).toBe(401)
    // The module's plugin warms the server as it starts
    await expect.poll(async () => (await get(`/${ROOT_BASE}/_mariner/ready`)).status, { timeout: 10_000 }).toBe(200)
    const names = Array.from({ length: 12 }, (_, index) => `visitor-${index}`)
    const answers = await Promise.all(
      names.map(async (name) => {
        const answer = await get(render, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SECRET}` },
          body: JSON.stringify({
            islands: [{ app: 'vue-app', props: { name } }],
            cargo: { 'vue-app': { greeting: name } },
          }),
        })
        return ((await answer.json()) as { islands: { html: string }[] }).islands[0]!.html
      }),
    )
    names.forEach((name, index) => expect(answers[index]).toContain(`${name} ${name}</p>`))
  })

  it("passes a WebSocket's messages on, and ends the ones open at the stop signal: the server stops at once", async () => {
    siteHandshakes = []
    // The visitor's first subprotocol is confirmed before the site is asked: offer one
    expect(await talk('/live', { protocols: ['chat.v1'], cookie: 'session=s' })).toEqual({
      protocol: 'chat.v1',
      messages: ECHOED('/live'),
    })
    expect(siteHandshakes[0]!.headers).toMatchObject({
      cookie: 'session=s',
      'sec-websocket-protocol': 'chat.v1',
      'mariner-proxy': '1',
      'x-forwarded-host': origin.slice('http://'.length),
    })
    const sockets = await Promise.all([openSocket('/one'), openSocket('/two')])
    const asked = performance.now()
    server!.kill('SIGTERM')
    expect(await Promise.all(sockets.map(({ closed }) => closed))).toEqual([1001, 1001])
    expect(await exited).toBe(0)
    // Well before srvx's 5 s, when it would force the connections still open
    expect(performance.now() - asked).toBeLessThan(3000)
  }, 30_000)
})
