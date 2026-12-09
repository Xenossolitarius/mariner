import type { Plugin } from 'vite'
import { describe, expect, it, vi } from 'vitest'

const injected = vi.hoisted(() => vi.fn((options: object) => [{ name: 'vite-plugin-css-injected-by-js', options }]))
vi.mock('vite-plugin-css-injected-by-js', () => ({ default: injected }))

const { cssFiles } = await import('./css-file')

type Asset = { type: 'asset'; fileName: string; source: string | Uint8Array }
type Chunk = { type: 'chunk'; fileName: string; code: string }

/** Runs the plugin's generateBundle on a bundle, as Rolldown would: emitted files join it */
const generate = (plugin: Plugin, bundle: Record<string, Asset | Chunk>) => {
  const emitFile = vi.fn((file: { fileName: string; source: string }) => {
    bundle[file.fileName] = { type: 'asset', fileName: file.fileName, source: file.source }
    return file.fileName
  })
  ;(plugin.generateBundle as (this: object, options: object, bundle: object) => void).call({ emitFile }, {}, bundle)
  return emitFile
}

describe('cssFiles (server rendering)', () => {
  it("writes an ssr app's CSS as style-[hash].css in its dir: every CSS asset, in the bundle's order", () => {
    const { plugins, api } = cssFiles(['app1'], () => '')
    const bundle: Record<string, Asset | Chunk> = {
      'navigator.js': { type: 'chunk', fileName: 'navigator.js', code: '' },
      'a.css': { type: 'asset', fileName: 'a.css', source: '.a{}' },
      'logo.svg': { type: 'asset', fileName: 'logo.svg', source: '<svg/>' },
      'b.css': { type: 'asset', fileName: 'b.css', source: new TextEncoder().encode('.b{}') },
    }
    generate(plugins[0] as Plugin, bundle)
    const [file] = api.files('app1')
    expect(file).toMatch(/^style-[\w-]{8}\.css$/)
    expect(bundle[file]).toMatchObject({ source: '.a{}.b{}' })
    expect(api.all()).toEqual([file])
    expect(api.files('other')).toEqual([])
  })

  it('writes nothing for an app without CSS', () => {
    const { plugins, api } = cssFiles(['app1'], () => '')
    const emit = generate(plugins[0] as Plugin, {
      'navigator.js': { type: 'chunk', fileName: 'navigator.js', code: '' },
    })
    expect(emit).not.toHaveBeenCalled()
    expect(api.files('app1')).toEqual([])
  })

  it("gives each ssr app of a shared fleet the fleet's CSS in its own dir", () => {
    const { plugins, api } = cssFiles(['app1', 'app3'], (app) => `${app}/`)
    generate(plugins[0] as Plugin, { 'chunks/x.css': { type: 'asset', fileName: 'chunks/x.css', source: '.x{}' } })
    const [one] = api.files('app1')
    expect(one).toMatch(/^app1\/style-[\w-]{8}\.css$/)
    expect(api.files('app3')).toEqual([one.replace('app1/', 'app3/')])
    expect(api.all()).toHaveLength(2)
  })

  it('injects the CSS as every app does, except on a page linking the file, and never the file itself', () => {
    const { plugins, api } = cssFiles(['app1'], () => '')
    expect(plugins[0]).toMatchObject({ name: 'mariner-css-file', apply: 'build', enforce: 'post' })
    const options = injected.mock.calls.at(-1)![0] as {
      injectCode: (css: string, options: object) => string
      cssAssetsFilterFunction: (asset: { fileName: string }) => boolean
    }
    expect(options.injectCode('"p{}"', {})).toContain('link[data-mariner-css=\\"app1\\"]')
    generate(plugins[0] as Plugin, { 'a.css': { type: 'asset', fileName: 'a.css', source: '.a{}' } })
    expect(options.cssAssetsFilterFunction({ fileName: 'a.css' })).toBe(true)
    expect(options.cssAssetsFilterFunction({ fileName: api.files('app1')[0] })).toBe(false)
  })
})
