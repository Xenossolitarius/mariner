/**
 * E2E helper for proxy-dev.e2e.ts (Mariner in front of the page in development, server rendering, experimental): the
 * built CLI's `sail dev --proxy` on port 4931 over a workspace of its own (in the system's temp dir), in front of a site
 * of its own on port 4932 whose pages hold `<mariner-island … ssr>` tags with their fallbacks.
 *
 * The workspace's apps, both `ssr: true`:
 *
 * - `dev-vue`: Vue, runtime cargo counting its runs (`run N`), scoped CSS (`rgb(4, 5, 6)`), a counter; its `App.vue` is
 *   what the HMR test edits (it puts it back);
 * - `dev-plain`: no framework, cargo mode `page` (no cargo file: the page's own cargo script), its own `render` and
 *   `hydrate`, a CSS file (`rgb(7, 8, 9)`), a counter.
 *
 * The site's pages (each loads `importmap.js` and the island runtime from `/e2e-dev/`, `async`: the dev server's, on
 * the page's own origin), with `dev-plain`'s cargo script in their head (`{ user: 'Ada <site>' }`):
 *
 * - `/`: buffered (no `Mariner-Stream`), the site's own cookie and `Cache-Control: private, max-age=60`;
 * - `/any`: `Mariner-Stream: any-order`; `/in-order`: `Mariner-Stream: in-order`;
 * - `/data.json` (JSON with an `ETag`); `/ready`: `503` until the first page went through the proxy rendered, then
 *   `204` (playwright.config.ts waits for it: sail dev's first server render of an app takes seconds);
 * - a WebSocket on `/live` (e2e/site-websocket.ts: a greeting with what the site saw of the handshake, then an echo).
 *
 * Every page records `mariner:error`, `mariner-island:error` and `mariner-island:mount` with their time
 * (`window.events`). SIGTERM (playwright.config.ts) stops both servers and removes the workspace.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { siteWebSocket } from './site-websocket'
import { PROXY_DEV_E2E } from './ssr-workspace'

const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
const pkgDir = path.join(monorepoRoot, 'packages/mariner')
const cli = path.join(pkgDir, 'bin/index.mjs')
const { workspace, rootBase, proxy: proxyPort, site: sitePort } = PROXY_DEV_E2E
const root = `/${rootBase}`

const remove = () => fs.rmSync(workspace, { recursive: true, force: true })
const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const link = (name: string, target: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, 'node_modules', name)), { recursive: true })
  fs.symlinkSync(fs.realpathSync(target), path.join(workspace, 'node_modules', name), 'junction')
}

remove()
write('package.json', '{ "name": "proxy-dev-e2e", "private": true, "type": "module" }\n')
link('mariner-fe', pkgDir)
link('vue', path.join(pkgDir, 'node_modules', 'vue'))
link('@vitejs/plugin-vue', path.join(monorepoRoot, 'playground/app1/node_modules/@vitejs/plugin-vue'))

// Each app's Vite server optimizes its dependencies into its own cacheDir
write(
  'dev-vue/mariner.config.js',
  `import vue from '@vitejs/plugin-vue'
export default { mariner: 'dev-vue', ssr: true, cargo: { mode: 'runtime' }, plugins: [vue()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'dev-vue/navigator.js',
  `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './App.vue'
export const navigator = createVueNavigator(App, { name: 'dev-vue' })
`,
)
write(
  'dev-vue/App.vue',
  `<script setup>
import { ref } from 'vue'
import { useCargo } from 'mariner-fe/navigator'
const props = defineProps({ name: String })
const cargo = useCargo()
const count = ref(0)
</script>
<template>
  <div class="dev-vue">
    <p class="greeting">hello {{ props.name }}</p>
    <p class="run">{{ cargo?.note ?? 'no cargo' }} run {{ cargo?.run }}</p>
    <button type="button" @click="count++">clicked {{ count }}</button>
  </div>
</template>
<style scoped>
.dev-vue { color: rgb(4, 5, 6); }
</style>
`,
)
// Its runs, counted in sail dev's process: a page view runs it once
write(
  'dev-vue/cargo.js',
  `export const cargo = () => ({ note: 'dev cargo', run: (globalThis.__devVueRuns = (globalThis.__devVueRuns ?? 0) + 1) })
`,
)

write(
  'dev-plain/mariner.config.js',
  "export default { mariner: 'dev-plain', ssr: true, cargo: { mode: 'page' }, cacheDir: 'node_modules/.vite' }\n",
)
write(
  'dev-plain/navigator.js',
  `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'
import './plain.css'

const who = () => useCargo()?.user ?? 'nobody'

const attach = (element) => {
  const button = element.querySelector('button')
  let count = 0
  button.addEventListener('click', () => (button.textContent = 'count ' + ++count))
  return { update: () => {}, unmount: () => element.replaceChildren() }
}

export const navigator = defineNavigator({
  mount(target) {
    const element = resolveTarget(target)
    element.innerHTML = '<section class="dev-plain"><p class="who">' + escapeHtml(who()) + '</p><button type="button">count 0</button></section>'
    return attach(element)
  },
  render: async () => ({
    html: '<section class="dev-plain"><p class="who">' + escapeHtml(who()) + '</p><button type="button">count 0</button></section>',
  }),
  hydrate: (target) => attach(resolveTarget(target)),
})
`,
)
write('dev-plain/plain.css', '.dev-plain { color: rgb(7, 8, 9); }\n')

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
</script>`

/** The page: the dev server's importmap.js and island runtime from its root (the page's own origin) */
const page = () =>
  '<!doctype html><html><head><meta charset="utf-8"><title>proxied in dev</title>' +
  RECORDER +
  `<script type="application/json" data-mariner="cargo" data-app="dev-plain">${JSON.stringify({ user: 'Ada <site>' })}</script>` +
  `<script src="${root}/importmap.js"></script>` +
  `<script type="module" async src="${root}/mariner-island.js"></script></head><body><main>` +
  `<mariner-island name="dev-vue" id="vue" ssr props='{"name":"Ada"}'><p class="fallback">loading dev-vue</p></mariner-island>` +
  '<p id="between">the site</p>' +
  '<mariner-island name="dev-plain" id="plain" ssr><p class="fallback">loading dev-plain</p></mariner-island>' +
  '</main></body></html>'

let ready = false
const site = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://localhost:${sitePort}`)
  const html = (headers: http.OutgoingHttpHeaders = {}) => {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', ...headers })
    response.end(page())
  }
  switch (url.pathname) {
    case '/':
      return html({ 'Set-Cookie': 'site_session=abc; Path=/', 'Cache-Control': 'private, max-age=60' })
    case '/any':
      return html({ 'Mariner-Stream': 'any-order' })
    case '/in-order':
      return html({ 'Mariner-Stream': 'in-order' })
    case '/data.json':
      response.writeHead(200, { 'Content-Type': 'application/json', ETag: '"data-1"' })
      response.end('{"from":"the site"}')
      return
    case '/ready':
      response.writeHead(ready ? 204 : 503)
      response.end()
      return
    default:
      response.writeHead(404, { 'Content-Type': 'text/plain' })
      response.end('not found')
  }
})
const live = siteWebSocket(site)
await new Promise<void>((resolve) => site.listen(sitePort, 'localhost', resolve))

// sail dev in front: the built CLI, as a user runs it
const dev = spawn(
  process.execPath,
  [
    cli,
    'dev',
    '-n',
    'dev-vue,dev-plain',
    '--port',
    String(proxyPort),
    '--rootBase',
    rootBase,
    '--no-types',
    '--proxy',
    `http://localhost:${sitePort}`,
  ],
  {
    cwd: workspace,
    env: { ...process.env, CI: '1', NO_COLOR: '1', NODE_ENV: undefined, SAIL_SSR: undefined, SAIL_PROXY: undefined },
    stdio: ['ignore', 'pipe', 'pipe'],
  },
)
let output = ''
dev.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
dev.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))

// The workspace goes once sail dev has exited (its Vite servers write into it until then), at most 3 s later
const finish = () => {
  live.close()
  site.close()
  remove()
  process.exit(0)
}
const stop = () => {
  if (dev.exitCode !== null || dev.signalCode !== null) finish()
  dev.once('exit', finish)
  dev.kill('SIGTERM')
  setTimeout(finish, 3000)
}
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, stop)

// The first server render of each app (Vite's SSR transform) takes seconds: one page through the proxy first
for (let tries = 0; ; tries++) {
  if (dev.exitCode !== null) throw new Error(`sail dev --proxy exited:\n${output}`)
  const html = await fetch(`http://localhost:${proxyPort}/`).then(
    (response) => (response.ok ? response.text() : ''),
    () => '',
  )
  if (html.includes('class="dev-vue"') && html.includes('class="dev-plain"')) break
  if (tries > 300) throw new Error(`sail dev --proxy never rendered the site's page:\n${output}\n${html}`)
  await sleep(200)
}
ready = true
process.stdout.write(output)
dev.stdout.on('data', (chunk: Buffer) => process.stdout.write(chunk))
dev.stderr.on('data', (chunk: Buffer) => process.stderr.write(chunk))
