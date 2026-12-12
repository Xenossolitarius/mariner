import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { marinerPackage } from '../utils/package-root'
import marinerNuxt, {
  checkNuxtOptions,
  ISLAND_TYPES,
  islandTemplate,
  marinerExternal,
  type MarinerNuxtOptions,
  type NitroConfigLike as NitroConfig,
  type NuxtLike,
  traceMariner,
} from './index'

/** A Nuxt instance as the module sees it: its options and its hooks, run by hand */
const fakeNuxt = (mariner?: MarinerNuxtOptions, isCustomElement?: (tag: string) => boolean) => {
  const hooks = new Map<string, ((...args: never[]) => unknown)[]>()
  const nuxt: NuxtLike = {
    options: {
      rootDir: '/app',
      buildDir: '/app/.nuxt',
      ...(mariner && { mariner }),
      build: { transpile: [], templates: [] },
      vue: { compilerOptions: { ...(isCustomElement && { isCustomElement }) } },
      app: { head: {} },
    },
    hook: (name, run) => hooks.set(name, [...(hooks.get(name) ?? []), run]),
  }
  const call = (name: string, ...args: unknown[]) => {
    for (const run of hooks.get(name) ?? []) (run as (...args: unknown[]) => unknown)(...args)
  }
  const template = (filename: string) => nuxt.options.build.templates.find((one) => one.filename === filename)
  return { nuxt, call, template }
}

const runtimeDir = path.join(marinerPackage().root, 'dist', 'nuxt', 'runtime')

describe('the Nuxt module', () => {
  it('names itself and its options’ key', async () => {
    expect(await marinerNuxt.getMeta()).toEqual({
      name: 'mariner-fe/nuxt',
      configKey: 'mariner',
      compatibility: { nuxt: '>=4.0.0' },
    })
  })

  it('registers <MarinerIsland>, leaves Mariner’s elements to the browser and adds the island runtime’s script', () => {
    const { nuxt, call, template } = fakeNuxt({ dist: '../mfe/dist', rootBase: '/mfe/' }, (tag) => tag === 'my-el')
    marinerNuxt({}, nuxt)
    expect(nuxt.options.build.transpile).toEqual([runtimeDir])
    expect(template('mariner/island.mjs')!.getContents()).toBe(islandTemplate(path.join(runtimeDir, 'component.mjs')))
    expect(template('mariner/island.mjs')!.getContents()).toContain("from '#imports'")
    expect(template('mariner/island.d.ts')!.getContents()).toBe(ISLAND_TYPES)

    const components: Record<string, unknown>[] = [{ pascalName: 'Other' }]
    call('components:extend', components)
    expect(components[1]).toMatchObject({
      pascalName: 'MarinerIsland',
      export: 'default',
      filePath: '/app/.nuxt/mariner/island.mjs',
      mode: 'all',
      global: false,
    })

    const { isCustomElement } = nuxt.options.vue.compilerOptions
    expect(['mariner-island', 'mariner-swap', 'my-el', 'other-el'].map((tag) => isCustomElement!(tag))).toEqual([
      true,
      true,
      true,
      false,
    ])
    expect(nuxt.options.app.head.script).toEqual([
      { type: 'module', async: true, src: '/mfe/mariner-island.js', key: 'mariner-island' },
    ])
  })

  it('writes the Nitro plugin with the renderer’s options, and leaves mariner-fe to Node in the server build', () => {
    const { nuxt, call, template } = fakeNuxt({ dist: 'dist', rootBase: 'mfe', overrides: true, timeout: 500 })
    marinerNuxt({ origin: 'https://cdn.test/', base: '/shop', cache: false }, nuxt)
    expect(template('mariner/nitro-plugin.mjs')!.getContents()).toBe(
      [
        'import { marinerNitroPlugin } from "mariner-fe/nuxt/server"',
        `export default marinerNitroPlugin(${JSON.stringify({
          dist: path.resolve('/app', 'dist'),
          rootBase: 'mfe',
          origin: 'https://cdn.test',
          base: '/shop',
          overrides: true,
          timeout: 500,
          cache: false,
        })})`,
        '',
      ].join('\n'),
    )
    expect(template('mariner/serve.mjs')).toBeUndefined()
    expect(nuxt.options.app.head.script).toEqual([
      { type: 'module', async: true, src: 'https://cdn.test/mfe/mariner-island.js', key: 'mariner-island' },
    ])

    const config: NitroConfig = { plugins: ['/app/server/plugins/own.ts'] }
    call('nitro:config', config)
    expect(config.plugins).toEqual(['/app/server/plugins/own.ts', '/app/.nuxt/mariner/nitro-plugin.mjs'])
    expect(config.handlers).toBeUndefined()
    expect(config.externals!.external).toHaveLength(1)
  })

  it('has Nitro trace the render threads’ script with threads: no import names it', () => {
    const script = path.join(marinerPackage().root, 'dist', 'server', 'render', 'thread.mjs')
    const configOf = (options: MarinerNuxtOptions, config: NitroConfig) => {
      const { nuxt, call } = fakeNuxt()
      marinerNuxt(options, nuxt)
      call('nitro:config', config)
      return config
    }
    // Nitro 2 (Nuxt 4), beside what the app's own config names; Nitro 3 (Nuxt 5)
    const nitro2 = configOf({ dist: 'dist', threads: 2 }, { externals: { traceInclude: ['/app/own.mjs'] } })
    expect(nitro2.externals!.traceInclude).toEqual(['/app/own.mjs', script])
    const nitro3 = configOf({ dist: 'dist', threads: 2 }, { noExternals: [], traceDeps: [] })
    expect(nitro3.traceDeps).toEqual(['mariner-fe', script])
    expect(nitro3.externals).toBeUndefined()
    // None without threads, or over HTTP (no dir for a thread to render)
    expect(configOf({ dist: 'dist' }, {}).externals!.traceInclude).toBeUndefined()
    expect(configOf({ dist: 'dist', threads: 0 }, {}).externals!.traceInclude).toBeUndefined()
    expect(configOf({ url: 'https://mariner.test/_mariner/render', threads: 2 }, {}).externals!.traceInclude).toBe(
      undefined,
    )
  })

  it('serves the dist dir under /{rootBase}/ with serve, and no runtime script with runtime: false', () => {
    const { nuxt, call, template } = fakeNuxt()
    marinerNuxt({ dist: '/srv/dist', rootBase: 'mfe', serve: true, runtime: false, releaseTtl: 0 }, nuxt)
    expect(template('mariner/serve.mjs')!.getContents()).toBe(
      [
        'import { marinerServeHandler } from "mariner-fe/nuxt/server"',
        `export default marinerServeHandler(${JSON.stringify({ dist: '/srv/dist', rootBase: 'mfe', releaseTtl: 0 })})`,
        '',
      ].join('\n'),
    )
    expect(nuxt.options.app.head.script).toBeUndefined()
    const config: NitroConfig = {}
    call('nitro:config', config)
    expect(config.handlers).toEqual([{ route: '/mfe/**', handler: '/app/.nuxt/mariner/serve.mjs' }])
  })

  it('renders over HTTP without dist: the endpoint’s options in the plugin, the root base its URL names', () => {
    const { nuxt, call, template } = fakeNuxt()
    marinerNuxt(
      {
        url: 'https://mariner.internal/mfe/_mariner/render',
        forwardHeaders: ['cookie', 'x-tenant'],
        socket: '/run/mariner/render.sock',
        timeout: 900,
      },
      nuxt,
    )
    expect(template('mariner/nitro-plugin.mjs')!.getContents()).toBe(
      [
        'import { marinerNitroPlugin } from "mariner-fe/nuxt/server"',
        `export default marinerNitroPlugin(${JSON.stringify({
          url: 'https://mariner.internal/mfe/_mariner/render',
          forwardHeaders: ['cookie', 'x-tenant'],
          socket: '/run/mariner/render.sock',
          rootBase: 'mfe',
          timeout: 900,
        })})`,
        '',
      ].join('\n'),
    )
    expect(nuxt.options.app.head.script).toEqual([
      { type: 'module', async: true, src: '/mfe/mariner-island.js', key: 'mariner-island' },
    ])
    const config: NitroConfig = {}
    call('nitro:config', config)
    expect(config.plugins).toEqual(['/app/.nuxt/mariner/nitro-plugin.mjs'])
    // Neither: over HTTP with MARINER_RENDER_URL at run time
    const bare = fakeNuxt()
    marinerNuxt({ rootBase: 'mfe' }, bare.nuxt)
    expect(bare.template('mariner/nitro-plugin.mjs')!.getContents()).toContain(
      `marinerNitroPlugin(${JSON.stringify({ rootBase: 'mfe' })})`,
    )
  })

  it('in nuxt dev: no runtime script in app.head, the plugin told dev and the runtime’s URL (it writes the script)', () => {
    const { nuxt, template } = fakeNuxt({ dist: 'dist', rootBase: 'mfe', origin: 'https://cdn.test' })
    nuxt.options.dev = true
    marinerNuxt({}, nuxt)
    expect(nuxt.options.app.head.script).toBeUndefined()
    expect(template('mariner/nitro-plugin.mjs')!.getContents()).toContain(
      `marinerNitroPlugin(${JSON.stringify({
        dist: path.resolve('/app', 'dist'),
        rootBase: 'mfe',
        origin: 'https://cdn.test',
        dev: true,
        runtime: 'https://cdn.test/mfe/mariner-island.js',
      })})`,
    )
    // runtime: false: no URL for the plugin either
    const bare = fakeNuxt({ rootBase: 'mfe', runtime: false })
    bare.nuxt.options.dev = true
    marinerNuxt({}, bare.nuxt)
    expect(bare.template('mariner/nitro-plugin.mjs')!.getContents()).toContain(
      `marinerNitroPlugin(${JSON.stringify({ rootBase: 'mfe', dev: true })})`,
    )
    // dev: false: as in production
    const off = fakeNuxt({ rootBase: 'mfe', dev: false })
    off.nuxt.options.dev = true
    marinerNuxt({}, off.nuxt)
    expect(off.nuxt.options.app.head.script).toEqual([
      { type: 'module', async: true, src: '/mfe/mariner-island.js', key: 'mariner-island' },
    ])
    expect(off.template('mariner/nitro-plugin.mjs')!.getContents()).toContain(
      `marinerNitroPlugin(${JSON.stringify({ rootBase: 'mfe' })})`,
    )
  })

  it('checks its options', () => {
    expect(() => marinerNuxt({}, fakeNuxt().nuxt)).not.toThrow()
    expect(() => checkNuxtOptions({ dist: 'dist', url: 'https://m.test/_mariner/render' })).toThrow(
      /dist and url are both given/,
    )
    expect(() => checkNuxtOptions({ dist: '' })).toThrow(TypeError)
    expect(() => checkNuxtOptions({ url: 'mariner:3000/_mariner/render' })).toThrow(/url is the http\(s\) URL/)
    expect(() => checkNuxtOptions({ url: 'https://m.test/_mariner/render', rootBase: 'mfe', serve: true })).toThrow(
      /serve needs dist/,
    )
    expect(() => checkNuxtOptions({ dist: 'dist', rootBase: 'a b' })).toThrow(TypeError)
    expect(() => checkNuxtOptions({ dist: 'dist', serve: true })).toThrow(/serve needs a rootBase/)
    expect(() => checkNuxtOptions({ dist: 'dist', base: 'shop' })).toThrow(/base is a path/)
    expect(() => checkNuxtOptions({ dist: 'dist', origin: 'https://cdn.test/mfe' })).toThrow(TypeError)
    expect(() =>
      checkNuxtOptions({ dist: 'dist', rootBase: 'mfe', origin: 'https://cdn.test', base: '' }),
    ).not.toThrow()
    // A cache's store: a spec, written into the server build as it is
    expect(() => checkNuxtOptions({ dist: 'dist', cache: { store: 'redis://cache:6379' } })).not.toThrow()
    expect(() => checkNuxtOptions({ dist: 'dist', cache: { store: {} as never } })).toThrow(/cache.store is a spec/)
    expect(() => checkNuxtOptions({ dist: 'dist', cache: { store: ' ' } })).toThrow(/cache.store is a spec/)
  })
})

describe('on Nitro 3 (Nuxt 5)', () => {
  it('names mariner-fe in traceDeps and drops the noExternals rules that would bundle its server entry', () => {
    const { nuxt, call } = fakeNuxt()
    marinerNuxt({ dist: '/srv/dist', rootBase: 'mfe', serve: true }, nuxt)
    // As Nuxt 5 writes them: its own dirs, then each build.transpile entry (the module's package as `mariner-fe`,
    // which Nitro finds anywhere in an id; the component's dir as an anchored rule)
    const runtime = new RegExp(`^${runtimeDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[\\\\/]|$)`)
    const config: NitroConfig = {
      plugins: [],
      noExternals: ['@nuxt/', '/app/.nuxt', 'mariner-fe', runtime, /mariner-fe[/\\]nuxt/, /^nuxt(?:-nightly)?$/],
      traceDeps: [],
    }
    call('nitro:config', config)
    expect(config.noExternals).toEqual(['@nuxt/', '/app/.nuxt', runtime, /^nuxt(?:-nightly)?$/])
    expect(config.traceDeps).toEqual(['mariner-fe'])
    expect(config.externals).toBeUndefined()
    expect(config.plugins).toEqual(['/app/.nuxt/mariner/nitro-plugin.mjs'])
    expect(config.handlers).toEqual([{ route: '/mfe/**', handler: '/app/.nuxt/mariner/serve.mjs' }])
  })

  it('takes a server entry found by its path, keeps noExternals: true and names the package once', () => {
    const config: NitroConfig = { noExternals: [/packages[/\\]mariner[/\\]dist/], traceDeps: ['sharp', 'mariner-fe'] }
    traceMariner(config, '/repo/packages/mariner')
    expect(config.noExternals).toEqual([])
    expect(config.traceDeps).toEqual(['sharp', 'mariner-fe'])
    const bundled: NitroConfig = { noExternals: true }
    traceMariner(bundled, '/repo/packages/mariner')
    expect(bundled).toEqual({ noExternals: true, traceDeps: ['mariner-fe'] })
  })
})

describe('marinerExternal', () => {
  it('leaves mariner-fe’s files to Node, over the build’s transpile rules', () => {
    const external = marinerExternal('/repo/packages/mariner')
    expect(external.score).toBeGreaterThan(1e4)
    expect(
      [
        'mariner-fe/nuxt/server',
        '/repo/packages/mariner/dist/nuxt/server.mjs',
        '/app/node_modules/mariner-fe/dist/server/index.mjs',
        'C:\\app\\node_modules\\mariner-fe\\dist\\x.mjs',
        '/repo/packages/mariner-other/x.mjs',
        'mariner-fe-other',
        '/app/.nuxt/mariner/nitro-plugin.mjs',
      ].map(external),
    ).toEqual([true, true, true, true, false, false, false])
  })
})
