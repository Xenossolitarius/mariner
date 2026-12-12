import { describe, it, expect, beforeEach, afterAll, onTestFinished } from 'vitest'
import type { IncomingMessage, ServerResponse } from 'node:http'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { MarinerProject } from '../../../setup/setup'
import { createSharedDev, type SharedDev, type SharedDevEvent } from '../dev-shared'
import { normalizeShared } from '../packages'
import { callResolveId, filteredOut } from '../../plugins/__integration__/hooks'

// The dev shared dir against a fake ESM package (lib 1.4.0 with a `lib/extra` subpath) and real builds

const root = path.join(tmpdir(), `mariner-dev-shared-${process.pid}-${Date.now()}`)
const appRoot = path.join(root, 'app')

const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
}

write(path.join(appRoot, 'node_modules/lib/package.json'), {
  name: 'lib',
  version: '1.4.0',
  type: 'module',
  exports: { '.': './index.js', './extra': './extra.js' },
})
write(path.join(appRoot, 'node_modules/lib/index.js'), "export const lib = 'lib'\n")
write(path.join(appRoot, 'node_modules/lib/extra.js'), "export const extra = 'extra'\n")

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const project = {
  mariner: 'app',
  root: appRoot,
  navigator: 'navigator.js',
  isJs: true,
  isValid: true,
  packageJson: null,
  configFile: {
    path: path.join(appRoot, 'mariner.config.js'),
    config: { mariner: 'app', shared: ['lib'] },
    dependencies: [],
  },
} as MarinerProject

let cacheDir: string
let dev: SharedDev
let reloads: number

const request = async (url: string) => {
  let status = 0
  let body = ''
  const headers: Record<string, string> = {}
  const res = {
    headersSent: false,
    setHeader: (name: string, value: string) => void (headers[name] = value),
    writeHead: (code: number) => {
      status = code
      return { end: (content?: string | Buffer) => void (body = content === undefined ? '' : String(content)) }
    },
  } as unknown as ServerResponse
  await dev.handle({ url } as IncomingMessage, res)
  return { status, body, headers }
}

/** What an app's dev server does when its code imports a shared specifier */
const resolveInApp = (specifier: string) => {
  const plugin = dev.plugin([project], normalizeShared(['lib']))
  return callResolveId(plugin, specifier, path.join(appRoot, 'navigator.js'), { kind: 'import-statement' })
}

beforeEach(() => {
  cacheDir = fs.mkdtempSync(path.join(root, 'cache-'))
  dev = createSharedDev({ projects: [project], mode: 'development', cacheDir })
  reloads = 0
  dev.setReload(() => reloads++)
})

describe('createSharedDev', () => {
  it('claims the shared dir', () => {
    expect(dev.matches('/_shared/lib@1/index.js')).toBe(true)
    expect(dev.matches('/app/navigator.js')).toBe(false)
  })

  it('builds a package when first requested and serves its pointer and module', async () => {
    expect(resolveInApp('lib')).toEqual({ id: '/_shared/lib@1/index.js', external: true })

    const pointer = await request('/_shared/lib@1/index.js')
    expect(pointer.status).toBe(200)
    expect(pointer.headers['Content-Type']).toBe('application/javascript; charset=utf-8')
    expect(pointer.headers['Cache-Control']).toBe('no-cache')
    const hashed = /"\.\/(index-[\w-]+\.js)"/.exec(pointer.body)![1]

    const module = await request(`/_shared/lib@1/${hashed}`)
    expect(module.body).toMatch(/\blib = ["']lib["']/)
  })

  it('remembers the specifiers apps imported, for the next session', () => {
    resolveInApp('lib')
    resolveInApp('lib/extra')
    expect(JSON.parse(fs.readFileSync(path.join(cacheDir, 'specifiers.json'), 'utf-8'))).toEqual({
      'lib@1': ['lib', 'lib/extra'],
    })
  })

  it('rebuilds with a new specifier and reloads pages that loaded the old build', async () => {
    resolveInApp('lib')
    await request('/_shared/lib@1/index.js')
    expect(reloads).toBe(0)

    resolveInApp('lib/extra') // an app imports a new part of the package
    const extra = await request('/_shared/lib@1/extra.js')
    expect(extra.status).toBe(200)
    expect(reloads).toBe(1)
  })

  it('reports each build (its new entry points, time, reload) and lists the packages served', async () => {
    const events: SharedDevEvent[] = []
    dev = createSharedDev({
      projects: [project],
      mode: 'development',
      cacheDir,
      onEvent: (event) => events.push(event),
    })
    dev.setReload(() => reloads++)
    // Known from the apps' `shared` and what is installed, before anything is built
    expect(dev.packages()).toEqual(['lib@1'])

    resolveInApp('lib')
    await request('/_shared/lib@1/index.js')
    resolveInApp('lib/extra')
    await request('/_shared/lib@1/extra.js')

    expect(events).toEqual([
      { type: 'shared-build', package: 'lib@1', added: ['lib'], ms: expect.any(Number), reload: false },
      { type: 'shared-build', package: 'lib@1', added: ['lib/extra'], ms: expect.any(Number), reload: true },
    ])
  })

  it('reports a package that cannot be built', async () => {
    const events: SharedDevEvent[] = []
    const broken = { ...project, root: path.join(root, 'missing') } as MarinerProject
    dev = createSharedDev({ projects: [broken], mode: 'development', cacheDir, onEvent: (event) => events.push(event) })

    expect(dev.packages()).toEqual([])
    expect((await request('/_shared/lib@1/index.js')).status).toBe(500)
    expect(events).toEqual([{ type: 'shared-error', package: 'lib@1', message: expect.stringContaining('lib@1') }])
  })

  it('warms the packages an earlier session knew, so no request waits and nothing reloads', async () => {
    write(path.join(cacheDir, 'specifiers.json'), { 'lib@1': ['lib', 'lib/extra'], 'unshared@2': ['unshared'] })
    dev = createSharedDev({ projects: [project], mode: 'development', cacheDir })
    dev.setReload(() => reloads++)
    await dev.warm()

    expect(fs.existsSync(path.join(cacheDir, 'build/lib@1/extra.js'))).toBe(true)
    resolveInApp('lib/extra')
    expect((await request('/_shared/lib@1/extra.js')).status).toBe(200)
    expect(reloads).toBe(0)
  })

  it('serves a package a page asks for before any app resolved it (a page kept across a restart)', async () => {
    expect((await request('/_shared/lib@1/extra.js')).status).toBe(200)
  })

  it('answers 404 for packages that are not shared, unknown files and paths outside the package', async () => {
    expect((await request('/_shared/other@1/index.js')).status).toBe(404)
    expect((await request('/_shared/no-version/index.js')).status).toBe(404)
    resolveInApp('lib')
    expect((await request('/_shared/lib@1/missing.js')).status).toBe(404)
    expect((await request('/_shared/lib@1/..%2F..%2Fspecifiers.json')).status).toBe(404)
  })
})

describe('createSharedDev: two dev servers in one directory', () => {
  // A package importing another shared one: its build names the importer's root base in that import's URL
  write(path.join(appRoot, 'node_modules/uses-lib/package.json'), {
    name: 'uses-lib',
    version: '2.0.0',
    type: 'module',
    exports: { '.': './index.js' },
  })
  write(path.join(appRoot, 'node_modules/uses-lib/index.js'), "import { lib } from 'lib'\nexport const usesLib = lib\n")
  const both = {
    ...project,
    configFile: { ...project.configFile!, config: { mariner: 'app', shared: ['lib', 'uses-lib'] } },
  } as MarinerProject

  const served = async (base: string) => {
    const pointer = await request(`${base}/_shared/uses-lib@2/index.js`)
    const module = await request(`${base}/_shared/uses-lib@2/${/"\.\/(index-[\w-]+\.js)"/.exec(pointer.body)![1]}`)
    return { status: module.status, imports: /["'](\/[^"']*_shared\/lib@1\/index\.js)["']/.exec(module.body)?.[1] }
  }

  it("keeps each server's builds apart: one for another root base never replaces what a server serves", async () => {
    const one = createSharedDev({ projects: [both], mode: 'development', cacheDir, buildKey: '3100' })
    const other = createSharedDev({ projects: [both], rootBase: 'it', mode: 'development', cacheDir, buildKey: '4951' })

    dev = one
    expect(await served('')).toEqual({ status: 200, imports: '/_shared/lib@1/index.js' })
    dev = other
    expect(await served('/it')).toEqual({ status: 200, imports: '/it/_shared/lib@1/index.js' })
    // The first server still serves its own build
    dev = one
    expect(await served('')).toEqual({ status: 200, imports: '/_shared/lib@1/index.js' })
    expect(fs.readdirSync(path.join(cacheDir, 'build')).sort()).toEqual(['3100', '4951'])
  })
})

describe("createSharedDev: Lighthouse's core, shared without listing it", () => {
  // A fake mariner-fe 3.1.0: the core reads NODE_ENV and __MARINER_DEV__ (as the real one does: development's checks)
  const lhRoot = path.join(root, 'lh-app')
  write(path.join(lhRoot, 'node_modules/mariner-fe/package.json'), {
    name: 'mariner-fe',
    version: '3.1.0',
    type: 'module',
    exports: { './lighthouse': './lighthouse.js', './navigator': './navigator.js' },
  })
  write(
    path.join(lhRoot, 'node_modules/mariner-fe/lighthouse.js'),
    'export const mode = process.env.NODE_ENV\nexport const checks = __MARINER_DEV__\nexport const forApp = (app) => ({ app })\n',
  )
  write(path.join(lhRoot, 'node_modules/mariner-fe/navigator.js'), 'export const defineNavigator = (n) => n\n')
  const app = { ...project, mariner: 'lh-app', root: lhRoot, configFile: null } as MarinerProject

  it('builds and serves the core alone, NODE_ENV replaced for development; the rest of mariner-fe is not served', async () => {
    // What sail dev's Vite servers set before any shared build runs (Vitest's is `test`)
    const nodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'
    onTestFinished(() => {
      process.env.NODE_ENV = nodeEnv
    })
    dev = createSharedDev({ projects: [app], mode: 'development', cacheDir })
    const plugin = dev.plugin([app], new Map())
    const importer = path.join(lhRoot, 'navigator.js')
    // The app's own import is its facade; the facade imports the core by URL
    expect(callResolveId(plugin, 'mariner-fe/lighthouse', importer, { kind: 'import-statement' })).toEqual({
      id: '\0mariner-lighthouse:lh-app',
    })
    expect(callResolveId(plugin, 'mariner-fe/navigator', importer, { kind: 'import-statement' })).toBe(filteredOut)

    const pointer = await request('/_shared/mariner-fe@3/lighthouse.js')
    expect(pointer.status).toBe(200)
    const hashed = /"\.\/(lighthouse-[\w-]+\.js)"/.exec(pointer.body)![1]
    const core = (await request(`/_shared/mariner-fe@3/${hashed}`)).body
    expect(core).toMatch(/\bmode = ["']development["']/)
    expect(core).toMatch(/\bchecks = true/)
    expect(core).not.toContain('process.env')
    expect((await request('/_shared/mariner-fe@3/navigator.js')).status).toBe(404)
    expect(dev.packages()).toEqual(['mariner-fe@3'])
  })
})

describe("createSharedDev: Helm's core, importing Lighthouse's", () => {
  // A fake mariner-fe 3.1.0 whose Helm imports its Lighthouse by the bare name, as the real one does
  const rtRoot = path.join(root, 'rt-app')
  write(path.join(rtRoot, 'node_modules/mariner-fe/package.json'), {
    name: 'mariner-fe',
    version: '3.1.0',
    type: 'module',
    exports: { './lighthouse': './lighthouse.js', './helm': './helm.js' },
  })
  write(path.join(rtRoot, 'node_modules/mariner-fe/lighthouse.js'), 'export const graph = { one: true }\n')
  write(
    path.join(rtRoot, 'node_modules/mariner-fe/helm.js'),
    "import { graph } from 'mariner-fe/lighthouse'\nexport const helm = { graph }\n",
  )
  const app = { ...project, mariner: 'rt-app', root: rtRoot, configFile: null } as MarinerProject

  it("builds Helm with Lighthouse's entry: Helm imports that module, the page's one graph", async () => {
    dev = createSharedDev({ projects: [app], mode: 'development', cacheDir })
    const plugin = dev.plugin([app], new Map())
    expect(callResolveId(plugin, 'mariner-fe/helm', path.join(rtRoot, 'navigator.js'), {})).toEqual({
      id: '\0mariner-helm:rt-app',
    })
    const pointer = await request('/_shared/mariner-fe@3/helm.js')
    expect(pointer.status).toBe(200)
    const helm = (await request(`/_shared/mariner-fe@3/${/"\.\/(helm-[\w-]+\.js)"/.exec(pointer.body)![1]}`)).body
    // Lighthouse is not bundled into Helm: it imports the module Lighthouse's pointer names
    expect(helm).not.toContain('one: true')
    // It imports Lighthouse's entry module, which holds Lighthouse's code: one module for a page that loads either,
    // never a chunk the entry only re-exports (a second request for every page using Lighthouse)
    const shared = /from\s*"\.\/(lighthouse-[\w-]+\.js)"/.exec(helm)![1]
    expect((await request(`/_shared/mariner-fe@3/${shared}`)).body).toContain('one: true')
    const lighthousePointer = (await request('/_shared/mariner-fe@3/lighthouse.js')).body
    expect(/"\.\/(lighthouse-[\w-]+\.js)"/.exec(lighthousePointer)![1]).toBe(shared)
  })

  it('builds both cores at once: Helm imported after Lighthouse was served rebuilds nothing and reloads no page', async () => {
    const events: SharedDevEvent[] = []
    dev = createSharedDev({ projects: [app], mode: 'development', cacheDir, onEvent: (event) => events.push(event) })
    dev.setReload(() => reloads++)
    const plugin = dev.plugin([app], new Map())
    const importer = path.join(rtRoot, 'navigator.js')
    // A first session (no specifiers remembered): one app's Lighthouse is served before another app imports Helm
    callResolveId(plugin, 'mariner-fe/lighthouse', importer, {})
    expect((await request('/_shared/mariner-fe@3/lighthouse.js')).status).toBe(200)
    callResolveId(plugin, 'mariner-fe/helm', importer, {})
    expect((await request('/_shared/mariner-fe@3/helm.js')).status).toBe(200)
    expect(events).toEqual([
      {
        type: 'shared-build',
        package: 'mariner-fe@3',
        added: ['mariner-fe/helm', 'mariner-fe/lighthouse'],
        ms: expect.any(Number),
        reload: false,
      },
    ])
    expect(reloads).toBe(0)
    // Remembered, so the next session warms both
    expect(JSON.parse(fs.readFileSync(path.join(cacheDir, 'specifiers.json'), 'utf-8'))).toEqual({
      'mariner-fe@3': ['mariner-fe/helm', 'mariner-fe/lighthouse'],
    })
  })
})
