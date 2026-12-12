/**
 * E2E helper for prerender.e2e.ts (`sail build --prerender`, server rendering, experimental): a workspace of its own
 * (in the system's temp dir) with four apps, each with `ssr: { prerender }`:
 *
 * - `tide-table` (Vue, runtime cargo, scoped CSS, a counter; two renders with props, the second `loading: 'visible'`);
 * - `log-book` (React, inline cargo, `useId`, CSS, a counter, a Lighthouse beacon it writes while rendering);
 * - `notice` (no framework, page cargo: its list gives it);
 * - `shop` (React, Helm's `defineRoutes` with a loader, a list with the path of each page).
 *
 * Built with the built CLI (`--prerender --prerender-base /pages`), then made a static site in `site/`, as a static site
 * generator does: the dist dir (without the server modules and the built cargo, which no browser loads) and pages that
 * include the prerendered HTML as it is: `/` (every app but shop) and `/pages/{path}/` for each path of shop. Served on
 * port 4951 by a server that knows files alone (no Mariner). SIGTERM (playwright.config.ts) removes the workspace.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { AppManifest } from '../src/server/build/manifest'
import { PRERENDER_E2E } from './prerender-workspace'

const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
const pkgDir = path.join(monorepoRoot, 'packages/mariner')
const { workspace, rootBase, port } = PRERENDER_E2E
const dist = path.join(workspace, 'dist', rootBase)
const site = path.join(workspace, 'site')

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
write('package.json', '{ "name": "prerender-e2e", "private": true, "type": "module" }\n')
link('mariner-fe', pkgDir)
for (const name of ['vue', 'react', 'react-dom']) link(name, path.join(pkgDir, 'node_modules', name))
link('@vitejs/plugin-vue', path.join(monorepoRoot, 'playground/app1/node_modules/@vitejs/plugin-vue'))
link('@vitejs/plugin-react', path.join(monorepoRoot, 'playground/app3/node_modules/@vitejs/plugin-react'))

write(
  'tide-table/mariner.config.js',
  `import vue from '@vitejs/plugin-vue'
export default {
  mariner: 'tide-table',
  cargo: { mode: 'runtime' },
  plugins: [vue()],
  ssr: { prerender: [
    { name: 'north', props: { coast: 'North' } },
    { name: 'south', props: { coast: 'South' }, loading: 'visible' },
  ] },
}
`,
)
write(
  'tide-table/navigator.js',
  `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './App.vue'
export const navigator = createVueNavigator(App)
`,
)
write(
  'tide-table/App.vue',
  `<script setup>
import { ref } from 'vue'
import { useCargo } from 'mariner-fe/navigator'
const props = defineProps({ coast: String })
const cargo = useCargo()
const count = ref(0)
</script>
<template>
  <section class="tides">
    <h2>{{ props.coast }} coast</h2>
    <p class="note">{{ cargo?.note ?? 'no cargo' }}</p>
    <button type="button" @click="count++">checked {{ count }}</button>
  </section>
</template>
<style scoped>
.tides { color: rgb(1, 2, 3); }
</style>
`,
)
write('tide-table/cargo.js', "export const cargo = () => ({ note: 'high at ' + Math.random() })\n")

write(
  'log-book/mariner.config.js',
  `import react from '@vitejs/plugin-react'
export default { mariner: 'log-book', cargo: { mode: 'inline' }, plugins: [react()], ssr: true }
`,
)
write(
  'log-book/navigator.js',
  `import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './App.jsx'
export const navigator = createReactNavigator(App)
`,
)
write(
  'log-book/App.jsx',
  `import { useId, useState } from 'react'
import { useCargo } from 'mariner-fe/navigator'
import { defineBeacon } from 'mariner-fe/lighthouse'
import { useLighthouse } from 'mariner-fe/lighthouse/react'
import './style.css'
const entries = defineBeacon('e2e:entries', { initial: 0, owner: 'log-book' })
export const App = () => {
  const id = useId()
  const cargo = useCargo()
  if (typeof window === 'undefined') entries.set(cargo.entries)
  const count = useLighthouse('e2e:entries')
  const [open, setOpen] = useState(false)
  return (
    <section className="log">
      <label htmlFor={id}>{count} entries</label>
      <input id={id} />
      <button type="button" onClick={() => setOpen(!open)}>{open ? 'close' : 'open'}</button>
    </section>
  )
}
`,
)
write('log-book/style.css', '.log { color: rgb(4, 5, 6); }\n')
write('log-book/cargo.js', 'export const cargo = () => ({ entries: 7 })\n')

write(
  'notice/mariner.config.js',
  `export default {
  mariner: 'notice',
  cargo: { mode: 'page' },
  ssr: { prerender: [{ name: 'harbour', cargo: { text: 'Closed <today>' } }] },
}
`,
)
write(
  'notice/navigator.js',
  `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'
const text = () => useCargo()?.text ?? 'no notice'
const attach = (element) => {
  element.dataset.read = text()
  return { update() {}, unmount: () => element.replaceChildren() }
}
export const navigator = defineNavigator({
  mount(target) {
    const element = resolveTarget(target)
    element.textContent = text()
    return attach(element)
  },
  render: async () => ({ html: '<p class="notice">' + escapeHtml(text()) + '</p>' }),
  hydrate: (target) => attach(resolveTarget(target)),
})
`,
)

/** shop's pages: the path of each, with its render's name */
const SHOP = { home: '/', 'item-1': '/item/1', 'item-2': '/item/2' }
write(
  'shop/mariner.config.js',
  `import react from '@vitejs/plugin-react'
export default {
  mariner: 'shop',
  plugins: [react()],
  ssr: { prerender: ${JSON.stringify(Object.entries(SHOP).map(([name, url]) => ({ name, url, id: 'shop' })))} },
}
`,
)
write(
  'shop/navigator.js',
  `import { createReactNavigator } from 'mariner-fe/navigator/react'
import { App } from './App.jsx'
export const navigator = createReactNavigator(App)
`,
)
write(
  'shop/App.jsx',
  `import { defineRoutes } from 'mariner-fe/helm'
import { HelmLink, useHelm } from 'mariner-fe/helm/react'
const load = async ({ params }) => {
  if (typeof window !== 'undefined') window.loads = [...(window.loads ?? []), params.id]
  return { title: 'Item ' + params.id }
}
const routes = defineRoutes({ home: '/', item: '/item/:id' }, { load: { item: load } })
export const App = () => {
  const match = useHelm(routes)
  return (
    <section className="shop">
      <h2>{match?.name === 'item' ? match.data.title : 'Shop'}</h2>
      <HelmLink to="shop:item" params={{ id: '1' }}>one</HelmLink> <HelmLink to="shop:item" params={{ id: '2' }}>two</HelmLink>
    </section>
  )
}
`,
)

const args = ['build', '--all', '--rootBase', rootBase, '--prerender', '--prerender-base', '/pages']
const built = spawnSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), ...args], {
  cwd: workspace,
  encoding: 'utf-8',
  env: { ...process.env, CI: '1', NO_COLOR: '1', NODE_ENV: undefined },
})
if (built.status !== 0) {
  throw new Error(`sail build failed (build mariner-fe first: pnpm build in packages/mariner):\n${built.stderr}`)
}

// The static site: what a browser loads of the dist dir, and the pages
const serverOnly = new Set(['cargo.mjs'])
for (const app of ['tide-table', 'log-book', 'notice', 'shop']) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dist, app, 'mariner-manifest.json'), 'utf-8')) as AppManifest
  serverOnly.add(manifest.ssr!.server)
}
fs.cpSync(dist, path.join(site, rootBase), {
  recursive: true,
  filter: (file) => !serverOnly.has(path.basename(file)) && path.basename(file) !== '_releases',
})
const prerendered = (app: string, name: string) =>
  fs.readFileSync(path.join(dist, app, 'prerendered', `${name}.html`), 'utf-8')

/** What went on on the page, and the server's nodes before the runtime runs (a module script: after the document) */
const RECORDER = `<script>
window.events = []
for (const type of ['mariner:error', 'mariner-island:error', 'mariner-island:mount']) {
  addEventListener(type, (event) => {
    const { hydrated, info, error } = event.detail ?? {}
    window.events.push({ type, island: event.target.closest?.('mariner-island')?.id, hydrated, info, error: error?.message })
  }, true)
}
</script>`
const MARK = `<script>
window.serverNodes = Object.fromEntries([...document.querySelectorAll('mariner-island')].map((island) => [island.id, island.firstElementChild]))
</script>`
const page = (body: string) => `<!doctype html>
<html><head><meta charset="utf-8"><title>Static</title>${RECORDER}
<script src="/${rootBase}/importmap.js"></script>
<script type="module" src="/${rootBase}/mariner-island.js"></script></head>
<body>${body}${MARK}</body></html>
`
write(
  'site/index.html',
  page(
    [
      prerendered('tide-table', 'north'),
      prerendered('log-book', 'default'),
      prerendered('notice', 'harbour'),
      '<div style="height: 3000px"></div>',
      prerendered('tide-table', 'south'),
    ].join('\n'),
  ),
)
for (const [name, url] of Object.entries(SHOP)) {
  write(path.join('site/pages', url, 'index.html'), page(prerendered('shop', name)))
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
}
const server = http.createServer((request, response) => {
  const { pathname } = new URL(request.url!, 'http://site')
  const asked = path.join(site, decodeURIComponent(pathname))
  const file = pathname.endsWith('/') ? path.join(asked, 'index.html') : asked
  if (!file.startsWith(site + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    response.writeHead(404).end()
    return
  }
  response.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' })
  response.end(fs.readFileSync(file))
})
server.listen(port, 'localhost', () =>
  console.log(`A static site with prerendered islands on http://localhost:${port}`),
)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    server.close()
    remove()
    process.exit(0)
  })
}
