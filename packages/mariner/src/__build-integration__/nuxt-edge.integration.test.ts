import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net, { type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { BUN, DENO } from './runtimes'
import { startWorkerd, type Workerd } from './workerd'

// mariner-fe/nuxt on an edge preset (server rendering, experimental), in Cloudflare's own runtime: a Nuxt 4 and a Nuxt 5
// app built with Nitro's `cloudflare_module` preset (which resolves `mariner-fe/nuxt/server` by its `workerd` condition:
// no renderer, over HTTP only) and served by workerd, their islands rendered by the render endpoint of the built
// `createMarinerHandler` in the test's process, over a workspace of one plain `ssr` app built with the built CLI. The same
// apps on Nitro's `bun` and `deno_server` presets, run by Bun and Deno: the islands rendered in the server's process, the
// build's files from it too (`dist`, `serve: true`)

const pkgDir = path.resolve(__dirname, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'it-nuxt-edge'
const SECRET = 'it-edge-secret'
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

let dir: string
let mariner: http.Server
let origin: string
/** Each render call: its secret, and the visitor it was for (the call's JSON carries the visitor's headers) */
let calls: { authorization: string | undefined; cookie: string | undefined }[] = []
const workers: Workerd[] = []

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
  fs.writeFileSync(path.join(dir, file), content)
}

const run = (cwd: string, args: string[]) => {
  const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf-8', timeout: 180_000, env: ENV })
  if (result.status !== 0) throw new Error(`${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`)
}

const NAVIGATOR = `import { defineNavigator, escapeHtml, resolveTarget, useCargo } from 'mariner-fe/navigator'

const html = (props) => '<p class="edge">' + escapeHtml(useCargo()?.greeting) + ' ' + escapeHtml(props.name) + '</p>'

export const navigator = defineNavigator({
  mount(target, props = {}) {
    resolveTarget(target).innerHTML = html(props)
    return { update() {}, unmount: () => resolveTarget(target).replaceChildren() }
  },
  render: async (props = {}) => ({ html: html(props) }),
  hydrate: (target) => ({ update() {}, unmount: () => resolveTarget(target).replaceChildren() }),
})
`

/** A Nuxt app in the temp dir, its packages as `nuxt-entry.ts` (e2e) has them: mariner-fe copied, the rest linked */
const buildNuxt = (
  name: string,
  { from, packages }: { from: string; packages: string[] },
  config: { mariner: Record<string, unknown>; nitro: Record<string, unknown> },
) => {
  const modules = path.join(dir, name, 'node_modules')
  const link = (dependency: string, at: string) => {
    fs.mkdirSync(path.dirname(path.join(modules, dependency)), { recursive: true })
    const target = fs.realpathSync(path.join(at, 'node_modules', dependency))
    fs.symlinkSync(target, path.join(modules, dependency), 'junction')
  }
  for (const dependency of packages) link(dependency, from)
  fs.cpSync(path.join(pkgDir, 'dist'), path.join(modules, 'mariner-fe/dist'), { recursive: true })
  fs.copyFileSync(path.join(pkgDir, 'package.json'), path.join(modules, 'mariner-fe/package.json'))
  const own = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')) as {
    dependencies: Record<string, string>
  }
  for (const dependency of Object.keys(own.dependencies)) link(dependency, pkgDir)
  write(`${name}/package.json`, JSON.stringify({ name, private: true, type: 'module' }))
  write(
    `${name}/nuxt.config.ts`,
    `export default defineNuxtConfig({
  compatibilityDate: '2025-06-01',
  modules: ['mariner-fe/nuxt'],
  mariner: ${JSON.stringify(config.mariner)},
  nitro: ${JSON.stringify(config.nitro)},
  telemetry: false,
  devtools: { enabled: false },
})
`,
  )
  write(
    `${name}/app/app.vue`,
    `<script setup>
const name = useRoute().query.name ?? 'Ada'
</script>
<template>
  <main><MarinerIsland name="edge-app" id="edge" :props="{ name }" fallback="loading" /></main>
</template>
`,
  )
  // A page, so vue-router is on and the route has its query
  write(`${name}/app/pages/index.vue`, '<template><div /></template>\n')
  run(path.join(dir, name), [path.join(modules, 'nuxt/bin/nuxt.mjs'), 'build'])
  return path.join(dir, name, '.output/server')
}

beforeAll(async () => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-nuxt-edge-')))
  write('apps/package.json', '{ "name": "it-nuxt-edge", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(dir, 'apps/node_modules'))
  fs.symlinkSync(pkgDir, path.join(dir, 'apps/node_modules/mariner-fe'), 'junction')
  write(
    'apps/edge-app/mariner.config.js',
    "export default { mariner: 'edge-app', ssr: true, cargo: { mode: 'runtime' } }\n",
  )
  write('apps/edge-app/navigator.js', NAVIGATOR)
  write('apps/edge-app/cargo.js', "export const cargo = () => ({ greeting: 'hello' })\n")
  run(path.join(dir, 'apps'), [cli, 'build', '--all', '--rootBase', ROOT_BASE])

  const { createMarinerHandler, toNodeListener } = (await import(
    path.join(pkgDir, 'dist/server/index.mjs')
  )) as typeof import('../server/index')
  const handler = createMarinerHandler({
    dist: path.join(dir, 'apps/dist'),
    rootBase: ROOT_BASE,
    render: { secret: SECRET },
  })
  const noted: typeof handler = Object.assign(async (request: Request) => {
    if (request.method === 'POST') {
      const input = (await request.clone().json()) as { request: { headers?: { cookie?: string } } }
      calls.push({
        authorization: request.headers.get('authorization') ?? undefined,
        cookie: input.request.headers?.cookie,
      })
    }
    return handler(request)
  }, handler)
  mariner = http.createServer(toNodeListener(noted))
  await new Promise<void>((resolve) => mariner.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${(mariner.address() as AddressInfo).port}`
}, 120_000)

afterAll(async () => {
  for (const worker of workers) await worker.stop()
  mariner?.closeAllConnections()
  await new Promise((resolve) => mariner?.close(resolve))
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
}, 30_000)

const NUXTS = [
  { name: 'nuxt4', from: pkgDir, packages: ['nuxt', 'vue'] },
  { name: 'nuxt5', from: path.join(pkgDir, 'e2e/nuxt5'), packages: ['nuxt', 'vue', 'vue-router'] },
]

describe.each(NUXTS)('mariner-fe/nuxt on Cloudflare, in workerd — $name', ({ name, ...nuxt }) => {
  let output: string
  const serve = async (bindings: Record<string, string>) => {
    const worker = await startWorkerd(output, bindings)
    workers.push(worker)
    return worker
  }

  beforeAll(() => {
    output = buildNuxt(name, nuxt, {
      mariner: { rootBase: ROOT_BASE, origin },
      nitro: { preset: 'cloudflare_module', cloudflare: { nodeCompat: true, deployConfig: true } },
    })
  }, 180_000)

  it('renders the islands over HTTP, each request its own page view', async () => {
    const worker = await serve({
      MARINER_RENDER_URL: `${origin}/${ROOT_BASE}/_mariner/render`,
      MARINER_RENDER_SECRET: SECRET,
    })
    calls = []
    const names = ['Ada', 'Bea', 'Cleo', 'Dora']
    const pages = await Promise.all(
      names.map(async (who) => {
        const response = await fetch(`${worker.origin}/?name=${who}`, { headers: { Cookie: `mariner_seed=${who}` } })
        expect(response.status).toBe(200)
        expect(response.headers.get('cache-control')).toBe('no-store')
        return response.text()
      }),
    )
    names.forEach((who, index) => {
      expect(pages[index]).toContain(`<p class="edge">hello ${who}</p></mariner-island>`)
      expect(pages[index]).toMatch(/<mariner-island id="edge" name="edge-app" src="[^"]*\/navigator-[\w-]+\.js" ssr/)
      expect(pages[index]).toMatch(/<script [^>]*data-mariner="cargo" data-app="edge-app"[^>]*>\{"greeting":"hello"\}/)
    })
    // One call per visitor, in whatever order they came
    expect(calls).toHaveLength(names.length)
    expect(new Set(calls.map(({ cookie }) => cookie))).toEqual(new Set(names.map((who) => `mariner_seed=${who}`)))
    expect(new Set(calls.map(({ authorization }) => authorization))).toEqual(new Set([`Bearer ${SECRET}`]))
    expect(worker.output()).toBe('')
  })

  it('leaves the islands to the browser when the endpoint does not render, with one line in the log', async () => {
    const worker = await serve({
      MARINER_RENDER_URL: `${origin}/${ROOT_BASE}/_mariner/render`,
      MARINER_RENDER_SECRET: 'another',
    })
    const response = await fetch(worker.origin)
    expect(response.status).toBe(200)
    const page = await response.text()
    expect(page).toMatch(/<mariner-island id="edge" name="edge-app" [^>]*>loading<\/mariner-island>/)
    expect(page).not.toMatch(/<mariner-island [^>]* ssr/)
    expect(worker.output().match(/\[mariner\] nuxt/g)).toHaveLength(1)
    expect(worker.output()).toContain('the render endpoint answered 401')
  })
})

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => resolve(port))
    })
  })

describe.each(
  NUXTS.flatMap((nuxt) => [
    { ...nuxt, preset: 'bun', runtime: BUN },
    { ...nuxt, preset: 'deno_server', runtime: DENO },
  ]),
)('mariner-fe/nuxt in process — $name, the $preset preset on $runtime.name', ({ name, preset, runtime, ...nuxt }) => {
  let server: ChildProcess | undefined
  let at: string
  let output = ''

  beforeAll(async () => {
    const built = buildNuxt(`${name}-${preset}`, nuxt, {
      mariner: { dist: path.join(dir, 'apps/dist'), rootBase: ROOT_BASE, serve: true },
      nitro: { preset },
    })
    const port = await freePort()
    at = `http://127.0.0.1:${port}`
    const [command, ...args] = runtime.command()
    const started = spawn(command, [...args, path.join(built, 'index.mjs')], {
      cwd: path.dirname(built),
      env: { ...ENV, PORT: String(port), NITRO_HOST: '127.0.0.1' },
    })
    server = started
    started.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()))
    started.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()))
    // Asked until it answers: Nuxt 5's server prints nothing as it starts where `TEST` is set, as Vitest does
    const deadline = Date.now() + 30_000
    for (;;) {
      if (started.exitCode !== null || started.signalCode !== null || Date.now() > deadline)
        throw new Error(`the server did not start:\n${output}`)
      const answer = await fetch(`${at}/${ROOT_BASE}/importmap.js`).catch(() => undefined)
      await answer?.body?.cancel()
      if (answer) return
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }, 180_000)

  afterAll(async () => {
    if (!server || server.exitCode !== null || server.signalCode !== null) return
    server.kill('SIGKILL')
    await new Promise((resolve) => server!.once('exit', resolve))
  }, 30_000)

  it('renders the islands, each request its own page view', async () => {
    const names = ['Ada', 'Bea', 'Cleo', 'Dora']
    const pages = await Promise.all(names.map(async (who) => fetch(`${at}/?name=${who}`)))
    for (const [index, response] of pages.entries()) {
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const page = await response.text()
      expect(page).toContain(`<p class="edge">hello ${names[index]}</p></mariner-island>`)
      expect(page).toMatch(/<script [^>]*data-mariner="cargo" data-app="edge-app"[^>]*>\{"greeting":"hello"\}/)
    }
    expect(output).not.toContain('[mariner]')
  })

  it("serves the build's files with their own headers, as sail serve does", async () => {
    const page = await (await fetch(at)).text()
    const src = page.match(/<mariner-island [^>]* src="([^"]+)"/)![1]!
    const map = `/${ROOT_BASE}/importmap.js`
    for (const file of [src, map]) {
      const response = await fetch(at + file)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toMatch(/\/javascript/)
      expect(response.headers.get('cache-control')).toMatch(file === map ? /^no-cache$/ : /immutable/)
      expect((await response.text()).length).toBeGreaterThan(100)
    }
    expect((await fetch(`${at}/${ROOT_BASE}/nowhere.js`)).status).toBe(404)
  })
})
