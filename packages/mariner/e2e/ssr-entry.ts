/**
 * E2E helper for ssr.e2e.ts and ssr-dev.e2e.ts (server rendering, experimental): a workspace of its own (in the system's
 * temp dir) with seven apps built with `ssr: true`: `vue-shop` (Vue, runtime cargo counting its runs, an image, scoped
 * CSS, a counter), `react-app` (React, inline cargo counting its runs, Suspense, useId, CSS, a counter; it renders
 * `browser` where the server renders `server` on a page whose query names `mismatch`; its props' `later` a Suspense
 * part that many ms slow on the server), `plain-ssr` (no framework: its
 * own `render` with `escapeHtml` and `hydrate`, runtime cargo counting its runs, CSS, a counter, a `delay` prop holding
 * its render), `preact-ssr` (Preact: runtime cargo counting its runs, useId, CSS, a counter, a beacon of its own read
 * with the Preact binding; `preact-lamp`, client-only, its second Preact app in `sail dev`), `svelte-ssr` (Svelte:
 * runtime cargo counting its runs, `$props.id()`, scoped CSS, a counter, a beacon of its own read with the Svelte
 * binding; `svelte-lantern`, client-only, its second Svelte app in `sail dev`), `solid-ssr` (Solid 2: runtime cargo
 * counting its runs, `createUniqueId()`, CSS, a counter, a beacon of its own read with the Solid binding; `solid-lamp`,
 * client-only, its second Solid app in `sail dev`), `lit-ssr` (Lit: runtime cargo counting its runs, its styles in its
 * shadow root, a counter, a beacon of its own read with the Lit binding; `lit-lamp`, client-only, its second Lit app in
 * `sail dev`), `vue-broken` (Vue,
 * throws on the server), `canary-app` (React, runtime cargo: built as release v1, then v2 with another text, code and cargo, a 50%
 * canary), `page-ssr` and `build-ssr` (no framework, the cargo's `user` in a paragraph, its browser reading marked: cargo
 * mode page with a sample `cargo.js` counting its runs, which builds leave out; build cargo), and three routed apps (Helm on the server, step 5): `vue-routes` (Vue, vue-router on `createHelmHistory()` at
 * module scope, `/` and `/item/:id`, runtime cargo, the persisted `e2e:basket` and `e2e:stock` written from the cargo
 * while rendering), `react-routes` (React Router on `createHelmRouter`, `/orders`, `/orders/:id` with a loader counting
 * its runs (order 404 thrown and caught by the route's `ErrorBoundary`), `/invoices/:id` a `lazy` route (`import()`),
 * `gone` redirecting, a `HelmLink` to `vue-routes:item`) and `plain-routes` (React, `defineRoutes` with a
 * loader counting its runs, reading `e2e:basket` and `useHelm('react-routes:order')`); `tanstack-routes` (TanStack
 * Router for React on `createHelmRouter`, code-based routes: `/tasks` and `/tasks/$id` with loaders counting their runs
 * (task 404's loader throws: the route's error component), `/gone` redirecting in its `beforeLoad`); for the mixed page, `tide-reader`
 * (React, `ssr`: reads `e2e:tide` and links `client-app:chart`) and `client-app`, built without `ssr` (no framework,
 * runtime cargo, defines `e2e:tide` with the literal initial `calm` and sets it to `rising` once mounted, `defineRoutes`
 * `chart: '/chart/:id'`, its `update` showing the new label); for the nested page, three `ssr` holders of an island of
 * client-app (islands inside an app, client-only): `vue-holder` (Vue, `MarinerIsland` from the adapter), `react-holder`
 * (React, the same) and `plain-holder` (no framework, `islandHtml`, its `update` setting the island's `props`), each with
 * a counter and the inner island's label from its own props. Built with the built CLI into
 * `dist/e2e-ssr` (`--release v1`), served by sail serve's server on port 4901.
 * On port 4902 it answers the test pages, their islands rendered by the render service over that dir
 * (`createMarinerRenderer`, origin 4901: one `renderIslands` call per page view, the islands' pinned `src` and `ssr`,
 * the head part, the page's `Cache-Control` and the seed cookie):
 *
 * - `/ssr`: vue-shop and react-app server-rendered;
 * - `/client`: the same apps as client-only islands (no links, no embedded cargo);
 * - `/mismatch`: react-app rendered with other props than its island's;
 * - `/plain`: two islands of plain-ssr (one title to escape);
 * - `/preact`: two islands of preact-ssr;
 * - `/svelte`: two islands of svelte-ssr;
 * - `/solid`: two islands of solid-ssr;
 * - `/lit`: two islands of lit-ssr;
 * - `/cargo`: page-ssr, vue-shop and build-ssr in one call that gives each its cargo (`CALL_CARGO`): page-ssr's and
 *   vue-shop's taken in place of a run, build-ssr's refused (it mounts in the browser with its own);
 * - `/mixed`: rendered and client-only islands on one page, as Laravel's middleware sends them (only the rendered ones
 *   in the call): vue-shop rendered, client-app and a second vue-shop island client-only, tide-reader rendered;
 *   `?calls=app` one call per app; `?ask-client` puts client-app's island in the call too (no server module: it falls
 *   back alone);
 * - `/nested`: the three holders rendered, each holding a client-only island of client-app (`inner-vue`, `inner-react`,
 *   `inner-plain`) with its fallback in the server's HTML; `?trusted` the Vue and React holders client-only (the
 *   frameworks create the islands inside them in the browser) under a CSP with Trusted Types;
 * - `/canary` (`?seed=` sends that canary seed, else the page's cookies): canary-app, v1 or v2 by the seed;
 * - `/context`: one page view in two calls, the second with the first's `context` (vue-shop, then vue-shop and
 *   react-app);
 * - `/routed/…` (page base `/routed`): the three routed apps at that URL (`?calls=2`: one page view in two calls,
 *   react-routes and plain-routes in both, the second with the first's `context`);
 * - `/tanstack/…` (page base `/tanstack`): tanstack-routes at that URL (`?calls=2`: one page view in two calls, an
 *   island in each, the second with the first's `context`);
 * - `?calls=app` on `/ssr`, `/canary` (with vue-shop and react-app), `/mixed` and `/routed/…`: one call per microfrontend, in
 *   parallel, merged as the Laravel package merges them (the backend's seed for a visitor without one);
 * - `/stream` (vue-shop and react-app) and `/routed/…?stream=1`: streamed pages (step 6): one call of the render
 *   endpoint on 4901 (`sail serve --render`, with a secret) streamed as NDJSON with the page view's seed, the island
 *   runtime loaded `async`; the start line's head written before `</head>` when it comes within 1 s (else where the
 *   stream is); in any order (default), the islands sent at once with `stream` and a fallback, each line's `markup`
 *   appended as it comes; `?order=in`, each island written in place (`inOrderMarkup`) once its app's line came, the page
 *   held meanwhile. `?slow={app}` holds that app's line `delay` ms (default 1500), `?missing={app}` asks nothing for it
 *   (its islands keep their fallback), `?broken` adds a vue-broken island between the two, `?csp` answers with a strict
 *   CSP (a nonce, Trusted Types), `?grid` puts the islands in a three-column grid (`main#islands`); `window.swaps` records each island's result arriving (in order: the island complete,
 *   its marker parsed), swapped in (with its first element's color, the node marked) or none by the end, and whether
 *   Lighthouse ran when it arrived; `script#stream-timing` when the start line and each app's line came (ms after the
 *   call began);
 * - `/page-endpoint` (`?broken` adds vue-broken between): vue-shop and react-app as a backend's template writes them,
 *   the page posted whole to the page endpoint on 4901 (its secret) and sent as its answer says, as the per-language
 *   packages' middleware does (`script#page-answer`: the answer without its HTML); `?pipe=buffered|in-order|any-order`
 *   pipes it (the page raw, the metadata as headers) and copies the answer to the browser as it arrives, its
 *   `Cache-Control`, `Vary`, cookies and `Mariner-Island-Errors` with it;
 * - `/runs`: JSON, how many times vue-shop's, react-app's, plain-ssr's, page-ssr's, preact-ssr's, svelte-ssr's, solid-ssr's and lit-ssr's cargo and
 *   react-routes', plain-routes' and tanstack-routes' loaders ran in this process (the renderer's runs and sail serve's alike).
 *
 * Each page records `mariner:error`, `mariner-island:error` and `mariner-island:mount` (`window.events`) and, before
 * the island runtime runs, the first node of each island (`window.serverNodes`); `script#render-calls` holds each
 * call's result without the HTML. `sail dev` (the built CLI) runs vue-shop, react-app, vue-broken, the routed apps,
 * the two Preact apps, the two Svelte apps, the two Solid apps and the two Lit apps from the workspace on port 4903, for its preview pages and its render
 * endpoint. SIGTERM
 * (playwright.config.ts) stops the servers and removes the workspace.
 */
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { RenderedApp, RenderedIsland, RenderIslandsResult, RenderRequestInfo } from '../src/server/render/call'
import { inOrderMarkup } from '../src/server/render/page'
import type { PageAnswer } from '../src/server/proxy/page-endpoint'
import { createMarinerRenderer } from '../src/server/render/renderer'
import { newSeed, SEED_COOKIE, SEED_MAX_AGE } from '../src/server/releases/choice'
import { createServeServer } from '../src/server/serve'
import { RENDER_SECRET, SSR_E2E } from './ssr-workspace'

const monorepoRoot = path.resolve(import.meta.dirname, '../../..')
const pkgDir = path.join(monorepoRoot, 'packages/mariner')
const cli = path.join(pkgDir, 'bin/index.mjs')
const { workspace, rootBase, port, pages, dev } = SSR_E2E
const ORIGIN = `http://localhost:${port}`
const BASE = `${ORIGIN}/${rootBase}`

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
// Each app's sail dev Vite server optimizes its dependencies into its own cacheDir (node_modules/.vite in its folder,
// set in its config): the workspace's one would be shared by the apps' servers, each overwriting the others'
write('package.json', '{ "name": "ssr-e2e", "private": true, "type": "module" }\n')
link('mariner-fe', pkgDir)
for (const name of ['vue', 'react', 'react-dom', 'vue-router', 'react-router', '@tanstack/react-router'])
  link(name, path.join(pkgDir, 'node_modules', name))
link('@vitejs/plugin-vue', path.join(monorepoRoot, 'playground/app1/node_modules/@vitejs/plugin-vue'))
link('@vitejs/plugin-react', path.join(monorepoRoot, 'playground/app3/node_modules/@vitejs/plugin-react'))
// Preact's app (preact-ssr): the package's own installs (devDependencies)
for (const name of ['preact', 'preact-render-to-string', '@preact/preset-vite', '@babel/core'])
  link(name, path.join(pkgDir, 'node_modules', name))
// Svelte's apps (svelte-ssr, svelte-lantern): the package's own installs too
for (const name of ['svelte', '@sveltejs/vite-plugin-svelte']) link(name, path.join(pkgDir, 'node_modules', name))
// Solid's apps (solid-ssr, solid-lamp): the package's own installs too
for (const name of ['solid-js', '@solidjs/web', '@solidjs/vite-plugin'])
  link(name, path.join(pkgDir, 'node_modules', name))
// Lit's apps (lit-ssr, lit-lamp): the package's own installs too (no Vite plugin)
for (const name of ['lit', '@lit-labs/ssr', '@lit-labs/ssr-client']) link(name, path.join(pkgDir, 'node_modules', name))

write(
  'vue-shop/mariner.config.js',
  `import vue from '@vitejs/plugin-vue'
export default { mariner: 'vue-shop', ssr: true, cargo: { mode: 'runtime' }, plugins: [vue()], build: { assetsInlineLimit: 0 }, cacheDir: 'node_modules/.vite' }
`,
)
write(
  'vue-shop/navigator.ts',
  `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './App.vue'
export const navigator = createVueNavigator(App, { name: 'vue-shop' })
`,
)
write(
  'vue-shop/App.vue',
  `<script setup lang="ts">
import { ref } from 'vue'
import { useCargo } from 'mariner-fe/navigator'
import logo from './logo.svg'
const props = defineProps<{ name?: string }>()
const cargo = useCargo<{ greeting: string; run?: number } | null>()
const count = ref(0)
</script>
<template>
  <div class="shop">
    <img :src="logo" alt="logo" width="10" height="10" />
    <p class="greeting">{{ cargo?.greeting ?? 'no cargo' }} {{ props.name }}</p>
    <p class="run">run {{ cargo?.run }}</p>
    <button type="button" @click="count++">clicked {{ count }}</button>
  </div>
</template>
<style scoped>
.shop { color: rgb(1, 2, 3); }
</style>
`,
)
write(
  'vue-shop/logo.svg',
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>\n',
)
// Its runs, counted in the process that runs it (sail dev's, sail serve's): a page view runs it once
write(
  'vue-shop/cargo.ts',
  `const runs = globalThis as { __vueShopRuns?: number }
export const cargo = () => ({ greeting: 'runtime cargo', run: (runs.__vueShopRuns = (runs.__vueShopRuns ?? 0) + 1) })
`,
)

write(
  'react-app/mariner.config.js',
  `import react from '@vitejs/plugin-react'
export default { mariner: 'react-app', ssr: true, cargo: { mode: 'inline' }, plugins: [react()], cacheDir: 'node_modules/.vite' }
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
const Later = ({ value }: { value: Promise<string> }) => <span className="later">{use(value)}</span>

/** A part as slow as the props say (later: ms; its HTML in parts on a page written in order); the browser's at once */
const slowPart = (ms: number): Promise<string> =>
  typeof window === 'undefined'
    ? new Promise((resolve) => setTimeout(() => resolve('resolved later'), ms))
    : Object.assign(Promise.resolve('resolved later'), { status: 'fulfilled', value: 'resolved later' })

const App = (props: { title?: string; later?: number }) => {
  const id = useId()
  const cargo = useCargo<{ greeting: string } | null>()
  const [count, setCount] = useState(0)
  const [part] = useState(() => (props.later === undefined ? later : slowPart(props.later)))
  // A mismatch on purpose: the server has no location, a page whose query names mismatch renders 'browser'
  const where = typeof location !== 'undefined' && location.search.includes('mismatch') ? 'browser' : 'server'
  return (
    <div className="react-box">
      <i className="where">{where}</i>
      <label htmlFor={id}>{props.title} {cargo?.greeting ?? 'no cargo'}</label>
      <input id={id} />
      <Suspense fallback={<span>loading</span>}><Later value={part} /></Suspense>
      <button type="button" onClick={() => setCount(count + 1)}>clicked {count}</button>
    </div>
  )
}
export default App
`,
)
write('react-app/style.css', '.react-box { color: rgb(4, 5, 6); }\n')
// Its runs, counted as vue-shop's: the page's module (`?mariner_cargo=page`) runs it no second time
write(
  'react-app/cargo.ts',
  `const runs = globalThis as { __reactAppRuns?: number }
export const cargo = () => ({ greeting: 'inline cargo', run: (runs.__reactAppRuns = (runs.__reactAppRuns ?? 0) + 1) })
`,
)

// No framework: its HTML a string on the server (every value escaped), the same nodes built by mount, hydrate wiring
// the server's nodes without rendering them again
write(
  'plain-ssr/mariner.config.js',
  "export default { mariner: 'plain-ssr', ssr: true, cargo: { mode: 'runtime' }, cacheDir: 'node_modules/.vite' }\n",
)
write(
  'plain-ssr/navigator.js',
  `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'
import './plain.css'

const note = (cargo) => (cargo ? cargo.note + ' run ' + cargo.run : 'no cargo')

/** On the server: the HTML as a string */
const html = (props) =>
  '<section class="plain-ssr">' +
  '<h2>' + escapeHtml(props.title ?? 'plain') + '</h2>' +
  '<p class="note">' + escapeHtml(note(useCargo())) + '</p>' +
  '<button type="button">count 0</button>' +
  '</section>'

/** In the browser, on mount's nodes or the server's: the button counts, update shows the title */
const attach = (element) => {
  const title = element.querySelector('h2')
  const button = element.querySelector('button')
  let count = 0
  button.addEventListener('click', () => (button.textContent = 'count ' + ++count))
  return {
    update: (next) => (title.textContent = next.title ?? 'plain'),
    unmount: () => element.replaceChildren(),
  }
}

export const navigator = defineNavigator({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    const section = document.createElement('section')
    section.className = 'plain-ssr'
    const paragraph = document.createElement('p')
    paragraph.className = 'note'
    paragraph.textContent = note(useCargo())
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = 'count 0'
    section.append(document.createElement('h2'), paragraph, button)
    element.replaceChildren(section)
    const app = attach(element)
    app.update(props)
    return app
  },
  render: async (props = {}) => {
    // A slow microfrontend on purpose (proxy.e2e.ts, a page in any order): its result comes after the others'
    if (props.delay) await new Promise((resolve) => setTimeout(resolve, props.delay))
    return { html: html(props) }
  },
  hydrate: (target) => attach(resolveTarget(target)),
})
`,
)
write('plain-ssr/plain.css', '.plain-ssr { color: rgb(7, 8, 9); }\n')
write(
  'plain-ssr/cargo.js',
  `export const cargo = () => ({ note: 'plain <cargo> & co', run: (globalThis.__plainSsrRuns = (globalThis.__plainSsrRuns ?? 0) + 1) })
`,
)

// Preact: runtime cargo counting its runs, useId, a CSS file, a counter, and a beacon of its own read with the Preact
// binding (the render reads its initial value; the button sets it): hydrated where the server rendered it
write(
  'preact-ssr/mariner.config.js',
  `import preact from '@preact/preset-vite'
export default { mariner: 'preact-ssr', ssr: true, cargo: { mode: 'runtime' }, plugins: [preact()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'preact-ssr/tsconfig.json',
  JSON.stringify({
    compilerOptions: {
      jsx: 'react-jsx',
      jsxImportSource: 'preact',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
    },
  }),
)
write(
  'preact-ssr/navigator.ts',
  `import { createPreactNavigator } from 'mariner-fe/navigator/preact'
import { App } from './App'
export const navigator = createPreactNavigator(App, { name: 'preact-ssr' })
`,
)
write(
  'preact-ssr/glow.ts',
  `import { defineBeacon } from 'mariner-fe/lighthouse'
export const glow = defineBeacon('e2e:glow', { initial: 'dim', owner: 'preact-ssr' })
`,
)
write(
  'preact-ssr/App.tsx',
  `import { useId, useState } from 'preact/hooks'
import { useCargo } from 'mariner-fe/navigator'
import { useLighthouse } from 'mariner-fe/lighthouse/preact'
import { glow } from './glow'
import './preact.css'

export function App(props: { title?: string }) {
  const id = useId()
  const cargo = useCargo<{ greeting: string; run: number } | null>()
  const [count, setCount] = useState(0)
  const light = useLighthouse('e2e:glow') as string
  return (
    <section class="preact-ssr">
      <label for={id}>{props.title}</label>
      <input id={id} />
      <p class="cargo">{cargo ? \`\${cargo.greeting} run \${cargo.run}\` : 'no cargo'}</p>
      <p class="glow">{light}</p>
      <button type="button" class="count" onClick={() => setCount(count + 1)}>count {count}</button>
      <button type="button" class="light" onClick={() => glow.set('bright')}>light</button>
    </section>
  )
}
`,
)
write('preact-ssr/preact.css', '.preact-ssr { color: rgb(10, 11, 12); }\n')
write(
  'preact-ssr/cargo.ts',
  `const runs = globalThis as { __preactSsrRuns?: number }
export const cargo = () => ({ greeting: 'preact cargo', run: (runs.__preactSsrRuns = (runs.__preactSsrRuns ?? 0) + 1) })
`,
)

// A second Preact app, client-only (no ssr, no cargo), with its own Preact: in sail dev, two Vite servers' prefresh on
// one preview page (each app's hot updates on a global of its own)
write(
  'preact-lamp/mariner.config.js',
  `import preact from '@preact/preset-vite'
export default { mariner: 'preact-lamp', plugins: [preact()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'preact-lamp/tsconfig.json',
  JSON.stringify({
    compilerOptions: {
      jsx: 'react-jsx',
      jsxImportSource: 'preact',
      module: 'ESNext',
      moduleResolution: 'Bundler',
      strict: true,
    },
  }),
)
write(
  'preact-lamp/navigator.ts',
  `import { createPreactNavigator } from 'mariner-fe/navigator/preact'
import { Lamp } from './Lamp'
export const navigator = createPreactNavigator(Lamp, { name: 'preact-lamp' })
`,
)
write(
  'preact-lamp/Lamp.tsx',
  `import { useState } from 'preact/hooks'

export function Lamp() {
  const [count, setCount] = useState(0)
  return (
    <section class="preact-lamp">
      <button type="button" class="count" onClick={() => setCount(count + 1)}>count {count}</button>
    </section>
  )
}
`,
)

// Svelte: runtime cargo counting its runs, `$props.id()`, scoped CSS (the CSS file), a counter, and a beacon of its own
// read with the Svelte binding (the render reads its initial value; the button sets it): hydrated where the server
// rendered it
write(
  'svelte-ssr/mariner.config.js',
  `import { svelte } from '@sveltejs/vite-plugin-svelte'
export default { mariner: 'svelte-ssr', ssr: true, cargo: { mode: 'runtime' }, plugins: [svelte()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'svelte-ssr/navigator.ts',
  `import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import App from './App.svelte'
export const navigator = createSvelteNavigator(App, { name: 'svelte-ssr' })
`,
)
write(
  'svelte-ssr/spark.ts',
  `import { defineBeacon } from 'mariner-fe/lighthouse'
export const spark = defineBeacon('e2e:spark', { initial: 'dim', owner: 'svelte-ssr' })
`,
)
write(
  'svelte-ssr/App.svelte',
  `<script lang="ts">
  import { useCargo } from 'mariner-fe/navigator'
  import { useLighthouse } from 'mariner-fe/lighthouse/svelte'
  import { spark } from './spark'

  let { title = 'Svelte' }: { title?: string } = $props()
  const id = $props.id()
  const cargo = useCargo<{ greeting: string; run: number } | null>()
  const light = useLighthouse<string>('e2e:spark')
  let count = $state(0)
</script>

<section class="svelte-ssr">
  <label for={id}>{title}</label>
  <input {id} />
  <p class="cargo">{cargo ? \`\${cargo.greeting} run \${cargo.run}\` : 'no cargo'}</p>
  <p class="spark">{light.current}</p>
  <button type="button" class="count" onclick={() => count++}>count {count}</button>
  <button type="button" class="light" onclick={() => spark.set('bright')}>light</button>
</section>

<style>
  section {
    color: rgb(13, 14, 15);
  }
</style>
`,
)
write(
  'svelte-ssr/cargo.ts',
  `const runs = globalThis as { __svelteSsrRuns?: number }
export const cargo = () => ({ greeting: 'svelte cargo', run: (runs.__svelteSsrRuns = (runs.__svelteSsrRuns ?? 0) + 1) })
`,
)

// A second Svelte app, client-only (no ssr, no cargo), with its own Svelte: in sail dev, two Vite servers' hot updates
// on one preview page
write(
  'svelte-lantern/mariner.config.js',
  `import { svelte } from '@sveltejs/vite-plugin-svelte'
export default { mariner: 'svelte-lantern', plugins: [svelte()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'svelte-lantern/navigator.ts',
  `import { createSvelteNavigator } from 'mariner-fe/navigator/svelte'
import Lantern from './Lantern.svelte'
export const navigator = createSvelteNavigator(Lantern, { name: 'svelte-lantern' })
`,
)
write(
  'svelte-lantern/Lantern.svelte',
  `<script lang="ts">
  let count = $state(0)
</script>

<section class="svelte-lantern">
  <button type="button" class="count" onclick={() => count++}>count {count}</button>
</section>
`,
)

// Solid 2: runtime cargo counting its runs, `createUniqueId()`, CSS (the CSS file), a counter, and a beacon of its own
// read with the Solid binding (the render reads its initial value; the button sets it): hydrated where the server
// rendered it. Its plugin with `ssr: true`: hydratable components, and the server's
const SOLID_TSCONFIG = JSON.stringify({
  compilerOptions: {
    jsx: 'preserve',
    jsxImportSource: '@solidjs/web',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    strict: true,
  },
})
write(
  'solid-ssr/mariner.config.js',
  `import solid from '@solidjs/vite-plugin'
export default { mariner: 'solid-ssr', ssr: true, cargo: { mode: 'runtime' }, plugins: [solid({ ssr: true })], cacheDir: 'node_modules/.vite' }
`,
)
write('solid-ssr/tsconfig.json', SOLID_TSCONFIG)
write(
  'solid-ssr/navigator.ts',
  `import { createSolidNavigator } from 'mariner-fe/navigator/solid'
import { App } from './App'
export const navigator = createSolidNavigator(App, { name: 'solid-ssr' })
`,
)
write(
  'solid-ssr/flame.ts',
  `import { defineBeacon } from 'mariner-fe/lighthouse'
export const flame = defineBeacon('e2e:flame', { initial: 'low', owner: 'solid-ssr' })
`,
)
write(
  'solid-ssr/App.tsx',
  `import { createSignal, createUniqueId } from 'solid-js'
import { useCargo } from 'mariner-fe/navigator'
import { useLighthouse } from 'mariner-fe/lighthouse/solid'
import { flame } from './flame'
import './solid.css'

export function App(props: { title?: string }) {
  const id = createUniqueId()
  const cargo = useCargo<{ greeting: string; run: number } | null>()
  const level = useLighthouse<string>('e2e:flame')
  const [count, setCount] = createSignal(0)
  return (
    <section class="solid-ssr">
      <label for={id}>{props.title ?? 'Solid'}</label>
      <input id={id} />
      <p class="cargo">{cargo ? \`\${cargo.greeting} run \${cargo.run}\` : 'no cargo'}</p>
      <p class="flame">{level()}</p>
      <button type="button" class="count" onClick={() => setCount(count() + 1)}>count {count()}</button>
      <button type="button" class="light" onClick={() => flame.set('high')}>light</button>
    </section>
  )
}
`,
)
write('solid-ssr/solid.css', '.solid-ssr { color: rgb(16, 17, 18); }\n')
write(
  'solid-ssr/cargo.ts',
  `const runs = globalThis as { __solidSsrRuns?: number }
export const cargo = () => ({ greeting: 'solid cargo', run: (runs.__solidSsrRuns = (runs.__solidSsrRuns ?? 0) + 1) })
`,
)

// A second Solid app, client-only (no ssr, no cargo), with its own Solid: in sail dev, two Vite servers' hot updates on
// one preview page, and two copies of Solid handling their own clicks
write(
  'solid-lamp/mariner.config.js',
  `import solid from '@solidjs/vite-plugin'
export default { mariner: 'solid-lamp', plugins: [solid()], cacheDir: 'node_modules/.vite' }
`,
)
write('solid-lamp/tsconfig.json', SOLID_TSCONFIG)
write(
  'solid-lamp/navigator.ts',
  `import { createSolidNavigator } from 'mariner-fe/navigator/solid'
import { Lamp } from './Lamp'
export const navigator = createSolidNavigator(Lamp, { name: 'solid-lamp' })
`,
)
write(
  'solid-lamp/Lamp.tsx',
  `import { createSignal } from 'solid-js'

export function Lamp() {
  const [count, setCount] = createSignal(0)
  return (
    <section class="solid-lamp">
      <button type="button" class="count" onClick={() => setCount(count() + 1)}>count {count()}</button>
    </section>
  )
}
`,
)

// Lit: runtime cargo counting its runs, its styles (`static styles`: in its shadow root, on the server a `<style>` in
// the declarative shadow root), a counter, and a beacon of its own read with the Lit binding (the render reads its
// initial value; the button sets it): hydrated where the server rendered it. No plugin: Lit is plain TypeScript
write(
  'lit-ssr/mariner.config.js',
  "export default { mariner: 'lit-ssr', ssr: true, cargo: { mode: 'runtime' }, cacheDir: 'node_modules/.vite' }\n",
)
write(
  'lit-ssr/navigator.ts',
  `// Lit's adapter before the app's elements: it installs Lit's hydration support, which must come before Lit
import { createLitNavigator } from 'mariner-fe/navigator/lit'
import { App } from './App'
export const navigator = createLitNavigator(App, { name: 'lit-ssr' })
`,
)
write(
  'lit-ssr/flare.ts',
  `import { defineBeacon } from 'mariner-fe/lighthouse'
export const flare = defineBeacon('e2e:flare', { initial: 'low', owner: 'lit-ssr' })
`,
)
write(
  'lit-ssr/App.ts',
  `import { css, html, LitElement } from 'lit'
import { useCargo } from 'mariner-fe/navigator'
import { useLighthouse } from 'mariner-fe/lighthouse/lit'
import { flare } from './flare'

export class App extends LitElement {
  static properties = { title: {}, count: { state: true } }
  static styles = css\`
    section {
      color: rgb(19, 20, 21);
    }
  \`
  declare title: string
  declare private count: number
  private level = useLighthouse<string>(this, 'e2e:flare')

  constructor() {
    super()
    this.title = 'Lit'
    this.count = 0
  }

  render() {
    const cargo = useCargo<{ greeting: string; run: number } | null>()
    return html\`<section class="lit-ssr">
      <h2>\${this.title}</h2>
      <p class="cargo">\${cargo ? \`\${cargo.greeting} run \${cargo.run}\` : 'no cargo'}</p>
      <p class="flare">\${this.level.value}</p>
      <button type="button" class="count" @click=\${() => (this.count += 1)}>count \${this.count}</button>
      <button type="button" class="light" @click=\${() => flare.set('high')}>light</button>
    </section>\`
  }
}
`,
)
write(
  'lit-ssr/cargo.ts',
  `const runs = globalThis as { __litSsrRuns?: number }
export const cargo = () => ({ greeting: 'lit cargo', run: (runs.__litSsrRuns = (runs.__litSsrRuns ?? 0) + 1) })
`,
)

// A second Lit app, client-only (no ssr, no cargo), with its own Lit: in sail dev, two Vite servers' copies of Lit on
// one preview page, each element defined by its own
write('lit-lamp/mariner.config.js', "export default { mariner: 'lit-lamp', cacheDir: 'node_modules/.vite' }\n")
write(
  'lit-lamp/navigator.ts',
  `import { createLitNavigator } from 'mariner-fe/navigator/lit'
import { Lamp } from './Lamp'
export const navigator = createLitNavigator(Lamp, { name: 'lit-lamp' })
`,
)
write(
  'lit-lamp/Lamp.ts',
  `import { html, LitElement } from 'lit'

export class Lamp extends LitElement {
  static properties = { count: { state: true } }
  declare private count: number

  constructor() {
    super()
    this.count = 0
  }

  render() {
    return html\`<section class="lit-lamp">
      <button type="button" class="count" @click=\${() => (this.count += 1)}>count \${this.count}</button>
    </section>\`
  }
}
`,
)

// The cargo's `user` in a paragraph: on the server a string, in the browser marked with what it read (`data-browser`)
const WHO_NAVIGATOR = `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'

const user = () => useCargo()?.user ?? 'no cargo'

export const navigator = defineNavigator({
  mount(target) {
    const element = resolveTarget(target)
    const paragraph = document.createElement('p')
    paragraph.className = 'who'
    paragraph.textContent = user()
    paragraph.dataset.browser = user()
    element.replaceChildren(paragraph)
    return { update() {}, unmount: () => element.replaceChildren() }
  },
  render: async () => ({ html: '<p class="who">' + escapeHtml(user()) + '</p>' }),
  hydrate(target) {
    const element = resolveTarget(target)
    element.querySelector('.who').dataset.browser = user()
    return { update() {}, unmount: () => element.replaceChildren() }
  },
})
`
// Cargo from the page: its cargo.js is sample data for sail dev, never built (its runs counted: none)
write(
  'page-ssr/mariner.config.js',
  "export default { mariner: 'page-ssr', ssr: true, cargo: { mode: 'page' }, cacheDir: 'node_modules/.vite' }\n",
)
write('page-ssr/navigator.js', WHO_NAVIGATOR)
write(
  'page-ssr/cargo.js',
  `export const cargo = () => ({ user: 'sample ' + (globalThis.__pageSsrRuns = (globalThis.__pageSsrRuns ?? 0) + 1) })\n`,
)
// Build cargo: in its code, so a call's cargo is refused
write(
  'build-ssr/mariner.config.js',
  "export default { mariner: 'build-ssr', ssr: true, cargo: { mode: 'build' }, cacheDir: 'node_modules/.vite' }\n",
)
write('build-ssr/navigator.js', WHO_NAVIGATOR)
write('build-ssr/cargo.js', "export const cargo = () => ({ user: 'built in' })\n")

write(
  'vue-broken/mariner.config.js',
  `import vue from '@vitejs/plugin-vue'
export default { mariner: 'vue-broken', ssr: true, plugins: [vue()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'vue-broken/navigator.ts',
  `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import App from './App.vue'
export const navigator = createVueNavigator(App, { name: 'vue-broken' })
`,
)
write(
  'vue-broken/App.vue',
  `<script setup lang="ts">
// Renders in a browser only: its server render fails
if (import.meta.env.SSR) throw new Error('vue-broken does not render on a server')
</script>
<template>
  <p class="broken">rendered in the browser</p>
</template>
`,
)

/**
 * canary-app as one edition: its HTML, its code (what it shows once it runs in the browser) and its cargo all name it,
 * so a page mixing two releases shows it (and React reports the HTML that does not match as a mismatch)
 */
const canaryApp = (edition: 'one' | 'two') => {
  write(
    'canary-app/App.tsx',
    `import { useEffect, useState } from 'react'
import { useCargo } from 'mariner-fe/navigator'

// What this build's code shows once it runs
const CODE = 'code ${edition}'

const App = () => {
  const cargo = useCargo<{ edition: string } | null>()
  const [running, setRunning] = useState(false)
  useEffect(() => setRunning(true), [])
  return (
    <div className="canary">
      <p className="edition">edition ${edition}</p>
      <p className="cargo">{cargo?.edition ?? 'no cargo'}</p>
      <p className="code">{running ? CODE : 'not running'}</p>
    </div>
  )
}
export default App
`,
  )
  write('canary-app/cargo.ts', `export const cargo = () => ({ edition: 'cargo ${edition}' })\n`)
}
write(
  'canary-app/mariner.config.js',
  `import react from '@vitejs/plugin-react'
export default { mariner: 'canary-app', ssr: true, cargo: { mode: 'runtime' }, plugins: [react()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'canary-app/navigator.ts',
  `import { createReactNavigator } from 'mariner-fe/navigator/react'
import App from './App'
export const navigator = createReactNavigator(App, { name: 'canary-app' })
`,
)
canaryApp('one')

// The routed apps (Helm on the server): each renders its route for the page's URL, alone (another app's state reads as
// the build notes it), hydrates with what its render read, and navigates with Helm afterwards
write(
  'vue-routes/mariner.config.js',
  `import vue from '@vitejs/plugin-vue'
export default { mariner: 'vue-routes', ssr: true, cargo: { mode: 'runtime' }, plugins: [vue()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'vue-routes/beacons.ts',
  `import { defineBeacon } from 'mariner-fe/lighthouse'
// The visitor's basket: persisted, so undefined on the server; any app adds to it through its action
export const basket = defineBeacon('e2e:basket', {
  initial: [] as string[],
  owner: 'vue-routes',
  persist: 'session',
  actions: { add: (items: string[], id: string) => [...items, id] },
})
// The stock of the item shown, written while rendering from the cargo: the app's state script carries it
export const stock = defineBeacon('e2e:stock', { initial: 0, owner: 'vue-routes' })
`,
)
write(
  'vue-routes/router.ts',
  `import { createRouter } from 'vue-router'
import { createHelmHistory, elsewhereRoute } from 'mariner-fe/helm/vue-router'
import Home from './Home.vue'
import Item from './Item.vue'
// At module scope, as most apps make it: the server makes it again per page view
export const router = createRouter({
  history: createHelmHistory(),
  routes: [
    { path: '/', name: 'home', component: Home },
    { path: '/item/:id', name: 'item', component: Item },
    elsewhereRoute(),
  ],
})
`,
)
write('vue-routes/Home.vue', '<template><p class="home">home</p></template>\n')
write(
  'vue-routes/Item.vue',
  `<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useCargo } from 'mariner-fe/navigator'
import { useLighthouse } from 'mariner-fe/lighthouse/vue'
import { basket, stock } from './beacons'
const route = useRoute()
const id = String(route.params.id)
const cargo = useCargo<{ stock: Record<string, number> } | null>()
stock.set(cargo?.stock[id] ?? 0)
const items = useLighthouse('e2e:basket')
const left = useLighthouse('e2e:stock')
</script>
<template>
  <div class="item">
    <p class="item-id">item {{ route.params.id }}</p>
    <p class="stock">stock {{ left }}</p>
    <p class="basket">{{ items === undefined ? 'basket unknown' : 'basket ' + items.length }}</p>
    <button type="button" class="add" @click="basket.add(id)">add</button>
  </div>
</template>
`,
)
write(
  'vue-routes/navigator.ts',
  `import { h } from 'vue'
import { RouterView } from 'vue-router'
import { createVueNavigator } from 'mariner-fe/navigator/vue'
import { router } from './router'
export const navigator = createVueNavigator(() => h(RouterView), { name: 'vue-routes', setup: (app) => app.use(router) })
`,
)
write('vue-routes/cargo.ts', `export const cargo = () => ({ stock: { '1': 3, '2': 5, '5': 8 } })\n`)

write(
  'react-routes/mariner.config.js',
  `import react from '@vitejs/plugin-react'
export default { mariner: 'react-routes', ssr: true, plugins: [react()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'react-routes/router.tsx',
  `import { data, Form, isRouteErrorResponse, Link, redirect, useActionData, useLoaderData, useRouteError, type ActionFunctionArgs } from 'react-router'
import { createHelmRouter } from 'mariner-fe/helm/react-router'
import { HelmLink } from 'mariner-fe/helm/react'

// Its loaders' runs, counted where they run (the server's process; in the browser, the page)
const counter = globalThis as { __reactRoutesRuns?: number }
const ran = () => (counter.__reactRoutesRuns = (counter.__reactRoutesRuns ?? 0) + 1)

const Orders = () => {
  const { count } = useLoaderData() as { count: number }
  return (
    <div className="orders">
      <p className="orders-count">{count} orders</p>
      <Link className="to-order" to="/orders/8">order 8</Link>
    </div>
  )
}
const Order = () => {
  const order = useLoaderData() as { id: string; run: number }
  return (
    <div className="order">
      <p className="order-id">order {order.id} run {order.run}</p>
      <Link className="to-orders" to="/orders">all orders</Link>
      <HelmLink className="to-item" to="vue-routes:item" params={{ id: '5' }}>item 5</HelmLink>
    </div>
  )
}
// The order route's error boundary: what its loader threw (order 404), rendered on the server too
const Missing = () => {
  const error = useRouteError()
  return (
    <div className="order-missing">
      <p className="missing">{isRouteErrorResponse(error) ? \`\${error.status} \${String(error.data)}\` : 'failed'}</p>
      <Link className="to-orders" to="/orders">all orders</Link>
    </div>
  )
}
// A form the route's action answers: on the server for one sent before the page hydrated or without JavaScript, in the
// browser after that
const Contact = () => {
  const sent = useActionData() as { text: string; where: string } | undefined
  return (
    <Form method="post" className="contact">
      <input name="message" defaultValue="" aria-label="message" />
      <button className="send" name="then" value="stay">Send</button>
      <button className="send-away" name="then" value="orders">Send and see the orders</button>
      <p className="sent">{sent ? \`got "\${sent.text}" in the \${sent.where}\` : 'nothing sent'}</p>
    </Form>
  )
}
const send = async ({ request }: ActionFunctionArgs) => {
  const fields = await request.formData()
  const headers = { 'Set-Cookie': 'contact=sent; Path=/' }
  if (fields.get('then') === 'orders') return redirect('/orders', { headers })
  return data({ text: String(fields.get('message')), where: typeof document === 'undefined' ? 'server' : 'browser' }, { headers })
}
export const router = createHelmRouter([
  { id: 'contact', path: '/contact', action: send, Component: Contact },
  { id: 'orders', path: '/orders', loader: () => ({ count: 3, run: ran() }), Component: Orders },
  {
    id: 'order',
    path: '/orders/:id',
    // Order 7's loader ends last: a page view at another order renders meanwhile
    loader: async ({ params }) => {
      const run = ran()
      if (params.id === '404') throw data('no order', { status: 404 })
      await new Promise((resolve) => setTimeout(resolve, params.id === '7' ? 40 : 0))
      return { id: params.id, run }
    },
    Component: Order,
    ErrorBoundary: Missing,
  },
  // A lazy route: its module a chunk of its own in the browser (hydration waits for it), bundled on the server
  { id: 'invoice', path: '/invoices/:id', lazy: () => import('./invoice') },
  { id: 'gone', path: '/gone', loader: () => redirect('/orders') },
])
`,
)
write(
  'react-routes/invoice.tsx',
  `import { Link, useLoaderData, type LoaderFunctionArgs } from 'react-router'

// Counted with the router's loaders (the same counter)
const counter = globalThis as { __reactRoutesRuns?: number }

export const loader = ({ params }: LoaderFunctionArgs) => ({
  id: params.id,
  run: (counter.__reactRoutesRuns = (counter.__reactRoutesRuns ?? 0) + 1),
})
export const Component = () => {
  const invoice = useLoaderData() as { id: string; run: number }
  return (
    <div className="invoice">
      <p className="invoice-id">invoice {invoice.id} run {invoice.run}</p>
      <Link className="to-invoice" to="/invoices/4">invoice 4</Link>
    </div>
  )
}
`,
)
write(
  'react-routes/navigator.ts',
  `import { createElement } from 'react'
import { RouterProvider } from 'react-router'
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { router } from './router'
export const navigator = createReactNavigator(() => createElement(RouterProvider, { router }), { name: 'react-routes' })
`,
)

write(
  'plain-routes/mariner.config.js',
  `import react from '@vitejs/plugin-react'
export default { mariner: 'plain-routes', ssr: true, plugins: [react()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'plain-routes/routes.ts',
  `import { defineRoutes } from 'mariner-fe/helm'
const counter = globalThis as { __plainRoutesRuns?: number }
export const routes = defineRoutes(
  { board: '/board/:id' },
  {
    load: {
      board: async ({ params }) => ({
        title: 'Board ' + params.id,
        run: (counter.__plainRoutesRuns = (counter.__plainRoutesRuns ?? 0) + 1),
      }),
    },
  },
)
`,
)
write(
  'plain-routes/App.tsx',
  `import { useHelm } from 'mariner-fe/helm/react'
import { useLighthouse } from 'mariner-fe/lighthouse/react'
import { routes } from './routes'

const App = () => {
  const board = useHelm(routes)
  // Another app's route: its match from the URL; another app's persisted beacon: undefined on the server
  const order = useHelm('react-routes:order')
  const basket = useLighthouse('e2e:basket') as string[] | undefined
  return (
    <div className="plain">
      <p className="board">{board ? board.data?.title + ' run ' + board.data?.run : 'no board'}</p>
      <p className="watching">{order ? 'watching order ' + order.params.id : 'no order'}</p>
      <p className="plain-basket">{basket === undefined ? 'basket unknown' : 'basket ' + basket.length}</p>
    </div>
  )
}
export default App
`,
)
write(
  'plain-routes/navigator.ts',
  `import { createReactNavigator } from 'mariner-fe/navigator/react'
import App from './App'
export const navigator = createReactNavigator(App, { name: 'plain-routes' })
`,
)

// TanStack Router (React) on createHelmRouter: its own page under the base /tanstack (port 4902) and sail dev's
// previews. Code-based routes (no TanStack plugin): a layout with a link, /tasks and /tasks/$id with loaders counting
// their runs (task 404's loader throws: the route's error component), /gone redirecting in its beforeLoad
write(
  'tanstack-routes/mariner.config.js',
  `import react from '@vitejs/plugin-react'
export default { mariner: 'tanstack-routes', ssr: true, plugins: [react()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'tanstack-routes/router.tsx',
  `import { createRootRoute, createRoute, Link, Outlet, redirect, type ErrorComponentProps } from '@tanstack/react-router'
import { createHelmRouter } from 'mariner-fe/helm/tanstack-router'

// Its loaders' runs, counted where they run (the server's process; in the browser, the page)
const counter = globalThis as { __tanstackRoutesRuns?: number }
const ran = () => (counter.__tanstackRoutesRuns = (counter.__tanstackRoutesRuns ?? 0) + 1)

const root = createRootRoute({
  component: () => (
    <div className="tasks-app">
      <Link className="to-tasks" to="/tasks">all tasks</Link>
      <Outlet />
    </div>
  ),
})
const tasks = createRoute({
  getParentRoute: () => root,
  path: '/tasks',
  loader: () => ({ count: 3, run: ran() }),
  component: function Tasks() {
    const { count } = tasks.useLoaderData()
    return (
      <div className="tasks">
        <p className="tasks-count">{count} tasks</p>
        <Link className="to-task" to="/tasks/$id" params={{ id: '8' }}>task 8</Link>
      </div>
    )
  },
})
const task = createRoute({
  getParentRoute: () => root,
  path: '/tasks/$id',
  // Task 7's loader ends last: a page view at another task renders meanwhile
  loader: async ({ params }) => {
    const run = ran()
    if (params.id === '404') throw new Error('no task')
    await new Promise((resolve) => setTimeout(resolve, params.id === '7' ? 40 : 0))
    return { id: params.id, run }
  },
  component: function Task() {
    const found = task.useLoaderData()
    return <p className="task-id">task {found.id} run {found.run}</p>
  },
  errorComponent: ({ error }: ErrorComponentProps) => <p className="task-failed">failed: {error.message}</p>,
})
const gone = createRoute({
  getParentRoute: () => root,
  path: '/gone',
  beforeLoad: () => {
    throw redirect({ to: '/tasks' })
  },
})
export const router = createHelmRouter({ routeTree: root.addChildren([tasks, task, gone]) })
`,
)
write(
  'tanstack-routes/navigator.ts',
  `import { createElement } from 'react'
import { RouterProvider } from '@tanstack/react-router'
import { createReactNavigator } from 'mariner-fe/navigator/react'
import { router } from './router'
export const navigator = createReactNavigator(() => createElement(RouterProvider, { router }), { name: 'tanstack-routes' })
`,
)

// Mixed pages: client-app, built without ssr (runtime cargo, the beacon e2e:tide with a literal initial, a defineRoutes
// table), and tide-reader (React, ssr), which reads that beacon and links that route: on the server, as client-app's
// build notes them; in the browser, the page's
write(
  'client-app/mariner.config.js',
  "export default { mariner: 'client-app', cargo: { mode: 'runtime' }, cacheDir: 'node_modules/.vite' }\n",
)
write(
  'client-app/tide.js',
  `import { defineBeacon } from 'mariner-fe/lighthouse'
export const tide = defineBeacon('e2e:tide', { initial: 'calm', owner: 'client-app' })
`,
)
write(
  'client-app/routes.js',
  `import { defineRoutes } from 'mariner-fe/helm'
export const routes = defineRoutes({ chart: '/chart/:id' })
`,
)
write(
  'client-app/navigator.js',
  `import { defineNavigator, resolveTarget, useCargo } from 'mariner-fe/navigator'
import { tide } from './tide.js'
import './routes.js'

export const navigator = defineNavigator({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    const paragraph = document.createElement('p')
    paragraph.className = 'client-note'
    const cargo = useCargo()
    paragraph.textContent = (props.label ?? '') + ' ' + (cargo ? cargo.note : 'no cargo')
    element.replaceChildren(paragraph)
    // Once it runs, the tide rises: a server-rendered reader follows
    tide.set('rising')
    return {
      update: (next = {}) => (paragraph.textContent = (next.label ?? '') + ' ' + (cargo ? cargo.note : 'no cargo')),
      unmount: () => element.replaceChildren(),
    }
  },
})
`,
)
write('client-app/cargo.js', "export const cargo = () => ({ note: 'client cargo' })\n")
write(
  'tide-reader/mariner.config.js',
  `import react from '@vitejs/plugin-react'
export default { mariner: 'tide-reader', ssr: true, plugins: [react()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'tide-reader/App.tsx',
  `import { useLighthouse } from 'mariner-fe/lighthouse/react'
import { href } from 'mariner-fe/helm'

const App = () => {
  const tide = useLighthouse('e2e:tide') as string | undefined
  return (
    <div className="reader">
      <p className="tide">{\`tide \${tide ?? 'unknown'}\`}</p>
      <a className="to-chart" href={href('client-app:chart', { id: '7' })}>chart 7</a>
    </div>
  )
}
export default App
`,
)
write(
  'tide-reader/navigator.ts',
  `import { createReactNavigator } from 'mariner-fe/navigator/react'
import App from './App'
export const navigator = createReactNavigator(App, { name: 'tide-reader' })
`,
)

// Its renders kept by the render service (ssr: { cache }): React (a mismatch shows in production), its cargo, useId, and
// client-app's beacon read (its Lighthouse script replayed with the render)
write(
  'kept-react/mariner.config.js',
  `import react from '@vitejs/plugin-react'
export default {
  mariner: 'kept-react',
  ssr: { cache: { maxAge: 300, vary: { headers: ['accept-language'] } } },
  cargo: { mode: 'runtime' },
  plugins: [react()],
  cacheDir: 'node_modules/.vite',
}
`,
)
write(
  'kept-react/App.tsx',
  `import { useId, useState } from 'react'
import { useCargo } from 'mariner-fe/navigator'
import { useLighthouse } from 'mariner-fe/lighthouse/react'

const App = (props: { title?: string }) => {
  const id = useId()
  const cargo = useCargo<{ note: string } | null>()
  const tide = useLighthouse('e2e:tide') as string | undefined
  const [count, setCount] = useState(0)
  return (
    <div className="kept">
      <label htmlFor={id}>{props.title} {cargo?.note ?? 'no cargo'}</label>
      <input id={id} />
      <p className="tide">{\`tide \${tide ?? 'unknown'}\`}</p>
      <button type="button" onClick={() => setCount(count + 1)}>kept {count}</button>
    </div>
  )
}
export default App
`,
)
write(
  'kept-react/navigator.ts',
  `import { createReactNavigator } from 'mariner-fe/navigator/react'
import App from './App'
export const navigator = createReactNavigator(App, { name: 'kept-react' })
`,
)
write('kept-react/cargo.js', "export const cargo = () => ({ note: 'kept cargo' })\n")

// Its renders kept (ssr: { cache }) and no cargo: a page of it the site lets shared caches keep is kept whole by the
// proxy (proxy.e2e.ts, /kept). No framework: its HTML a string, hydrate wiring its button
write(
  'kept-plain/mariner.config.js',
  "export default { mariner: 'kept-plain', ssr: { cache: { maxAge: 300 } }, cacheDir: 'node_modules/.vite' }\n",
)
write(
  'kept-plain/navigator.js',
  `import { defineNavigator, escapeHtml, resolveTarget } from 'mariner-fe/navigator'

const attach = (element) => {
  const button = element.querySelector('button')
  let count = 0
  button.addEventListener('click', () => (button.textContent = 'kept ' + ++count))
  return { update: () => {}, unmount: () => element.replaceChildren() }
}

export const navigator = defineNavigator({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    element.innerHTML = '<p class="kept-plain">' + escapeHtml(props.title ?? 'kept') + '</p><button type="button">kept 0</button>'
    return attach(element)
  },
  render: async (props = {}) => ({
    html: '<p class="kept-plain">' + escapeHtml(props.title ?? 'kept') + '</p><button type="button">kept 0</button>',
  }),
  hydrate: (target) => attach(resolveTarget(target)),
})
`,
)

// Islands inside an app (client-only): three ssr apps, each rendering a counter and an island of client-app (no ssr
// build) through Mariner's helper for its framework, its label from the holder's props. The server sends the island
// with its fallback; in the browser client-app mounts in it, the holder hydrates around it
write(
  'vue-holder/mariner.config.js',
  `import vue from '@vitejs/plugin-vue'
export default { mariner: 'vue-holder', ssr: true, plugins: [vue()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'vue-holder/navigator.ts',
  `import { createVueNavigator } from 'mariner-fe/navigator/vue'
import Holder from './Holder.vue'
export const navigator = createVueNavigator(Holder, { name: 'vue-holder' })
`,
)
write(
  'vue-holder/Holder.vue',
  `<script setup lang="ts">
import { ref } from 'vue'
import { MarinerIsland } from 'mariner-fe/navigator/vue'
const props = defineProps<{ label?: string }>()
const count = ref(0)
</script>
<template>
  <div class="holder">
    <button type="button" @click="count++">clicked {{ count }}</button>
    <MarinerIsland id="inner-vue" name="client-app" :props="{ label: props.label }" fallback="loading client" />
  </div>
</template>
`,
)
write(
  'react-holder/mariner.config.js',
  `import react from '@vitejs/plugin-react'
export default { mariner: 'react-holder', ssr: true, plugins: [react()], cacheDir: 'node_modules/.vite' }
`,
)
write(
  'react-holder/navigator.ts',
  `import { createReactNavigator } from 'mariner-fe/navigator/react'
import Holder from './Holder'
export const navigator = createReactNavigator(Holder, { name: 'react-holder' })
`,
)
write(
  'react-holder/Holder.tsx',
  `import { useState } from 'react'
import { MarinerIsland } from 'mariner-fe/navigator/react'

const Holder = (props: { label?: string }) => {
  const [count, setCount] = useState(0)
  return (
    <div className="holder">
      <button type="button" onClick={() => setCount(count + 1)}>clicked {count}</button>
      <MarinerIsland id="inner-react" name="client-app" props={{ label: props.label }} fallback="loading client" />
    </div>
  )
}
export default Holder
`,
)
write(
  'plain-holder/mariner.config.js',
  "export default { mariner: 'plain-holder', ssr: true, cacheDir: 'node_modules/.vite' }\n",
)
write(
  'plain-holder/navigator.js',
  `import { defineNavigator, islandHtml, resolveTarget } from 'mariner-fe/navigator'

const html = (props) =>
  '<div class="holder"><button type="button">clicked 0</button>' +
  islandHtml({ id: 'inner-plain', name: 'client-app', props: { label: props.label }, fallback: 'loading client' }) +
  '</div>'

/** The button counts; new props go to the island as its props (the island runtime owns what is inside it) */
const attach = (element) => {
  const button = element.querySelector('button')
  const island = element.querySelector('mariner-island')
  let count = 0
  button.addEventListener('click', () => (button.textContent = 'clicked ' + ++count))
  return {
    update: (next = {}) => (island.props = { label: next.label }),
    unmount: () => element.replaceChildren(),
  }
}

export const navigator = defineNavigator({
  mount(target, props = {}) {
    const element = resolveTarget(target)
    element.innerHTML = html(props)
    return attach(element)
  },
  render: async (props = {}) => ({ html: html(props) }),
  hydrate: (target) => attach(resolveTarget(target)),
})
`,
)

const sail = (...args: string[]) => {
  const result = spawnSync(process.execPath, [cli, ...args, '--rootBase', rootBase], {
    cwd: workspace,
    encoding: 'utf-8',
    env: { ...process.env, CI: '1', NO_COLOR: '1', NODE_ENV: undefined },
  })
  if (result.status !== 0) {
    throw new Error(
      `sail ${args.join(' ')} failed (build mariner-fe first: pnpm build in packages/mariner):\n${result.stdout}\n${result.stderr}`,
    )
  }
}
// Every app's release v1; then canary-app's v2, not live, the canary of half the visitors
sail('build', '--all', '--release', 'v1')
canaryApp('two')
sail('build', '-n', 'canary-app', '--release', 'v2', '--no-promote')
sail('promote', 'canary-app', 'v2', '--canary', '50')

const distDir = path.join(workspace, 'dist', rootBase)

// The render service over the dir, its URLs on the origin sail serve answers it from (the islands' `src`, the head's
// CSS links, the server modules' asset URLs)
const renderer = createMarinerRenderer({ dist: path.join(workspace, 'dist'), rootBase, origin: ORIGIN, releaseTtl: 0 })

/** JSON in a script element: never its end */
const scriptJson = (value: unknown) => JSON.stringify(value).replace(/</g, '\\u003c')
const attribute = (value: unknown) => JSON.stringify(value).replace(/&/g, '&amp;').replace(/'/g, '&#39;')
const quoted = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

/** What every test page records */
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
    })
  }, true)
}
</script>`
const RUNTIME = `<script src="${BASE}/importmap.js"></script>
<script type="module" src="${BASE}/mariner-island.js"></script>`
/** Before the island runtime runs (a module script: after the document is parsed): the server's nodes */
const MARK_SERVER_NODES = `<script>
window.serverNodes = {}
for (const island of document.querySelectorAll('mariner-island')) window.serverNodes[island.id] = island.firstElementChild
</script>`

const page = (head: string, body: string) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>ssr</title>${RECORDER}${head}${RUNTIME}</head><body>${body}${MARK_SERVER_NODES}</body></html>`

type PageIsland = { id: string; app: string; props: Record<string, unknown>; rendered?: Record<string, unknown> }

/** The island's tag: its id, name and props, the service's attributes (the pinned `src`, `ssr` with HTML), its HTML */
const islandTag = (island: PageIsland, rendered: RenderedIsland) => {
  const attributes = Object.entries(rendered.attributes)
    .map(([name, value]) => (value === '' ? ` ${name}` : ` ${name}="${quoted(value)}"`))
    .join('')
  return `<mariner-island id="${island.id}" name="${island.app}"${attributes} props='${attribute(island.props)}'>${rendered.html ?? ''}</mariner-island>`
}

/** A page of client-only islands: nothing rendered, each mounts in the browser */
const clientPage = (islands: PageIsland[]) =>
  page('', islands.map((island) => islandTag(island, { app: island.app, attributes: {}, ms: 0 })).join(''))

/** What a test reads of each call: its result without the islands' HTML */
const callsScript = (results: RenderIslandsResult[]) =>
  `<script type="application/json" id="render-calls">${scriptJson(
    results.map((result) => ({ ...result, islands: result.islands.map(({ html: _html, ...island }) => island) })),
  )}</script>`

/**
 * One page view rendered by the service, in one call per part (each with the `context` the call before returned):
 * each island rendered with its `rendered` props (else its own), the parts' head parts in the head
 */
const servicePage = async (
  parts: PageIsland[][],
  request: RenderRequestInfo,
  base?: string,
  cargo?: Record<string, unknown>,
) => {
  const results: RenderIslandsResult[] = []
  for (const islands of parts) {
    const context = results.at(-1)?.context
    results.push(
      await renderer.renderIslands({
        islands: islands.map((island) => ({ app: island.app, id: island.id, props: island.rendered ?? island.props })),
        request,
        ...(base !== undefined && { base }),
        ...(context && { context }),
        ...(cargo && { cargo }),
      }),
    )
  }
  const body = parts
    .flatMap((islands, call) => islands.map((island, i) => islandTag(island, results[call].islands[i])))
    .join('')
  // The page's Helm base, before importmap.js: the apps' routes are under it
  const baseScript = base ? `<script>window.__MARINER__ = { helm: { base: ${JSON.stringify(base)} } }</script>` : ''
  return {
    html: page(baseScript + results.map((result) => result.head).join('') + callsScript(results), body),
    cacheControl: results.some((result) => result.cacheControl === 'no-store') ? 'no-store' : 'no-cache',
    cookies: results.flatMap((result) => result.cookies),
  }
}

/**
 * One page view in one call per microfrontend, in parallel, merged as the Laravel package merges them: the islands
 * grouped by app (one call each), each island in its place, the head parts in the page's app order, the strictest
 * `Cache-Control`, each cookie once. A visitor without a `mariner_seed` cookie gets a seed the backend draws for the
 * page view, the same in every call (`seed`): only a call whose canary took it returns its cookie
 */
const appCallsPage = async (islands: PageIsland[], request: RenderRequestInfo, base?: string) => {
  const cookie = typeof request.headers?.cookie === 'string' ? request.headers.cookie : ''
  const seed = /(?:^|;\s*)mariner_seed=/.test(cookie) ? undefined : newSeed()
  const apps = [...new Set(islands.map((island) => island.app))]
  const results = await Promise.all(
    apps.map((app) =>
      renderer.renderIslands({
        islands: islands
          .filter((island) => island.app === app)
          .map((island) => ({ app: island.app, id: island.id, props: island.rendered ?? island.props })),
        request,
        ...(base !== undefined && { base }),
        ...(seed !== undefined && { seed }),
      }),
    ),
  )
  const taken = new Map<string, number>()
  const body = islands
    .map((island) => {
      const n = taken.get(island.app) ?? 0
      taken.set(island.app, n + 1)
      return islandTag(island, results[apps.indexOf(island.app)]!.islands[n]!)
    })
    .join('')
  const baseScript = base ? `<script>window.__MARINER__ = { helm: { base: ${JSON.stringify(base)} } }</script>` : ''
  return {
    html: page(baseScript + results.map((result) => result.head).join('') + callsScript(results), body),
    cacheControl: results.some((result) => result.cacheControl === 'no-store') ? 'no-store' : 'no-cache',
    cookies: [...new Set(results.flatMap((result) => result.cookies))],
  }
}

/** A mixed page's island: `client` ones are written without `ssr` and left out of the calls */
type MixedIsland = PageIsland & { client?: boolean }
/**
 * The mixed page: vue-shop rendered and client-only (the same app both ways), client-app (no ssr build) client-only,
 * tide-reader rendered (client-app's beacon and route)
 */
const MIXED_ISLANDS: MixedIsland[] = [
  { id: 'shop-ssr', app: 'vue-shop', props: { name: 'S' } },
  { id: 'client', app: 'client-app', props: { label: 'C' }, client: true },
  { id: 'shop-client', app: 'vue-shop', props: { name: 'K' }, client: true },
  { id: 'reader', app: 'tide-reader', props: {} },
]

/**
 * The mixed page, as Laravel's middleware makes it: only the rendered islands go in the call (one, or one per app with
 * `perApp` and the backend's seed), each in its place, the client-only ones as the page wrote them. `askClient` puts
 * client-app's island in the call too: the service cannot render it (no server module), so it comes back with no
 * attributes and no HTML, and mounts in the browser
 */
const mixedPage = async (
  request: RenderRequestInfo,
  { perApp, askClient }: { perApp: boolean; askClient: boolean },
) => {
  const asked = MIXED_ISLANDS.filter((island) => !island.client || (askClient && island.app === 'client-app'))
  const cookie = typeof request.headers?.cookie === 'string' ? request.headers.cookie : ''
  const seed = perApp && !/(?:^|;\s*)mariner_seed=/.test(cookie) ? newSeed() : undefined
  const groups = perApp
    ? [...new Set(asked.map((island) => island.app))].map((app) => asked.filter((island) => island.app === app))
    : [asked]
  const results = await Promise.all(
    groups.map((islands) =>
      renderer.renderIslands({
        islands: islands.map((island) => ({ app: island.app, id: island.id, props: island.props })),
        request,
        ...(seed !== undefined && { seed }),
      }),
    ),
  )
  const rendered = new Map(
    groups.flatMap((islands, call) => islands.map((island, i) => [island.id, results[call]!.islands[i]!] as const)),
  )
  const body = MIXED_ISLANDS.map((island) => {
    const one = rendered.get(island.id)
    return one
      ? islandTag(island, one)
      : `<mariner-island id="${island.id}" name="${island.app}" props='${attribute(island.props)}'></mariner-island>`
  }).join('')
  return {
    html: page(results.map((result) => result.head).join('') + callsScript(results), body),
    cacheControl: results.some((result) => result.cacheControl === 'no-store') ? 'no-store' : 'no-cache',
    cookies: [...new Set(results.flatMap((result) => result.cookies))],
  }
}

/**
 * What a streamed page records too: each island's `stream` attribute as it changes (`arrived`: its result in the page,
 * with whether Lighthouse ran then; `swapped`: its result in, its first element marked as the server's and its color
 * then; `ended`: no result by the end of the document; `mounted`: its `mariner-island:mount`), `DOMContentLoaded`'s time,
 * CSP violations
 */
const STREAM_RECORDER = `<script>
window.swaps = {}
window.violations = []
addEventListener('securitypolicyviolation', (event) => window.violations.push(event.violatedDirective + ' ' + event.blockedURI))
document.addEventListener('DOMContentLoaded', () => (window.domContentLoaded = performance.now()))
addEventListener('mariner-island:mount', (event) => ((window.swaps[event.target.closest('mariner-island').id] ??= {}).mounted = performance.now()), true)
new MutationObserver((records) => {
  for (const record of records) {
    const island = record.target
    const swap = (window.swaps[island.id] ??= {})
    const at = performance.now()
    if (island.getAttribute('stream') === 'arriving') {
      swap.arrived = at
      swap.lighthouse = !!globalThis[Symbol.for('mariner.lighthouse')]
    } else if (!island.hasAttribute('stream') && record.oldValue === 'arriving') {
      swap.swapped = at
      const first = island.firstElementChild
      if (first) {
        first.__server = true
        swap.color = getComputedStyle(first).color
      }
    } else if (!island.hasAttribute('stream')) swap.ended = at
  }
}).observe(document, { subtree: true, attributes: true, attributeFilter: ['stream'], attributeOldValue: true })
// In order: an island arrives complete when the parser adds the marker after it
new MutationObserver((records) => {
  for (const record of records) {
    for (const node of record.addedNodes) {
      const island = node.localName === 'mariner-swap' ? node.previousElementSibling : null
      if (!island || island.localName !== 'mariner-island') continue
      const swap = (window.swaps[island.id] ??= {})
      swap.arrived = performance.now()
      swap.lighthouse = !!globalThis[Symbol.for('mariner.lighthouse')]
      const first = island.firstElementChild
      if (first && island.hasAttribute('ssr')) {
        first.__server = true
        swap.color = getComputedStyle(first).color
      }
    }
  }
}).observe(document, { subtree: true, childList: true })
</script>`

type StreamOptions = {
  base?: string
  slow?: string
  delay: number
  missing?: string
  nonce?: string
  /** In order: each island written in its place once its app's part came */
  inOrder: boolean
  /** The islands in a grid container (`main#islands`, three columns): a marker left in it would take a cell */
  grid?: boolean
}

/** How long a streamed page waits for the start line before it ends its `<head>` (a later one goes where the stream is) */
const START_WAIT = 1000

/**
 * The render endpoint's streamed answer to a call (`Accept: application/x-ndjson`), as a backend reads it: each line
 * as it comes off the socket
 */
async function* ndjsonLines(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let rest = ''
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    rest += decoder.decode(read.value, { stream: true })
    let end: number
    while ((end = rest.indexOf('\n')) >= 0) {
      yield JSON.parse(rest.slice(0, end)) as
        | { type: 'start'; head: string }
        | ({ type: 'app'; markup: string } & RenderedApp)
        | { type: 'end' }
      rest = rest.slice(end + 1)
    }
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * A streamed page, as a backend streams it: the visitor's seed cookie (drawn when it has none: a streamed page's
 * headers go before any call), `no-store, private`, the top of the head; one call of the render endpoint (`sail serve
 * --render` on 4901) streamed as NDJSON, its start line's head before `</head>` (a late one where the stream is). In any
 * order, the islands at once (`stream`, a fallback), then each line's `markup` as it comes; in order, each island in
 * its place once its app's line came. The `slow` app's line held `delay` ms; the document's end after the end line
 */
const streamPage = async (
  islands: PageIsland[],
  request: RenderRequestInfo,
  response: http.ServerResponse,
  { base, slow, delay, missing, nonce, inOrder, grid }: StreamOptions,
) => {
  const cookie = typeof request.headers?.cookie === 'string' ? request.headers.cookie : ''
  const seed = /(?:^|;\s*)mariner_seed=/.test(cookie) ? undefined : newSeed()
  const n = nonce ? ` nonce="${nonce}"` : ''
  response.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store, private',
    ...(seed && { 'Set-Cookie': `${SEED_COOKIE}=${seed}; Max-Age=${SEED_MAX_AGE}; Path=/; SameSite=Lax; HttpOnly` }),
    ...(nonce && {
      'Content-Security-Policy': `script-src 'nonce-${nonce}' 'strict-dynamic'; style-src 'nonce-${nonce}'; require-trusted-types-for 'script'; trusted-types mariner vue`,
    }),
  })
  // A missing app is never asked for: its islands get no result
  const asked = islands.filter((island) => island.app !== missing)
  const began = performance.now()
  const call = fetch(`${BASE}/_mariner/render`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson',
      Authorization: `Bearer ${RENDER_SECRET}`,
    },
    body: JSON.stringify({
      islands: asked.map((island) => ({ app: island.app, id: island.id, props: island.rendered ?? island.props })),
      request,
      ...(base !== undefined && { base }),
      ...(seed !== undefined && { seed }),
      ...(nonce !== undefined && { nonce }),
    }),
  })
  const inline = (script: string) => script.replace('<script>', `<script${n}>`)
  const baseScript = base ? `<script>window.__MARINER__ = { helm: { base: ${JSON.stringify(base)} } }</script>` : ''
  response.write(
    `<!doctype html><html><head><meta charset="utf-8"><title>stream</title>${inline(RECORDER)}${inline(STREAM_RECORDER)}${inline(baseScript)}` +
      `<script${n} src="${BASE}/importmap.js"></script><script${n} type="module" async src="${BASE}/mariner-island.js"></script>`,
  )

  // The lines as they come: the start line's head, each app's part (the slow app's held), when each came
  const timing: { start?: number; apps: Record<string, number> } = { apps: {} }
  const since = () => Math.round(performance.now() - began)
  let started!: (head: string) => void
  const start = new Promise<string>((resolve) => (started = resolve))
  const parts = new Map(
    [...new Set(asked.map((island) => island.app))].map((app) => {
      let give!: (part: RenderedApp & { markup?: string }) => void
      const part = new Promise<RenderedApp & { markup?: string }>((resolve) => (give = resolve))
      return [app, { part, give }]
    }),
  )
  const reading = (async () => {
    const answer = await call
    if (answer.status !== 200 || !answer.body)
      throw new Error(`the render endpoint answered ${answer.status}: ${await answer.text()}`)
    const held: Promise<void>[] = []
    for await (const line of ndjsonLines(answer.body)) {
      if (line.type === 'start') {
        timing.start = since()
        started(line.head)
      } else if (line.type === 'app') {
        timing.apps[line.app] = since()
        const give = () => parts.get(line.app)?.give(line)
        if (line.app === slow) held.push(wait(delay).then(give))
        else give()
      }
    }
    await Promise.all(held)
  })().finally(() => {
    // A part that never came: its islands keep their fallback (and mount)
    started('')
    for (const [app, { give }] of parts) give({ app, head: '', islands: [] })
  })
  reading.catch(() => {})

  // The start line's head in the head, within a bounded wait; a later one where the stream is
  const early = await Promise.race([start, wait(START_WAIT).then(() => null)])
  response.write(`${early ?? ''}</head><body>`)
  if (early === null) void start.then((head) => head && response.write(head))
  const fallback = (app: string) => `<p class="fallback">loading ${app}</p>`
  const [open, close] = grid
    ? ['<main id="islands" style="display: grid; grid-template-columns: repeat(3, minmax(0, 1fr))">', '</main>']
    : ['', '']
  response.write(open)
  if (inOrder) {
    const seen = new Set<string>()
    for (const island of islands) {
      const part = (await parts.get(island.app)?.part) ?? { app: island.app, head: '', islands: [] }
      response.write(
        inOrderMarkup(part, {
          id: island.id,
          props: island.props,
          fallback: fallback(island.app),
          head: !seen.has(island.app),
        }),
      )
      seen.add(island.app)
    }
    response.write(close)
  } else {
    response.write(
      islands
        .map(
          (island) =>
            `<mariner-island id="${island.id}" name="${island.app}" stream props='${attribute(island.props)}'>${fallback(island.app)}</mariner-island>`,
        )
        .join('') + close,
    )
    await Promise.all(
      [...parts.values()].map(({ part }) => part.then((one) => one.markup && response.write(one.markup))),
    )
  }
  await reading
  response.end(`<script type="application/json" id="stream-timing">${JSON.stringify(timing)}</script></body></html>`)
}

const ISLANDS: PageIsland[] = [
  { id: 'vue', app: 'vue-shop', props: { name: 'N' } },
  { id: 'react', app: 'react-app', props: { title: 'T' } },
]
/** plain-ssr's page: two islands, the first title one to escape */
const PLAIN_ISLANDS: PageIsland[] = [
  { id: 'plain-1', app: 'plain-ssr', props: { title: 'One <b> & "x"' } },
  { id: 'plain-2', app: 'plain-ssr', props: { title: 'Two' } },
]
/** preact-ssr's page: two islands, each its own ids */
const PREACT_ISLANDS: PageIsland[] = [
  { id: 'preact-1', app: 'preact-ssr', props: { title: 'One' } },
  { id: 'preact-2', app: 'preact-ssr', props: { title: 'Two' } },
]
/** svelte-ssr's page: two islands, each its own ids */
const SVELTE_ISLANDS: PageIsland[] = [
  { id: 'svelte-1', app: 'svelte-ssr', props: { title: 'One' } },
  { id: 'svelte-2', app: 'svelte-ssr', props: { title: 'Two' } },
]
/** solid-ssr's page: two islands, each its own ids */
const SOLID_ISLANDS: PageIsland[] = [
  { id: 'solid-1', app: 'solid-ssr', props: { title: 'One' } },
  { id: 'solid-2', app: 'solid-ssr', props: { title: 'Two' } },
]
/** lit-ssr's page: two islands */
const LIT_ISLANDS: PageIsland[] = [
  { id: 'lit-1', app: 'lit-ssr', props: { title: 'One' } },
  { id: 'lit-2', app: 'lit-ssr', props: { title: 'Two' } },
]
/** The cargo page's islands and the cargo its call gives: each app's (build-ssr's refused) */
const CARGO_ISLANDS: PageIsland[] = [
  { id: 'page', app: 'page-ssr', props: {} },
  { id: 'shop', app: 'vue-shop', props: { name: 'C' } },
  { id: 'built', app: 'build-ssr', props: {} },
]
const CALL_CARGO = {
  'page-ssr': { user: 'Ada <from the call>' },
  'vue-shop': { greeting: 'call cargo', run: 0 },
  'build-ssr': { user: 'refused' },
}
/** The nested page's islands: three holders, each with an island of client-app inside */
const NESTED_ISLANDS: PageIsland[] = [
  { id: 'vue-holder', app: 'vue-holder', props: { label: 'V' } },
  { id: 'react-holder', app: 'react-holder', props: { label: 'R' } },
  { id: 'plain-holder', app: 'plain-holder', props: { label: 'P' } },
]
/** kept-react's islands: its renders kept for their inputs (ssr: { cache }) */
const KEPT_ISLANDS: PageIsland[] = [
  { id: 'kept-1', app: 'kept-react', props: { title: 'One' } },
  { id: 'kept-2', app: 'kept-react', props: { title: 'Two' } },
]
/** A streamed page's islands with a vue-broken one between (it throws on the server: it mounts in the browser) */
const BROKEN_ISLANDS: PageIsland[] = [ISLANDS[0]!, { id: 'broken', app: 'vue-broken', props: {} }, ISLANDS[1]!]

/** The routed apps' page: its base, its islands (one each) */
const ROUTED = '/routed'
const routedIsland = (app: string, id = app): PageIsland => ({ id, app, props: {} })
const ROUTED_ISLANDS = [routedIsland('vue-routes'), routedIsland('react-routes'), routedIsland('plain-routes')]
/** One page view in two calls: react-routes and plain-routes in both, the second with the first's context */
const ROUTED_CALLS = [
  [routedIsland('react-routes', 'react-routes-1'), routedIsland('plain-routes', 'plain-routes-1')],
  [
    routedIsland('vue-routes'),
    routedIsland('react-routes', 'react-routes-2'),
    routedIsland('plain-routes', 'plain-routes-2'),
  ],
]

/** TanStack Router's page: its base, its island; one page view in two calls (the second with the first's context) */
const TANSTACK = '/tanstack'
const TANSTACK_ISLANDS = [routedIsland('tanstack-routes')]
const TANSTACK_CALLS = [
  [routedIsland('tanstack-routes', 'tanstack-1')],
  [routedIsland('tanstack-routes', 'tanstack-2')],
]

const runs = globalThis as {
  __vueShopRuns?: number
  __reactAppRuns?: number
  __reactRoutesRuns?: number
  __tanstackRoutesRuns?: number
  __plainRoutesRuns?: number
  __plainSsrRuns?: number
  __pageSsrRuns?: number
  __preactSsrRuns?: number
  __svelteSsrRuns?: number
  __solidSsrRuns?: number
  __litSsrRuns?: number
}

/**
 * A page as a backend's template writes it (each island with `ssr`, its props as JSON in the attribute, a fallback;
 * vue-broken between with `broken`), posted whole to the page endpoint on 4901 (`sail serve --render`, its secret) as
 * the per-language packages' middleware posts it: the page's `Cache-Control` (`private, max-age=60`) in `headers`; the
 * answer's HTML sent, its `cache-control` set, its cookies after the page's own (`session`). `script#page-answer`: the
 * answer without its HTML
 */
const pageEndpointPage = async (request: RenderRequestInfo, broken: boolean) => {
  const body = (broken ? BROKEN_ISLANDS : ISLANDS)
    .map(
      (island) =>
        `<mariner-island ssr id="${island.id}" name="${island.app}" props='${attribute(island.props)}'><p class="fallback">loading ${island.app}</p></mariner-island>`,
    )
    .join('')
  const answer = await fetch(`${BASE}/_mariner/page`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${RENDER_SECRET}` },
    body: JSON.stringify({ html: page('', body), request, headers: { 'cache-control': 'private, max-age=60' } }),
  })
  if (answer.status !== 200) throw new Error(`the page endpoint answered ${answer.status}: ${await answer.text()}`)
  const { html, ...rest } = (await answer.json()) as PageAnswer
  const end = html.lastIndexOf('</body>')
  return {
    html: `${html.slice(0, end)}<script type="application/json" id="page-answer">${scriptJson(rest)}</script>${html.slice(end)}`,
    cacheControl: rest.headers['cache-control'] ?? 'private, max-age=60',
    cookies: ['session=page; Path=/', ...rest.cookies],
  }
}

/**
 * The same page piped (`?pipe=buffered|in-order|any-order`), as a package on the pipe sends it: the page raw
 * (`Content-Type: text/html`), the visitor's URL and forwarded headers, the page's `Cache-Control` as
 * `Mariner-Page-Cache-Control`, `Mariner-Stream`; the answer copied to the browser as it arrives, its `Cache-Control`,
 * `Vary`, `X-Accel-Buffering` and `Mariner-Island-Errors` set, its cookies after the page's own (`session`)
 */
const pipedPage = async (request: RenderRequestInfo, mode: string, broken: boolean, response: http.ServerResponse) => {
  const body = (broken ? BROKEN_ISLANDS : ISLANDS)
    .map(
      (island) =>
        `<mariner-island ssr id="${island.id}" name="${island.app}" props='${attribute(island.props)}'><p class="fallback">loading ${island.app}</p></mariner-island>`,
    )
    .join('')
  const headers: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    Authorization: `Bearer ${RENDER_SECRET}`,
    'Mariner-Url': request.url!,
    'Mariner-Stream': mode,
    'Mariner-Page-Cache-Control': 'private, max-age=60',
  }
  for (const [name, value] of Object.entries(request.headers ?? {}))
    if (value !== undefined) headers[name] = Array.isArray(value) ? value.join(', ') : value
  const answer = await fetch(`${BASE}/_mariner/page`, { method: 'POST', headers, body: page('', body) })
  if (answer.status !== 200) throw new Error(`the page endpoint answered ${answer.status}: ${await answer.text()}`)
  const out: http.OutgoingHttpHeaders = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': answer.headers.get('cache-control') ?? 'private, max-age=60',
    'Set-Cookie': ['session=page; Path=/', ...answer.headers.getSetCookie()],
  }
  for (const name of ['vary', 'x-accel-buffering', 'mariner-island-errors']) {
    const value = answer.headers.get(name)
    if (value !== null) out[name] = value
  }
  response.writeHead(200, out)
  for await (const chunk of answer.body!) response.write(chunk)
  response.end()
}

const pagesServer = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', `http://localhost:${pages}`)
  // The page's request as a backend forwards it: its cookies (the canary seed), or the seed the test names
  const seed = url.searchParams.get('seed')
  const forwarded: RenderRequestInfo = {
    url: url.href,
    headers: {
      cookie: seed ? `mariner_seed=${seed}` : request.headers.cookie,
      'user-agent': request.headers['user-agent'],
    },
  }
  const perApp = url.searchParams.get('calls') === 'app'
  const routed = url.pathname === ROUTED || url.pathname.startsWith(`${ROUTED}/`)
  const tanstack = url.pathname === TANSTACK || url.pathname.startsWith(`${TANSTACK}/`)
  if (url.pathname === '/stream' || (routed && url.searchParams.has('stream'))) {
    const option = (name: string) => url.searchParams.get(name) ?? undefined
    const pageIslands = routed ? ROUTED_ISLANDS : url.searchParams.has('broken') ? BROKEN_ISLANDS : ISLANDS
    streamPage(pageIslands, forwarded, response, {
      ...(routed && { base: ROUTED }),
      inOrder: url.searchParams.get('order') === 'in',
      slow: option('slow'),
      delay: Number(option('delay') ?? 1500),
      missing: option('missing'),
      ...(url.searchParams.has('csp') && { nonce: 'e2e-stream' }),
      grid: url.searchParams.has('grid'),
    }).catch((error: unknown) => {
      console.error(error)
      response.destroy()
    })
    return
  }
  if (url.pathname === '/page-endpoint' && url.searchParams.has('pipe')) {
    pipedPage(forwarded, url.searchParams.get('pipe')!, url.searchParams.has('broken'), response).catch(
      (error: unknown) => {
        console.error(error)
        response.destroy()
      },
    )
    return
  }
  const answer = async (): Promise<{
    html: string
    cacheControl: string
    cookies: string[]
    policy?: string
  } | null> => {
    if (routed) {
      if (perApp) return appCallsPage(ROUTED_ISLANDS, forwarded, ROUTED)
      return servicePage(url.searchParams.get('calls') === '2' ? ROUTED_CALLS : [ROUTED_ISLANDS], forwarded, ROUTED)
    }
    if (tanstack) {
      const calls = url.searchParams.get('calls') === '2' ? TANSTACK_CALLS : [TANSTACK_ISLANDS]
      return servicePage(calls, forwarded, TANSTACK)
    }
    switch (url.pathname) {
      case '/ssr':
        return perApp ? appCallsPage(ISLANDS, forwarded) : servicePage([ISLANDS], forwarded)
      case '/plain':
        return perApp ? appCallsPage(PLAIN_ISLANDS, forwarded) : servicePage([PLAIN_ISLANDS], forwarded)
      case '/preact':
        return servicePage([PREACT_ISLANDS], forwarded)
      case '/svelte':
        return servicePage([SVELTE_ISLANDS], forwarded)
      case '/solid':
        return servicePage([SOLID_ISLANDS], forwarded)
      case '/lit':
        return servicePage([LIT_ISLANDS], forwarded)
      case '/cargo':
        return servicePage([CARGO_ISLANDS], forwarded, undefined, CALL_CARGO)
      case '/nested':
        if (url.searchParams.has('trusted')) {
          return {
            html: clientPage(NESTED_ISLANDS.filter((island) => island.app !== 'plain-holder')),
            cacheControl: 'no-store',
            cookies: [],
            policy: "require-trusted-types-for 'script'; trusted-types mariner vue",
          }
        }
        return servicePage([NESTED_ISLANDS], forwarded)
      case '/kept':
        // kept-react's renders, kept by the service (ssr: { cache }): replayed on the next page view
        return servicePage([KEPT_ISLANDS], forwarded)
      case '/mixed':
        return mixedPage(forwarded, { perApp, askClient: url.searchParams.has('ask-client') })
      case '/mismatch':
        return servicePage(
          [[{ id: 'react', app: 'react-app', props: { title: 'client' }, rendered: { title: 'server' } }]],
          forwarded,
        )
      case '/canary':
        // One call per microfrontend: canary-app's with the page's other apps, each in a call of its own
        return perApp
          ? appCallsPage([{ id: 'canary', app: 'canary-app', props: {} }, ...ISLANDS], forwarded)
          : servicePage([[{ id: 'canary', app: 'canary-app', props: {} }]], forwarded)
      case '/context':
        return servicePage(
          [
            [{ id: 'shop-1', app: 'vue-shop', props: { name: 'A' } }],
            [
              { id: 'shop-2', app: 'vue-shop', props: { name: 'B' } },
              { id: 'box-1', app: 'react-app', props: { title: 'T' } },
            ],
          ],
          forwarded,
        )
      case '/page-endpoint':
        return pageEndpointPage(forwarded, url.searchParams.has('broken'))
      case '/client':
        return {
          html: clientPage(ISLANDS),
          cacheControl: 'no-store',
          cookies: [],
        }
      default:
        return null
    }
  }
  if (url.pathname === '/runs') {
    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    response.end(
      JSON.stringify({
        'vue-shop': runs.__vueShopRuns ?? 0,
        'react-app': runs.__reactAppRuns ?? 0,
        'react-routes': runs.__reactRoutesRuns ?? 0,
        'plain-routes': runs.__plainRoutesRuns ?? 0,
        'tanstack-routes': runs.__tanstackRoutesRuns ?? 0,
        'plain-ssr': runs.__plainSsrRuns ?? 0,
        'page-ssr': runs.__pageSsrRuns ?? 0,
        'preact-ssr': runs.__preactSsrRuns ?? 0,
        'svelte-ssr': runs.__svelteSsrRuns ?? 0,
        'solid-ssr': runs.__solidSsrRuns ?? 0,
        'lit-ssr': runs.__litSsrRuns ?? 0,
      }),
    )
    return
  }
  answer().then(
    (answered) => {
      if (!answered) {
        response.writeHead(404, { 'Content-Type': 'text/plain' })
        response.end('not found')
        return
      }
      response.writeHead(200, {
        'Content-Type': 'text/html',
        'Cache-Control': answered.cacheControl,
        ...(answered.cookies.length > 0 && { 'Set-Cookie': answered.cookies }),
        ...(answered.policy && { 'Content-Security-Policy': answered.policy }),
      })
      response.end(answered.html)
    },
    (error: unknown) => {
      console.error(error)
      response.writeHead(500, { 'Content-Type': 'text/plain' })
      response.end(String(error))
    },
  )
})
await new Promise<void>((resolve) => pagesServer.listen(pages, 'localhost', resolve))

// sail dev on the workspace (the built CLI): its preview pages render the ssr apps on the server. canary-app stays out
// (its sources are its v2 now; the preview pages show every running app)
const devApps =
  'vue-shop,react-app,vue-broken,vue-routes,react-routes,plain-routes,tanstack-routes,preact-ssr,preact-lamp,svelte-ssr,' +
  'svelte-lantern,solid-ssr,solid-lamp,lit-ssr,lit-lamp'
const devServer = spawn(process.execPath, [cli, 'dev', '-n', devApps, '--port', String(dev), '--rootBase', rootBase], {
  cwd: workspace,
  env: { ...process.env, CI: '1', NO_COLOR: '1', NODE_ENV: undefined, SAIL_SSR: undefined },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let devOutput = ''
devServer.stdout.on('data', (chunk: Buffer) => (devOutput += chunk.toString()))
devServer.stderr.on('data', (chunk: Buffer) => (devOutput += chunk.toString()))
const devUrl = `http://localhost:${dev}/${rootBase}/importmap.js`
for (let tries = 0; ; tries++) {
  if (devServer.exitCode !== null) throw new Error(`sail dev exited:\n${devOutput}`)
  const answered = await fetch(devUrl).then(
    (response) => response.ok,
    () => false,
  )
  if (answered) break
  if (tries > 600) throw new Error(`sail dev does not answer on ${devUrl}:\n${devOutput}`)
  await new Promise((resolve) => setTimeout(resolve, 100))
}

// Last: playwright.config.ts waits for this port
// The render endpoint too (`sail serve --render`): the streamed pages call it as a backend would
const { server } = createServeServer({
  distDir,
  rootBase,
  port,
  hostname: 'localhost',
  releaseTtl: 0,
  render: { origin: ORIGIN, secret: RENDER_SECRET },
})
console.log(`Server rendering served on ${BASE}, its pages on http://localhost:${pages}, sail dev on port ${dev}`)

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    devServer.kill('SIGTERM')
    server.close()
    pagesServer.close()
    renderer.close()
    // sail dev's Vite servers let go of the workspace first
    devServer.once('exit', () => {
      remove()
      process.exit(0)
    })
    setTimeout(() => {
      devServer.kill('SIGKILL')
      remove()
      process.exit(0)
    }, 3000).unref()
  })
}
