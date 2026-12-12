/**
 * E2E helper for nuxt.e2e.ts (`mariner-fe/nuxt`, server rendering, experimental): a Nuxt 4 app on port 4915 whose pages
 * render islands of the ssr project's build (ssr-entry.ts: the workspace in the temp dir, `dist/e2e-ssr`; it waits
 * until 4901 answers, which it does once the build is done) in Nuxt's own process, with the built package, and serve the
 * build's files under `/e2e-ssr/` (`serve: true`: the islands' URLs root-relative). The app is written to a temp dir
 * with its own `node_modules`: Nuxt and Vue linked from the repo's installs, mariner-fe copied (as installed: the module
 * names its runtime by its path, Nitro leaves the package to Node and traces it into the output) with its dependencies
 * linked; `nuxt build`, then the output's server.
 *
 * The app's pages (`app.vue` writes two links):
 *
 * - `/`: vue-shop, react-app and page-ssr (its cargo given by the page: no run), in one pass;
 * - `/other`: vue-shop again (a client-side navigation mounts it in the browser);
 * - `/canary`: canary-app, v1 or v2 by the visitor's seed;
 * - `/client`: client-only islands (`:ssr="false"`): page-ssr with its cargo given, react-app;
 * - `/routed/gone`: react-routes under the base `/routed`, whose loader redirects to `/routed/orders`, the same page at
 *   that route (`islandRedirects`).
 *
 * A second app on 4916 (`NUXT_E2E.http`), built beside it, renders over HTTP: `mariner: { rootBase, origin }` with no
 * `dist`, the endpoint and its secret from `MARINER_RENDER_URL` and `MARINER_RENDER_SECRET` at run time (the ssr
 * project's `sail serve --render` on 4901, which serves the build's files too); its `/` and `/canary` the first app's.
 *
 * `nuxt dev` on 4918 (`NUXT_E2E.dev`) runs a third app, `mariner: { dist, rootBase }`, with pages of its own: `/dev` and
 * `/dev/next` (vue-shop and react-app, their cargo given by the page: no run in `sail dev`, whose runs the ssr project
 * counts; `#to-dev-next`, `#to-dev`): in development the islands render through the `sail dev` running on 4903
 * (ssr-entry.ts's, root base `e2e-ssr`), found by its note, from the apps' sources; no `MARINER_RENDER_URL` in its
 * environment. Started with the builds; the servers once it answered `/dev`.
 *
 * The same three apps on Nuxt 5 (`NUXT5_E2E`: 4919, 4920 and `nuxt dev` on 4923): its nightly, from the fixture project
 * `e2e/nuxt5/`, where `nuxt` is the nightly as a Nuxt 5 app installs it (Nitro 3, h3 2). Its first app renders in a
 * render thread (`threads: 1`), whose script the module has Nitro trace into the output; `/threads` answers the threads
 * the server's process started and those that failed or stopped (JSON).
 *
 * SIGTERM (playwright.config.ts) stops the servers and removes the apps; the workspace is ssr-entry.ts's.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { NUXT5_E2E, NUXT_E2E, RENDER_SECRET, SSR_E2E } from './ssr-workspace'

const { workspace, rootBase, port } = SSR_E2E
const packageDir = fileURLToPath(new URL('..', import.meta.url))
/** Where Nuxt 5 is installed: the fixture project's `node_modules` (`nuxt` the nightly, Vue, vue-router) */
const nuxt5Dir = path.join(packageDir, 'e2e/nuxt5')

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
if (!fs.existsSync(path.join(packageDir, 'dist/nuxt/index.mjs'))) {
  throw new Error('mariner-fe is not built: pnpm build in packages/mariner')
}
if (!fs.existsSync(path.join(nuxt5Dir, 'node_modules/nuxt/package.json'))) {
  throw new Error(`Nuxt 5 is not installed in ${nuxt5Dir}: pnpm install`)
}

const own = JSON.parse(fs.readFileSync(path.join(packageDir, 'package.json'), 'utf8')) as {
  dependencies: Record<string, string>
}
const apps: string[] = []
// An earlier run's apps: the runner kills the process group (SIGKILL) once its command exited, which can come while
// `remove` is still deleting them. One E2E run at a time (the ports are fixed): removed here
for (const name of fs.readdirSync(os.tmpdir())) {
  if (name.startsWith('mariner-e2e-nuxt-')) fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true })
}

/**
 * An app in the temp dir: its node_modules (the repo's Nuxt and Vue, or with `five` the fixture's Nuxt 5, Vue and
 * vue-router; mariner-fe as installed: its files copied, its dependencies linked), its config's `mariner` options and
 * its files
 */
const makeApp = (five: boolean, mariner: Record<string, unknown>, files: Record<string, string>) => {
  const app = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-e2e-nuxt-'))
  apps.push(app)
  const write = (file: string, text: string) => {
    fs.mkdirSync(path.dirname(path.join(app, file)), { recursive: true })
    fs.writeFileSync(path.join(app, file), text)
  }
  const modules = path.join(app, 'node_modules')
  const link = (name: string, from: string) => {
    const target = path.join(modules, name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.symlinkSync(fs.realpathSync(path.join(from, 'node_modules', name)), target, 'dir')
  }
  for (const name of five ? ['nuxt', 'vue', 'vue-router'] : ['nuxt', 'vue']) link(name, five ? nuxt5Dir : packageDir)
  fs.mkdirSync(path.join(modules, 'mariner-fe'), { recursive: true })
  fs.cpSync(path.join(packageDir, 'dist'), path.join(modules, 'mariner-fe/dist'), { recursive: true })
  fs.copyFileSync(path.join(packageDir, 'package.json'), path.join(modules, 'mariner-fe/package.json'))
  for (const name of Object.keys(own.dependencies)) link(name, packageDir)

  write('package.json', JSON.stringify({ name: 'mariner-e2e-nuxt', private: true, type: 'module' }))
  write(
    'nuxt.config.ts',
    `export default defineNuxtConfig({
  compatibilityDate: '2026-01-01',
  modules: ['mariner-fe/nuxt'],
  mariner: ${JSON.stringify(mariner)},
  // The app's packages are linked from the repo, outside its own folders: nuxt dev on Nuxt 5 loads Nitro's through Vite
  vite: { server: { fs: { allow: [${JSON.stringify(path.resolve(packageDir, '../..'))}] } } },
  telemetry: false,
  devtools: { enabled: false },
})
`,
  )
  write(
    'app/app.vue',
    `<template>
  <div>
    <nav><NuxtLink id="to-home" to="/">home</NuxtLink> <NuxtLink id="to-other" to="/other">other</NuxtLink></nav>
    <NuxtPage />
  </div>
</template>
`,
  )
  for (const [file, text] of Object.entries(files)) write(file, text)
  return app
}

const INDEX = `<template>
  <main>
    <MarinerIsland name="vue-shop" id="shop" :props="{ name: 'Ada' }" fallback="loading the shop" />
    <p id="between">the app</p>
    <MarinerIsland name="react-app" id="react" :props="{ title: 'Hello' }" fallback="loading react" />
    <MarinerIsland name="page-ssr" id="who" :cargo="{ user: 'Ada <the app>' }" />
  </main>
</template>
`
const PAGES = {
  'app/pages/index.vue': INDEX,
  'app/pages/other.vue': `<template>
  <main><MarinerIsland name="vue-shop" id="shop-other" :props="{ name: 'Bea' }" fallback="loading the shop" /></main>
</template>
`,
  'app/pages/canary.vue': `<template>
  <main><MarinerIsland name="canary-app" id="canary" /></main>
</template>
`,
  'app/pages/client.vue': `<template>
  <main>
    <MarinerIsland name="page-ssr" id="who" :ssr="false" :cargo="{ user: 'Bea' }" fallback="loading who" />
    <MarinerIsland name="react-app" id="react" :ssr="false" :props="{ title: 'Hello' }" fallback="loading react" />
  </main>
</template>
`,
  'app/pages/routed/[...path].vue': `<template>
  <main><MarinerIsland name="react-routes" id="orders" base="/routed" fallback="loading the orders" /></main>
</template>
`,
}
// Over HTTP: no dir, the runtime from the Mariner server's origin
const HTTP_PAGES = { 'app/pages/index.vue': INDEX, 'app/pages/canary.vue': PAGES['app/pages/canary.vue'] }

// nuxt dev: the islands from the apps' sources
const devPage = (suffix: string, name: string, title: string, link: string) => `<template>
  <main>
    <NuxtLink id="${link}" to="${suffix ? '/dev' : '/dev/next'}">${suffix ? 'dev' : 'next'}</NuxtLink>
    <MarinerIsland name="vue-shop" id="shop${suffix}" :props="{ name: '${name}' }" :cargo="{ greeting: 'dev cargo', run: 1 }" fallback="loading the shop" />
    <MarinerIsland name="react-app" id="react${suffix}" :props="{ title: '${title}' }" :cargo="{ greeting: 'dev cargo', run: 1 }" fallback="loading react" />
  </main>
</template>
`
const DEV_PAGES = {
  'app/pages/dev/index.vue': devPage('', 'Ada', 'Hello', 'to-dev-next'),
  'app/pages/dev/next.vue': devPage('-2', 'Bea', 'Hi', 'to-dev'),
}

// /threads: the threads the server's process started, counted from before the first render, and those that ended
const THREADS = {
  'server/plugins/threads.mjs': `import { subscribe } from 'node:diagnostics_channel'

export default () => {
  const threads = { online: 0, ended: 0 }
  globalThis.e2eThreads = threads
  subscribe('worker_threads', ({ worker }) => {
    worker.once('online', () => threads.online++)
    worker.once('exit', () => threads.ended++)
  })
}
`,
  'server/routes/threads.mjs': 'export default () => globalThis.e2eThreads\n',
}

/** Each Nuxt's three apps: in process (Nuxt 5's in a render thread), over HTTP, `nuxt dev` */
const inProcess = { dist, rootBase, serve: true, releaseTtl: 0, islandRedirects: true }
const overHttp = { rootBase, origin: `http://localhost:${port}` }
const versions = [
  {
    ports: NUXT_E2E,
    app: makeApp(false, inProcess, PAGES),
    http: makeApp(false, overHttp, HTTP_PAGES),
    dev: makeApp(false, { dist, rootBase }, DEV_PAGES),
  },
  {
    ports: NUXT5_E2E,
    app: makeApp(true, { ...inProcess, threads: 1 }, { ...PAGES, ...THREADS }),
    http: makeApp(true, overHttp, HTTP_PAGES),
    dev: makeApp(true, { dist, rootBase }, DEV_PAGES),
  },
]

const remove = () => {
  for (const one of apps) fs.rmSync(one, { recursive: true, force: true })
}
const env = { ...process.env, NUXT_TELEMETRY_DISABLED: '1' }
const servers: ChildProcess[] = []
const fail = (message: string): never => {
  for (const server of servers) server.kill('SIGTERM')
  remove()
  throw new Error(message)
}
// In development without an endpoint of its own: the running sail dev's
const devServers = versions.map(({ dev, ports }) => {
  const nuxt = path.join(dev, 'node_modules/nuxt/bin/nuxt.mjs')
  const server = spawn(process.execPath, [nuxt, 'dev', '--port', String(ports.dev), '--host', 'localhost'], {
    cwd: dev,
    env: { ...env, NODE_ENV: undefined, MARINER_RENDER_URL: undefined, MARINER_RENDER_SECRET: undefined },
    stdio: 'inherit',
  })
  servers.push(server)
  return { server, port: ports.dev }
})
const build = (dir: string) =>
  new Promise<void>((resolve, reject) => {
    const nuxt = path.join(dir, 'node_modules/nuxt/bin/nuxt.mjs')
    const output: string[] = []
    const child = spawn(process.execPath, [nuxt, 'build'], { cwd: dir, env })
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => output.push(chunk.toString()))
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error(`nuxt build failed in ${dir}:\n${output.join('')}`)),
    )
  })
await Promise.all(versions.flatMap(({ app, http }) => [build(app), build(http)])).catch((error: Error) =>
  fail(error.message),
)
// nuxt dev answers a loading page until it is ready: /dev with its islands
for (const { server, port: devPort } of devServers) {
  for (let tries = 0; ; tries++) {
    if (server.exitCode !== null) fail(`nuxt dev on ${devPort} exited`)
    const text = await fetch(`http://localhost:${devPort}/dev`).then(
      (response) => (response.ok ? response.text() : ''),
      () => '',
    )
    if (text.includes('<mariner-island')) break
    if (tries > 600) fail(`nuxt dev does not answer /dev on ${devPort}`)
    await sleep(250)
  }
}
const serve = (dir: string, listen: number, extra: Record<string, string> = {}) => {
  const server = spawn(process.execPath, [path.join(dir, '.output/server/index.mjs')], {
    cwd: dir,
    env: { ...env, PORT: String(listen), ...extra },
    stdio: 'inherit',
  })
  servers.push(server)
}
// Nuxt 4's first app last: playwright.config.ts waits for its port
for (const { app, http, ports } of versions.toReversed()) {
  serve(http, ports.http, {
    MARINER_RENDER_URL: `http://localhost:${port}/${rootBase}/_mariner/render`,
    MARINER_RENDER_SECRET: RENDER_SECRET,
  })
  serve(app, ports.port)
  console.log(
    `[nuxt-entry] http://localhost:${ports.port} (${app}), over HTTP http://localhost:${ports.http}, nuxt dev http://localhost:${ports.dev}`,
  )
}

const stop = () => {
  for (const server of servers) server.kill('SIGTERM')
  remove()
  process.exit(0)
}
for (const server of servers) {
  server.once('exit', (code) => {
    for (const other of servers) if (other !== server) other.kill('SIGTERM')
    remove()
    process.exit(code ?? 1)
  })
}
process.on('SIGTERM', stop)
process.on('SIGINT', stop)
