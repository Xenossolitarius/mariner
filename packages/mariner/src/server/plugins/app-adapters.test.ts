import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { build, createServer } from 'vite'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { MarinerProject } from '../../setup'
import { callLoad, callResolveId, filteredOut } from './__integration__/hooks'
import { buildConfig, getChunk, type BuildResult } from './__integration__/helpers'
import { APP_ADAPTER_PREFIX, appAdapters } from './app-adapters'

const project = (mariner: string, root: string) => ({ mariner, root, navigator: 'navigator.js' }) as MarinerProject

describe("an app's import of an adapter", () => {
  const plugin = appAdapters([project('shop', '/ws/shop'), project('cart', '/ws/shop/cart')])
  const resolve = (source: string, importer?: string, extra?: object, context?: object) =>
    callResolveId(plugin, source, importer, extra, context)

  it("is the app's module of it, for every framework; a nested app's its own", () => {
    for (const framework of ['vue', 'react', 'preact', 'svelte', 'solid', 'lit']) {
      expect(resolve(`mariner-fe/navigator/${framework}`, '/ws/shop/navigator.js')).toBe(
        `${APP_ADAPTER_PREFIX}${framework}:shop`,
      )
    }
    expect(resolve('mariner-fe/navigator/vue', '/ws/shop/cart/src/App.vue?vue&type=script')).toBe(
      `${APP_ADAPTER_PREFIX}vue:cart`,
    )
  })

  it("stays the adapter for a library, another dir, a virtual module, and Vite's scan of what to pre-bundle", () => {
    const vue = 'mariner-fe/navigator/vue'
    expect(resolve(vue, '/ws/shop/node_modules/kit/index.js')).toBeNull()
    expect(resolve(vue, '/ws/shopping/navigator.js')).toBeNull()
    expect(resolve(vue, '\0mariner-server:page-view:pinia:shop')).toBeNull()
    expect(resolve(vue)).toBeNull()
    expect(resolve(vue, '/ws/shop/navigator.js', { scan: true })).toBeNull()
  })

  it('a server entry, the contract alone and the bindings are not its to resolve', () => {
    for (const source of ['mariner-fe/navigator', 'mariner-fe/navigator/vue/server', 'mariner-fe/lighthouse/vue']) {
      expect(resolve(source, '/ws/shop/navigator.js')).toBe(filteredOut)
    }
  })

  it("what the module imports resolves as the app's navigator would import it", () => {
    const context = { resolve: vi.fn(() => 'the adapter') }
    expect(resolve('mariner-fe/navigator/lit', `${APP_ADAPTER_PREFIX}lit:cart`, {}, context)).toBe('the adapter')
    expect(context.resolve).toHaveBeenCalledWith('mariner-fe/navigator/lit', '/ws/shop/cart/navigator.js', {
      skipSelf: true,
    })
    expect(callLoad(plugin, '\0mariner-helm:shop')).toBe(filteredOut)
  })
})

// An adapter as the package has it, as far as a module importing it can tell
const ADAPTER = `
export const createVueNavigator = (component, options = {}) => ({ component, options })
export const MarinerIsland = 'the island'
`

describe('built and served', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-app-adapters-')))
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
  const write = (file: string, content: string) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), content)
  }
  write(
    'node_modules/mariner-fe/package.json',
    JSON.stringify({ name: 'mariner-fe', type: 'module', exports: { './navigator/vue': './vue.js' } }),
  )
  write('node_modules/mariner-fe/vue.js', ADAPTER)
  write('node_modules/kit/package.json', JSON.stringify({ name: 'kit', type: 'module', exports: './index.js' }))
  write(
    'node_modules/kit/index.js',
    "import { createVueNavigator } from 'mariner-fe/navigator/vue'\nexport const card = createVueNavigator('Card')\n",
  )
  for (const app of ['one', 'two']) {
    write(
      `${app}/navigator.js`,
      `import { card } from 'kit'
import { createVueNavigator, MarinerIsland } from 'mariner-fe/navigator/vue'

export const navigators = [
  createVueNavigator('App'),
  createVueNavigator('App', { setup: 'own' }),
  createVueNavigator('App', { name: 'other' }),
  card,
  MarinerIsland,
]
`,
    )
  }
  write(
    'entry.js',
    "export { navigators as one } from './one/navigator.js'\nexport { navigators as two } from './two/navigator.js'\n",
  )
  const plugin = () => appAdapters(['one', 'two'].map((app) => project(app, path.join(root, app))))
  const navigatorsOf = (app: string) => [
    { component: 'App', options: { name: app } },
    { component: 'App', options: { name: app, setup: 'own' } },
    { component: 'App', options: { name: 'other' } },
    { component: 'Card', options: {} },
    'the island',
  ]

  it("a build names each app's navigators after it, in one module graph too; a name given stays", async () => {
    const config = buildConfig(root, [plugin()])
    const result = (await build({
      ...config,
      build: {
        ...config.build,
        rolldownOptions: { ...config.build!.rolldownOptions, preserveEntrySignatures: 'exports-only' },
      },
    })) as BuildResult
    const { one, two } = await import(`data:text/javascript,${encodeURIComponent(getChunk(result).code)}`)
    expect(one).toEqual(navigatorsOf('one'))
    expect(two).toEqual(navigatorsOf('two'))
  })

  it("sail dev's server environment too, and the scan finds the adapter to pre-bundle", async () => {
    const server = await createServer({
      root,
      configFile: false,
      logLevel: 'silent',
      appType: 'custom',
      plugins: [plugin()],
      optimizeDeps: { entries: ['entry.js'] },
      server: { middlewareMode: true, ws: false },
      environments: { ssr: { resolve: { noExternal: ['mariner-fe', 'kit'] } } },
    })
    try {
      const { one, two } = await server.ssrLoadModule('/entry.js')
      expect(one).toEqual(navigatorsOf('one'))
      expect(two).toEqual(navigatorsOf('two'))

      const { depsOptimizer } = server.environments.client
      await depsOptimizer!.init()
      await depsOptimizer!.scanProcessing
      const { discovered, optimized } = depsOptimizer!.metadata
      expect([...Object.keys(discovered), ...Object.keys(optimized)]).toContain('mariner-fe/navigator/vue')
      // What the browser gets: the app's module, importing the pre-bundled adapter
      const { code } = (await server.environments.client.transformRequest('/one/navigator.js'))!
      expect(code).toContain('"/@id/__x00__mariner-navigator:vue:one"')
      const named = await server.environments.client.transformRequest(`${APP_ADAPTER_PREFIX}vue:one`)
      expect(named!.code).toMatch(/from "\/node_modules\/\.vite\/deps\/mariner-fe_navigator_vue\.js/)
    } finally {
      await server.close()
    }
  })
})
