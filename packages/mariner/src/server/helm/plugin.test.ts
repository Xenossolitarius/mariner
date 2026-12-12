import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { createServer, type Plugin } from 'vite'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { MarinerProject } from '../../setup/setup'
import { callLoad, callResolveId, callTransform, filteredOut } from '../plugins/__integration__/hooks'
import { createDevRoutes } from './dev-routes'
import { historyKindOf, historyModuleId, historyModuleOf, helmFacadeApp, helmFacadeId } from './facade'
import { historyModule, helmFacade } from './facade-code'
import { helmModules, type ScanApp } from './plugin'
import type { AppScan } from './scan'

// Helm's per-app modules: their ids and code, the plugin that resolves an app's imports to them (build and
// dev), and `sail dev`'s routes

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-helm-plugin-')))
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

const project = (mariner: string, files: Record<string, string> = {}): MarinerProject => {
  const dir = path.join(root, mariner)
  for (const [file, text] of Object.entries({ 'navigator.ts': 'export const navigator = {}', ...files })) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true })
    fs.writeFileSync(path.join(dir, file), text)
  }
  return {
    mariner,
    root: dir,
    navigator: 'navigator.ts',
    isJs: false,
    isValid: true,
    packageJson: null,
    configFile: { path: path.join(dir, 'mariner.config.ts'), config: { mariner }, dependencies: [] },
  }
}

const VUE_ROUTER = `
  import { createRouter } from 'vue-router'
  import { createHelmHistory } from 'mariner-fe/helm/vue-router'
  export const router = createRouter({
    history: createHelmHistory({ base: '/v' }),
    routes: [{ path: '/', name: 'home', component: {} }, { path: '/p/:id', name: 'product', component: {} }],
  })
`

describe('the per-app modules: ids and code', () => {
  it('ids: the facade by app, a history module by kind and app', () => {
    expect(helmFacadeId('app1')).toBe('\0mariner-helm:app1')
    expect(helmFacadeApp('\0mariner-helm:app1')).toBe('app1')
    expect(helmFacadeApp('\0mariner-lighthouse:app1')).toBeNull()
    expect(historyModuleId('vue-router', 'app1')).toBe('\0mariner-helm-history:vue-router:app1')
    expect(historyModuleOf('\0mariner-helm-history:react-router:my:app')).toEqual({
      kind: 'react-router',
      app: 'my:app',
    })
    expect(historyModuleOf('\0mariner-helm-history:svelte:app1')).toBeNull()
    expect(historyModuleOf('\0mariner-helm:app1')).toBeNull()
    expect(historyKindOf('mariner-fe/helm/vue-router')).toBe('vue-router')
    expect(historyKindOf('mariner-fe/helm/react-router')).toBe('react-router')
    expect(historyKindOf('mariner-fe/helm/vue')).toBeUndefined()
    expect(historyKindOf('mariner-fe/helm')).toBeUndefined()
  })

  it('the facade: forApp and registerRoutes passed through, every other export bound to the app, pure', () => {
    const code = helmFacade('shop', '/_shared/mariner-fe@2/helm.js')
    expect(code).toContain('import { forApp } from "/_shared/mariner-fe@2/helm.js"')
    expect(code).toContain('export { forApp, registerRoutes } from "/_shared/mariner-fe@2/helm.js"')
    expect(code).toContain('attributed = forApp("shop")')
    for (const [name, method] of [
      ['addGuard', 'addGuard'],
      ['currentRoute', 'route'],
      ['defineRoutes', 'defineRoutes'],
      ['helm', 'helm'],
      ['href', 'href'],
      ['inspect', 'inspect'],
      ['navigate', 'navigate'],
      ['setHelmBase', 'setBase'],
      ['subscribe', 'subscribe'],
    ]) {
      expect(code).toContain(`export const ${name} = /* @__PURE__ */ bound("${method}")`)
    }
    // A server module's: the app's calls name the module (a server's runtime keeps two releases' tables apart)
    expect(helmFacade('shop', 'core', { source: true })).toContain(
      'attributed = forApp("shop", { source: import.meta.url })',
    )
  })

  it('the facade runs: each call goes to forApp(app), looked up once, on the first call', async () => {
    const helm = {
      href: vi.fn(() => '/x'),
      route: vi.fn(() => ({ path: '/' })),
      helm: vi.fn(() => 'handle'),
      defineRoutes: vi.fn(() => 'routes'),
    }
    const forApp = vi.fn(() => helm)
    const code = helmFacade('shop', 'core')
      .replace(/^import \{ forApp \} from "core"$/m, '')
      .replace(/^export \{ forApp, registerRoutes \} from "core"$/m, '')
      .replaceAll('export const ', 'exports.')
    const exports: Record<string, (...args: unknown[]) => unknown> = {}
    vm.runInNewContext(code, { forApp, exports })
    expect(forApp).not.toHaveBeenCalled()
    expect(exports.href('shop:home', { id: 1 })).toBe('/x')
    expect(helm.href).toHaveBeenCalledWith('shop:home', { id: 1 })
    exports.currentRoute()
    expect(helm.route).toHaveBeenCalledOnce()
    // The route handle and the table, as the app's
    expect(exports.helm('help:topic')).toBe('handle')
    expect(helm.helm).toHaveBeenCalledWith('help:topic')
    expect(exports.defineRoutes({ home: '/' })).toBe('routes')
    expect(forApp).toHaveBeenCalledExactlyOnceWith('shop')
  })

  it("a history module: the history's exports, createHelmHistory with the app and what the build read as defaults", () => {
    const vue = historyModule('vue-router', 'shop', { routes: { home: '/' }, basename: '/ignored' })
    expect(vue).toContain('import * as history from "mariner-fe/helm/vue-router"')
    expect(vue).toContain('export * from "mariner-fe/helm/vue-router"')
    expect(vue).toContain('const defaults = {"app":"shop","routes":{"home":"/"}}')
    expect(vue).toContain('history.createHelmHistory({ ...defaults, ...options })')
    expect(vue).not.toContain('createHelmRouter')

    const react = historyModule('react-router', 'shop', { routes: { home: '/' }, basename: '/s' })
    expect(react).toContain('const defaults = {"app":"shop","routes":{"home":"/"},"basename":"/s"}')
    // A data router registers its own array: only the app
    expect(react).toContain('history.createHelmRouter(routes, { app: defaults.app, ...options })')

    expect(historyModule('vue-router', 'bare', { routes: {} })).toContain('const defaults = {"app":"bare"}')
  })

  it("on the server (server rendering): React Router's server entry, and a built server module as the routers' source", () => {
    const built = historyModule('react-router', 'shop', { basename: '/s' }, { server: true, source: true })
    expect(built).toContain('import * as history from "mariner-fe/helm/react-router/server"')
    expect(built).toContain('export * from "mariner-fe/helm/react-router/server"')
    expect(built).toContain(
      'history.createHelmRouter(routes, { app: defaults.app, source: import.meta.url, ...options })',
    )
    // `sail dev`'s SSR environment: the server entry, no source (one version of each app)
    const dev = historyModule('react-router', 'shop', {}, { server: true })
    expect(dev).toContain('export * from "mariner-fe/helm/react-router/server"')
    expect(dev).toContain('history.createHelmRouter(routes, { app: defaults.app, ...options })')
    // vue-router's history is the browser's on the server too (its router is made per page view)
    expect(historyModule('vue-router', 'shop', {}, { server: true, source: true })).toContain(
      'export * from "mariner-fe/helm/vue-router"\n',
    )
  })

  it("a history module runs: the app's option wins over the build's", () => {
    const calls: unknown[] = []
    const history = {
      createHelmHistory: (options: unknown) => (calls.push(options), 'h'),
      createHelmRouter: (routes: unknown, options: unknown) => (calls.push([routes, options]), 'r'),
    }
    const code = historyModule('react-router', 'shop', { routes: { home: '/' }, basename: '/s' })
      .replace(/^import \* as history from .*$/m, '')
      .replace(/^export \* from .*$/m, '')
      .replaceAll('export const ', 'exports.')
    const exports: Record<string, (...args: unknown[]) => unknown> = {}
    vm.runInNewContext(code, { history, exports })
    exports.createHelmHistory({ basename: '/own' })
    exports.createHelmHistory()
    exports.createHelmRouter([], { app: 'other', basename: '/b' })
    exports.createHelmRouter([])
    expect(calls).toEqual([
      { app: 'shop', routes: { home: '/' }, basename: '/own' },
      { app: 'shop', routes: { home: '/' }, basename: '/s' },
      [[], { app: 'other', basename: '/b' }],
      [[], { app: 'shop' }],
    ])
  })
})

/** The plugin's hooks as a build calls them */
const hooks = (plugin: Plugin) => ({
  resolve: (source: string, importer?: string, context: object = {}) =>
    callResolveId(plugin, source, importer, {}, context) as Promise<unknown> | typeof filteredOut,
  load: (id: string) => callLoad(plugin, id) as Promise<string | null> | typeof filteredOut,
  transform: (code: string, id: string) => callTransform(plugin, code, id),
  buildStart: () => (plugin.buildStart as () => void).call({}),
  generateBundle: () => (plugin.generateBundle as () => Promise<void>).call({}),
})

describe('helmModules: the build', () => {
  it("an app's import of a history is its history module, filled from the app's source", async () => {
    const shop = project('shop', { 'src/router.ts': VUE_ROUTER, 'navigator.ts': "import './src/router'" })
    const plugin = helmModules([shop])
    const { resolve, load, buildStart, generateBundle } = hooks(plugin)
    buildStart()
    expect(await resolve('mariner-fe/helm/vue-router', path.join(shop.root, 'src', 'router.ts'))).toBe(
      '\0mariner-helm-history:vue-router:shop',
    )
    const code = await load('\0mariner-helm-history:vue-router:shop')
    expect(code).toContain('const defaults = {"app":"shop","routes":{"home":"/","product":"/p/:id"}}')
    // A server build (its SSR environment): React Router's history module is its server entry's, with the source
    const server = { environment: { config: { consumer: 'server' } } }
    const serverCode = await callLoad(plugin, '\0mariner-helm-history:react-router:shop', server)
    expect(serverCode).toContain('export * from "mariner-fe/helm/react-router/server"')
    expect(serverCode).toContain('source: import.meta.url')
    const client = { environment: { config: { consumer: 'client' } } }
    expect(await callLoad(plugin, '\0mariner-helm-history:react-router:shop', client)).toContain(
      'export * from "mariner-fe/helm/react-router"\n',
    )
    // The core and the bindings: left to resolveShared and the normal resolver
    expect(await resolve('mariner-fe/helm', path.join(shop.root, 'navigator.ts'))).toBeNull()
    expect(await resolve('mariner-fe/helm/vue', path.join(shop.root, 'navigator.ts'))).toBeNull()
    expect(resolve('vue-router', path.join(shop.root, 'navigator.ts'))).toBe(filteredOut)
    await generateBundle()
    expect(plugin.usage('shop')).toEqual({
      tables: [{ kind: 'vue-router', file: 'src/router.ts', base: '/v', routes: { home: '/', product: '/p/:id' } }],
    })
  })

  it("the history module's own import resolves as the app's code would; node_modules and other apps get nothing", async () => {
    const shop = project('shop-resolve')
    const plugin = helmModules([shop])
    const { resolve } = hooks(plugin)
    const context = { resolve: vi.fn(async () => ({ id: '/node_modules/mariner-fe/dist/helm/vue-router.mjs' })) }
    expect(
      await resolve('mariner-fe/helm/vue-router', '\0mariner-helm-history:vue-router:shop-resolve', context),
    ).toEqual({ id: '/node_modules/mariner-fe/dist/helm/vue-router.mjs' })
    expect(context.resolve).toHaveBeenCalledExactlyOnceWith(
      'mariner-fe/helm/vue-router',
      path.join(shop.root, 'navigator.ts'),
      { skipSelf: true },
    )
    expect(await resolve('mariner-fe/helm/vue-router', path.join(root, 'node_modules', 'lib', 'x.js'))).toBeNull()
    expect(await resolve('mariner-fe/helm/vue-router', path.join(root, 'elsewhere', 'x.ts'))).toBeNull()
    expect(await resolve('mariner-fe/helm/vue-router', '\0other')).toBeNull()
  })

  it('an app that never imports Helm is never read: no scan, no usage', async () => {
    const scan = vi.fn<ScanApp>()
    vi.doMock('./scan', () => ({ scanAppRoutes: scan }))
    const plain = project('plain')
    const plugin = helmModules([plain])
    const { generateBundle, transform } = hooks(plugin)
    expect(transform('export const navigator = {}', path.join(plain.root, 'navigator.ts'))).toBe(filteredOut)
    await generateBundle()
    expect(plugin.usage('plain')).toBeUndefined()
    expect(scan).not.toHaveBeenCalled()
    vi.doUnmock('./scan')
  })

  it('a module of the app relative imports do not reach (an alias) is read when the bundle is done', async () => {
    const aliased = project('aliased', {
      'navigator.ts':
        "import { navigate } from 'mariner-fe/helm'\nimport '@/routes'\nexport const go = () => navigate('aliased:home')",
      'src/routes.ts':
        "import { defineRoutes } from 'mariner-fe/helm'\nexport const routes = defineRoutes({ home: '/' })",
    })
    const plugin = helmModules([aliased])
    const { resolve, transform, buildStart, generateBundle } = hooks(plugin)
    buildStart()
    await resolve('mariner-fe/helm', path.join(aliased.root, 'navigator.ts'))
    expect(
      transform("import { defineRoutes } from 'mariner-fe/helm'", path.join(aliased.root, 'src', 'routes.ts')),
    ).toBeNull()
    // node_modules and virtual modules are never the app's
    expect(transform("'mariner-fe/helm'", path.join(aliased.root, 'node_modules', 'x', 'index.js'))).toBe(filteredOut)
    await generateBundle()
    expect(plugin.usage('aliased')).toEqual({
      tables: [{ kind: 'defineRoutes', file: 'src/routes.ts', routes: { home: '/' } }],
      links: { targets: [{ to: 'aliased:home', params: [] }] },
    })
  })
})

describe('helmModules and createDevRoutes: sail dev', () => {
  it('reads through the dev routes, and a changed file of an app invalidates its history modules', async () => {
    const live = project('live', { 'src/router.ts': VUE_ROUTER, 'navigator.ts': "import './src/router'" })
    const devRoutes = createDevRoutes([live])
    const plugin = helmModules([live], devRoutes)
    const { resolve, load } = hooks(plugin)
    expect(await resolve('mariner-fe/helm/vue-router', path.join(live.root, 'src', 'router.ts'))).toBe(
      '\0mariner-helm-history:vue-router:live',
    )
    expect(await load('\0mariner-helm-history:vue-router:live')).toContain('"product":"/p/:id"')
    // Its SSR environment (an `ssr` app's server renders): React Router's server entry, no source
    const ssr = await callLoad(plugin, '\0mariner-helm-history:react-router:live', {
      environment: { config: { consumer: 'server' } },
    })
    expect(ssr).toContain('export * from "mariner-fe/helm/react-router/server"')
    expect(ssr).not.toContain('import.meta.url')

    // The Vite server's watcher: a change to a file the scan read
    const listeners = new Map<string, (file: string) => void>()
    const module = { id: '\0mariner-helm-history:vue-router:live' }
    const graph = {
      getModuleById: vi.fn((id: string) => (id === module.id ? module : undefined)),
      invalidateModule: vi.fn(),
    }
    const server = {
      watcher: { on: (event: string, listener: (file: string) => void) => listeners.set(event, listener) },
      environments: { client: { moduleGraph: graph } },
    }
    ;(plugin.configureServer as (server: unknown) => void)(server)
    fs.writeFileSync(path.join(live.root, 'src', 'router.ts'), VUE_ROUTER.replace("'/p/:id'", "'/item/:id'"))
    listeners.get('change')!(path.join(live.root, 'src', 'router.ts'))
    expect(graph.invalidateModule).toHaveBeenCalledExactlyOnceWith(module)
    expect(await load('\0mariner-helm-history:vue-router:live')).toContain('"product":"/item/:id"')
    // A file no scan read: nothing
    listeners.get('change')!(path.join(root, 'unrelated.ts'))
    expect(graph.invalidateModule).toHaveBeenCalledOnce()
    // The build's own hooks do nothing in dev
    expect(hooks(plugin).transform("'mariner-fe/helm'", path.join(live.root, 'x.ts'))).toBeNull()
    expect(plugin.usage('live')).toBeUndefined()
  })

  it("pageRoutes: every app's named routes under its base, as importmap.js notes them; read once until a change", async () => {
    const one = project('one', { 'src/router.ts': VUE_ROUTER, 'navigator.ts': "import './src/router'" })
    const two = project('two', {
      'navigator.ts': "import { defineRoutes } from 'mariner-fe/helm'\ndefineRoutes({ cart: '/cart' })",
    })
    const three = project('three')
    const scan = vi.fn<ScanApp>(async (target) => {
      const { scanAppRoutes } = await import('./scan')
      return scanAppRoutes({ root: target.root, entry: path.join(target.root, target.navigator!) })
    })
    const devRoutes = createDevRoutes([one, two, three], scan)
    expect(await devRoutes.pageRoutes()).toEqual({
      one: { home: '/v', product: '/v/p/:id' },
      two: { cart: '/cart' },
    })
    await devRoutes.pageRoutes()
    expect(scan).toHaveBeenCalledTimes(3)
    expect(devRoutes.changed(path.join(two.root, 'navigator.ts'))).toEqual(['two'])
    await devRoutes.pageRoutes()
    expect(scan).toHaveBeenCalledTimes(4)
  })

  it("Vite's scan of what to pre-bundle finds the history itself: no second round, and a page reload, on the first visit", async () => {
    const shop = project('scanned', {
      'navigator.ts':
        "import { createHelmHistory } from 'mariner-fe/helm/vue-router'\nexport const navigator = createHelmHistory()",
      'node_modules/mariner-fe/package.json': JSON.stringify({
        name: 'mariner-fe',
        type: 'module',
        exports: { './helm/vue-router': './vue-router.js' },
      }),
      'node_modules/mariner-fe/vue-router.js': 'export const createHelmHistory = (options) => options',
    })
    const server = await createServer({
      root: shop.root,
      configFile: false,
      logLevel: 'silent',
      appType: 'custom',
      plugins: [helmModules([shop], createDevRoutes([shop]))],
      optimizeDeps: { entries: ['navigator.ts'] },
      server: { middlewareMode: true, ws: false },
    })
    try {
      const { client } = server.environments
      await client.depsOptimizer!.init()
      await client.depsOptimizer!.scanProcessing
      const { discovered, optimized } = client.depsOptimizer!.metadata
      expect([...Object.keys(discovered), ...Object.keys(optimized)]).toContain('mariner-fe/helm/vue-router')
      // The browser still gets the app's own history module, over the pre-bundled history
      expect((await client.transformRequest('/navigator.ts'))!.code).toContain(
        '"/@id/__x00__mariner-helm-history:vue-router:scanned"',
      )
      expect((await client.transformRequest(historyModuleId('vue-router', 'scanned')))!.code).toMatch(
        /from "\/node_modules\/\.vite\/deps\/mariner-fe_helm_vue-router\.js/,
      )
    } finally {
      await server.close()
    }
  })

  it("usages: every running app's routes as its source declares them, for the route lookup; an app without any too", async () => {
    const one = project('one', { 'src/router.ts': VUE_ROUTER, 'navigator.ts': "import './src/router'" })
    const two = project('two')
    const devRoutes = createDevRoutes([one, two])
    expect(await devRoutes.usages()).toEqual([
      {
        name: 'one',
        helm: expect.objectContaining({ tables: [expect.objectContaining({ kind: 'vue-router', base: '/v' })] }),
      },
      { name: 'two' },
    ])
  })

  it('a scan that fails gives no routes; an unknown app none either', async () => {
    const failing = project('failing')
    const devRoutes = createDevRoutes([failing], async () => {
      throw new Error('boom')
    })
    expect(await devRoutes.pageRoutes()).toEqual({})
    expect(await devRoutes.scan('nobody')).toEqual({ defaults: {}, files: [] } satisfies AppScan)
  })

  it("typeRoutes: the running apps' routes as they are now, another workspace app's read once; onChange says which apps", async () => {
    const running = project('running', {
      'navigator.ts': "import { defineRoutes } from 'mariner-fe/helm'\ndefineRoutes({ cart: '/cart/:id' })",
    })
    const other = project('other', {
      'navigator.ts': "import { defineRoutes } from 'mariner-fe/helm'\ndefineRoutes({ list: '/list' })",
    })
    const scan = vi.fn<ScanApp>(async (target) => {
      const { scanAppRoutes } = await import('./scan')
      return scanAppRoutes({ root: target.root, entry: path.join(target.root, target.navigator!) })
    })
    const devRoutes = createDevRoutes([running], scan)
    const changes: [string[], string][] = []
    const stop = devRoutes.onChange((apps, file) => changes.push([apps, file]))

    expect(await devRoutes.typeRoutes([running, other])).toEqual({
      running: { cart: '/cart/:id' },
      other: { list: '/list' },
    })
    await devRoutes.typeRoutes([running, other])
    expect(scan).toHaveBeenCalledTimes(2)

    const file = path.join(running.root, 'navigator.ts')
    fs.writeFileSync(file, "import { defineRoutes } from 'mariner-fe/helm'\ndefineRoutes({ cart: '/basket/:id' })")
    devRoutes.changed(file)
    devRoutes.changed(path.join(root, 'unrelated.ts'))
    expect(changes).toEqual([[['running'], file]])
    expect(await devRoutes.typeRoutes([running, other])).toEqual({
      running: { cart: '/basket/:id' },
      other: { list: '/list' },
    })
    expect(scan).toHaveBeenCalledTimes(3)

    stop()
    devRoutes.changed(file)
    expect(changes).toHaveLength(1)
  })
})
