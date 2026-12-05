import { describe, it, expect } from 'vitest'
import type { Plugin, UserConfig } from 'vite'
import { buildAssetUrls } from './build-asset-urls'

type RenderBuiltUrl = (filename: string, context: { hostType: 'js' | 'css' | 'html'; type: string }) => unknown

const configOf = (plugin: Plugin) => (plugin.config as () => UserConfig)()

describe('buildAssetUrls', () => {
  it('is a build plugin', () => {
    const plugin = buildAssetUrls({ base: '/app1/' })
    expect(plugin.name).toBe('mariner-build-asset-urls')
    expect(plugin.apply).toBe('build')
  })

  it('sets the base the output directory is served from', () => {
    expect(configOf(buildAssetUrls({ base: '/cdn/app1/' })).base).toBe('/cdn/app1/')
  })

  it('makes URLs in JavaScript relative to the importing module, and leaves CSS ones to the base', () => {
    const render = configOf(buildAssetUrls({ base: '/app1/' })).experimental!.renderBuiltUrl as RenderBuiltUrl

    expect(render('logo-abc.png', { hostType: 'js', type: 'asset' })).toEqual({ relative: true })
    expect(render('vite.svg', { hostType: 'js', type: 'public' })).toEqual({ relative: true })
    expect(render('bg-abc.png', { hostType: 'css', type: 'asset' })).toBeUndefined()
  })
})
