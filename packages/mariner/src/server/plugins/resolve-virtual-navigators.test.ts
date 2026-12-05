import { describe, it, expect } from 'vitest'
import type { Plugin, UserConfig, ResolvedConfig } from 'vite'
import type { MarinerProject } from '../../setup'
import {
  resolveVirtualNavigators,
  resolveVirtualNavigatorsFleet,
  type ResolveVirtualNavigatorsOptions,
} from './resolve-virtual-navigators'
import { callResolveId, filteredOut } from './__integration__/hooks'

function getPlugin(options: Partial<ResolveVirtualNavigatorsOptions> = {}): Plugin {
  return resolveVirtualNavigators({ navigators: ['app1', 'app2'], ...options })
}

const project = (mariner: string): MarinerProject => ({
  mariner,
  root: `/projects/${mariner}`,
  navigator: 'navigator.ts',
  configFile: null,
  packageJson: null,
  isJs: false,
  isValid: true,
})

function callConfig(plugin: Plugin, config: UserConfig, command: 'serve' | 'build') {
  const hook = plugin.config as (config: UserConfig, env: { command: string }) => void
  return hook(config, { command })
}

/** The plugin as Vite runs it: dev (with Mariner's server.origin) or build */
function configure(plugin: Plugin, command: 'serve' | 'build', origin = 'http://localhost:3000') {
  callConfig(plugin, {}, command)
  const hook = plugin.configResolved as (config: ResolvedConfig) => void
  hook({ command, server: { origin: command === 'serve' ? origin : undefined } } as unknown as ResolvedConfig)
  return plugin
}

describe('resolveVirtualNavigators', () => {
  it('is a pre plugin with its own name', () => {
    expect(getPlugin().name).toBe('mariner-resolve-virtual-navigators')
    expect(getPlugin().enforce).toBe('pre')
  })

  describe('config hook', () => {
    it('adds navigator tags to optimizeDeps.exclude in dev mode', () => {
      const plugin = getPlugin()
      const config: UserConfig = {}

      callConfig(plugin, config, 'serve')

      expect(config.optimizeDeps?.exclude).toContain('navigator:app1')
      expect(config.optimizeDeps?.exclude).toContain('navigator:app2')
    })

    it('preserves existing optimizeDeps.exclude entries', () => {
      const plugin = getPlugin()
      const config: UserConfig = { optimizeDeps: { exclude: ['existing-dep'] } }

      callConfig(plugin, config, 'serve')

      expect(config.optimizeDeps?.exclude).toContain('existing-dep')
      expect(config.optimizeDeps?.exclude).toContain('navigator:app1')
    })

    it('preserves existing optimizeDeps options', () => {
      const plugin = getPlugin()
      const config: UserConfig = { optimizeDeps: { include: ['some-dep'] } }

      callConfig(plugin, config, 'serve')

      expect(config.optimizeDeps?.include).toEqual(['some-dep'])
      expect(config.optimizeDeps?.exclude).toContain('navigator:app1')
    })

    it('handles missing optimizeDeps gracefully', () => {
      const plugin = getPlugin()
      const config: UserConfig = {}

      callConfig(plugin, config, 'serve')

      expect(config.optimizeDeps?.exclude).toEqual(['navigator:app1', 'navigator:app2'])
    })

    it('does not modify optimizeDeps in build mode', () => {
      const plugin = getPlugin()
      const config: UserConfig = {}

      callConfig(plugin, config, 'build')

      expect(config.optimizeDeps).toBeUndefined()
    })
  })

  describe('resolveId hook', () => {
    describe('dev', () => {
      it("resolves to the navigator's full URL, which Vite's import analysis leaves as it is", () => {
        const plugin = configure(getPlugin(), 'serve')

        expect(callResolveId(plugin, 'navigator:app1')).toEqual({
          id: 'http://localhost:3000/app1/navigator.js',
          external: true,
        })
      })

      it('includes rootBase, whatever base the importing server has', () => {
        const plugin = configure(getPlugin({ rootBase: 'cdn' }), 'serve', 'https://localhost:3443')

        expect(callResolveId(plugin, 'navigator:app2')).toEqual({
          id: 'https://localhost:3443/cdn/app2/navigator.js',
          external: true,
        })
      })

      it('fails clearly without server.origin, which Mariner sets', () => {
        const plugin = configure(getPlugin(), 'serve', '')

        expect(() => callResolveId(plugin, 'navigator:app1')).toThrow(/server\.origin/)
      })
    })

    describe('build', () => {
      it('rewrites navigator imports to navigator.js paths', () => {
        const plugin = configure(getPlugin(), 'build')

        expect(callResolveId(plugin, 'navigator:app1')).toEqual({ id: '/app1/navigator.js', external: true })
      })

      it('includes rootBase in the rewritten path', () => {
        const plugin = configure(getPlugin({ rootBase: 'my-base' }), 'build')

        expect(callResolveId(plugin, 'navigator:app1')).toEqual({ id: '/my-base/app1/navigator.js', external: true })
      })

      it('handles empty rootBase', () => {
        const plugin = configure(getPlugin({ rootBase: '' }), 'build')

        expect(callResolveId(plugin, 'navigator:app2')).toEqual({ id: '/app2/navigator.js', external: true })
      })

      it('handles navigator names with special characters', () => {
        const plugin = configure(getPlugin({ navigators: ['my-app'] }), 'build')

        expect(callResolveId(plugin, 'navigator:my-app')).toEqual({ id: '/my-app/navigator.js', external: true })
      })
    })

    it('never sees other imports: its filter lets only navigator:* through', () => {
      const plugin = configure(getPlugin(), 'build')

      expect(callResolveId(plugin, 'some-other-module')).toBe(filteredOut)
      expect(callResolveId(plugin, '@scope/package')).toBe(filteredOut)
      expect(callResolveId(plugin, './navigator:app1')).toBe(filteredOut)
    })

    it('returns null for a navigator: id of an unknown app', () => {
      const plugin = configure(getPlugin(), 'build')

      expect(callResolveId(plugin, 'navigator:')).toBeNull()
      expect(callResolveId(plugin, 'navigator:unknown-app')).toBeNull()
      expect(callResolveId(plugin, 'navigator:app10')).toBeNull()
    })

    it('works with no navigators', () => {
      const plugin = configure(getPlugin({ navigators: [] }), 'serve')

      expect(callResolveId(plugin, 'navigator:anything')).toBeNull()
    })
  })

  it('has no load hook or sub-plugin: external URLs never reach either', () => {
    const plugin = getPlugin()
    expect(plugin.load).toBeUndefined()
    expect(plugin.transform).toBeUndefined()
  })
})

describe('resolveVirtualNavigatorsFleet', () => {
  const fleetPlugin = (command: 'serve' | 'build', rootBase?: string) =>
    configure(
      resolveVirtualNavigatorsFleet({
        navigators: ['app1', 'app2', 'shared'],
        fleet: [project('app1'), project('app2')],
        rootBase,
      }),
      command,
    )

  it('has its own name', () => {
    expect(fleetPlugin('build').name).toBe('mariner-resolve-virtual-navigators-fleet')
  })

  it('resolves a navigator of the same fleet to its file, in dev and in a build, so it is bundled', () => {
    for (const command of ['serve', 'build'] as const) {
      expect(callResolveId(fleetPlugin(command), 'navigator:app2')).toBe('/projects/app2/navigator.ts')
    }
  })

  it('keeps a navigator outside the fleet external: a full URL in dev, a path in a build', () => {
    expect(callResolveId(fleetPlugin('serve', 'cdn'), 'navigator:shared')).toEqual({
      id: 'http://localhost:3000/cdn/shared/navigator.js',
      external: true,
    })
    expect(callResolveId(fleetPlugin('build', 'cdn'), 'navigator:shared')).toEqual({
      id: '/cdn/shared/navigator.js',
      external: true,
    })
  })

  it('never sees other imports', () => {
    expect(callResolveId(fleetPlugin('serve'), 'vue')).toBe(filteredOut)
  })

  it('excludes every navigator tag from pre-bundling in dev', () => {
    const plugin = resolveVirtualNavigatorsFleet({ navigators: ['app1', 'shared'], fleet: [project('app1')] })
    const config: UserConfig = {}
    callConfig(plugin, config, 'serve')
    expect(config.optimizeDeps?.exclude).toEqual(['navigator:app1', 'navigator:shared'])
  })
})
