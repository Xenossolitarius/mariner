import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'

// mariner-fe/nitro (experimental), end to end: a workspace of three apps (inline, runtime and build cargo; the
// build app shares a package) built twice with the built CLI (v1, v2 live, a 50% canary of v1 for the inline
// app), then a Nitro project around its dist dir built with `nitro build`: the node preset run from
// `.output/server/index.mjs`, and edge presets built (cloudflare-module run in Node, its Workers module stubbed)

const pkgDir = path.resolve(__dirname, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'

let workspace: string
let server: ChildProcess | undefined
let origin: string
let serverOutput = ''

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}

const run = (args: string[], env: Record<string, string> = {}) => {
  const result = spawnSync(process.execPath, args, {
    cwd: workspace,
    encoding: 'utf-8',
    timeout: 180_000,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', ...env },
  })
  if (result.status !== 0) throw new Error(`${args.join(' ')} failed:\n${result.stdout}\n${result.stderr}`)
  return `${result.stdout}\n${result.stderr}`
}

/** An app that renders the release its code is from, its cargo and its props */
const navigator = (app: string, imports = '') => `${imports}const cargo = useCargo()
export const navigator = {
  mount(element, props = {}) {
    element.textContent = JSON.stringify({ app: ${JSON.stringify(app)}, code: import.meta.env.MARINER_IT_RELEASE, cargo, props })
    return { update() {}, unmount() {} }
  },
}
`
/** Its cargo: the release it was built in, and a number for each run of any cargo in the process */
const CARGO = `export const cargo = async () => ({
  release: import.meta.env.MARINER_IT_RELEASE,
  run: (globalThis.__marinerItRuns = (globalThis.__marinerItRuns ?? 0) + 1),
})
`

/** The Nitro config: the module, and route rules over Mariner's URLs */
const nitroConfig = (
  moduleOptions: Record<string, unknown>,
  routeRules: Record<string, unknown>,
) => `import { defineConfig } from 'nitro'
import { mariner } from 'mariner-fe/nitro'

export default defineConfig({
  compatibilityDate: '2026-12-01',
  modules: [mariner(${JSON.stringify({ dist: './dist', rootBase: ROOT_BASE, ...moduleOptions })})],
  routeRules: ${JSON.stringify(routeRules)},
})
`

const nitroBuild = (preset: string, moduleOptions: Record<string, unknown>, routeRules: Record<string, unknown>) => {
  write('nitro.config.mjs', nitroConfig(moduleOptions, routeRules))
  fs.rmSync(path.join(workspace, '.output'), { recursive: true, force: true })
  return run([path.join(workspace, 'node_modules/nitro/dist/cli/index.mjs'), 'build', '--preset', preset])
}

/** Every file of a build output, relative to it */
const outputFiles = (dir: string): string[] =>
  fs
    .readdirSync(dir, { recursive: true, encoding: 'utf-8' })
    .filter((file) => fs.statSync(path.join(dir, file)).isFile())

const get = (url: string, headers: Record<string, string> = {}, init: RequestInit = {}) =>
  fetch(`${origin}/${ROOT_BASE}${url}`, { headers, redirect: 'manual', ...init })

const cargoOf = async (response: Response) =>
  JSON.parse(/^export default (.*);\n$/.exec(await response.text())![1]) as { release: string; run: number }
const inlineCargoOf = async (response: Response) =>
  JSON.parse(/^const __MARINER_CARGO__=(.*);\n/.exec(await response.text())![1]) as { release: string; run: number }

beforeAll(async () => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-nitro-')))
  write('package.json', '{ "name": "it-nitro", "private": true, "type": "module" }\n')
  write('inline-app/mariner.config.js', "export default { mariner: 'inline-app', cargo: { mode: 'inline' } }\n")
  write('runtime-app/mariner.config.js', "export default { mariner: 'runtime-app' }\n")
  write(
    'build-app/mariner.config.js',
    "export default { mariner: 'build-app', cargo: { mode: 'build' }, shared: ['tiny-lib'] }\n",
  )
  for (const app of ['inline-app', 'runtime-app']) write(`${app}/navigator.js`, navigator(app))
  write('build-app/navigator.js', navigator('build-app', "import { tiny } from 'tiny-lib'\nconsole.debug(tiny)\n"))
  for (const app of ['inline-app', 'runtime-app', 'build-app']) write(`${app}/cargo.js`, CARGO)
  write(
    'build-app/node_modules/tiny-lib/package.json',
    '{ "name": "tiny-lib", "version": "1.2.3", "type": "module", "exports": "./index.js" }\n',
  )
  write('build-app/node_modules/tiny-lib/index.js', "export const tiny = 'tiny'\n")
  for (const release of ['v1', 'v2']) {
    const args = ['build', '--all', '--cargo', 'runtime', '--rootBase', ROOT_BASE, '--release', release, '--overrides']
    run([cli, ...args], { MARINER_IT_RELEASE: release })
  }
  run([cli, 'promote', 'inline-app', 'v1', '--canary', '50', '--rootBase', ROOT_BASE])

  // The packages the Nitro config imports, as an install would link them
  fs.mkdirSync(path.join(workspace, 'node_modules'), { recursive: true })
  fs.symlinkSync(fs.realpathSync(path.join(pkgDir, 'node_modules/nitro')), path.join(workspace, 'node_modules/nitro'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'))
}, 300_000)

/** Stops the node preset's server, if it runs */
const stopServer = async () => {
  if (!server || server.exitCode !== null || server.signalCode !== null) return
  const exited = new Promise((resolve) => server!.once('exit', resolve))
  server.kill('SIGKILL')
  await exited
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

afterAll(async () => {
  await stopServer()
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
}, 30_000)

describe('mariner-fe/nitro — the node preset, run', () => {
  let buildOutput: string

  beforeAll(async () => {
    buildOutput = nitroBuild(
      'node',
      { overrides: true },
      {
        // Cargo kept per session and per release choice for 60 s
        [`/${ROOT_BASE}/runtime-app/cargo-data.js`]: {
          cache: { maxAge: 60, allowCookies: ['session', 'mariner_release'], varies: ['mariner-release'] },
        },
        // Inline cargo kept per canary seed and release choice (cookie, header and the import map's query)
        [`/${ROOT_BASE}/inline-app/navigator.js`]: {
          cache: {
            maxAge: 60,
            allowCookies: ['mariner_release', 'mariner_seed'],
            varies: ['mariner-release'],
            allowQuery: ['mariner', 'mariner_seed'],
          },
        },
        // A cache rule over what Mariner revalidates: it stores nothing, and Mariner's no-cache stays
        [`/${ROOT_BASE}/runtime-app/navigator.js`]: { cache: { maxAge: 60 } },
        [`/${ROOT_BASE}/build-app/**`]: { headers: { 'x-team': 'build' } },
        [`/${ROOT_BASE}/legacy/**`]: { redirect: { to: `/${ROOT_BASE}/runtime-app/**`, status: 301 } },
      },
    )
    const port = await freePort()
    origin = `http://127.0.0.1:${port}`
    server = spawn(process.execPath, ['.output/server/index.mjs'], {
      cwd: workspace,
      env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', SAIL_OVERRIDE_SECRET: '' },
    })
    const read = (chunk: Buffer) => {
      serverOutput += chunk.toString()
    }
    server.stdout!.on('data', read)
    server.stderr!.on('data', read)
    // Up when it answers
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

  it('builds the dist dir into the server: no files read at run time', () => {
    expect(buildOutput).not.toContain('[mariner]')
    const files = outputFiles(path.join(workspace, '.output/server'))
    // Every cargo module is in the build (each release's too)
    const code = files
      .filter((file) => file.endsWith('.mjs'))
      .map((file) => fs.readFileSync(path.join(workspace, '.output/server', file), 'utf-8'))
    expect(code.filter((text) => text.includes('__marinerItRuns')).length).toBeGreaterThan(0)
  })

  it("serves navigator.js, the island, the import map and _shared with Mariner's headers", async () => {
    const navigator = await get('/build-app/navigator.js', { Origin: 'https://host.test' })
    expect(navigator.status).toBe(200)
    expect(Object.fromEntries(navigator.headers)).toMatchObject({
      'access-control-allow-origin': 'https://host.test',
      'access-control-allow-credentials': 'true',
      'cache-control': 'no-cache',
      'content-type': 'application/javascript; charset=utf-8',
      etag: expect.stringMatching(/^"[\w-]{8}"$/),
      'x-team': 'build',
    })
    expect(navigator.headers.get('vary')).toBe('Cookie, Mariner-Release, Origin')
    const notModified = await get('/build-app/navigator.js', { 'If-None-Match': navigator.headers.get('etag')! })
    expect(notModified.status).toBe(304)

    const island = await get('/mariner-island.js')
    expect(island.headers.get('cache-control')).toBe('no-cache')
    expect(island.headers.get('etag')).toMatch(/^"[\w-]{8}"$/)
    const islandCode = await island.text()
    expect(islandCode).toContain('mariner-island')
    // Its content-hashed copy and sourcemap (the record names them): immutable
    const record = JSON.parse(
      fs.readFileSync(path.join(workspace, 'dist', ROOT_BASE, 'mariner-island.json'), 'utf-8'),
    ) as {
      file: string
      map: string
    }
    const hashedIsland = await get(`/${record.file}`)
    expect(hashedIsland.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(await hashedIsland.text()).toBe(islandCode)
    expect((await get(`/${record.map}`)).headers.get('cache-control')).toBe('public, max-age=31536000, immutable')

    const map = await get('/importmap.js')
    const mapText = await map.text()
    expect(mapText.split('\n')[0]).toBe('// mariner-import-map: names-only')
    expect(mapText).toContain(`"file":"${record.file}"`)
    expect(map.headers.get('cache-control')).toBe('no-cache')
    // The inline app's canary: a seed for the page
    expect(map.headers.get('set-cookie')).toMatch(
      new RegExp(`^mariner_seed=[\\w-]+; Max-Age=2592000; Path=/${ROOT_BASE}/; SameSite=Lax; HttpOnly$`),
    )

    const sharedDir = path.join(workspace, 'dist', ROOT_BASE, '_shared/tiny-lib@1')
    const hashed = fs.readdirSync(sharedDir).find((file) => /^index-[\w-]{8}\.js$/.test(file))!
    const shared = await get(`/_shared/tiny-lib@1/${hashed}`)
    expect(shared.status).toBe(200)
    expect(shared.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(await shared.text()).toContain('tiny')

    for (const url of [
      '/_releases/runtime-app/v1/release.json',
      '/_releases/runtime-app/v1/cargo.mjs',
      '/runtime-app/cargo.mjs',
      '/nope.js',
    ]) {
      expect((await get(url)).status, url).toBe(404)
    }
    const moved = await get('/legacy/navigator.js')
    expect(moved.status).toBe(301)
    expect(moved.headers.get('location')).toBe(`/${ROOT_BASE}/runtime-app/navigator.js`)
  })

  it("runs the cargo once per cookie within the cache rule's maxAge", async () => {
    const runs = async (headers: Record<string, string>) => {
      const response = await get('/runtime-app/cargo-data.js', headers)
      return { ...(await cargoOf(response)), cache: response.headers.get('x-cache') }
    }
    const a = await runs({ Cookie: 'session=a' })
    expect(a).toMatchObject({ release: 'v2', cache: 'MISS' })
    expect(await runs({ Cookie: 'session=a' })).toEqual({ ...a, cache: 'HIT' })
    expect(await runs({ Cookie: 'session=a' })).toEqual({ ...a, cache: 'HIT' })
    // A cookie the rule does not name: the same entry
    expect((await runs({ Cookie: 'session=a; theme=dark' })).run).toBe(a.run)
    const b = await runs({ Cookie: 'session=b' })
    expect(b.run).toBeGreaterThan(a.run)
    expect((await runs({ Cookie: 'session=b' })).run).toBe(b.run)
    expect((await runs({ Cookie: 'session=a' })).run).toBe(a.run)
    // The release choice is keyed: an override runs its release's cargo, kept apart
    const v1 = await runs({ 'Mariner-Release': 'runtime-app@v1' })
    expect(v1.release).toBe('v1')
    expect((await runs({ 'Mariner-Release': 'runtime-app@v1' })).run).toBe(v1.run)
    // CORS on a hit
    const hit = await get('/runtime-app/cargo-data.js', { Cookie: 'session=a', Origin: 'https://host.test' })
    expect(hit.headers.get('x-cache')).toBe('HIT')
    expect(hit.headers.get('access-control-allow-origin')).toBe('https://host.test')
    expect(hit.headers.get('access-control-allow-credentials')).toBe('true')
    expect(hit.headers.get('vary')).toMatch(/Origin/)
    // The cache's own validators
    const revalidated = await get('/runtime-app/cargo-data.js', {
      Cookie: 'session=a',
      'If-None-Match': hit.headers.get('etag')!,
    })
    expect(revalidated.status).toBe(304)
  })

  it('answers inline cargo for the canary side of the seed cookie, kept per seed', async () => {
    const sides = new Map<string, string>()
    for (const seed of 'abcdefghijklmnop') {
      const response = await get('/inline-app/navigator.js', { Cookie: `mariner_seed=${seed}` })
      const data = await inlineCargoOf(response)
      if (!sides.has(data.release)) sides.set(data.release, seed)
      if (sides.size === 2) break
    }
    expect([...sides.keys()].sort()).toEqual(['v1', 'v2'])
    for (const [release, seed] of sides) {
      const first = await get('/inline-app/navigator.js', { Cookie: `mariner_seed=${seed}` })
      const text = await first.text()
      // The release's code with the release's cargo
      expect(text).toContain(`"release":"${release}"`)
      expect(text).toContain(`code:\`${release}\``)
      const again = await get('/inline-app/navigator.js', { Cookie: `mariner_seed=${seed}` })
      expect(again.headers.get('x-cache')).toBe('HIT')
      expect(await again.text()).toBe(text)
    }
    // No seed yet: one is drawn and set, and nothing is cached
    const drawn = await get('/inline-app/navigator.js')
    expect(drawn.headers.get('set-cookie')).toMatch(/^mariner_seed=/)
    expect(drawn.headers.get('cache-control')).toBe('no-store')
    const next = await get('/inline-app/navigator.js')
    expect((await inlineCargoOf(next)).run).not.toBe((await inlineCargoOf(drawn)).run)
  })

  it("takes overrides from the module's options: the endpoint sets the cookie, the cookie picks the release", async () => {
    const live = await (await get('/runtime-app/navigator.js')).text()
    const endpoint = await get('/_mariner/override?runtime-app=v1&return=/page')
    expect(endpoint.status).toBe(302)
    expect(endpoint.headers.get('location')).toBe(`${origin}/page`)
    const cookie = endpoint.headers.get('set-cookie')!
    expect(cookie).toBe(`mariner_release=runtime-app%40v1; Path=/${ROOT_BASE}/; SameSite=Lax; HttpOnly`)
    const chosen = await (await get('/runtime-app/navigator.js', { Cookie: cookie.split(';')[0] })).text()
    expect(chosen).not.toBe(live)
    expect(chosen).toContain('`v1`')
  })

  it('answers preflights, and a cache rule never stores what Mariner revalidates', async () => {
    const preflight = await get(
      '/runtime-app/navigator.js',
      {
        Origin: 'https://host.test',
        'Access-Control-Request-Method': 'GET',
        'Access-Control-Request-Headers': 'mariner-release',
      },
      { method: 'OPTIONS' },
    )
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe('https://host.test')
    expect(preflight.headers.get('access-control-allow-headers')).toBe('mariner-release')
    expect(preflight.headers.get('access-control-allow-methods')).toBe('GET, HEAD')

    for (let i = 0; i < 2; i++) {
      const response = await get('/runtime-app/navigator.js')
      expect(response.headers.get('cache-control')).toBe('no-cache')
      expect(response.headers.get('x-cache')).toBe('MISS')
    }
    expect(serverOutput).toContain(
      `[mariner] /${ROOT_BASE}/runtime-app/navigator.js: a cache rule applies, but every load revalidates it (no-cache): nothing is cached`,
    )
  })

  afterAll(stopServer, 30_000)
})

describe('mariner-fe/nitro — edge presets, built', () => {
  /** The Worker build run in Node: `cloudflare:workers` stubbed, `fetch(request, env, ctx)` called as Workers does */
  const RUN_WORKER = `import { registerHooks } from 'node:module'
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === 'cloudflare:workers'
      ? { url: 'data:text/javascript,export class DurableObject {}; export const env = {}', shortCircuit: true }
      : next(specifier, context),
})
const worker = (await import(process.argv[2])).default
const waits = []
const ctx = { waitUntil: (promise) => waits.push(promise), passThroughOnException() {} }
const results = []
for (const [url, headers] of JSON.parse(process.argv[3])) {
  const response = await worker.fetch(new Request('https://edge.test' + url, { headers }), {}, ctx)
  results.push({ status: response.status, headers: Object.fromEntries(response.headers), body: await response.text() })
}
await Promise.all(waits)
console.log(JSON.stringify(results))
`

  it('cloudflare-module: every cargo bundled, no Node-only module, and it answers (Workers stubbed)', () => {
    const output = nitroBuild(
      'cloudflare-module',
      { overrides: true, canary: { 'inline-app': null }, preview: true },
      {
        [`/${ROOT_BASE}/runtime-app/cargo-data.js`]: {
          cache: { maxAge: 60, allowCookies: ['mariner_release'], varies: ['mariner-release'] },
        },
      },
    )
    expect(output).toContain('[mariner] preview needs a Node preset')
    const dir = path.join(workspace, '.output/server')
    const files = outputFiles(dir)
    const code = files
      .filter((file) => file.endsWith('.mjs'))
      .map((file) => fs.readFileSync(path.join(dir, file), 'utf-8'))
    expect(code.some((text) => text.includes('__marinerItRuns'))).toBe(true)
    // Neither the dir on disk nor the preview pages: nothing that reads the file system
    for (const marker of ['nodeFiles', 'renderPreviewPage', 'node:fs']) {
      expect(
        code.filter((text) => text.includes(marker)),
        marker,
      ).toEqual([])
    }

    write('run-worker.mjs', RUN_WORKER)
    const requests = [
      ['/cdn/runtime-app/cargo-data.js', {}],
      ['/cdn/runtime-app/cargo-data.js', {}],
      ['/cdn/runtime-app/cargo-data.js', { 'Mariner-Release': 'runtime-app@v1' }],
      ['/cdn/inline-app/navigator.js', {}],
      ['/cdn/runtime-app/navigator.js', { Origin: 'https://host.test' }],
      ['/cdn/_releases/runtime-app/v1/release.json', {}],
      ['/cdn/_preview/', {}],
    ]
    const [first, again, override, inline, navigator, record, preview] = JSON.parse(
      run([path.join(workspace, 'run-worker.mjs'), path.join(dir, 'index.mjs'), JSON.stringify(requests)])
        .trim()
        .split('\n')[0],
    ) as { status: number; headers: Record<string, string>; body: string }[]
    const data = (body: string) =>
      JSON.parse(/^export default (.*);\n$/.exec(body)![1]) as { release: string; run: number }
    expect(data(first.body).release).toBe('v2')
    expect(again.headers['x-cache']).toBe('HIT')
    expect(data(again.body).run).toBe(data(first.body).run)
    expect(data(override.body).release).toBe('v1')
    // The canary is off through the module's options: no seed, the live release
    expect(inline.headers['set-cookie']).toBeUndefined()
    expect(inline.body).toMatch(/^const __MARINER_CARGO__=\{"release":"v2"/)
    expect(navigator.headers).toMatchObject({
      'cache-control': 'no-cache',
      'access-control-allow-origin': 'https://host.test',
    })
    expect(record.status).toBe(404)
    expect(preview.status).toBe(404)
  })

  it('deno-server: builds, with every cargo and the preview pages (a Node-compatible preset)', () => {
    const output = nitroBuild('deno-server', { overrides: true, preview: true }, {})
    expect(output).not.toContain('[mariner]')
    const dir = path.join(workspace, '.output/server')
    const code = outputFiles(dir)
      .filter((file) => file.endsWith('.mjs'))
      .map((file) => fs.readFileSync(path.join(dir, file), 'utf-8'))
    expect(code.some((text) => text.includes('__marinerItRuns'))).toBe(true)
    expect(code.some((text) => text.includes('Deno.serve'))).toBe(true)
    expect(code.some((text) => text.includes('renderPreviewPage'))).toBe(true)
  })
})
