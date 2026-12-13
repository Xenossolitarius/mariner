// @vitest-environment node
import { describe, it, expect } from 'vitest'
import type { Plugin } from 'vite'
import { defineMarinerConfig } from '../config'
import type { FleetAppDefaults } from '../config/fleet'
import type { MarinerUserConfig } from '../config/mariner'
import { fleetViteOptions, ignoredInFleet, withDefaults } from './defaults'

const merged = (own: Partial<MarinerUserConfig>, ...layers: FleetAppDefaults[]) =>
  withDefaults({ mariner: 'app', ...own } as MarinerUserConfig, layers)

/** A config as its file exports it: Vite calls what `defineMarinerConfig` returns */
const defined = (options: MarinerUserConfig) =>
  defineMarinerConfig(options)({ command: 'build', mode: 'production' }) as MarinerUserConfig

const names = (config: MarinerUserConfig) => (config.plugins as Plugin[]).map((plugin) => plugin.name)

describe('withDefaults', () => {
  it("merges Vite's options as Vite does, each layer over the one below", async () => {
    const config = await merged(
      { define: { C: '3' }, build: { sourcemap: true } },
      { define: { A: '1', B: '1' }, build: { sourcemap: false, target: 'es2022' }, css: { devSourcemap: true } },
      { define: { B: '2', C: '2' } },
    )
    expect(config).toEqual({
      mariner: 'app',
      define: { A: '1', B: '2', C: '3' },
      build: { sourcemap: true, target: 'es2022' },
      css: { devSourcemap: true },
    })
  })

  it('leaves no alias of `rolldownOptions` behind', async () => {
    const config = await merged(defined({ mariner: 'app', build: { rolldownOptions: { external: ['a'] } } }), {
      build: { rolldownOptions: { external: ['b'] } },
    })
    expect(Object.keys(config.build!)).not.toContain('rollupOptions')
    expect(config.build!.rolldownOptions!.external).toEqual(['b', 'a'])
  })

  it('shares the packages of both: a range over a name, `false` leaving one out', async () => {
    expect((await merged({ shared: ['react'] }, { shared: ['vue'] })).shared).toEqual({ vue: true, react: true })
    expect((await merged({}, { shared: ['vue'] })).shared).toEqual(['vue'])
    expect(
      (await merged({ shared: ['vue', 'pinia'] }, { shared: { vue: '^3.5' } }, { shared: { pinia: '^4' } })).shared,
    ).toEqual({ vue: '^3.5', pinia: '^4' })
    expect((await merged({ shared: { vue: false } }, { shared: ['vue', 'pinia'] })).shared).toEqual({
      vue: false,
      pinia: true,
    })
  })

  it("takes the app's cargo mode, else the defaults'", async () => {
    expect((await merged({ cargo: { mode: 'inline' } }, { cargo: { mode: 'runtime' } })).cargo).toEqual({
      mode: 'inline',
    })
    expect((await merged({ cargo: {} }, { cargo: { mode: 'runtime' } })).cargo).toEqual({ mode: 'runtime' })
    expect((await merged({}, { cargo: { mode: 'runtime' } })).cargo).toEqual({ mode: 'runtime' })
  })

  it("keeps the defaults' server rendering options under an app's `true`, and turns it off with `false`", async () => {
    const defaults = { ssr: { cache: { maxAge: 10 } } }
    expect((await merged({ ssr: true }, defaults)).ssr).toEqual({ cache: { maxAge: 10 } })
    expect((await merged({}, defaults)).ssr).toEqual({ cache: { maxAge: 10 } })
    expect((await merged({ ssr: { prerender: true } }, defaults)).ssr).toEqual({
      cache: { maxAge: 10 },
      prerender: true,
    })
    expect((await merged({ ssr: false }, defaults)).ssr).toBe(false)
    expect((await merged({ ssr: true }, { ssr: false })).ssr).toBe(true)
  })

  it("makes the defaults' plugins for each app, an app's own in place of one of the same name", async () => {
    let made = 0
    const defaults: FleetAppDefaults = {
      plugins: () => [{ name: 'vue', api: ++made }, [Promise.resolve({ name: 'nested' })], false],
    }
    const own = { name: 'vue', api: 'own' }
    const first = await merged({}, defaults)
    expect(names(first)).toEqual(['vue', 'nested'])
    const second = await merged({ plugins: [own, null] }, defaults, { plugins: () => [{ name: 'fleet' }] })
    expect(names(second)).toEqual(['nested', 'fleet', 'vue'])
    expect((second.plugins as Plugin[]).at(-1)).toBe(own)
    expect(made).toBe(2)
  })

  it("leaves an app's plugins as they are when the defaults have none", async () => {
    const plugins = [[{ name: 'a' }], false]
    expect((await merged({ plugins } as never, { define: {} })).plugins).toBe(plugins)
  })
})

describe('fleetViteOptions', () => {
  it("gives a shared fleet's Vite the defaults, without what each app's config brings along", () => {
    const options = fleetViteOptions(
      {
        defaults: {
          shared: ['vue'],
          ssr: true,
          plugins: () => [],
          define: { A: '1', B: '1' },
          resolve: { alias: { '@': '/src' }, dedupe: ['vue'] },
        },
        fleets: {
          web: {
            apps: ['a'],
            mode: 'shared',
            defaults: {
              define: { B: '2' },
              build: { sourcemap: true, rolldownOptions: { external: ['x'], treeshake: false } },
            },
          },
          docs: ['b'],
        },
      },
      'web',
    )
    expect(options).toEqual({
      define: { A: '1', B: '2' },
      resolve: { dedupe: ['vue'] },
      build: { sourcemap: true, rolldownOptions: { treeshake: false } },
    })
  })

  it('is empty without defaults', () => {
    expect(fleetViteOptions({ fleets: { web: ['a'] } }, 'web')).toEqual({})
  })
})

describe('ignoredInFleet', () => {
  it('names nothing of a config made by defineMarinerConfig', () => {
    expect(
      ignoredInFleet(defined({ mariner: 'app', ssr: true, cargo: { mode: 'page' }, mountId: 'x', shared: [] })),
    ).toEqual([])
  })
})
