import { describe, it, expect } from 'vitest'
import type { Plugin, UserConfig } from 'vite'
import { callResolveId, filteredOut } from './__integration__/hooks'
import { fleetResolve } from './fleet-resolve'

const app = (name: string, alias?: NonNullable<UserConfig['resolve']>['alias']) => ({
  root: `/ws/${name}`,
  resolve: { alias },
})

/** What an import of a file resolves to: every target is a file, but those named `missing` */
const from = async (plugins: Plugin[], importer: string | undefined, id: string) => {
  const context = { resolve: async (target: string) => (target.includes('missing') ? null : { id: target }) }
  const found = await callResolveId(plugins[0], id, importer, {}, context)
  return found === filteredOut ? null : ((found as { id: string } | null)?.id ?? null)
}

describe('fleetResolve', () => {
  it('is nothing for a fleet whose apps set no aliases', () => {
    expect(fleetResolve([app('one'), { root: '/ws/two' }])).toEqual({ resolve: {}, plugins: [] })
  })

  it("makes an alias the apps agree on, or only one has, the fleet's (Vite's own), each once", () => {
    const { resolve, plugins } = fleetResolve([
      app('one', { '@ui': '/ws/ui/src', vue: 'vue/dist/vue.esm-bundler.js' }),
      app('two', [
        { find: '@ui', replacement: '/ws/ui/src' },
        { find: '~two/', replacement: '/ws/two/src/' },
      ]),
    ])

    expect(resolve).toEqual({
      alias: [
        { find: '@ui', replacement: '/ws/ui/src' },
        { find: 'vue', replacement: 'vue/dist/vue.esm-bundler.js' },
        { find: '~two', replacement: '/ws/two/src' },
      ],
    })
    expect(plugins).toEqual([])
  })

  it('gives each app its own where they differ, and none to a file of no app', async () => {
    const { resolve, plugins } = fleetResolve([
      app('one', { '@': '/ws/one/src', '@ui': '/ws/ui/src' }),
      app('two', { '@': '/ws/two/src' }),
      app('three'),
    ])

    expect(resolve).toEqual({ alias: [{ find: '@ui', replacement: '/ws/ui/src' }] })
    expect(await from(plugins, '/ws/one/navigator.ts', '@/label')).toBe('/ws/one/src/label')
    expect(await from(plugins, '/ws/two/src/App.vue?vue&type=script', '@/label')).toBe('/ws/two/src/label')
    // What a stylesheet's resolver gives as the importer
    expect(await from(plugins, '/ws/two/src/*', '@')).toBe('/ws/two/src')
    expect(await from(plugins, '/ws/three/navigator.ts', '@/label')).toBeNull()
    expect(await from(plugins, '/ws/shared/index.ts', '@/label')).toBeNull()
    expect(await from(plugins, '/ws/one-more/index.ts', '@/label')).toBeNull()
    expect(await from(plugins, undefined, '@/label')).toBeNull()
    // Another name that begins alike
    expect(await from(plugins, '/ws/one/navigator.ts', '@vueuse/core')).toBeNull()
  })

  it("an app inside another's folder has its own", async () => {
    const { plugins } = fleetResolve([
      app('one', { '@': '/ws/one/src' }),
      app('one/nested', { '@': '/ws/one/nested/src' }),
    ])

    expect(await from(plugins, '/ws/one/nested/navigator.ts', '@/a')).toBe('/ws/one/nested/src/a')
    expect(await from(plugins, '/ws/one/navigator.ts', '@/a')).toBe('/ws/one/src/a')
  })

  it("an alias of one app never takes what another app's says", async () => {
    // Only two has `@/icons`, but one's `@` covers it: one's own file there
    const { resolve, plugins } = fleetResolve([
      app('one', { '@': '/ws/one/src' }),
      app('two', { '@/icons': '/ws/icons', '@': '/ws/two/src' }),
    ])

    expect(resolve).toEqual({})
    expect(await from(plugins, '/ws/one/navigator.ts', '@/icons/x')).toBe('/ws/one/src/icons/x')
    expect(await from(plugins, '/ws/two/navigator.ts', '@/icons/x')).toBe('/ws/icons/x')
    expect(await from(plugins, '/ws/two/navigator.ts', '@/a')).toBe('/ws/two/src/a')
  })

  it("keeps aliases that overlap the fleet's when every app has them all", () => {
    const alias = { '@/icons': '/ws/icons', '@': '/ws/src' }

    expect(fleetResolve([app('one', alias), app('two', alias)])).toEqual({
      resolve: {
        alias: [
          { find: '@/icons', replacement: '/ws/icons' },
          { find: '@', replacement: '/ws/src' },
        ],
      },
      plugins: [],
    })
  })

  it('takes RegExp aliases, an app’s own unless the others have none or the same', async () => {
    const own = [{ find: /^~(.+)$/, replacement: '/ws/one/$1.js' }]

    expect(fleetResolve([app('one', own), app('two')])).toEqual({ resolve: { alias: own }, plugins: [] })
    const { resolve, plugins } = fleetResolve([app('one', own), app('two', { '~': '/ws/two' })])
    expect(resolve).toEqual({})
    expect(await from(plugins, '/ws/one/a.js', '~/x')).toBe('/ws/one//x.js')
    expect(await from(plugins, '/ws/two/a.js', '~/x')).toBe('/ws/two/x')
  })

  it('gives back a target that is no file as Vite does, marked: a glob, a missing file', async () => {
    const { plugins } = fleetResolve([app('one', { '@': '/ws/one/src' }), app('two', { '@': '/ws/two/src' })])
    const context = { resolve: async () => null }

    expect(await callResolveId(plugins[0], '@/words/*.js', '/ws/one/a.js', {}, context)).toEqual({
      id: '/ws/one/src/words/*.js',
      meta: { 'vite:alias': { noResolved: true } },
    })
  })

  it('turns tsconfigPaths on when one app asks', () => {
    expect(fleetResolve([app('one'), { root: '/ws/two', resolve: { tsconfigPaths: true } }]).resolve).toEqual({
      tsconfigPaths: true,
    })
  })
})
