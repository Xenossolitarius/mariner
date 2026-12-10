import './production-env'
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { type ChildProcess, spawn, spawnSync } from 'node:child_process'
import { buildNavigator, createBuildServer } from '../server/build/build'
import { buildCargo } from '../server/build/build-cargo'
import { getMarinerSetup } from '../setup'
import { createMarinerHandler } from '../server/serve/mariner-handler'
import { headerName } from '../server/serve/node-adapter'
import { loadAppBundles, serveHandlerOptions, type ServeOptions } from '../server/serve'
import type { ServerOptions } from '../server/options'
import type { MarinerProject } from '../setup'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/navigator-output'
import type { ReleaseRecord } from '../server/releases/types'
import type { MarinerHandler, MarinerHandlerOptions } from '../server/serve/handler'
import { CARGO_INLINE_LINE } from '../constants'
import { readNavigatorCode } from './navigator-code'
import fs from 'node:fs/promises'
import realFs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'

// Integration tests for the cargo modes:
// 1. build (the default): useCargo() replaced with the data, no built cargo
// 2. runtime: useCargo() imports /<rootBase>/<app>/cargo-data.js, cargo.mjs built separately; the serve handler
//    answers cargo-data.js per request by running cargo.mjs
// 3. inline: navigator.js starts with the inline cargo line, cargo.mjs built separately; the serve handler puts
//    the request's data in navigator.js
// 4. Mixed modes through the built CLI (`pnpm build` first), in a workspace of its own in a temp dir: each app's
//    `cargo.mode`, else --cargo; an invalid mode fails its app; --import-map with an inline app; page apps (with a
//    cargo.ts, dev's sample, and without): no data, no cargo.mjs, the browser code reading only the embedded script
//
// Each under its own `it-cargo-*` root base in the repo's dist/ (removed before and after).

const pkgDir = path.resolve(__dirname, '../..')
const monorepoRoot = path.resolve(pkgDir, '../..')
const rootBase = 'it-cargo'
const ROOT_BASES = ['it-cargo', 'it-cargo-runtime', 'it-cargo-serve', 'it-cargo-inline', 'it-cargo-ssr']
const distDir = path.join(monorepoRoot, 'dist', rootBase)
let originalCwd: string
let app1: MarinerProject
let allProjects: MarinerProject[]

function makeOptions(overrides = {}): ServerOptions {
  return {
    setup: { projects: allProjects, global: { fleet: null } },
    projects: allProjects,
    env: { command: 'build', mode: 'production' },
    rootBase,
    ...overrides,
  } as ServerOptions
}

const removeRootBases = () =>
  Promise.all(ROOT_BASES.map((base) => fs.rm(path.join(monorepoRoot, 'dist', base), { recursive: true, force: true })))

beforeAll(async () => {
  originalCwd = process.cwd()
  process.chdir(monorepoRoot)

  await removeRootBases()

  const setup = await getMarinerSetup({ command: 'build', mode: 'production' })
  allProjects = setup.projects.filter((p) => p.isValid)
  app1 = allProjects.find((p) => p.mariner === 'app1')!

  // Build app1 with build cargo (the default: the data in the code)
  await buildNavigator(makeOptions(), app1)
}, 120000)

afterAll(async () => {
  process.chdir(originalCwd)
  await removeRootBases()
})

/** What the serve handler answers for a URL of a dist dir */
async function request(options: ServeOptions, url: string) {
  const response = await createMarinerHandler(serveHandlerOptions(options))(new Request(`http://localhost${url}`))
  const headers: Record<string, string> = {}
  for (const [name, value] of response.headers) headers[headerName(name)] = value
  const raw = response.body ? Buffer.from(await response.arrayBuffer()) : undefined
  return { status: response.status, body: raw?.toString() ?? '', raw, headers }
}

const serveOptionsOf = (base: string): ServeOptions => ({
  distDir: path.join(monorepoRoot, 'dist', base),
  rootBase: base,
  port: 3000,
  hostname: 'localhost',
})

const manifestOf = (dir: string) =>
  JSON.parse(realFs.readFileSync(path.join(dir, 'mariner-manifest.json'), 'utf-8')) as AppManifest

describe('cargo — build mode (the default)', () => {
  it('produces navigator.js in dist, with the data in its code', async () => {
    const code = await readNavigatorCode(path.join(distDir, 'app1'))
    expect(code).toContain('Hello from server')
    expect(code).not.toContain('cargo-data.js')
    expect(code.startsWith(CARGO_INLINE_LINE)).toBe(false)
  })

  it('does not produce a built cargo (only runtime and inline do), and the manifest says build', () => {
    expect(realFs.existsSync(path.join(distDir, 'app1', 'cargo.mjs'))).toBe(false)
    expect(realFs.existsSync(path.join(distDir, 'app1', 'cargo.js'))).toBe(false)
    expect(manifestOf(path.join(distDir, 'app1')).cargo).toBe('build')
  })
})

describe('cargo — runtime build', () => {
  const runtimeDistDir = path.join(monorepoRoot, 'dist', 'it-cargo-runtime')

  beforeAll(async () => {
    await buildNavigator(makeOptions({ rootBase: 'it-cargo-runtime', cargo: 'runtime' }), app1)
    // Build cargo separately (as sail build does for runtime and inline apps)
    await buildCargo(app1, path.join(runtimeDistDir, 'app1'))
  }, 60000)

  it('produces cargo.mjs alongside navigator.js, one module', async () => {
    const navStat = await fs.stat(path.join(runtimeDistDir, 'app1', 'navigator.js'))
    const cargoStat = await fs.stat(path.join(runtimeDistDir, 'app1', 'cargo.mjs'))
    expect(realFs.existsSync(path.join(runtimeDistDir, 'app1', 'cargo.js'))).toBe(false)
    expect(navStat.isFile()).toBe(true)
    expect(cargoStat.isFile()).toBe(true)
  })

  it('cargo.mjs contains the cargo function', async () => {
    const code = await fs.readFile(path.join(runtimeDistDir, 'app1', 'cargo.mjs'), 'utf-8')
    expect(code).toContain('cargo')
    expect(code).toContain('export')
  })

  it('cargo.mjs is executable and returns data', async () => {
    const cargoPath = path.join(runtimeDistDir, 'app1', 'cargo.mjs')
    const mod = await import(`${cargoPath}?t=${Date.now()}`)
    const cargoFn = mod.cargo ?? mod.default
    expect(typeof cargoFn).toBe('function')

    const data = await cargoFn()
    expect(data).toHaveProperty('greeting')
    expect(data).toHaveProperty('features')
  })

  it('the 2.x ssr option fails before building, naming cargo: runtime', async () => {
    await expect(
      createBuildServer({ ...makeOptions({ rootBase: 'it-cargo-ssr' }), ssr: true } as never),
    ).rejects.toThrow("the ssr option is now cargo: 'runtime'")
    expect(realFs.existsSync(path.join(monorepoRoot, 'dist', 'it-cargo-ssr'))).toBe(false)
  })
})

describe('cargo — serve handler (runtime)', () => {
  const serveOptions = serveOptionsOf('it-cargo-serve')
  const serveDistDir = serveOptions.distDir

  beforeAll(async () => {
    await buildNavigator(makeOptions({ rootBase: 'it-cargo-serve', cargo: 'runtime' }), app1)
    await buildCargo(app1, path.join(serveDistDir, 'app1'))
  }, 60000)

  it('loads bundles from dist with cargo detection', () => {
    const bundles = loadAppBundles(serveDistDir)
    const app1Bundle = bundles.find((b) => b.name === 'app1')

    expect(app1Bundle).toBeDefined()
    expect(app1Bundle!.cargoPath).toBe(path.join(serveDistDir, 'app1', 'cargo.mjs'))
    expect(app1Bundle!.manifest?.cargo).toBe('runtime')
  })

  it('the navigator imports its cargo from the per-request cargo-data module', async () => {
    const code = await readNavigatorCode(path.join(serveDistDir, 'app1'))
    expect(code).toContain('/it-cargo-serve/app1/cargo-data.js')
    expect(code).not.toContain('Hello from server')
  })

  it('serves cargo data as a module, run per request and never cached', async () => {
    const res = await request(serveOptions, '/it-cargo-serve/app1/cargo-data.js')

    expect(res.status).toBe(200)
    expect(res.headers['Content-Type']).toBe('application/javascript; charset=utf-8')
    expect(res.headers['Cache-Control']).toBe('no-store')
    expect(res.headers['Vary']).toBe('Origin, Cookie, Mariner-Release')
    expect(res.body).toContain('Hello from server')
  })

  it('cargo data is valid JSON', async () => {
    const res = await request(serveOptions, '/it-cargo-serve/app1/cargo-data.js')

    const match = res.body.match(/^export default (.+);\n$/)
    expect(match).not.toBeNull()

    const data = JSON.parse(match![1])
    expect(data.greeting).toBe('Hello from server')
    expect(data.features).toEqual({ darkMode: true, beta: false })
  })

  it('serves navigator.js, the code, without cargo in it and always revalidated', async () => {
    const navigator = await request(serveOptions, '/it-cargo-serve/app1/navigator.js')
    expect(navigator.status).toBe(200)
    expect(navigator.body).toContain('/it-cargo-serve/app1/cargo-data.js')
    expect(navigator.body).not.toContain('Hello from server')
    expect(navigator.headers['Cache-Control']).toBe('no-cache')
    expect(loadAppBundles(serveDistDir).find((b) => b.name === 'app1')!.manifest!.entry).toBe('navigator.js')
  })

  it('apps without cargo have no cargo-data route', async () => {
    const cargo = path.join(serveDistDir, 'app1', 'cargo.mjs')
    realFs.renameSync(cargo, `${cargo}.off`)
    try {
      expect((await request(serveOptions, '/it-cargo-serve/app1/cargo-data.js')).status).toBe(404)
    } finally {
      realFs.renameSync(`${cargo}.off`, cargo)
    }
  })
})

describe('cargo — inline build and serve', () => {
  const serveOptions = serveOptionsOf('it-cargo-inline')
  const appDir = path.join(serveOptions.distDir, 'app1')

  beforeAll(async () => {
    await buildNavigator(makeOptions({ rootBase: 'it-cargo-inline', cargo: 'inline' }), app1)
    await buildCargo(app1, appDir)
  }, 60000)

  it('navigator.js starts with the inline cargo line, its data null, and has neither the data nor cargo-data.js', () => {
    const code = realFs.readFileSync(path.join(appDir, 'navigator.js'), 'utf-8')
    expect(code.startsWith(CARGO_INLINE_LINE)).toBe(true)
    expect(code.indexOf('/*mariner:cargo*/')).toBe(CARGO_INLINE_LINE.indexOf('/*mariner:cargo*/'))
    expect(code.split('/*mariner:cargo*/')).toHaveLength(2)
    expect(code).not.toContain('Hello from server')
    expect(code).not.toContain('cargo-data.js')
    // The cargo module reads the constant
    expect(code).toContain('__MARINER_CARGO__')
    expect(realFs.existsSync(path.join(appDir, 'cargo.mjs'))).toBe(true)
  })

  it('the manifest says inline, its entry is navigator.js, with no integrity for it', () => {
    const manifest = manifestOf(appDir)
    expect(manifest.cargo).toBe('inline')
    expect(manifest.entry).toBe('navigator.js')
    expect(manifest.pointer).toBeUndefined()
    expect(manifest.integrity['navigator.js']).toBeUndefined()
    expect(Object.keys(manifest.integrity).every((file) => manifest.files.includes(file))).toBe(true)
  })

  it("serves navigator.js with the request's data in place of the marker, never stored", async () => {
    const built = realFs.readFileSync(path.join(appDir, 'navigator.js'))
    const first = await request(serveOptions, '/it-cargo-inline/app1/navigator.js')
    expect(first.status).toBe(200)
    expect(first.headers['Content-Type']).toBe('application/javascript; charset=utf-8')
    expect(first.headers['Cache-Control']).toBe('no-store')
    expect(first.headers['Vary']).toBe('Origin, Cookie, Mariner-Release')
    expect(first.headers['ETag']).toBeUndefined()

    const line = first.body.slice(0, first.body.indexOf('\n') + 1)
    const literal = line.match(/^const __MARINER_CARGO__=(.+);\n$/)![1]
    expect(JSON.parse(literal)).toMatchObject({ greeting: 'Hello from server', features: { darkMode: true } })
    // The code after the line is byte for byte as built
    expect(first.raw!.subarray(Buffer.byteLength(line)).equals(built.subarray(CARGO_INLINE_LINE.length))).toBe(true)
  })

  it('has no cargo-data.js route', async () => {
    expect((await request(serveOptions, '/it-cargo-inline/app1/cargo-data.js')).status).toBe(404)
  })

  it('without its cargo.mjs (a deploy that lost it) navigator.js still loads, its data null', async () => {
    // (A cargo that throws gives null too: serve.test.ts; here Vitest's module runner would keep the first cargo.mjs)
    const cargoFile = path.join(appDir, 'cargo.mjs')
    realFs.renameSync(cargoFile, `${cargoFile}.kept`)
    try {
      const res = await request(serveOptions, '/it-cargo-inline/app1/navigator.js')
      expect(res.status).toBe(200)
      expect(res.body.startsWith('const __MARINER_CARGO__=null;\n')).toBe(true)
    } finally {
      realFs.renameSync(`${cargoFile}.kept`, cargoFile)
    }
  })
})

// --- Mixed modes through the built CLI ---

/** A plain app that calls useCargo() (the plugin replaces the call; no import needed) */
const NAVIGATOR = `const cargo = useCargo()
export const navigator = { mount: (element) => { element.textContent = JSON.stringify(cargo) } }
`
const PLAIN_NAVIGATOR = `export const navigator = { mount: (element) => { element.textContent = 'plain' } }
`
const cargoOf = (name: string) => `export const cargo = async () => ({ from: 'cargo of ${name}' })
`

describe('cargo — mixed modes (sail build)', () => {
  let workspace: string
  const outOf = (base: string) => path.join(workspace, 'dist', base)

  const write = (file: string, content: string) => {
    realFs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
    realFs.writeFileSync(path.join(workspace, file), content)
  }
  const app = (name: string, config: string, cargo = true) => {
    write(`${name}/mariner.config.js`, `export default { mariner: '${name}'${config} }\n`)
    write(`${name}/navigator.js`, cargo ? NAVIGATOR : PLAIN_NAVIGATOR)
    if (cargo) write(`${name}/cargo.js`, cargoOf(name))
  }

  const sail = (args: string[], env: Record<string, string> = {}) =>
    spawnSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), ...args], {
      cwd: workspace,
      encoding: 'utf-8',
      timeout: 120_000,
      env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', ...env },
    })
  const build = (args: string[], env?: Record<string, string>) => {
    const result = sail(['build', ...args, '--json'], env)
    return { status: result.status, stderr: result.stderr, report: JSON.parse(result.stdout) as BuildReport }
  }

  let linked: ReturnType<typeof build>
  let mapped: ReturnType<typeof build>

  beforeAll(() => {
    workspace = realFs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-cargo-'))
    write('package.json', '{ "name": "it-cargo-modes", "private": true, "type": "module" }\n')
    app('inline-app', ", cargo: { mode: 'inline' }")
    app('runtime-app', '')
    app('build-app', ", cargo: { mode: 'build' }")
    app('plain-app', '', false)
    // Cargo from the page: page-app's cargo.js is dev's sample (never built), page-bare has none
    app('page-app', ", cargo: { mode: 'page' }")
    write('page-bare/mariner.config.js', "export default { mariner: 'page-bare', cargo: { mode: 'page' } }\n")
    write('page-bare/navigator.js', NAVIGATOR)
    linked = build(['--all', '--cargo', 'runtime', '--rootBase', 'it-cargo-mixed'])
    mapped = build(['--all', '--import-map', '--rootBase', 'it-cargo-map'], { SAIL_CARGO: 'inline' })
  }, 240_000)

  afterAll(() => {
    realFs.rmSync(workspace, { recursive: true, force: true })
  })

  it("each app's config mode wins over --cargo, the apps without one take it", () => {
    expect(linked.status, linked.stderr).toBe(0)
    expect(linked.report.cargo).toBe('runtime')
    const modes = Object.fromEntries(linked.report.apps.map((one) => [one.name, one.cargo]))
    expect(modes).toEqual({
      'build-app': 'build',
      'inline-app': 'inline',
      'page-app': 'page',
      'page-bare': 'page',
      'plain-app': null,
      'runtime-app': 'runtime',
    })
    for (const [name, mode] of Object.entries(modes)) {
      expect(manifestOf(path.join(outOf('it-cargo-mixed'), name)).cargo).toBe(mode)
    }
  })

  it('the output of each mode: data in the code, cargo-data.js, the inline line; cargo.mjs only where serve runs it', () => {
    const dir = outOf('it-cargo-mixed')
    const code = (name: string) => realFs.readFileSync(path.join(dir, name, 'navigator.js'), 'utf-8')
    expect(code('build-app')).toContain('cargo of build-app')
    expect(code('runtime-app')).toContain('/it-cargo-mixed/runtime-app/cargo-data.js')
    expect(code('runtime-app')).not.toContain('cargo of')
    expect(code('inline-app').startsWith(CARGO_INLINE_LINE)).toBe(true)
    expect(code('inline-app')).not.toContain('cargo of')
    expect(code('inline-app')).not.toContain('cargo-data.js')
    // page: the embedded script alone (else null), no data, no import, with or without a cargo.ts (dev's sample)
    for (const name of ['page-app', 'page-bare']) {
      expect(code(name)).toContain(`[data-app="${name}"]`)
      expect(code(name)).not.toContain('cargo of')
      expect(code(name)).not.toContain('cargo-data.js')
      expect(code(name)).not.toContain('__MARINER_CARGO__')
    }

    const all = ['build-app', 'inline-app', 'page-app', 'page-bare', 'plain-app', 'runtime-app']
    const cargoFiles = all.filter((name) => realFs.existsSync(path.join(dir, name, 'cargo.mjs')))
    expect(cargoFiles).toEqual(['inline-app', 'runtime-app'])
    // Built as cargo.mjs alone (an ES module whatever package.json says), never cargo.js
    expect(all.some((name) => realFs.existsSync(path.join(dir, name, 'cargo.js')))).toBe(false)
  })

  it('the built handler gives a page app no cargo-data.js and its navigator.js as built (revalidated)', async () => {
    const server = (await import(pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href)) as {
      createMarinerHandler: (options: MarinerHandlerOptions) => MarinerHandler
    }
    const handler = server.createMarinerHandler({ dist: path.join(workspace, 'dist'), rootBase: 'it-cargo-mixed' })
    try {
      const data = await handler(new Request('http://localhost/it-cargo-mixed/page-app/cargo-data.js'))
      expect(data.status).toBe(404)
      const code = await handler(new Request('http://localhost/it-cargo-mixed/page-app/navigator.js'))
      expect(code.status).toBe(200)
      expect(code.headers.get('cache-control')).toBe('no-cache')
      expect(await code.text()).not.toContain('cargo of')
    } finally {
      handler.close()
    }
  })

  it('the releases keep the cargo of the apps sail serve runs it for', () => {
    const dir = outOf('it-cargo-mixed')
    for (const [name, kept] of [
      ['inline-app', true],
      ['runtime-app', true],
      ['build-app', false],
      ['page-app', false],
    ] as const) {
      const id = linked.report.releases!.apps.find((one) => one.name === name)!.id
      const recordDir = path.join(dir, '_releases', name, id)
      const record = JSON.parse(realFs.readFileSync(path.join(recordDir, 'release.json'), 'utf-8')) as ReleaseRecord
      expect(!!record.cargo).toBe(kept)
      expect(realFs.existsSync(path.join(recordDir, 'cargo.mjs'))).toBe(kept)
    }
    // An inline release's copy of navigator.js has no integrity: pages load navigator.js with the data
    const inline = linked.report.releases!.apps.find((one) => one.name === 'inline-app')!.id
    const record = JSON.parse(
      realFs.readFileSync(path.join(dir, '_releases', 'inline-app', inline, 'release.json'), 'utf-8'),
    ) as ReleaseRecord
    expect(record.manifest.integrity[record.manifest.entry]).toBeUndefined()
  })

  it('a dir an earlier mariner-fe built (cargo.js, live and released) runs as before: the built handler, a build, a rollback', async () => {
    const server = (await import(pathToFileURL(path.join(pkgDir, 'dist/server/index.mjs')).href)) as {
      createMarinerHandler: (options: MarinerHandlerOptions) => MarinerHandler
    }
    // it-cargo-mixed as 3.0 wrote it: each built cargo named cargo.js (its data told apart), live and in its release
    const old = outOf('it-cargo-old')
    realFs.cpSync(outOf('it-cargo-mixed'), old, { recursive: true })
    const legacy = (dir: string) => {
      realFs.rmSync(path.join(dir, 'cargo.mjs'))
      realFs.writeFileSync(path.join(dir, 'cargo.js'), "export const cargo = async () => ({ from: 'a 3.0 build' })\n")
    }
    const first: Record<string, string> = {}
    for (const name of ['inline-app', 'runtime-app']) {
      first[name] = linked.report.releases!.apps.find((one) => one.name === name)!.id
      legacy(path.join(old, name))
      legacy(path.join(old, '_releases', name, first[name]))
    }
    const ask = async (url: string) => {
      const handler = server.createMarinerHandler({ dist: path.join(workspace, 'dist'), rootBase: 'it-cargo-old' })
      try {
        const response = await handler(new Request(`http://localhost/it-cargo-old${url}`))
        return { status: response.status, text: await response.text() }
      } finally {
        handler.close()
      }
    }
    expect((await ask('/runtime-app/cargo-data.js')).text).toBe('export default {"from":"a 3.0 build"};\n')
    expect((await ask('/inline-app/navigator.js')).text).toMatch(/^const __MARINER_CARGO__=\{"from":"a 3.0 build"\};\n/)
    expect((await ask('/runtime-app/cargo.js')).status).toBe(404)

    // A build into it: cargo.mjs alone in the app's dir, recorded so; the earlier release keeps its cargo.js
    const next = build(['-n', 'runtime-app', '--cargo', 'runtime', '--rootBase', 'it-cargo-old', '--release', 'next'])
    expect(next.status, next.stderr).toBe(0)
    expect(realFs.readdirSync(path.join(old, 'runtime-app')).filter((file) => file.startsWith('cargo'))).toEqual([
      'cargo.mjs',
    ])
    expect(realFs.existsSync(path.join(old, '_releases', 'runtime-app', 'next', 'cargo.mjs'))).toBe(true)
    expect(realFs.existsSync(path.join(old, '_releases', 'runtime-app', first['runtime-app'], 'cargo.js'))).toBe(true)
    expect((await ask('/runtime-app/cargo-data.js')).text).toBe('export default {"from":"cargo of runtime-app"};\n')
    expect((await ask('/runtime-app/cargo.mjs')).status).toBe(404)

    // Rolled back to the release 3.0 recorded: its cargo.js alone, run again
    const rollback = sail(['rollback', 'runtime-app', first['runtime-app'], '--rootBase', 'it-cargo-old'])
    expect(rollback.status, rollback.stderr).toBe(0)
    expect(realFs.readdirSync(path.join(old, 'runtime-app')).filter((file) => file.startsWith('cargo'))).toEqual([
      'cargo.js',
    ])
    expect((await ask('/runtime-app/cargo-data.js')).text).toBe('export default {"from":"a 3.0 build"};\n')
  }, 120_000)

  it('--import-map: an inline app keeps its code at navigator.js, no pointer, named without integrity', () => {
    expect(mapped.status, mapped.stderr).toBe(0)
    expect(mapped.report.cargo).toBe('inline')
    const dir = outOf('it-cargo-map')
    const inline = manifestOf(path.join(dir, 'inline-app'))
    expect(inline).toMatchObject({ cargo: 'inline', entry: 'navigator.js', links: 'pointer' })
    expect(inline.pointer).toBeUndefined()
    // The config's build mode still wins; plain-app has no cargo
    expect(manifestOf(path.join(dir, 'build-app')).cargo).toBe('build')
    expect(manifestOf(path.join(dir, 'runtime-app')).cargo).toBe('inline')
    expect(manifestOf(path.join(dir, 'page-app')).cargo).toBe('page')
    expect(manifestOf(path.join(dir, 'plain-app'))).toMatchObject({ cargo: null, pointer: 'navigator.js' })

    const map = JSON.parse(realFs.readFileSync(path.join(dir, 'importmap.json'), 'utf-8')) as {
      imports: Record<string, string>
      integrity?: Record<string, string>
    }
    expect(map.imports['navigator:inline-app']).toBe('/it-cargo-map/inline-app/navigator.js')
    expect(map.imports['navigator:plain-app']).toMatch(/^\/it-cargo-map\/plain-app\/navigator-[\w-]+\.js$/)
    expect(map.integrity?.['/it-cargo-map/inline-app/navigator.js']).toBeUndefined()
    expect(map.integrity?.[map.imports['navigator:plain-app']]).toMatch(/^sha384-/)
  })

  it("an invalid cargo.mode fails that app's build, naming the modes", () => {
    app('bad-app', ", cargo: { mode: 'ssr' }")
    try {
      const bad = build(['-n', 'bad-app', '--rootBase', 'it-cargo-bad'])
      expect(bad.status).toBe(1)
      const failed = bad.report.apps.find((one) => one.name === 'bad-app')!
      expect(failed.status).toBe('failed')
      expect(failed.error).toContain('cargo.mode must be one of build, runtime, inline, page, got "ssr"')
    } finally {
      realFs.rmSync(path.join(workspace, 'bad-app'), { recursive: true, force: true })
    }
  })

  it('--ssr fails before building, naming --cargo runtime', () => {
    const result = sail(['build', '--all', '--ssr', '--rootBase', 'it-cargo-ssr'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('--cargo runtime')
    expect(realFs.existsSync(outOf('it-cargo-ssr'))).toBe(false)
  })
})

// --- The server's environment: a runtime or inline cargo reads process.env when it runs, a build cargo when it builds

/** Read where the cargo runs; NODE_ENV stays the build's (replaced in cargo.mjs) */
const ENV_CARGO = `export const cargo = () => ({
  probe: process.env.CARGO_PROBE ?? null,
  global: globalThis.process.env.CARGO_PROBE ?? null,
  nodeEnv: process.env.NODE_ENV ?? null,
})
`
/** A plain server-rendered app (no import: the plugin rewrites useCargo()), its cargo as text in its HTML */
const ENV_SSR_NAVIGATOR = `const text = () => JSON.stringify(useCargo())
const escape = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')
export const navigator = {
  mount: (element) => {
    element.textContent = text()
    return { update() {}, unmount() {} }
  },
  render: async () => ({ html: \`<p class="env">\${escape(text())}</p>\` }),
}
`

describe("cargo — the server's environment (process.env read when the cargo runs)", () => {
  const ENV_BASE = 'it-cargo-env'
  /** sail serve's port (the range this suite's servers take) */
  const PORT = 4940
  let workspace: string
  let server: ChildProcess | undefined
  let output = ''
  // As a user runs it: NODE_ENV unset, and no CARGO_PROBE when building
  const env = (extra: Record<string, string> = {}) => {
    const values: Record<string, string | undefined> = {
      ...process.env,
      NO_COLOR: '1',
      FORCE_COLOR: undefined,
      CI: '1',
      NODE_ENV: undefined,
      CARGO_PROBE: undefined,
      ...extra,
    }
    return values as NodeJS.ProcessEnv
  }
  const write = (file: string, content: string) => {
    realFs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
    realFs.writeFileSync(path.join(workspace, file), content)
  }
  const sailBuild = (names: string, extra?: Record<string, string>) =>
    spawnSync(process.execPath, [path.join(pkgDir, 'bin/index.mjs'), 'build', '-n', names, '--rootBase', ENV_BASE], {
      cwd: workspace,
      encoding: 'utf-8',
      timeout: 120_000,
      env: env(extra),
    })
  const fetchServed = async (url: string) => {
    const response = await fetch(`http://127.0.0.1:${PORT}/${ENV_BASE}${url}`)
    return { status: response.status, text: await response.text(), cache: response.headers.get('cache-control') }
  }

  beforeAll(async () => {
    workspace = realFs.realpathSync(realFs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-cargo-env-')))
    write('package.json', '{ "name": "it-cargo-env", "private": true, "type": "module" }\n')
    realFs.mkdirSync(path.join(workspace, 'node_modules'))
    realFs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
    for (const [name, config] of [
      ['env-runtime', "cargo: { mode: 'runtime' }"],
      ['env-inline', "cargo: { mode: 'inline' }"],
      ['env-build', "cargo: { mode: 'build' }"],
      ['env-ssr', "ssr: true, cargo: { mode: 'runtime' }"],
    ]) {
      write(`${name}/mariner.config.js`, `export default { mariner: '${name}', ${config} }\n`)
      write(`${name}/navigator.js`, name === 'env-ssr' ? ENV_SSR_NAVIGATOR : NAVIGATOR)
      write(`${name}/cargo.js`, ENV_CARGO)
    }
    const built = sailBuild('env-runtime,env-inline,env-ssr')
    if (built.status !== 0) throw new Error(`sail build failed:\n${built.stdout}\n${built.stderr}`)
    // A build cargo runs in the build: its value is the build's environment
    const baked = sailBuild('env-build', { CARGO_PROBE: 'build-time' })
    if (baked.status !== 0) throw new Error(`sail build failed:\n${baked.stdout}\n${baked.stderr}`)

    // sail serve with the variable set only now, and another NODE_ENV than the build's
    server = spawn(
      process.execPath,
      [
        path.join(pkgDir, 'bin/index.mjs'),
        'serve',
        '--rootBase',
        ENV_BASE,
        '--hostname',
        '127.0.0.1',
        '--port',
        `${PORT}`,
      ],
      { cwd: workspace, env: env({ CARGO_PROBE: 'run-time', NODE_ENV: 'development' }) },
    )
    server.stdout!.on('data', (chunk: Buffer) => (output += chunk.toString()))
    server.stderr!.on('data', (chunk: Buffer) => (output += chunk.toString()))
    for (let tries = 0; ; tries++) {
      if (server.exitCode !== null) throw new Error(`sail serve exited (${server.exitCode}):\n${output}`)
      if (tries > 300) throw new Error(`sail serve did not start:\n${output}`)
      const ready = await fetch(`http://127.0.0.1:${PORT}/${ENV_BASE}/_mariner/ready`).catch(() => undefined)
      if (ready?.status === 200) break
      await sleep(100)
    }
  }, 240_000)

  afterAll(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = new Promise((resolve) => server!.once('exit', resolve))
      server.kill('SIGTERM')
      await exited
    }
    if (workspace) realFs.rmSync(workspace, { recursive: true, force: true })
  }, 30_000)

  it('cargo.mjs keeps process.env (and globalThis.process.env) as written, NODE_ENV replaced', () => {
    for (const name of ['env-runtime', 'env-inline', 'env-ssr']) {
      const code = realFs.readFileSync(path.join(workspace, 'dist', ENV_BASE, name, 'cargo.mjs'), 'utf-8')
      expect(code).toContain('process.env.CARGO_PROBE')
      expect(code).toContain('globalThis.process.env.CARGO_PROBE')
      expect(code).not.toContain('{}.CARGO_PROBE')
      expect(code).not.toContain('process.env.NODE_ENV')
    }
  })

  it("a runtime cargo's cargo-data.js carries sail serve's value", async () => {
    const data = await fetchServed('/env-runtime/cargo-data.js')
    expect(data.status, output).toBe(200)
    expect(data.cache).toBe('no-store')
    expect(data.text).toBe('export default {"probe":"run-time","global":"run-time","nodeEnv":"production"};\n')
  })

  it("an inline cargo's navigator.js carries sail serve's value", async () => {
    const code = await fetchServed('/env-inline/navigator.js')
    expect(code.status, output).toBe(200)
    expect(code.text.split('\n')[0]).toBe(
      'const __MARINER_CARGO__={"probe":"run-time","global":"run-time","nodeEnv":"production"};',
    )
  })

  it("a build cargo's data is the build's environment, whatever the server's", async () => {
    const code = await fetchServed('/env-build/navigator.js')
    expect(code.status, output).toBe(200)
    expect(code.text).toContain('build-time')
    expect(code.text).not.toContain('run-time')
  })

  it("createMarinerRenderer's cargo run reads its own process's environment", () => {
    write(
      'render.mjs',
      `const [server, dist] = process.argv.slice(2)
const { createMarinerRenderer } = await import(server)
const renderer = createMarinerRenderer({ dist, rootBase: '${ENV_BASE}' })
const result = await renderer.renderIslands({ islands: [{ app: 'env-ssr', id: 'e1' }] })
await renderer.close()
process.stdout.write(JSON.stringify(result))
`,
    )
    const rendered = spawnSync(
      process.execPath,
      ['render.mjs', path.join(pkgDir, 'dist/server/index.mjs'), path.join(workspace, 'dist')],
      { cwd: workspace, encoding: 'utf-8', timeout: 60_000, env: env({ CARGO_PROBE: 'render-time' }) },
    )
    expect(rendered.status, rendered.stderr).toBe(0)
    const result = JSON.parse(rendered.stdout) as { islands: { html?: string; error?: string }[]; head: string }
    expect(result.islands[0]!.error).toBeUndefined()
    expect(result.islands[0]!.html).toBe(
      '<p class="env">{&quot;probe&quot;:&quot;render-time&quot;,&quot;global&quot;:&quot;render-time&quot;,&quot;nodeEnv&quot;:&quot;production&quot;}</p>',
    )
    // The embedded cargo the browser reads is the same run's
    expect(result.head).toContain('{"probe":"render-time","global":"render-time","nodeEnv":"production"}')
  }, 60_000)
})
