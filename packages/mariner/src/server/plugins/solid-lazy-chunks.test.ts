import { describe, expect, it, vi } from 'vitest'
import type { Plugin, PluginOption } from 'vite'
import { withoutExternalLazyChunks } from './solid-lazy-chunks'
import { mayHoldSolid } from './solid-plugin'

type Info = { id: string; dynamicallyImportedIds: string[]; readonly code: string }

/** A plugin named as Solid's main one, its `moduleParsed` recording the ids it saw */
const solidLike = (form: 'function' | 'object' = 'function') => {
  const seen: string[][] = []
  const codes: string[] = []
  const handler = vi.fn(function (this: unknown, info: Info) {
    seen.push([...info.dynamicallyImportedIds])
    codes.push(info.code)
  })
  const plugin = { name: 'solid', moduleParsed: form === 'function' ? handler : { order: 'pre', handler } }
  return { plugin: plugin as unknown as Plugin, seen, codes, handler }
}

const call = (option: PluginOption, info: Info, context: unknown = {}) => {
  const hook = (option as Plugin).moduleParsed as unknown
  const fn = typeof hook === 'function' ? hook : (hook as { handler: (...args: unknown[]) => unknown }).handler
  return fn.call(context, info)
}

const info = (ids: string[]): Info => ({
  id: import.meta.filename,
  dynamicallyImportedIds: ids,
  get code() {
    return 'export {}'
  },
})

describe('withoutExternalLazyChunks', () => {
  it("leaves out the external dynamic imports Solid's moduleParsed would emit as chunks", () => {
    const { plugin, seen, codes } = solidLike()
    const wrapped = withoutExternalLazyChunks(plugin)
    const file = import.meta.filename
    call(wrapped, info([file, '/e2e-ssr/solid-ssr/cargo-data.js', `${file}?lazy`, 'virtual:page']))
    // Files (a query too) and virtual ids stay; an absolute id that is no file is a URL
    expect(seen).toEqual([[file, `${file}?lazy`, 'virtual:page']])
    // The rest of the info is read through the original
    expect(codes).toEqual(['export {}'])
  })

  it('passes the info as it is when nothing is external, and keeps the plugin context', () => {
    const { plugin, handler } = solidLike()
    const wrapped = withoutExternalLazyChunks(plugin)
    const given = info([import.meta.filename])
    const context = { emitFile: () => 'ref' }
    call(wrapped, given, context)
    expect(handler.mock.calls[0]?.[0]).toBe(given)
    expect(handler.mock.contexts[0]).toBe(context)
  })

  it('wraps an object hook, keeping its order', () => {
    const { plugin, seen } = solidLike('object')
    const wrapped = withoutExternalLazyChunks(plugin) as Plugin
    expect((wrapped.moduleParsed as { order: string }).order).toBe('pre')
    call(wrapped, info(['/root/app/navigator.js']))
    expect(seen).toEqual([[]])
  })

  it('reaches into arrays and promises, and copies the plugin object', async () => {
    const { plugin, seen } = solidLike()
    const [other, nested] = withoutExternalLazyChunks([{ name: 'solid:diagnostics' }, [plugin]]) as PluginOption[]
    expect(other).toEqual({ name: 'solid:diagnostics' })
    const wrapped = (nested as PluginOption[])[0]
    expect(wrapped).not.toBe(plugin)
    expect((plugin as Plugin).moduleParsed).not.toBe((wrapped as Plugin).moduleParsed)
    const later = await (withoutExternalLazyChunks(Promise.resolve(plugin)) as Promise<PluginOption>)
    call(later, info(['/root/app/cargo-data.js']))
    expect(seen).toEqual([[]])
  })

  it('leaves every other plugin alone', () => {
    const moduleParsed = () => undefined
    const other = { name: 'vue', moduleParsed }
    expect(withoutExternalLazyChunks(other)).toBe(other)
    const solidWithout = { name: 'solid' }
    expect(withoutExternalLazyChunks(solidWithout)).toBe(solidWithout)
    expect(withoutExternalLazyChunks(false)).toBe(false)
    expect(withoutExternalLazyChunks(null)).toBe(null)
  })
})

describe('mayHoldSolid', () => {
  it("says whether a build's plugins may hold Solid's", () => {
    expect(mayHoldSolid(undefined)).toBe(false)
    expect(mayHoldSolid([{ name: 'vite:react-babel' }, [{ name: 'vue' }], false, null])).toBe(false)
    expect(mayHoldSolid([{ name: 'vue' }, [{ name: 'solid:diagnostics' }, { name: 'solid' }]])).toBe(true)
    // A promise may be anything
    expect(mayHoldSolid([Promise.resolve({ name: 'vue' })])).toBe(true)
  })
})
