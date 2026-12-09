import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { build } from 'vite'
import type { MarinerProject } from '../../setup'
import { loadMarinerConfigFile } from '../../setup/utils'
import { helmFacadeId } from '../helm/facade'
import { lighthouseFacadeId } from '../lighthouse/facade'
import type { BuildServerOptions } from '../options'
import {
  buildServerModule,
  SERVER_CONDITIONS,
  SERVER_NAVIGATOR_IMPORT,
  serverModulePlugin,
  type ServerModuleOptions,
} from './server-module'

vi.mock('vite', async (importOriginal) => ({ ...(await importOriginal<typeof import('vite')>()), build: vi.fn() }))
vi.mock('../../setup/utils', () => ({ loadMarinerConfigFile: vi.fn() }))

const project = { mariner: 'shop', root: '/ws/shop', navigator: 'navigator.ts' } as MarinerProject

type Resolved = string | null | undefined | { id: string }
type Context = {
  resolve: (source: string, importer?: string, options?: unknown) => Promise<{ id: string } | null>
  error: (error: Error) => never
}
type ResolveHook = {
  filter: { id: RegExp }
  handler: (this: Context, source: string, importer: string | undefined) => Resolved | Promise<Resolved>
}
type LoadHook = { filter: { id: RegExp }; handler: (id: string) => Promise<string | null> }

/** The plugin's resolveId as Rolldown calls it: only for a source its filter takes (else: undefined) */
const resolver = () => {
  const plugin = serverModulePlugin(project)
  const hook = plugin.resolveId as unknown as ResolveHook
  const resolve = vi.fn(async (source: string, importer?: string) => ({ id: `resolved:${source} from ${importer}` }))
  const context: Context = {
    resolve,
    error: (error) => {
      throw error
    },
  }
  const run = async (source: string, importer?: string) =>
    hook.filter.id.test(source) ? hook.handler.call(context, source, importer) : undefined
  return { run, resolve }
}

describe('serverModulePlugin', () => {
  it("resolves the adapters' browser entries to their server entries", async () => {
    const { run, resolve } = resolver()

    expect(await run('mariner-fe/navigator/vue', '/ws/shop/navigator.ts')).toEqual({
      id: 'resolved:mariner-fe/navigator/vue/server from /ws/shop/navigator.ts',
    })
    expect(await run('mariner-fe/navigator/react', '/ws/shop/src/app.tsx')).toEqual({
      id: 'resolved:mariner-fe/navigator/react/server from /ws/shop/src/app.tsx',
    })
    expect(resolve).toHaveBeenCalledWith('mariner-fe/navigator/vue/server', '/ws/shop/navigator.ts', { skipSelf: true })
  })

  it("gives the app's own imports of Lighthouse and Helm the facades bound to it, and a library's import the package", async () => {
    const { run } = resolver()

    expect(await run('mariner-fe/lighthouse', '/ws/shop/src/cart.ts')).toBe(lighthouseFacadeId('shop'))
    expect(await run('mariner-fe/helm', '/ws/shop/navigator.ts')).toBe(helmFacadeId('shop'))
    // A binding in node_modules (it is attributed through the adapter), another app's dir, no importer
    expect(await run('mariner-fe/lighthouse', '/ws/shop/node_modules/mariner-fe/dist/lighthouse/vue.mjs')).toBeNull()
    expect(await run('mariner-fe/lighthouse', '/ws/shopping/src/a.ts')).toBeNull()
    expect(await run('mariner-fe/helm')).toBeNull()
  })

  it("resolves what the modules it makes import from the app's root: the bundled core, never a /_shared/ URL", async () => {
    const { run, resolve } = resolver()

    expect(await run('mariner-fe/lighthouse', lighthouseFacadeId('shop'))).toEqual({
      id: 'resolved:mariner-fe/lighthouse from /ws/shop/__mariner_server__.js',
    })
    await run('mariner-fe/helm', helmFacadeId('shop'))
    await run('react-dom', '\0mariner-server:react-dom-client')
    expect(resolve.mock.calls.map(([source, importer]) => [source, importer])).toEqual([
      ['mariner-fe/lighthouse', '/ws/shop/__mariner_server__.js'],
      ['mariner-fe/helm', '/ws/shop/__mariner_server__.js'],
      ['react-dom', '/ws/shop/__mariner_server__.js'],
    ])
  })

  it("puts a stub in place of react-dom/client, whose functions throw, keeping react-dom's version", async () => {
    const { run } = resolver()
    const id = await run('react-dom/client', '/ws/shop/node_modules/mariner-fe/dist/_chunks/library/react.mjs')
    const load = serverModulePlugin(project).load as unknown as LoadHook

    expect(id).toBe('\0mariner-server:react-dom-client')
    expect(load.filter.id.test(id as string)).toBe(true)
    const code = (await load.handler(id as string))!
    expect(code).toContain("export { version } from 'react-dom'")
    const stub = await import(
      `data:text/javascript,${encodeURIComponent(code.replace(/^export \{ version \}.*$/m, ''))}`
    )
    expect(() => stub.createRoot()).toThrow("react-dom/client's createRoot runs in a browser, not in a server module")
    expect(() => stub.hydrateRoot()).toThrow("react-dom/client's hydrateRoot runs in a browser")
    // react-dom itself is the package's
    expect(await run('react-dom', '/ws/shop/src/app.tsx')).toBeNull()
  })

  it("gives the app's own vue-router and pinia a module making one per page view; a library's import the package", async () => {
    const { run, resolve } = resolver()
    const load = serverModulePlugin(project).load as unknown as LoadHook

    const router = await run('vue-router', '/ws/shop/src/router.ts')
    const pinia = await run('pinia', '/ws/shop/src/App.vue?vue&type=script&setup=true&lang.ts')
    expect(router).toBe('\0mariner-server:page-view:vue-router:shop')
    expect(pinia).toBe('\0mariner-server:page-view:pinia:shop')
    // A library's own import (Helm's binding, a Pinia plugin), another app's dir, no importer: the package
    expect(await run('vue-router', '/ws/shop/node_modules/some-plugin/index.js')).toBeNull()
    expect(await run('pinia', '/ws/shopping/src/a.ts')).toBeNull()
    expect(await run('vue-router')).toBeNull()

    expect(load.filter.id.test(router as string)).toBe(true)
    expect(await load.handler(router as string)).toBe(
      [
        '// vue-router in a server module: createRouter makes one per page view of what the app makes at module scope',
        'import * as made from "vue-router"',
        "import { pageViewRouter } from 'mariner-fe/navigator/vue'",
        'export * from "vue-router"',
        'export const createRouter = pageViewRouter(made)',
        '',
      ].join('\n'),
    )
    expect(await load.handler(pinia as string)).toContain('export const createPinia = pageViewPinia(made)')
    // Its imports: the package and the adapter's server entry, from the app's root
    await run('vue-router', router as string)
    await run('mariner-fe/navigator/vue', pinia as string)
    expect(resolve.mock.calls.map(([source, importer]) => [source, importer])).toEqual([
      ['vue-router', '/ws/shop/__mariner_server__.js'],
      ['mariner-fe/navigator/vue/server', '/ws/shop/__mariner_server__.js'],
    ])
  })

  it('fails the build on an import of another app, naming the file, the import and what to do', async () => {
    const { run } = resolver()

    await expect(run('navigator:cart', '/ws/shop/src/header.ts?vue&type=script')).rejects.toThrow(
      SERVER_NAVIGATOR_IMPORT('shop', 'navigator:cart', 'src/header.ts'),
    )
    expect(SERVER_NAVIGATOR_IMPORT('shop', 'navigator:cart', 'src/header.ts')).toMatch(
      /^shop: src\/header\.ts imports "navigator:cart", and an app built with ssr: true cannot import another app yet .* Build shop without ssr: true, or drop the import$/,
    )
  })

  it('leaves every other import to the build: its filter takes only the specifiers it changes', async () => {
    const { run } = resolver()

    expect(await run('vue', '/ws/shop/navigator.ts')).toBeUndefined()
    expect(await run('mariner-fe/navigator', '/ws/shop/navigator.ts')).toBeUndefined()
    expect(await run('mariner-fe/navigator/vue/server', '/ws/shop/navigator.ts')).toBeUndefined()
    expect(await run('mariner-fe/lighthouse/vue', '/ws/shop/navigator.ts')).toBeUndefined()
  })

  it('loads the facades bound to the app', async () => {
    const load = serverModulePlugin(project).load as unknown as LoadHook

    expect(await load.handler(lighthouseFacadeId('shop'))).toContain('forApp("shop")')
    expect(await load.handler(helmFacadeId('shop'))).toContain('"shop"')
    expect(await load.handler(lighthouseFacadeId('other'))).toBeNull()
    // sail dev's SSR environment: no source
    expect(await load.handler(lighthouseFacadeId('shop'))).not.toContain('import.meta.url')
  })

  it("names the server module as the source of the app's definitions: the facade's calls and the entry's export", async () => {
    const plugin = serverModulePlugin(project, { source: true })
    const load = plugin.load as unknown as LoadHook
    expect(await load.handler(lighthouseFacadeId('shop'))).toContain('forApp("shop", { source: import.meta.url })')
    const transform = plugin.transform as unknown as {
      filter: { id: RegExp }
      handler: (code: string, id: string) => { code: string; map: null }
    }
    expect(transform.filter.id.test('/ws/shop/navigator.ts')).toBe(true)
    expect(transform.filter.id.test('/ws/shop/src/App.vue')).toBe(false)
    expect(transform.handler('export const navigator = {}', '/ws/shop/navigator.ts')).toEqual({
      code: 'export const navigator = {}\nexport const __mariner_source__ = import.meta.url\n',
      map: null,
    })
    expect(serverModulePlugin(project).transform).toBeUndefined()
  })
})

describe('buildServerModule', () => {
  const options = {
    env: { mode: 'production', command: 'build' },
    rootBase: 'mfe',
    publicUrl: 'https://cdn.example.com',
  } as unknown as BuildServerOptions
  const module = (more: Partial<ServerModuleOptions> = {}): ServerModuleOptions => ({
    options,
    project,
    cargo: 'runtime',
    runs: new Map(),
    ...more,
  })
  const chunk = { type: 'chunk', isEntry: true, fileName: 'shop/server-AbC123_x.mjs' }

  beforeEach(() => {
    vi.mocked(build).mockReset()
    vi.mocked(build).mockResolvedValue({ output: [{ type: 'asset', fileName: 'shop/logo-1.svg' }, chunk] } as never)
    vi.mocked(loadMarinerConfigFile).mockResolvedValue({
      path: '/ws/shop/mariner.config.ts',
      config: {
        mariner: 'shop',
        ssr: true,
        shared: ['vue'],
        cargo: { mode: 'runtime' },
        plugins: [{ name: 'app-plugin' }],
        define: { FLAG: 'true' },
        build: { sourcemap: true, lib: { entry: 'x' }, rolldownOptions: { external: ['vue'] }, manifest: true },
      } as never,
      dependencies: [],
    })
  })

  it("builds the navigator entry as one self-contained module for a web worker target, in the app's dir", async () => {
    const file = await buildServerModule(module())

    expect(file).toBe('server-AbC123_x.mjs')
    const config = vi.mocked(build).mock.calls[0][0]!
    expect(config).toMatchObject({
      configFile: false,
      root: '/ws/shop',
      base: 'https://cdn.example.com/mfe/shop/',
      define: { FLAG: 'true' },
      ssr: { target: 'webworker', noExternal: true, resolve: { conditions: [...SERVER_CONDITIONS] } },
      build: {
        ssr: '/ws/shop/navigator.ts',
        outDir: path.join(process.cwd(), 'dist', 'mfe'),
        emptyOutDir: false,
        manifest: false,
        copyPublicDir: false,
        sourcemap: true,
        rolldownOptions: {
          input: '/ws/shop/navigator.ts',
          output: {
            format: 'es',
            entryFileNames: 'shop/server-[hash].mjs',
            assetFileNames: 'shop/[name]-[hash].[ext]',
            codeSplitting: false,
          },
        },
      },
    })
    // Mariner's keys and the browser build's own options stay out of it: every dependency bundled
    expect(config).not.toHaveProperty('mariner')
    expect(config).not.toHaveProperty('shared')
    expect(config).not.toHaveProperty('cargo')
    expect(config.build).not.toHaveProperty('lib')
    expect(config.build!.rolldownOptions).not.toHaveProperty('output.dir')
    const external = config.build!.rolldownOptions!.external as (id: string) => boolean
    expect([external('node:crypto'), external('fs'), external('vue'), external('react-dom/server')]).toEqual([
      true,
      true,
      false,
      false,
    ])
    const names = (config.plugins as { name: string }[]).map((plugin) => plugin.name)
    expect(names).toEqual(['app-plugin', 'mariner-helm-modules', 'mariner-server-module', 'mariner-resolve-cargo'])
  })

  it("makes a JS asset's URL the render global's origin, else --public-url, then its path under the dist dir", async () => {
    await buildServerModule(module())
    const renderBuiltUrl = vi.mocked(build).mock.calls[0][0]!.experimental!.renderBuiltUrl!

    expect(renderBuiltUrl('shop/logo-1.svg', { hostType: 'js' } as never)).toEqual({
      runtime:
        '(globalThis[Symbol.for("mariner.render")]?.origin ?? "https://cdn.example.com") + "/mfe/shop/logo-1.svg"',
    })
    expect(renderBuiltUrl('shop/logo-1.svg', { hostType: 'css' } as never)).toBeUndefined()
  })

  it("in a shared fleet, is built as the fleet's browser build: its root, every app's plugins, nothing else of a config", async () => {
    const cart = { mariner: 'cart', root: '/ws/cart', navigator: 'navigator.ts' } as MarinerProject
    vi.mocked(loadMarinerConfigFile).mockImplementation(async (_env, root) => ({
      path: `${root}/mariner.config.ts`,
      config: {
        mariner: root === '/ws/shop' ? 'shop' : 'cart',
        plugins: [{ name: 'vue' }, { name: `only-${root}` }],
        define: { FLAG: 'true' },
        build: { sourcemap: true },
      } as never,
      dependencies: [],
    }))
    await buildServerModule(module({ fleet: [project, cart], options: { ...options, publicUrl: undefined } }))
    const config = vi.mocked(build).mock.calls[0][0]!

    // Vue's scoped style ids hash the path from the root: the fleet's, as its browser build has
    expect(config.root).toBe('/ws')
    expect((config.plugins as { name: string }[]).map((plugin) => plugin.name)).toEqual([
      'vue',
      'only-/ws/shop',
      'only-/ws/cart',
      'mariner-resolve-fleet-public-assets',
      'mariner-helm-modules',
      'mariner-server-module',
      'mariner-resolve-cargo',
    ])
    expect(config).not.toHaveProperty('define')
    expect(config.build).not.toHaveProperty('sourcemap')
    expect(config.build!.ssr).toBe('/ws/shop/navigator.ts')
    expect(config.base).toBe('/mfe/')
    expect(config.build!.rolldownOptions!.output).toMatchObject({ assetFileNames: 'chunks/[name]-[hash].[ext]' })
    expect(config.experimental!.renderBuiltUrl!('chunks/a-1.png', { hostType: 'js' } as never)).toEqual({
      runtime: '(globalThis[Symbol.for("mariner.render")]?.origin ?? "") + "/mfe/chunks/a-1.png"',
    })
  })

  it('fails when the config cannot be loaded or the build writes no module', async () => {
    vi.mocked(loadMarinerConfigFile).mockResolvedValueOnce(undefined as never)
    await expect(buildServerModule(module())).rejects.toThrow('shop: its mariner.config could not be loaded')

    vi.mocked(build).mockResolvedValueOnce({ output: [] } as never)
    await expect(buildServerModule(module())).rejects.toThrow('shop: the server build wrote no module')
  })
})
