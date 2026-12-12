import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/manifest'
import type { RenderIslandsResult } from '../server/render/service'
import { canaryBucket } from '../server/releases/choice'
import type { MarinerHandler, MarinerHandlerOptions } from '../server/serve/handler'
import type { ReleaseRecord } from '../server/releases/types'

// Server rendering (experimental, step 2: the server build and the CSS file) through the built CLI (`pnpm build`
// first), in a workspace of its own in a temp dir (the package, Vue, React, React DOM and their Vite plugins linked
// in): vue-shop (`ssr`, runtime cargo, an image, scoped CSS, shared Vue, sourcemaps, a top-level useCargo()),
// vue-build (`ssr`, build cargo, no CSS), react-app (`ssr`, inline cargo, Suspense, useId, CSS), plain-ssr (`ssr`, no
// framework: its own render with escapeHtml and hydrate, runtime cargo, CSS), page-ssr (`ssr`, no framework, cargo
// mode page and no cargo.ts: the render call gives its cargo), plain-app (no `ssr`), lh-app (`ssr`, React, a Lighthouse beacon it bumps while rendering), routes-app (`ssr`, React, a Helm
// `defineRoutes` table with a loader, `useHelm`), vr-app (`ssr`, Vue, a router on Helm's history and a pinia at module
// scope, a guard redirecting, a store its islands add to), rr-app (`ssr`, React, `createHelmRouter` at module scope
// with a loader, a redirect and a link), nav-app (`ssr`, importing nav-cart: named, namespace and dynamic imports, one read at
// module scope), nav-cart (`ssr`, no framework, runtime cargo, a CSS file, its label the build's mode), star-app (`ssr`,
// `export *` from nav-cart: its build fails), and the shared fleet duo (fleet-ssr with `ssr`, an image and scoped CSS;
// fleet-plain without).
// Each server module is imported in a Node process of its own and rendered under the cargo of a page view
// (`runRender`); lh-app's, routes-app's, vr-app's and rr-app's through the built renderer (`createMarinerRenderer`), page views at once. Then the render service (step 4): the built CLI's `sail
// serve --render --preview` over builds of their own (`--rootBase rs`: react-app with a canary), on a free port,
// stopped after. Removed after

const pkgDir = path.resolve(__dirname, '../..')
const repoRoot = path.resolve(pkgDir, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'
const ORIGIN = 'https://mariner.example'
const SSR_APPS = ['vue-shop', 'vue-build', 'react-app', 'plain-ssr']
const ISOLATED = [
  ...SSR_APPS,
  'page-ssr',
  'plain-app',
  'lh-app',
  'routes-app',
  'vr-app',
  'rr-app',
  'cache-ssr',
  'nav-cart',
  'nav-app',
]

let workspace: string
let report: BuildReport
let fleet: BuildReport
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV), so Vite builds for production
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const link = (name: string, target: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, 'node_modules', name)), { recursive: true })
  fs.symlinkSync(fs.realpathSync(target), path.join(workspace, 'node_modules', name), 'junction')
}
const sail = (args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { cwd: workspace, encoding: 'utf-8', timeout: 180_000, env: ENV })
const build = (args: string[]) => {
  const result = sail(['build', ...args, '--json'])
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  return JSON.parse(result.stdout) as BuildReport
}
const dist = (rootBase = ROOT_BASE) => path.join(workspace, 'dist', rootBase)
const exists = (file: string, rootBase = ROOT_BASE) => fs.existsSync(path.join(dist(rootBase), file))
const read = (file: string, rootBase = ROOT_BASE) => fs.readFileSync(path.join(dist(rootBase), file), 'utf-8')
const manifestOf = (app: string, rootBase = ROOT_BASE) =>
  JSON.parse(read(`${app}/mariner-manifest.json`, rootBase)) as AppManifest
const recordOf = (app: string, id: string) => JSON.parse(read(`_releases/${app}/${id}/release.json`)) as ReleaseRecord
/** An app's browser code: its entry and every module its manifest lists but the server module */
const browserCode = (app: string) => {
  const manifest = manifestOf(app)
  return [manifest.entry, ...manifest.files]
    .filter((file) => file.endsWith('.js') && file !== manifest.ssr?.server)
    .map((file) => read(path.posix.join(app, file)))
    .join('\n')
}
const serverFile = (app: string) => path.join(dist(), app, manifestOf(app).ssr!.server)
/** A scoped style's id in some HTML or CSS: `data-v-1a2b3c4d` */
const scopeIds = (text: string) => [...new Set([...text.matchAll(/data-v-[0-9a-f]{8}/g)].map(([id]) => id))]

type Rendered = { html: string; head?: string }
type Renders = Record<string, { inside: Rendered; outside: Rendered }>

/**
 * Imports each app's server module in a Node process of its own (as a renderer would; it must exit by itself, so
 * nothing the module starts keeps it alive), the render origin set first when given, and renders it with `props`
 * under a page view whose cargo is `cargo` (`runRender`), and outside any
 */
const render = (apps: { app: string; props: Record<string, unknown>; cargo?: unknown }[], origin?: string): Renders => {
  const result = spawnSync(
    process.execPath,
    [
      path.join(workspace, 'render.mjs'),
      pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href,
      origin ?? '',
      JSON.stringify(apps.map((job) => ({ ...job, file: pathToFileURL(serverFile(job.app)).href }))),
    ],
    { cwd: workspace, encoding: 'utf-8', timeout: 60_000, env: ENV },
  )
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  return JSON.parse(result.stdout) as Renders
}

const VUE_SHOP = (label: string) => `<script setup lang="ts">
import { ref } from 'vue'
import { useCargo } from 'mariner-fe/navigator'
import logo from './logo.svg'
const props = defineProps<{ name?: string }>()
const cargo = useCargo<{ greeting: string } | null>()
const count = ref(0)
</script>
<template>
  <div class="shop">
    <img :src="logo" alt="logo" />
    <p class="greeting">{{ cargo?.greeting ?? 'no cargo' }} {{ props.name }}</p>
    <button @click="count++">${label} {{ count }}</button>
  </div>
</template>
<style scoped>
.shop { color: rgb(1, 2, 3); }
</style>
`

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-ssr-')))
  write('package.json', '{ "name": "it-ssr", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
  for (const name of ['vue', 'react', 'react-dom', 'vue-router', 'pinia', 'react-router'])
    link(name, path.join(pkgDir, 'node_modules', name))
  link('@vitejs/plugin-vue', path.join(repoRoot, 'playground/app1/node_modules/@vitejs/plugin-vue'))
  link('@vitejs/plugin-react', path.join(repoRoot, 'playground/app3/node_modules/@vitejs/plugin-react'))
  write('fleet.config.json', JSON.stringify({ duo: { apps: ['fleet-ssr', 'fleet-plain'], mode: 'shared' } }))
  write(
    'render.mjs',
    `const [server, origin, jobs] = process.argv.slice(2)
const { runRender, setRenderOrigin } = await import(server)
if (origin) setRenderOrigin(origin)
const results = {}
for (const { app, file, props, cargo } of JSON.parse(jobs)) {
  const { navigator } = await import(file)
  const inside = await runRender({ cargo: { [app]: cargo } }, () => navigator.render(props, {}))
  const outside = await navigator.render(props, {})
  results[app] = { inside, outside }
}
process.stdout.write(JSON.stringify(results))
`,
  )
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>\n'

  write(
    'vue-shop/mariner.config.js',
    `import vue from '@vitejs/plugin-vue'
export default {
  mariner: 'vue-shop',
  ssr: true,
  shared: ['vue'],
  cargo: { mode: 'runtime' },
  plugins: [vue()],
  build: { assetsInlineLimit: 0, sourcemap: true },
}
`,
  )
  write(
    'vue-shop/navigator.ts',
    `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './src/App.vue'
export { atLoad } from './src/top'
export const navigator = createVueNavigator(App, { name: 'vue-shop' })
`,
  )
  write('vue-shop/src/top.ts', "import { useCargo } from 'mariner-fe/navigator'\nexport const atLoad = useCargo()\n")
  write('vue-shop/src/App.vue', VUE_SHOP('clicked'))
  write('vue-shop/src/logo.svg', svg)
  write('vue-shop/cargo.ts', "export const cargo = () => ({ greeting: 'runtime cargo' })\n")

  write(
    'vue-build/mariner.config.js',
    `import vue from '@vitejs/plugin-vue'
export default { mariner: 'vue-build', ssr: true, cargo: { mode: 'build' }, plugins: [vue()] }
`,
  )
  write(
    'vue-build/navigator.ts',
    `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './App.vue'
export const navigator = createVueNavigator(App, { name: 'vue-build' })
`,
  )
  write(
    'vue-build/App.vue',
    `<script setup lang="ts">
import { useCargo } from 'mariner-fe/navigator'
const cargo = useCargo<{ items: string[] }>()
</script>
<template>
  <ul class="items"><li v-for="item in cargo.items" :key="item">{{ item }}</li></ul>
</template>
`,
  )
  write('vue-build/cargo.ts', "export const cargo = () => ({ items: ['compass', 'lantern'] })\n")

  write(
    'react-app/mariner.config.js',
    `import react from '@vitejs/plugin-react'
export default { mariner: 'react-app', ssr: true, cargo: { mode: 'inline' }, plugins: [react()] }
`,
  )
  write(
    'react-app/navigator.ts',
    `import { createReactNavigator } from 'mariner-fe/navigator/react'
import App from './App'
export const navigator = createReactNavigator(App, { name: 'react-app', root: { identifierPrefix: 'r-' } })
`,
  )
  write(
    'react-app/App.tsx',
    `import { Suspense, use, useId, useState } from 'react'
import { useCargo } from 'mariner-fe/navigator'
import './style.css'

const later = new Promise<string>((resolve) => setTimeout(() => resolve('resolved later'), 10))
const Later = () => <span className="later">{use(later)}</span>

const App = (props: { title?: string }) => {
  const id = useId()
  const cargo = useCargo<{ greeting: string } | null>()
  const [count, setCount] = useState(0)
  return (
    <div className="react-box">
      <label htmlFor={id}>{props.title} {cargo?.greeting ?? 'no cargo'}</label>
      <input id={id} />
      <Suspense fallback={<span>loading</span>}><Later /></Suspense>
      <button onClick={() => setCount(count + 1)}>clicked {count}</button>
    </div>
  )
}
export default App
`,
  )
  write('react-app/style.css', '.react-box { color: rgb(4, 5, 6); }\n')
  write('react-app/cargo.ts', "export const cargo = () => ({ greeting: 'inline cargo' })\n")

  // No framework: the HTML a string, every value escaped; hydrate wires the server's nodes
  write(
    'plain-ssr/mariner.config.js',
    "export default { mariner: 'plain-ssr', ssr: true, cargo: { mode: 'runtime' } }\n",
  )
  write(
    'plain-ssr/navigator.js',
    `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'
import './plain.css'
const html = (props) => {
  const cargo = useCargo()
  return \`<p class="plain-ssr"><b>\${escapeHtml(props.title)}</b> \${escapeHtml(cargo?.note ?? 'no cargo')}</p>\`
}
const attach = (element) => {
  const title = element.querySelector('b')
  return { update: (next) => { title.textContent = next.title }, unmount: () => element.replaceChildren() }
}
export const navigator = defineNavigator({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    const paragraph = document.createElement('p')
    paragraph.className = 'plain-ssr'
    paragraph.append(document.createElement('b'), \` \${useCargo()?.note ?? 'no cargo'}\`)
    element.replaceChildren(paragraph)
    const app = attach(element)
    app.update(props)
    return app
  },
  render: async (props = {}) => ({ html: html(props) }),
  hydrate: (target) => attach(resolveTarget(target)),
})
`,
  )
  write('plain-ssr/plain.css', '.plain-ssr { color: rgb(2, 4, 6); }\n')
  write('plain-ssr/cargo.js', "export const cargo = () => ({ note: '<runtime & cargo>' })\n")
  // plain-ssr through the built renderer: its cargo run, the head part, the pinned src
  write(
    'plain.mjs',
    `const [server, dist] = process.argv.slice(2)
const { createMarinerRenderer } = await import(server)
const renderer = createMarinerRenderer({ dist, rootBase: '${ROOT_BASE}', origin: '${ORIGIN}' })
const result = await renderer.renderIslands({ islands: [{ app: 'plain-ssr', props: { title: 'A <b> & "c"' }, id: 'p1' }] })
await renderer.close()
process.stdout.write(JSON.stringify(result))
`,
  )

  // Its renders kept by the render service (ssr: { cache }): what each saw of the request, and how many ran
  write(
    'cache-ssr/mariner.config.js',
    `export default {
  mariner: 'cache-ssr',
  ssr: { cache: { maxAge: 30, vary: { headers: ['Accept-Language'], cookies: ['region'] } } },
  cargo: { mode: 'runtime' },
}
`,
  )
  write(
    'cache-ssr/navigator.js',
    `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'
export const navigator = defineNavigator({
  mount(target) {
    resolveTarget(target).textContent = 'browser'
    return { update() {}, unmount() {} }
  },
  render: async (props = {}, context = {}) => {
    globalThis.cacheRenders = (globalThis.cacheRenders ?? 0) + 1
    const seen = context.request ? [context.request.url, ...context.request.headers].join(' | ') : 'none'
    return { html: \`<p>\${escapeHtml(props.title)} \${escapeHtml(useCargo()?.note)} \${escapeHtml(seen)}</p>\`, head: '<meta name="cache-ssr">' }
  },
  hydrate: () => ({ update() {}, unmount() {} }),
})
`,
  )
  write('cache-ssr/cargo.js', "export const cargo = () => ({ note: 'kept' })\n")
  write(
    'cached.mjs',
    `const [server, dist] = process.argv.slice(2)
const { createMarinerRenderer } = await import(server)
const renderer = createMarinerRenderer({ dist, rootBase: '${ROOT_BASE}', origin: '${ORIGIN}' })
const call = (language, more = {}) =>
  renderer.renderIslands({
    islands: [{ app: 'cache-ssr', props: { title: 'T' }, id: 'k1' }],
    request: {
      url: 'https://shop.example/products/1?x=1',
      headers: { 'accept-language': language, cookie: 'region=eu; session=s1', authorization: 'Bearer t' },
    },
    ...more,
  })
const results = []
for (const [language, more] of [['de'], ['de'], ['fr'], ['de', { cache: false }]]) results.push(await call(language, more))
const stats = renderer.cacheStats()
await renderer.close()
process.stdout.write(JSON.stringify({ results, renders: globalThis.cacheRenders, stats }))
`,
  )

  // Cargo from the page: no cargo.ts, the render call's value (else null), the browser reading only the embedded script
  write('page-ssr/mariner.config.js', "export default { mariner: 'page-ssr', ssr: true, cargo: { mode: 'page' } }\n")
  write(
    'page-ssr/navigator.js',
    `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'
const user = (none) => useCargo()?.user ?? none
export const navigator = defineNavigator({
  mount(target) {
    const element = resolveTarget(target)
    element.textContent = user('no cargo')
    return { update() {}, unmount: () => element.replaceChildren() }
  },
  render: async () => {
    const none = import.meta.env.SSR ? (await import('old-words')).default.none() : ''
    return { html: \`<p class="page-ssr">\${escapeHtml(user(none))}</p>\` }
  },
  hydrate: () => ({ update() {}, unmount() {} }),
})
`,
  )
  // A CommonJS package for the server alone, which requires one of Node's built-ins
  write('page-ssr/node_modules/old-words/package.json', '{ "name": "old-words", "main": "index.js" }')
  write(
    'page-ssr/node_modules/old-words/index.js',
    `const EventEmitter = require('events')
class Words extends EventEmitter {}
exports.none = () => (new Words().listenerCount('word') === 0 ? 'no cargo' : '')
`,
  )
  // page-ssr, plain-ssr (runtime) and vue-build (build) given cargo by the call, then page-ssr given none
  write(
    'page.mjs',
    `const [server, dist] = process.argv.slice(2)
const { createMarinerRenderer } = await import(server)
const runs = []
const renderer = createMarinerRenderer({
  dist,
  rootBase: '${ROOT_BASE}',
  origin: '${ORIGIN}',
  onCargoRun: (app) => runs.push(app),
})
const given = await renderer.renderIslands({
  islands: [
    { app: 'page-ssr', id: 'g1' },
    { app: 'plain-ssr', props: { title: 'T' }, id: 'g2' },
    { app: 'vue-build', id: 'g3' },
  ],
  cargo: { 'page-ssr': { user: 'Ada <3' }, 'plain-ssr': { note: 'sent' }, 'vue-build': { items: ['x'] }, other: 1 },
})
const none = await renderer.renderIslands({ islands: [{ app: 'page-ssr', id: 'n1' }] })
await renderer.close()
process.stdout.write(JSON.stringify({ given, none, runs }))
`,
  )

  write('plain-app/mariner.config.js', "export default { mariner: 'plain-app' }\n")
  write(
    'plain-app/navigator.js',
    `import './style.css'
export const navigator = { mount(target) { target.textContent = 'plain'; return { update() {}, unmount() {} } } }
`,
  )
  write('plain-app/style.css', '.plain { color: rgb(7, 8, 9); }\n')

  write(
    'lh-app/mariner.config.js',
    "import react from '@vitejs/plugin-react'\nexport default { mariner: 'lh-app', ssr: true, plugins: [react()] }\n",
  )
  write(
    'lh-app/navigator.ts',
    `import { createReactNavigator } from 'mariner-fe/navigator/react'
import App from './App'
export const navigator = createReactNavigator(App, { name: 'lh-app' })
`,
  )
  write(
    'lh-app/count.ts',
    `import { defineBeacon } from 'mariner-fe/lighthouse'
export const count = defineBeacon('lh:count', {
  initial: 0,
  owner: 'lh-app',
  actions: { bump: (n: number, by: number) => n + by },
})
`,
  )
  write(
    'lh-app/App.tsx',
    `import { lighthouse } from 'mariner-fe/lighthouse'
import { count } from './count'

const App = (props: { by?: number }) => {
  count.bump(props.by ?? 1)
  return <p className="lh">{count.get()} {String(lighthouse<number>('vue-shop:visits').get())}</p>
}
export default App
`,
  )
  // Page views of lh-app at once through the built renderer, then a second call of the first page view
  write(
    'lighthouse.mjs',
    `const [server, dist] = process.argv.slice(2)
const { createMarinerRenderer } = await import(server)
const renderer = createMarinerRenderer({ dist, rootBase: '${ROOT_BASE}', origin: '${ORIGIN}' })
const call = (by, context) =>
  renderer.renderIslands({
    islands: context ? [{ app: 'lh-app', props: { by } }] : [{ app: 'lh-app', props: { by } }, { app: 'lh-app', props: { by: by * 10 } }],
    nonce: 'n1',
    ...(context && { context }),
  })
const views = await Promise.all([call(1), call(2)])
views.push(await call(5, views[0].context))
await renderer.close()
process.stdout.write(JSON.stringify(views))
`,
  )

  write(
    'routes-app/mariner.config.js',
    "import react from '@vitejs/plugin-react'\nexport default { mariner: 'routes-app', ssr: true, plugins: [react()] }\n",
  )
  write(
    'routes-app/navigator.ts',
    `import { createReactNavigator } from 'mariner-fe/navigator/react'
import App from './App'
export const navigator = createReactNavigator(App, { name: 'routes-app' })
`,
  )
  write(
    'routes-app/routes.ts',
    `import { defineRoutes } from 'mariner-fe/helm'
let runs = 0
export const routes = defineRoutes(
  { home: '/', topic: '/topic/:id' },
  { load: { topic: async ({ params }) => ({ title: 'Topic ' + params.id, run: ++runs }) } },
)
`,
  )
  write(
    'routes-app/App.tsx',
    `import { useHelm } from 'mariner-fe/helm/react'
import { routes } from './routes'

const App = () => {
  const match = useHelm(routes)
  return <p className="route">{match ? match.name + ' ' + JSON.stringify(match.params) + ' ' + JSON.stringify(match.data ?? null) : 'none'}</p>
}
export default App
`,
  )
  // Page views of routes-app at two URLs under a base, one after the other, then a second call of the first
  write(
    'routes.mjs',
    `const [server, dist] = process.argv.slice(2)
const { createMarinerRenderer } = await import(server)
const renderer = createMarinerRenderer({ dist, rootBase: '${ROOT_BASE}', origin: '${ORIGIN}' })
const call = (path, context) =>
  renderer.renderIslands({
    islands: [{ app: 'routes-app' }],
    request: { url: 'https://shop.example' + path },
    base: '/docs',
    ...(context && { context }),
  })
const views = [await call('/docs/topic/a'), await call('/docs/topic/b?x=1'), await call('/elsewhere')]
views.push(await call('/docs/topic/a', views[0].context))
await renderer.close()
process.stdout.write(JSON.stringify(views))
`,
  )

  write(
    'vr-app/mariner.config.js',
    "import vue from '@vitejs/plugin-vue'\nexport default { mariner: 'vr-app', ssr: true, plugins: [vue()] }\n",
  )
  write(
    'vr-app/router.ts',
    `import { createRouter } from 'vue-router'
import { createPinia } from 'pinia'
import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/vue-router'
import Item from './Item.vue'

export const router = createRouter({
  history: createHelmHistory(),
  routes: [
    { path: '/vr/secret', name: 'secret', component: Item },
    { path: '/vr/:id', name: 'item', component: Item },
    elsewhereRoute(),
  ],
})
router.beforeEach((to) => (to.name === 'secret' ? '/vr/1' : true))
export const pinia = createPinia()
pinia.use(() => ({ plugged: 'yes' }))
`,
  )
  write(
    'vr-app/Item.vue',
    `<script setup lang="ts">
import { useRoute } from 'vue-router'
import { defineStore } from 'pinia'
import { router } from './router'
const useVisits = defineStore('visits', { state: () => ({ ids: [] as string[] }) })
const route = useRoute()
const visits = useVisits()
const id = String(route.params.id)
visits.ids.push(id)
// The first page view's islands end last: the others' renders interleave with them
await new Promise((resolve) => setTimeout(resolve, id === '1' ? 30 : 0))
</script>
<template><p class="item">item {{ id }} at {{ router.currentRoute.value.fullPath }} {{ visits.ids.join(',') }} {{ visits.plugged }}</p></template>
`,
  )
  write(
    'vr-app/navigator.ts',
    `import { h } from 'vue'
import { RouterView } from 'vue-router'
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import { pinia, router } from './router'
export const navigator = createVueNavigator(() => h(RouterView), {
  name: 'vr-app',
  setup: (app) => app.use(router).use(pinia),
})
`,
  )
  // Page views of vr-app at once: two islands each, at two routes, a redirected one and another app's URL
  write(
    'vr.mjs',
    `const [server, dist] = process.argv.slice(2)
const { createMarinerRenderer } = await import(server)
const renderer = createMarinerRenderer({ dist, rootBase: '${ROOT_BASE}', origin: '${ORIGIN}' })
const call = (path) =>
  renderer.renderIslands({
    islands: [{ app: 'vr-app', id: 'a' }, { app: 'vr-app', id: 'b' }],
    request: { url: 'https://shop.example' + path },
  })
const views = await Promise.all(['/vr/1', '/vr/2', '/vr/secret', '/help'].map(call))
await renderer.close()
process.stdout.write(JSON.stringify(views))
`,
  )

  write(
    'rr-app/mariner.config.js',
    "import react from '@vitejs/plugin-react'\nexport default { mariner: 'rr-app', ssr: true, plugins: [react()] }\n",
  )
  write(
    'rr-app/router.tsx',
    `import { Link, redirect, useLoaderData } from 'react-router'
import { createHelmRouter } from 'mariner-fe/helm/react-router'

let runs = 0
const Order = () => {
  const order = useLoaderData() as { id: string; run: number }
  return <p className="order">order {order.id} run {order.run} <Link to="/rr/9">next</Link></p>
}
export const router = createHelmRouter([
  { id: 'gone', path: '/rr/gone', loader: () => redirect('/rr/1') },
  { id: 'order', path: '/rr/:id', loader: async ({ params }) => ({ id: params.id, run: ++runs }), Component: Order },
])
`,
  )
  write(
    'rr-app/navigator.ts',
    `import { createElement } from 'react'
import { RouterProvider } from 'react-router'
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { router } from './router'
export const navigator = createReactNavigator(() => createElement(RouterProvider, { router }), { name: 'rr-app' })
`,
  )
  // Page views of rr-app at once under a base: two islands each, at two orders, a redirected one, another app's URL;
  // then a second call of the first with its context
  write(
    'rr.mjs',
    `const [server, dist] = process.argv.slice(2)
const { createMarinerRenderer } = await import(server)
const renderer = createMarinerRenderer({ dist, rootBase: '${ROOT_BASE}', origin: '${ORIGIN}' })
const call = (path, context) =>
  renderer.renderIslands({
    islands: [{ app: 'rr-app', id: 'a' }, { app: 'rr-app', id: 'b' }],
    request: { url: 'https://shop.example' + path },
    base: '/docs',
    ...(context && { context }),
  })
const views = await Promise.all(['/docs/rr/7', '/docs/rr/8?x=1', '/docs/rr/gone', '/help'].map((path) => call(path)))
views.push(await call('/docs/rr/7', views[0].context))
await renderer.close()
process.stdout.write(JSON.stringify(views))
`,
  )

  // An app importing another: nav-cart's server module, of the release the page view chose, loaded with nav-app's
  write('nav-cart/mariner.config.js', "export default { mariner: 'nav-cart', ssr: true, cargo: { mode: 'runtime' } }\n")
  write(
    'nav-cart/navigator.js',
    `import { defineNavigator, escapeHtml, useCargo } from 'mariner-fe/navigator'
import './cart.css'
export const label = () => 'cart ' + import.meta.env.MODE
export const navigator = defineNavigator({
  mount(target) { target.textContent = label(); return { update() {}, unmount() {} } },
  render: async (props = {}) => ({
    html: \`<b class="nav-cart">\${escapeHtml(label())} \${useCargo()?.count} \${escapeHtml(props.n)}</b>\`,
  }),
})
`,
  )
  write('nav-cart/cart.css', '.nav-cart { color: rgb(7, 7, 7); }\n')
  write('nav-cart/cargo.js', 'export const cargo = () => ({ count: 3 })\n')
  write('nav-app/mariner.config.js', "export default { mariner: 'nav-app', ssr: true }\n")
  write(
    'nav-app/navigator.js',
    `import { defineNavigator, escapeHtml } from 'mariner-fe/navigator'
import { navigator as cart, label } from 'navigator:nav-cart'
import * as all from 'navigator:nav-cart'
// At module scope: the module the process loaded (no page view yet), loaded before this one
const first = label()
export const navigator = defineNavigator({
  mount(target) { target.textContent = 'nav'; return { update() {}, unmount() {} } },
  render: async (props = {}) => {
    const inner = await cart.render({ n: props.n })
    const lazy = await import('navigator:nav-cart')
    return {
      html: \`<nav>\${escapeHtml(first)} | \${escapeHtml(all.label())} | \${escapeHtml(lazy.label())} \${typeof lazy.default.navigator} | \${inner.html}</nav>\`,
    }
  },
})
`,
  )
  write(
    'nav.mjs',
    `const [server, dist] = process.argv.slice(2)
const { createMarinerRenderer } = await import(server)
const renderer = createMarinerRenderer({ dist, rootBase: '${ROOT_BASE}', origin: '${ORIGIN}' })
const result = await renderer.renderIslands({ islands: [{ app: 'nav-app', props: { n: 1 }, id: 'n1' }] })
await renderer.close()
process.stdout.write(JSON.stringify(result))
`,
  )
  write('star-app/mariner.config.js', "export default { mariner: 'star-app', ssr: true }\n")
  write(
    'star-app/navigator.js',
    "export * from 'navigator:nav-cart'\nexport const navigator = { mount() { return { update() {}, unmount() {} } } }\n",
  )

  write(
    'fleet-ssr/mariner.config.js',
    "import vue from '@vitejs/plugin-vue'\nexport default { mariner: 'fleet-ssr', ssr: { cache: true }, plugins: [vue()] }\n",
  )
  write(
    'fleet-ssr/navigator.ts',
    `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './App.vue'
export const navigator = createVueNavigator(App, { name: 'fleet-ssr' })
`,
  )
  write(
    'fleet-ssr/App.vue',
    `<script setup lang="ts">
import mark from './mark.svg'
</script>
<template><figure class="mark"><img :src="mark" alt="mark" /></figure></template>
<style scoped>
.mark { margin: 3px; }
</style>
`,
  )
  // Past Vite's inline limit (4 KiB): a file in chunks/ (the fleet build takes no app's build options)
  write(
    'fleet-ssr/mark.svg',
    `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${'<circle cx="5" cy="5" r="4"/>'.repeat(200)}</svg>\n`,
  )
  write('fleet-plain/mariner.config.js', "export default { mariner: 'fleet-plain' }\n")
  write(
    'fleet-plain/navigator.js',
    `import './plain.css'
export const navigator = { mount(target) { target.textContent = 'fleet'; return { update() {}, unmount() {} } } }
`,
  )
  write('fleet-plain/plain.css', '.fleet-plain { color: rgb(9, 9, 9); }\n')

  report = build(['-n', ISOLATED.join(','), '--rootBase', ROOT_BASE, '--release', 'v1'])
  fleet = build(['-f', 'duo', '--rootBase', ROOT_BASE, '--release', 'v1'])
}, 300_000)

afterAll(() => {
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
})

describe('the server build', () => {
  it("writes each ssr app's server module into its dir, with the manifest's ssr; none for an app without ssr", () => {
    expect(Object.fromEntries(report.apps.map((app) => [app.name, app.status]))).toEqual(
      Object.fromEntries(ISOLATED.map((app) => [app, 'built'])),
    )
    for (const app of SSR_APPS) {
      const manifest = manifestOf(app)
      expect(manifest.ssr, app).toMatchObject({ server: expect.stringMatching(/^server-[\w-]{8}\.mjs$/) })
      expect(manifest.files, app).toContain(manifest.ssr!.server)
      expect(exists(`${app}/${manifest.ssr!.server}`), app).toBe(true)
      // No integrity: no browser loads it
      expect(Object.keys(manifest.integrity), app).not.toContain(manifest.ssr!.server)
    }
    // The browser build makes maps: so does the server build
    expect(exists(`vue-shop/${manifestOf('vue-shop').ssr!.server}.map`)).toBe(true)
    expect(exists(`react-app/${manifestOf('react-app').ssr!.server}.map`)).toBe(false)
    expect(manifestOf('plain-app')).not.toHaveProperty('ssr')
    expect(fs.readdirSync(path.join(dist(), 'plain-app')).filter((file) => /^(server|style)-/.test(file))).toEqual([])
  })

  it("reports each ssr app's server module and its size (the build line names it), a shared fleet's too", () => {
    for (const app of SSR_APPS) {
      const { server } = report.apps.find((one) => one.name === app)!
      expect(server, app).toEqual({ file: manifestOf(app).ssr!.server, bytes: fs.statSync(serverFile(app)).size })
    }
    expect(report.apps.find((one) => one.name === 'plain-app')).not.toHaveProperty('server')
    expect(fleet.apps.find((one) => one.name === 'fleet-ssr')?.server).toEqual({
      file: manifestOf('fleet-ssr').ssr!.server,
      bytes: fs.statSync(serverFile('fleet-ssr')).size,
    })
  })

  it('bundles everything into one module: no import at all (not even a node: built-in, no /_shared/ URL, no chunk)', () => {
    for (const app of [...SSR_APPS, 'fleet-ssr', 'lh-app']) {
      const code = fs.readFileSync(serverFile(app), 'utf-8')
      console.log(
        `    📄 ${app}/${manifestOf(app).ssr!.server}: ${Buffer.byteLength(code)} bytes (navigator.js ${Buffer.byteLength(read(`${app}/navigator.js`))})`,
      )
      expect(code.match(/\bfrom\s*["'`][^"'`]+["'`]|\bimport\s*\(\s*["'`]/g), app).toBeNull()
      expect(code, app).not.toContain('/_shared/')
      expect(code, app).not.toContain('process.env')
      // Only the app's own dir has it: no chunk next to it
      expect(
        fs.readdirSync(path.join(dist(), app)).filter((file) => file.startsWith('server-') && file.endsWith('.mjs')),
        app,
      ).toEqual([manifestOf(app).ssr!.server])
    }
    // The browser's vue-shop loads Vue from _shared/ (shared: ['vue']); its server module has its own
    expect(browserCode('vue-shop')).toMatch(new RegExp(`from\\s*"/${ROOT_BASE}/_shared/vue@3/index-[\\w-]{8}\\.js"`))
    // React's browser renderer is not in the server module (react-dom/client's stub)
    expect(fs.readFileSync(serverFile('react-app'), 'utf-8')).toContain('runs in a browser, not in a server module')
  })

  it('warns about a top-level useCargo() with per-request cargo (ssr-cargo): it runs once per process', () => {
    const shop = report.apps.find((app) => app.name === 'vue-shop')!
    expect(shop.warnings).toContainEqual({
      code: 'ssr-cargo',
      message: expect.stringContaining('src/top.ts calls useCargo() once outside a function'),
    })
    for (const app of ['vue-build', 'react-app', 'plain-app']) {
      expect(
        report.apps.find((one) => one.name === app)!.warnings.map((warning) => warning.code),
        app,
      ).not.toContain('ssr-cargo')
    }
  })

  it('fails an ssr app with export * from another app, naming it, before writing anything', () => {
    const result = sail(['build', '-n', 'star-app', '--rootBase', ROOT_BASE, '--json'])
    expect(result.status).toBe(1)
    const failed = (JSON.parse(result.stdout) as BuildReport).apps[0]
    expect(failed).toMatchObject({ name: 'star-app', status: 'failed' })
    expect(failed.error).toContain(
      'star-app: navigator.js has export * from "navigator:nav-cart", which a server module cannot have',
    )
    expect(exists('star-app/navigator.js')).toBe(false)
  })
})

describe('an app importing another (navigator:*)', () => {
  const renderNav = () => {
    const result = spawnSync(
      process.execPath,
      [
        path.join(workspace, 'nav.mjs'),
        pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href,
        path.join(workspace, 'dist'),
      ],
      { cwd: workspace, encoding: 'utf-8', timeout: 60_000, env: ENV },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    return JSON.parse(result.stdout) as RenderIslandsResult
  }

  it("records the app it imports in its manifest's ssr; the server module reads it through the render global", () => {
    expect(manifestOf('nav-app').ssr).toMatchObject({ imports: ['nav-cart'] })
    expect(manifestOf('nav-app').ssr).not.toHaveProperty('bundles')
    expect(manifestOf('nav-cart').ssr).not.toHaveProperty('imports')
    const code = fs.readFileSync(serverFile('nav-app'), 'utf-8')
    // nav-cart's code is not in nav-app's module: no import, its label read through the page view
    expect(code).not.toContain('import.meta.env')
    expect(code).not.toContain('cart production')
    expect(code.match(/\bfrom\s*["'`][^"'`]+["'`]|\bimport\s*\(\s*["'`]/g)).toBeNull()
  })

  it("renders with the imported app's module and cargo: its stylesheet and cargo in the head, both in the context", () => {
    const result = renderNav()
    expect(result.islands[0]).toMatchObject({
      html: '<nav>cart production | cart production | cart production object | <b class="nav-cart">cart production 3 1</b></nav>',
      attributes: { src: expect.stringContaining(`/${ROOT_BASE}/nav-app/navigator-`), ssr: '' },
    })
    const css = manifestOf('nav-cart').ssr!.css![0]
    expect(result.head).toContain(
      `<link rel="stylesheet" href="${ORIGIN}/${ROOT_BASE}/nav-cart/${css}" data-mariner-css="nav-cart">`,
    )
    expect(result.head).toContain(
      '<script type="application/json" data-mariner="cargo" data-app="nav-cart">{"count":3}</script>',
    )
    const context = JSON.parse(Buffer.from(result.context, 'base64url').toString()) as Record<string, unknown>
    expect(context).toMatchObject({
      releases: { 'nav-app': 'v1', 'nav-cart': 'v1' },
      cargo: { 'nav-cart': { count: 3 } },
      apps: ['nav-app', 'nav-cart'],
    })
  })

  it("follows the imported app's release: promoting nav-cart changes nav-app's HTML without building nav-app", () => {
    build(['-n', 'nav-cart', '--rootBase', ROOT_BASE, '--release', 'v2', '--mode', 'v2', '--no-promote'])
    expect(renderNav().islands[0]!.html).toContain('<b class="nav-cart">cart production 3 1</b>')
    const promoted = sail(['promote', 'nav-cart', 'v2', '--rootBase', ROOT_BASE])
    expect(promoted.status, `${promoted.stdout}\n${promoted.stderr}`).toBe(0)
    const result = renderNav()
    expect(result.islands[0]!.html).toBe(
      '<nav>cart v2 | cart v2 | cart v2 object | <b class="nav-cart">cart v2 3 1</b></nav>',
    )
    expect(result.islands[0]!.release).toBe('v1')
    const context = JSON.parse(Buffer.from(result.context, 'base64url').toString()) as Record<string, unknown>
    expect(context).toMatchObject({ releases: { 'nav-app': 'v1', 'nav-cart': 'v2' } })
    const back = sail(['rollback', 'nav-cart', 'v1', '--rootBase', ROOT_BASE])
    expect(back.status, `${back.stdout}\n${back.stderr}`).toBe(0)
  })
})

describe('Lighthouse on the server', () => {
  it("renders each page view with its own graph and puts the app's state in the head, per app, for the next call", () => {
    const code = fs.readFileSync(serverFile('lh-app'), 'utf-8')
    // The module names itself as its definitions' source: the facade's calls and the entry's export
    expect(code).toContain('__mariner_source__')
    expect(code).toContain('source: import.meta.url')
    const result = spawnSync(
      process.execPath,
      [
        path.join(workspace, 'lighthouse.mjs'),
        pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href,
        path.join(workspace, 'dist'),
      ],
      { cwd: workspace, encoding: 'utf-8', timeout: 60_000, env: ENV },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    const views = JSON.parse(result.stdout) as RenderIslandsResult[]
    const text = (view: RenderIslandsResult) =>
      view.islands.map((island) => island.html?.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ''))
    // Each island from its app's state before the renders (never another island's write), each page view its own
    expect(views.map(text)).toEqual([
      ['1 undefined', '10 undefined'],
      ['2 undefined', '20 undefined'],
      ['15 undefined'],
    ])
    const script = (view: RenderIslandsResult) =>
      view.head.split('\n').filter((line) => line.includes('data-mariner="lighthouse"'))
    expect(views.map(script)).toEqual(
      [10, 20, 15].map((count) => [
        `<script type="application/json" data-mariner="lighthouse" data-app="lh-app" nonce="n1">{"state":{"lh:count":${count}},"seen":[["vue-shop:visits"]]}</script>`,
      ]),
    )
    const context = (view: RenderIslandsResult) =>
      JSON.parse(Buffer.from(view.context, 'base64url').toString('utf-8')) as { state?: unknown }
    expect(views.map((view) => context(view).state)).toEqual(
      [10, 20, 15].map((count) => ({ 'lh-app': { 'lh:count': count } })),
    )
  })
})

describe('Helm on the server', () => {
  it("renders each page view's route under its base with the app's loader data, in its state for the browser", () => {
    // The facade names the module, so a server's Helm keeps two releases' tables apart
    expect(fs.readFileSync(serverFile('routes-app'), 'utf-8')).toContain(
      'forApp("routes-app", { source: import.meta.url })',
    )
    const result = spawnSync(
      process.execPath,
      [
        path.join(workspace, 'routes.mjs'),
        pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href,
        path.join(workspace, 'dist'),
      ],
      { cwd: workspace, encoding: 'utf-8', timeout: 60_000, env: ENV },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    const views = JSON.parse(result.stdout) as RenderIslandsResult[]
    const text = (view: RenderIslandsResult) =>
      view.islands.map((island) =>
        island.html
          ?.replace(/<!-- -->/g, '')
          .replace(/<[^>]+>/g, '')
          .replace(/&quot;/g, '"'),
      )
    expect(views.map(text)).toEqual([
      ['topic {"id":"a"} {"title":"Topic a","run":1}'],
      ['topic {"id":"b"} {"title":"Topic b","run":2}'],
      ['none'],
      // The page view's next call: the data it carried, no loader run
      ['topic {"id":"a"} {"title":"Topic a","run":1}'],
    ])
    const data = { path: '/topic/a', search: '', base: '/docs', loaded: { topic: { title: 'Topic a', run: 1 } } }
    expect(views[0]!.head.split('\n').filter((line) => line.includes('data-mariner="lighthouse"'))).toEqual([
      `<script type="application/json" data-mariner="lighthouse" data-app="routes-app">${JSON.stringify({ seen: [['mariner:helm:data', data]] })}</script>`,
    ])
    expect(views.map((view) => view.cacheControl)).toEqual(['no-store', 'no-store', 'no-cache', 'no-store'])
    expect(views[3]!.head).not.toContain('data-mariner="lighthouse"')
  })
})

describe('vue-router and Pinia on the server', () => {
  it("renders concurrent page views each with the module's router and pinia its own: route, guard, stores", () => {
    const code = fs.readFileSync(serverFile('vr-app'), 'utf-8')
    expect(code).toContain('pageViewRouter')
    expect(code).toContain('pageViewPinia')
    const result = spawnSync(
      process.execPath,
      [
        path.join(workspace, 'vr.mjs'),
        pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href,
        path.join(workspace, 'dist'),
      ],
      { cwd: workspace, encoding: 'utf-8', timeout: 60_000, env: ENV },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stderr).toBe('')
    const views = JSON.parse(result.stdout) as RenderIslandsResult[]
    const html = (view: RenderIslandsResult) => view.islands.map((island) => island.html?.replace(/<!--[^]*?-->/g, ''))

    // One page view's islands share its router and pinia, never another page view's
    expect(html(views[0]!)).toEqual([
      '<p class="item">item 1 at /vr/1 1,1 yes</p>',
      '<p class="item">item 1 at /vr/1 1,1 yes</p>',
    ])
    expect(html(views[1]!)).toEqual([
      '<p class="item">item 2 at /vr/2 2,2 yes</p>',
      '<p class="item">item 2 at /vr/2 2,2 yes</p>',
    ])
    // The guard's redirect: both islands fall back to the browser
    expect(views[2]!.islands.map((island) => [island.html, island.redirect])).toEqual([
      [undefined, 'https://shop.example/vr/1'],
      [undefined, 'https://shop.example/vr/1'],
    ])
    // Another app's URL: nothing rendered
    expect(html(views[3]!)).toEqual(['', ''])
    // Each page view's stores in its head, for the browser's pinia
    expect(views[1]!.head).toContain(
      '<script type="application/json" data-mariner="pinia" data-app="vr-app">{"visits":{"ids":["2","2"]}}</script>',
    )
  })
})

describe('React Router on the server', () => {
  it("renders concurrent page views with the app's createHelmRouter: its loaders once per page view, its links, a redirect", () => {
    const result = spawnSync(
      process.execPath,
      [
        path.join(workspace, 'rr.mjs'),
        pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href,
        path.join(workspace, 'dist'),
      ],
      { cwd: workspace, encoding: 'utf-8', timeout: 60_000, env: ENV },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stderr).toBe('')
    const views = JSON.parse(result.stdout) as RenderIslandsResult[]
    const html = (view: RenderIslandsResult) => view.islands.map((island) => island.html?.replace(/<!--[^]*?-->/g, ''))
    const order = (id: string, run: string) =>
      `<p class="order">order ${id} run ${run} <a href="/docs/rr/9" data-discover="true">next</a></p>`
    // Each page view's islands one loader run between them: 7 and 8 ran once each (in either order)
    const runs = views.slice(0, 2).map((view) => /run (\d)/.exec(html(view)[0] ?? '')?.[1])
    expect(new Set(runs)).toEqual(new Set(['1', '2']))
    expect(html(views[0]!)).toEqual([order('7', runs[0] ?? ''), order('7', runs[0] ?? '')])
    expect(html(views[1]!)).toEqual([order('8', runs[1] ?? ''), order('8', runs[1] ?? '')])
    // The loader's redirect: both islands fall back to the browser
    expect(views[2]!.islands.map((island) => [island.html, island.redirect])).toEqual([
      [undefined, 'https://shop.example/docs/rr/1'],
      [undefined, 'https://shop.example/docs/rr/1'],
    ])
    // Another app's URL: nothing rendered
    expect(html(views[3]!)).toEqual(['', ''])
    // The hydration data in the app's state script, for the browser's router
    const data = {
      path: '/rr/7',
      search: '',
      base: '/docs',
      router: { loaderData: { order: { id: '7', run: Number(runs[0]) } } },
    }
    expect(views[0]!.head.split('\n').filter((line) => line.includes('data-mariner="lighthouse"'))).toEqual([
      `<script type="application/json" data-mariner="lighthouse" data-app="rr-app">${JSON.stringify({ seen: [['mariner:helm:data', data]] })}</script>`,
    ])
    // Per request where a loader ran (or would have: the redirect); another app's URL ran none
    expect(views.map((view) => view.cacheControl)).toEqual(['no-store', 'no-store', 'no-store', 'no-cache', 'no-store'])
    // The page view's next call: the data it carried, no loader run, nothing embedded again
    expect(html(views[4]!)).toEqual(html(views[0]!))
    expect(views[4]!.head).not.toContain('data-mariner="lighthouse"')
  })

  it('records the same Helm table as the browser build reads (the server entry changes no manifest)', () => {
    expect(manifestOf('rr-app').helm).toEqual({
      tables: [{ kind: 'react-router', file: 'router.tsx', routes: { gone: '/rr/gone', order: '/rr/:id' } }],
    })
    // The server module names itself as its router's source: two releases in one process keep theirs apart
    expect(fs.readFileSync(serverFile('rr-app'), 'utf-8')).toContain('source: import.meta.url')
    // The browser's code has the browser's router, and no static handler
    expect(browserCode('rr-app')).not.toContain('createStaticHandler')
  })
})

describe('the CSS file', () => {
  it("writes an ssr app's CSS as style-[hash].css in its dir (the manifest's ssr.css), and still injects it", () => {
    const shop = manifestOf('vue-shop')
    expect(shop.ssr!.css).toEqual([expect.stringMatching(/^style-[\w-]{8}\.css$/)])
    expect(shop.files).toContain(shop.ssr!.css[0])
    const css = read(`vue-shop/${shop.ssr!.css[0]}`)
    expect(css).toMatch(
      /\.shop\[data-v-[0-9a-f]{8}\]\{color:#010203\}|\.shop\[data-v-[0-9a-f]{8}\]\{color:rgb\(1,\s*2,\s*3\)\}/,
    )
    expect(read(`react-app/${manifestOf('react-app').ssr!.css[0]}`)).toContain('.react-box')
    // No CSS, no file
    expect(manifestOf('vue-build').ssr!.css).toEqual([])
    // The injected <style> skips on a page that links the file
    expect(browserCode('vue-shop')).toContain('link[data-mariner-css="vue-shop"]')
    expect(browserCode('react-app')).toContain('link[data-mariner-css="react-app"]')
  })

  it("leaves an app without ssr as it was: its CSS injected as every build's, the same code built with ssr apps or alone", () => {
    const code = read('plain-app/navigator.js')
    expect(code).toContain('.plain{')
    expect(code).not.toContain('data-mariner-css')
    expect(code).not.toContain('mariner.render')
    build(['-n', 'plain-app', '--rootBase', 'alone', '--no-release'])
    expect(read('plain-app/navigator.js', 'alone')).toBe(code)
    expect(manifestOf('plain-app', 'alone').files).toEqual(manifestOf('plain-app').files)
  })
})

describe('cargo', () => {
  it('reads the embedded cargo first in the browser (runtime: cargo-data.js only without it, a dynamic import)', () => {
    const shop = browserCode('vue-shop')
    expect(shop).toContain('script[type="application/json"][data-mariner="cargo"][data-app="vue-shop"]')
    expect(shop).toContain(`import(\`/${ROOT_BASE}/vue-shop/cargo-data.js\`)`)
    expect(shop).not.toMatch(new RegExp(`from\\s*["\`]/${ROOT_BASE}/vue-shop/cargo-data\\.js`))
    const react = read('react-app/navigator.js')
    expect(react.startsWith('const __MARINER_CARGO__=/*mariner:cargo*/null;')).toBe(true)
    expect(react).toContain('[data-app="react-app"]')
    // Build cargo is in the code, as in the server module: nothing to read from the page
    expect(browserCode('vue-build')).not.toContain('data-mariner="cargo"')
  })

  it("renders each server module under a page view's cargo (runRender), and null outside one (per-request modes)", () => {
    const rendered = render(
      [
        { app: 'vue-shop', props: { name: 'N' }, cargo: { greeting: 'from the page' } },
        { app: 'vue-build', props: {}, cargo: { items: ['ignored'] } },
        { app: 'react-app', props: { title: 'T' }, cargo: { greeting: 'react from the page' } },
      ],
      ORIGIN,
    )

    expect(rendered['vue-shop'].inside.html).toContain('from the page N')
    expect(rendered['vue-shop'].outside.html).toContain('no cargo N')
    // Build cargo: the data the build ran, in and outside a page view
    for (const html of [rendered['vue-build'].inside.html, rendered['vue-build'].outside.html]) {
      expect(html).toContain('<li>compass</li><li>lantern</li>')
      expect(html).not.toContain('ignored')
    }
    expect(rendered['react-app'].inside.html).toContain('react from the page')
    expect(rendered['react-app'].outside.html).toContain('no cargo')
  })
})

describe('a plain JavaScript app (no framework)', () => {
  it("renders its own HTML with escapeHtml under the page view's cargo, null outside one", () => {
    const rendered = render([{ app: 'plain-ssr', props: { title: 'T <1>' }, cargo: { note: 'from <the> page' } }])
    expect(rendered['plain-ssr'].inside.html).toBe('<p class="plain-ssr"><b>T &lt;1&gt;</b> from &lt;the&gt; page</p>')
    expect(rendered['plain-ssr'].outside.html).toBe('<p class="plain-ssr"><b>T &lt;1&gt;</b> no cargo</p>')
    // Its CSS a file too, the browser reading the embedded cargo first, as a framework's app
    const css = manifestOf('plain-ssr').ssr!.css
    expect(css).toEqual([expect.stringMatching(/^style-[\w-]{8}\.css$/)])
    expect(read(`plain-ssr/${css[0]}`)).toContain('.plain-ssr')
    expect(browserCode('plain-ssr')).toContain('[data-app="plain-ssr"]')
    expect(browserCode('plain-ssr')).toContain('link[data-mariner-css="plain-ssr"]')
  })

  it('renders through the render service: its cargo run, embedded with the stylesheet, the island pinned and ssr', () => {
    const result = spawnSync(
      process.execPath,
      [
        path.join(workspace, 'plain.mjs'),
        pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href,
        path.join(workspace, 'dist'),
      ],
      { cwd: workspace, encoding: 'utf-8', timeout: 60_000, env: ENV },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    const view = JSON.parse(result.stdout) as RenderIslandsResult
    const [island] = view.islands
    expect(island.error).toBeUndefined()
    expect(island.html).toBe(
      '<p class="plain-ssr"><b>A &lt;b&gt; &amp; &quot;c&quot;</b> &lt;runtime &amp; cargo&gt;</p>',
    )
    expect(island.attributes).toEqual({
      src: `${ORIGIN}/${ROOT_BASE}/plain-ssr/${recordOf('plain-ssr', 'v1').manifest.entry}`,
      ssr: '',
    })
    expect(view.head).toContain(
      `<link rel="stylesheet" href="${ORIGIN}/${ROOT_BASE}/plain-ssr/${manifestOf('plain-ssr').ssr!.css[0]}" data-mariner-css="plain-ssr">`,
    )
    expect(view.head).toContain(
      '<script type="application/json" data-mariner="cargo" data-app="plain-ssr">{"note":"\\u003cruntime & cargo>"}</script>',
    )
    expect(view.cacheControl).toBe('no-store')
  })
})

describe("a call's cargo (cargo mode page)", () => {
  it('builds a page app with no cargo.ts: no cargo.mjs, its browser code reading only the embedded script', () => {
    expect(manifestOf('page-ssr')).toMatchObject({ cargo: 'page', ssr: { server: expect.any(String) } })
    expect(fs.readdirSync(path.join(dist(), 'page-ssr')).filter((file) => /^cargo\./.test(file))).toEqual([])
    expect(recordOf('page-ssr', 'v1').manifest.cargo).toBe('page')
    const code = browserCode('page-ssr')
    expect(code).toContain('[data-app="page-ssr"]')
    expect(code).not.toContain('cargo-data.js')
    expect(code).not.toContain('__MARINER_CARGO__')
    // No cargo run outside a page view: null on the server
    expect(render([{ app: 'page-ssr', props: {} }])['page-ssr'].outside.html).toBe('<p class="page-ssr">no cargo</p>')
  })

  it("renders with the call's value: embedded, carried, no run; a build app refused; null without one", () => {
    const result = spawnSync(
      process.execPath,
      [
        path.join(workspace, 'page.mjs'),
        pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href,
        path.join(workspace, 'dist'),
      ],
      { cwd: workspace, encoding: 'utf-8', timeout: 60_000, env: ENV },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    const { given, none, runs } = JSON.parse(result.stdout) as {
      given: RenderIslandsResult
      none: RenderIslandsResult
      runs: string[]
    }
    // No run at all: the page app has none, the runtime app took the call's value
    expect(runs).toEqual([])
    const [page, plain, built] = given.islands
    expect(page.html).toBe('<p class="page-ssr">Ada &lt;3</p>')
    expect(page.attributes).toEqual({
      src: `${ORIGIN}/${ROOT_BASE}/page-ssr/${recordOf('page-ssr', 'v1').manifest.entry}`,
      ssr: '',
    })
    expect(plain.html).toBe('<p class="plain-ssr"><b>T</b> sent</p>')
    expect(given.head).toContain(
      '<script type="application/json" data-mariner="cargo" data-app="page-ssr">{"user":"Ada \\u003c3"}</script>',
    )
    expect(given.head).toContain(
      '<script type="application/json" data-mariner="cargo" data-app="plain-ssr">{"note":"sent"}</script>',
    )
    // Build cargo is in the code: the call's cannot replace it
    expect(built.html).toBeUndefined()
    expect(built.error).toMatch(/^vue-build cannot take the call's cargo: its cargo is built into its code/)
    expect(built.attributes.src).toBe(`${ORIGIN}/${ROOT_BASE}/vue-build/${recordOf('vue-build', 'v1').manifest.entry}`)
    expect(given.head).not.toContain('data-app="vue-build"')
    expect(given.head).not.toContain('data-app="other"')
    expect(given.cacheControl).toBe('no-store')
    // No value: null, nothing embedded, nothing per request
    expect(none.islands[0].html).toBe('<p class="page-ssr">no cargo</p>')
    expect(none.head).not.toContain('data-mariner="cargo"')
    expect(none.cacheControl).toBe('no-cache')
  })
})

describe('what the browser build agrees with', () => {
  it("names an asset as the browser build does: the render origin, else the build's (root-relative here)", () => {
    const logo = manifestOf('vue-shop').files.find((file) => /^logo-[\w-]{8}\.svg$/.test(file))!
    expect(exists(`vue-shop/${logo}`)).toBe(true)
    const props = { name: 'N' }
    expect(render([{ app: 'vue-shop', props }], ORIGIN)['vue-shop'].outside.html).toContain(
      `src="${ORIGIN}/${ROOT_BASE}/vue-shop/${logo}"`,
    )
    expect(render([{ app: 'vue-shop', props }])['vue-shop'].outside.html).toContain(
      `src="/${ROOT_BASE}/vue-shop/${logo}"`,
    )
    // The browser's: new URL(file, import.meta.url), the same file
    expect(browserCode('vue-shop')).toContain(logo)
  })

  it("has the browser build's scoped style id (Vue) and the same useId (React)", () => {
    const rendered = render(
      [
        { app: 'vue-shop', props: {} },
        { app: 'react-app', props: { title: 'T' } },
      ],
      ORIGIN,
    )
    const [scope] = scopeIds(rendered['vue-shop'].outside.html)
    expect(scope).toBeDefined()
    expect(scopeIds(read(`vue-shop/${manifestOf('vue-shop').ssr!.css[0]}`))).toEqual([scope])
    expect(browserCode('vue-shop')).toContain(scope)
    // useId: the label's for is the input's id, with the root's identifierPrefix; Suspense resolved before the HTML
    const react = rendered['react-app'].outside.html
    const id = /<input id="([^"]+)"/.exec(react)![1]
    expect(id).toMatch(/^_r-/)
    expect(react).toContain(`for="${id}"`)
    expect(react).toContain('resolved later')
  })

  it("a shared fleet's ssr app gets its own server module: the fleet's base and its chunks/ assets", () => {
    expect(Object.fromEntries(fleet.apps.map((app) => [app.name, [app.fleet, app.status]]))).toEqual({
      'fleet-plain': ['duo', 'built'],
      'fleet-ssr': ['duo', 'built'],
    })
    const manifest = manifestOf('fleet-ssr')
    expect(manifest.ssr).toMatchObject({
      server: expect.stringMatching(/^server-[\w-]{8}\.mjs$/),
      css: [expect.any(String)],
      // ssr: { cache: true }: the default policy
      cache: { maxAge: 60 },
    })
    expect(manifestOf('fleet-plain')).not.toHaveProperty('ssr')
    const mark = manifest.files.find((file) => /^\.\.\/chunks\/mark-[\w-]{8}\.svg$/.test(file))!
    expect(mark).toBeDefined()
    const html = render([{ app: 'fleet-ssr', props: {} }], ORIGIN)['fleet-ssr'].outside.html
    expect(html).toContain(`src="${ORIGIN}/${ROOT_BASE}/${mark.slice(3)}"`)
    expect(scopeIds(html)).toEqual(scopeIds(read(`fleet-ssr/${manifest.ssr!.css[0]}`)))
    // Each app adds its own CSS, and the ssr app's file holds its own alone; only its code skips on the link
    expect(read(`fleet-ssr/${manifest.ssr!.css[0]}`)).not.toContain('.fleet-plain')
    const [ssr, plain] = ['fleet-ssr', 'fleet-plain'].map((app) => read(`${app}/navigator.js`))
    for (const code of [ssr, plain]) expect(code).toContain('createElement(`style`)')
    expect(plain).toContain('.fleet-plain')
    expect(ssr).not.toContain('.fleet-plain')
    expect(ssr).toContain('link[data-mariner-css="fleet-ssr"]')
    expect(plain).not.toContain('link[data-mariner-css')
  })
})

describe('the render service (sail serve --render, the serve preview)', () => {
  const RS = 'rs'
  const SECRET = 'it-render-secret'
  let server: ChildProcess | undefined
  let output = ''
  let base = ''
  /** A seed on each side of react-app's 50% canary (r2) */
  const seeds = { live: '', canary: '' }
  for (let i = 0; !seeds.live || !seeds.canary; i++) {
    const seed = `seed-${i}`
    seeds[canaryBucket(seed, 'react-app') < 50 ? 'canary' : 'live'] ||= seed
  }
  const entryOf = (app: string, id: string) =>
    (JSON.parse(read(`_releases/${app}/${id}/release.json`, RS)) as ReleaseRecord).manifest.entry
  const call = (body: unknown, headers: Record<string, string> = { Authorization: `Bearer ${SECRET}` }) =>
    fetch(`${base}/${RS}/_mariner/render`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
    })
  const render = async (body: unknown) => {
    const response = await call(body)
    expect(response.status, await response.clone().text()).toBe(200)
    return (await response.json()) as RenderIslandsResult
  }
  const page = (seed?: string) => ({
    url: 'https://shop.example/page',
    headers: seed ? { cookie: `mariner_seed=${seed}` } : {},
  })
  /** The cargo a head part embeds for an app */
  const embedded = (head: string, app: string) =>
    JSON.parse(new RegExp(`data-app="${app}">(.*?)</script>`).exec(head)![1]) as Record<string, unknown>
  const panelConfig = (html: string) =>
    JSON.parse(
      /<mariner-preview-panel config="([^"]*)"/
        .exec(html)![1]
        .replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)))
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&'),
    ) as { ssr?: { on: boolean; apps: string[]; renders: Record<string, { ms: number; error?: string }> } }

  beforeAll(async () => {
    // react-app counts its cargo runs in the process that runs them (sail serve's): each run's data says which it is
    const app = fs.readFileSync(path.join(workspace, 'react-app/App.tsx'), 'utf-8')
    const cargo = fs.readFileSync(path.join(workspace, 'react-app/cargo.ts'), 'utf-8')
    write(
      'react-app/cargo.ts',
      `const runs = globalThis as { __reactRuns?: number }
export const cargo = () => ({ greeting: 'inline cargo', run: (runs.__reactRuns = (runs.__reactRuns ?? 0) + 1) })
`,
    )
    try {
      build(['-n', 'vue-shop,vue-build,react-app', '--rootBase', RS, '--release', 'r1'])
      write('react-app/App.tsx', app.replace('clicked {count}', 'tapped {count}'))
      build(['-n', 'react-app', '--rootBase', RS, '--release', 'r2', '--no-promote'])
      const canary = sail(['promote', 'react-app', 'r2', '--canary', '50', '--rootBase', RS])
      expect(canary.status, `${canary.stdout}\n${canary.stderr}`).toBe(0)
    } finally {
      write('react-app/App.tsx', app)
      write('react-app/cargo.ts', cargo)
    }

    const port = await new Promise<number>((resolve, reject) => {
      const probe = net.createServer()
      probe.once('error', reject)
      probe.listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address() as AddressInfo
        probe.close(() => resolve(free))
      })
    })
    base = `http://127.0.0.1:${port}`
    const args = ['serve', '--render', '--preview', '--rootBase', RS, '--hostname', '127.0.0.1', '--port', String(port)]
    server = spawn(process.execPath, [cli, ...args, '--render-timeout', '20000'], {
      cwd: workspace,
      env: { ...ENV, SAIL_RENDER_SECRET: SECRET },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    server.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()))
    server.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()))
    const started = Date.now()
    while (!output.includes('Mariner Serve:')) {
      if (server.exitCode !== null || Date.now() - started > 30_000)
        throw new Error(`sail serve did not start:\n${output}`)
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }, 300_000)

  afterAll(async () => {
    if (!server || server.exitCode !== null) return
    const exited = new Promise((resolve) => server!.once('exit', resolve))
    server.kill('SIGTERM')
    await exited
  })

  it('names the endpoint in its startup lines, and needs the secret (401 without it); POST only', async () => {
    expect(output).toContain(
      `render: POST ${base}/${RS}/_mariner/render (experimental; Authorization: Bearer SAIL_RENDER_SECRET)`,
    )
    expect(output).not.toContain('SAIL_RENDER_SECRET is not set')
    const islands = [{ app: 'vue-build' }]
    expect((await call({ islands }, {})).status).toBe(401)
    expect((await call({ islands }, { Authorization: 'Bearer wrong' })).status).toBe(401)
    expect((await call({ islands })).status).toBe(200)
    const get = await fetch(`${base}/${RS}/_mariner/render`)
    expect([get.status, get.headers.get('allow')]).toEqual([405, 'POST'])
  })

  it("renders a page view's islands: their HTML, each one's src pinned to its release, the head part", async () => {
    const response = await call({
      islands: [
        { app: 'vue-shop', props: { name: 'A' }, id: 'shop-1' },
        { app: 'vue-build', props: {}, id: 'build-1' },
      ],
      request: page(seeds.live),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8')
    // Runtime cargo: the page is made for its request
    expect(response.headers.get('cache-control')).toBe('no-store')
    const result = (await response.json()) as RenderIslandsResult
    expect(result.cacheControl).toBe('no-store')
    const [shop, built] = result.islands
    expect(shop).toMatchObject({
      app: 'vue-shop',
      id: 'shop-1',
      release: 'r1',
      attributes: { src: `/${RS}/vue-shop/${entryOf('vue-shop', 'r1')}`, ssr: '' },
    })
    expect(shop.html).toContain('runtime cargo A')
    expect(scopeIds(shop.html!)).toHaveLength(1)
    expect(built).toMatchObject({ app: 'vue-build', release: 'r1', attributes: { ssr: '' } })
    expect(built.html).toContain('<li>compass</li><li>lantern</li>')
    // The head: vue-shop's CSS file and its cargo (vue-build's is in its code)
    const css = manifestOf('vue-shop', RS).ssr!.css[0]
    expect(result.head).toContain(`<link rel="stylesheet" href="/${RS}/vue-shop/${css}" data-mariner-css="vue-shop">`)
    expect(embedded(result.head, 'vue-shop')).toEqual({ greeting: 'runtime cargo' })
    expect(result.head).not.toContain('data-app="vue-build"')
    expect(result.cookies).toEqual([])
  })

  it('streams the call as NDJSON: the start line first (the stylesheet and the pinned modules), then the apps', async () => {
    const response = await call(
      {
        islands: [
          { app: 'vue-shop', props: { name: 'A' }, id: 'shop-1' },
          { app: 'react-app', props: {}, id: 'react-1' },
          { app: 'plain-app', props: {}, id: 'plain-1' },
        ],
        request: page(seeds.live),
        nonce: 'n1',
      },
      { Authorization: `Bearer ${SECRET}`, Accept: 'application/x-ndjson' },
    )
    expect(response.status).toBe(200)
    const lines = (await response.text())
      .trimEnd()
      .split('\n')
      .map((line) => JSON.parse(line) as { type: string; head?: string; app?: string; markup?: string })
    expect(lines.map((line) => line.type)).toEqual(['start', 'app', 'app', 'app', 'end'])
    // Each app's CSS file and module (react-app's with the page's cargo flag); nothing for plain-app (not in the dir)
    const css = (app: string) =>
      `<link rel="stylesheet" href="/${RS}/${app}/${manifestOf(app, RS).ssr!.css[0]}" data-mariner-css="${app}" nonce="n1">`
    expect(lines[0]!.head).toBe(
      [
        css('vue-shop'),
        `<link rel="modulepreload" href="/${RS}/vue-shop/${entryOf('vue-shop', 'r1')}" nonce="n1">`,
        css('react-app'),
        `<link rel="modulepreload" href="/${RS}/react-app/${entryOf('react-app', 'r1')}?mariner_cargo=page" nonce="n1">`,
      ].join('\n'),
    )
    const shop = lines.find((line) => line.app === 'vue-shop')!
    expect(shop.head).not.toContain('stylesheet')
    expect(shop.markup).toContain('runtime cargo A')
  })

  it("pins each visitor to a side of a canary: the seed picks the release, its HTML, its module and its cargo's run", async () => {
    const live = await render({
      islands: [{ app: 'react-app', props: { title: 'T' }, id: 'r' }],
      request: page(seeds.live),
    })
    const canary = await render({
      islands: [{ app: 'react-app', props: { title: 'T' }, id: 'r' }],
      request: page(seeds.canary),
    })
    expect(live.islands[0]).toMatchObject({
      release: 'r1',
      attributes: { src: `/${RS}/react-app/${entryOf('react-app', 'r1')}?mariner_cargo=page`, ssr: '' },
    })
    expect(live.islands[0].html).toContain('clicked <!-- -->0')
    expect(canary.islands[0]).toMatchObject({
      release: 'r2',
      attributes: { src: `/${RS}/react-app/${entryOf('react-app', 'r2')}?mariner_cargo=page`, ssr: '' },
    })
    expect(canary.islands[0].html).toContain('tapped <!-- -->0')
    expect(entryOf('react-app', 'r1')).not.toBe(entryOf('react-app', 'r2'))
    // The island's useId has its id in it
    expect(live.islands[0].html).toMatch(/<input id="_r-r-/)
    for (const result of [live, canary]) {
      expect(result.cacheControl).toBe('no-store')
      expect(result.cookies).toEqual([])
      expect(embedded(result.head, 'react-app')).toMatchObject({ greeting: 'inline cargo', run: expect.any(Number) })
    }

    // No seed yet: one drawn for the visitor (its cookie for the page), and the page view's next call keeps its side
    const first = await render({ islands: [{ app: 'react-app', id: 'a' }], request: page() })
    expect(first.cookies).toEqual([
      expect.stringMatching(/^mariner_seed=[\w-]+; Max-Age=\d+; Path=\/; SameSite=Lax; HttpOnly; Secure$/),
    ])
    const next = await render({ islands: [{ app: 'react-app', id: 'b' }], request: page(), context: first.context })
    expect(next.islands[0].release).toBe(first.islands[0].release)
    expect(next.head).toBe('')
    expect(next.cookies).toEqual([])
  })

  it("renders one call per app as one call for the page, byte for byte; the backend's seed gives one cookie", async () => {
    const islands = [
      { app: 'vue-shop', props: { name: 'A' }, id: 'shop-1' },
      { app: 'react-app', props: { title: 'T' }, id: 'r-1' },
      { app: 'vue-build', props: {}, id: 'build-1' },
      { app: 'vue-shop', props: { name: 'B' }, id: 'shop-2' },
    ]
    // A first visit (no cookie): the backend drew a seed on react-app's canary side, for every call of the page view
    const body = { request: page(), seed: seeds.canary, nonce: 'n-1' }
    const whole = await render({ islands, ...body })
    const apps = ['vue-shop', 'react-app', 'vue-build']
    const parts = await Promise.all(
      apps.map((app) => render({ islands: islands.filter((island) => island.app === app), ...body })),
    )
    const byId = (results: RenderIslandsResult[]) =>
      Object.fromEntries(results.flatMap((result) => result.islands).map(({ ms: _, ...island }) => [island.id, island]))
    expect(byId(parts)).toEqual(byId([whole]))
    expect(Object.keys(byId([whole]))).toHaveLength(4)
    // The heads joined in the page's app order (react-app's cargo counts its runs: each call runs it once)
    const runs = (text: string) => text.replace(/"run":\d+/g, '"run":0')
    expect(
      runs(
        parts
          .map((part) => part.head)
          .filter(Boolean)
          .join('\n'),
      ),
    ).toBe(runs(whole.head))
    expect(whole.head).toContain('nonce="n-1"')
    expect(whole.islands[1]).toMatchObject({ app: 'react-app', release: 'r2' })
    // The seed's cookie, from the one call whose canary took it; the page's Cache-Control the strictest of the calls'
    const cookie = expect.stringMatching(new RegExp(`^mariner_seed=${seeds.canary}; Max-Age=\\d+; Path=/;`))
    expect(whole.cookies).toEqual([cookie])
    expect(parts.map((part) => part.cookies)).toEqual([[], [cookie], []])
    expect(parts.map((part) => part.cacheControl)).toEqual(['no-store', 'no-store', 'no-cache'])
    expect(whole.cacheControl).toBe('no-store')

    // The page view's next call carries the three tokens: its releases and cargo, no head part again, no cookie
    const next = await render({ islands, request: page(), context: parts.map((part) => part.context) })
    expect(next.islands.map((island) => island.release)).toEqual(['r1', 'r2', 'r1', 'r1'])
    expect(next.head).not.toContain('data-mariner="cargo"')
    expect(next.head).not.toContain('rel="stylesheet"')
    expect(next.cookies).toEqual([])
  })

  it("an inline app's pinned src runs no second cargo: the page embeds the view's run", async () => {
    const result = await render({ islands: [{ app: 'react-app', id: 'r' }], request: page(seeds.live) })
    const run = embedded(result.head, 'react-app').run as number
    const pinned = await fetch(`${base}${result.islands[0].attributes.src}`, {
      headers: { cookie: `mariner_seed=${seeds.live}` },
    })
    expect(pinned.status).toBe(200)
    expect(pinned.headers.get('cache-control')).toBe('no-store')
    expect((await pinned.text()).startsWith('const __MARINER_CARGO__=null;')).toBe(true)
    // The module without the flag runs the cargo: the next run, so fetching the pinned one ran none
    const plain = await (
      await fetch(`${base}/${RS}/react-app/navigator.js`, { headers: { cookie: `mariner_seed=${seeds.live}` } })
    ).text()
    expect(JSON.parse(/^const __MARINER_CARGO__=(.*?);\n/.exec(plain)![1])).toMatchObject({ run: run + 1 })
  })

  it("renders the preview pages' ssr islands with the server modules: pinned, hydrating, the panel's states", async () => {
    const shop = await fetch(`${base}/${RS}/_preview/vue-shop`)
    expect(shop.status).toBe(200)
    const html = await shop.text()
    expect(html).toMatch(
      new RegExp(
        `<mariner-island id="mariner-preview-vue-shop-1" name="vue-shop" data-mariner-preview="vue-shop" src="/${RS}/vue-shop/${entryOf('vue-shop', 'r1')}" ssr><div class="shop" data-v-`,
      ),
    )
    expect(html).toContain('runtime cargo')
    const head = html.slice(0, html.indexOf('</head>'))
    expect(head).toContain(`data-mariner-css="vue-shop"`)
    expect(embedded(head, 'vue-shop')).toEqual({ greeting: 'runtime cargo' })
    expect(panelConfig(html).ssr).toEqual({
      on: true,
      apps: ['vue-shop'],
      renders: { 'mariner-preview-vue-shop-1': { ms: expect.any(Number) } },
    })

    // ?ssr=0: in the browser only, as in sail dev
    const off = await (await fetch(`${base}/${RS}/_preview/vue-shop?ssr=0`)).text()
    expect(off).not.toContain(' ssr>')
    expect(off).toContain('<p>Loading vue-shop…</p>')
    expect(panelConfig(off).ssr).toEqual({ on: false, apps: ['vue-shop'], renders: {} })

    // react-app's canary: a visitor without a seed gets one with the page, the island its side's module
    const react = await fetch(`${base}/${RS}/_preview/react-app`)
    const cookie = react.headers.getSetCookie()
    expect(cookie).toEqual([
      expect.stringMatching(/^mariner_seed=[\w-]+; Max-Age=\d+; Path=\/; SameSite=Lax; HttpOnly$/),
    ])
    const seed = /^mariner_seed=([\w-]+);/.exec(cookie[0])![1]
    const side = canaryBucket(seed, 'react-app') < 50 ? 'r2' : 'r1'
    expect(await react.text()).toContain(`src="/${RS}/react-app/${entryOf('react-app', side)}?mariner_cargo=page" ssr>`)
  })
})

describe('the render cache (ssr: { cache })', () => {
  it("records the app's policy in its manifest and release, which the render service keeps its renders by", () => {
    const policy = { maxAge: 30, vary: { headers: ['accept-language'], cookies: ['region'] } }
    expect(manifestOf('cache-ssr').ssr?.cache).toEqual(policy)
    expect(recordOf('cache-ssr', 'v1').manifest.ssr?.cache).toEqual(policy)
    expect(manifestOf('vue-shop').ssr).not.toHaveProperty('cache')
  })

  it('replays a kept render for the same inputs: the request narrowed to the origin and the parts it varies on', () => {
    const result = spawnSync(
      process.execPath,
      [
        path.join(workspace, 'cached.mjs'),
        pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href,
        path.join(workspace, 'dist'),
      ],
      { cwd: workspace, encoding: 'utf-8', timeout: 60_000, env: ENV },
    )
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
    const { results, renders, stats } = JSON.parse(result.stdout) as {
      results: RenderIslandsResult[]
      renders: number
      stats: { hits: number; misses: number; entries: number }
    }
    const islands = results.map((one) => one.islands[0]!)
    expect(islands.map((island) => island.cached ?? false)).toEqual([false, true, false, false])
    // The render saw the origin, its vary header and cookie: no path, no other header or cookie
    expect(islands[0]!.html).toBe('<p>T kept https://shop.example/ | accept-language,de | cookie,region=eu</p>')
    expect(islands[1]!.html).toBe(islands[0]!.html)
    expect(results[1]!.head).toBe(results[0]!.head)
    expect(results[1]!.head).toContain('<meta name="cache-ssr">')
    expect(islands[1]!.attributes).toEqual(islands[0]!.attributes)
    expect(islands[2]!.html).toContain('accept-language,fr')
    // cache: false: rendered with the whole request, never looked up
    expect(islands[3]!.html).toContain('https://shop.example/products/1?x=1')
    expect(islands[3]!.html).toContain('session=s1')
    expect(renders).toBe(3)
    expect(stats).toMatchObject({ hits: 1, misses: 2, entries: 2 })
  })
})

describe('releases, the link step and servers', () => {
  it('keeps the server module and the CSS file in each release; rollback puts them back', () => {
    const v1 = manifestOf('vue-shop')
    expect(recordOf('vue-shop', 'v1').manifest).toMatchObject({ ssr: v1.ssr })
    write('vue-shop/src/App.vue', VUE_SHOP('pressed'))
    build(['-n', 'vue-shop', '--rootBase', ROOT_BASE, '--release', 'v2'])
    const v2 = manifestOf('vue-shop')
    expect(v2.ssr!.server).not.toBe(v1.ssr!.server)
    for (const file of [v1.ssr!.server, ...v1.ssr!.css, v2.ssr!.server, ...v2.ssr!.css]) {
      expect(exists(`vue-shop/${file}`), file).toBe(true)
    }
    expect(recordOf('vue-shop', 'v2').manifest.ssr).toEqual(v2.ssr)

    const rollback = sail(['rollback', 'vue-shop', 'v1', '--rootBase', ROOT_BASE])
    expect(rollback.status, `${rollback.stdout}\n${rollback.stderr}`).toBe(0)
    expect(manifestOf('vue-shop').ssr).toEqual(v1.ssr)
  })

  it('leaves the server modules alone in the link step: no shared package to pin', () => {
    const before = Object.fromEntries(SSR_APPS.map((app) => [app, fs.readFileSync(serverFile(app), 'utf-8')]))
    const linked = sail(['link', '--rootBase', ROOT_BASE])
    expect(linked.status, `${linked.stdout}\n${linked.stderr}`).toBe(0)
    for (const app of SSR_APPS) expect(fs.readFileSync(serverFile(app), 'utf-8'), app).toBe(before[app])
  })

  it('answers 404 for the server modules and their maps (sail serve, createMarinerHandler); serves the CSS file', async () => {
    const { createMarinerHandler } = (await import(pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href)) as {
      createMarinerHandler: (options: MarinerHandlerOptions) => MarinerHandler
    }
    const handler = createMarinerHandler({ dist: path.join(workspace, 'dist'), rootBase: ROOT_BASE })
    const get = (file: string) => handler(new Request(`http://localhost/${ROOT_BASE}/${file}`))
    try {
      const v2 = recordOf('vue-shop', 'v2').manifest.ssr!.server
      for (const file of [
        ...SSR_APPS.map((app) => `${app}/${manifestOf(app).ssr!.server}`),
        `vue-shop/${manifestOf('vue-shop').ssr!.server}.map`,
        `vue-shop/${v2}`,
        `fleet-ssr/${manifestOf('fleet-ssr').ssr!.server}`,
      ]) {
        expect((await get(file)).status, file).toBe(404)
      }
      const css = await get(`vue-shop/${manifestOf('vue-shop').ssr!.css[0]}`)
      expect(css.status).toBe(200)
      expect(css.headers.get('cache-control')).toContain('immutable')
      expect((await get('vue-shop/navigator.js')).status).toBe(200)
    } finally {
      handler.close()
    }
  })

  it("prunes a release's server module, its map and CSS file with it", () => {
    const v1 = recordOf('vue-shop', 'v1').manifest.ssr!
    const promoted = sail(['promote', 'vue-shop', 'v2', '--rootBase', ROOT_BASE])
    expect(promoted.status, `${promoted.stdout}\n${promoted.stderr}`).toBe(0)
    const live = manifestOf('vue-shop').ssr!
    expect(live).toEqual(recordOf('vue-shop', 'v2').manifest.ssr)

    const pruned = sail(['link', '--prune', '--keep', '1', '--grace', '0', '--rootBase', ROOT_BASE])
    expect(pruned.status, `${pruned.stdout}\n${pruned.stderr}`).toBe(0)
    expect(exists('_releases/vue-shop/v1/release.json')).toBe(false)
    const kept = [live.server, `${live.server}.map`, ...live.css]
    for (const file of [v1.server, `${v1.server}.map`, ...v1.css].filter((file) => !kept.includes(file))) {
      expect(exists(`vue-shop/${file}`), file).toBe(false)
    }
    for (const file of kept) expect(exists(`vue-shop/${file}`), file).toBe(true)
    // The other apps' only release is live: kept, with their server modules
    for (const app of ['vue-build', 'react-app']) expect(fs.existsSync(serverFile(app)), app).toBe(true)
  })
})
