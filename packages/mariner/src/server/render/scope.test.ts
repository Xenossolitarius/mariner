import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderIsland, renderScope, runRender, setRenderOrigin, type RenderGlobal } from './scope'

const KEY = Symbol.for('mariner.render')
const global = () => (globalThis as unknown as Record<symbol, RenderGlobal | undefined>)[KEY]
const tick = () => new Promise((resolve) => setTimeout(resolve, 1))

afterEach(() => setRenderOrigin(undefined))

describe('the render global (server rendering, experimental)', () => {
  it("runs a render in a page view's scope, which every server module reads through the global", async () => {
    expect(renderScope()).toBeUndefined()
    const scope = { cargo: { app1: { greeting: 'hi' } } }
    const seen = await runRender(scope, async () => {
      await tick()
      return global()!.scope!()
    })
    expect(seen).toBe(scope)
    expect(global()).toMatchObject({ protocol: 1 })
    expect(renderScope()).toBeUndefined()
  })

  it('keeps concurrent renders apart, and the innermost of nested ones', async () => {
    const read = async (wait: number) => {
      await new Promise((resolve) => setTimeout(resolve, wait))
      return renderScope()?.cargo?.app1
    }
    const [a, b] = await Promise.all([
      runRender({ cargo: { app1: 'a' } }, () => read(5)),
      runRender({ cargo: { app1: 'b' } }, () => read(1)),
    ])
    expect([a, b]).toEqual(['a', 'b'])
    const nested = await runRender({ cargo: { app1: 'outer' } }, async () => [
      await runRender({ cargo: { app1: 'inner' } }, () => read(1)),
      await read(1),
    ])
    expect(nested).toEqual(['inner', 'outer'])
  })

  it("renders an island in a scope of its own: the page view's, with the island and its parent", async () => {
    const page = { cargo: { app1: 'a' } }
    const [island, nested] = await runRender(page, () =>
      renderIsland(page, { index: 1, app: 'app1', id: 'x' }, async () => {
        const scope = renderScope()!
        // An island's scope given again: still the page view's island
        return [scope, await renderIsland(scope, { index: 2 }, async () => renderScope()!)]
      }),
    )
    expect(island).toEqual({ cargo: { app1: 'a' }, parent: page, island: { index: 1, app: 'app1', id: 'x' } })
    expect(island!.parent).toBe(page)
    expect(nested!.parent).toBe(page)
    expect(nested!.island).toEqual({ index: 2 })
  })

  it("warns once in development when a server module's core installed the Lighthouse runtime first", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const key = Symbol.for('mariner.lighthouse')
    const host = globalThis as unknown as Record<symbol, unknown>
    host[key] = { protocol: 1, version: 'x', forApp: () => ({}), inspect: () => ({}) }
    try {
      await runRender({}, () => null)
      await runRender({}, () => null)
      expect(warn).toHaveBeenCalledTimes(1)
      expect(String(warn.mock.calls[0]![0])).toContain('a server module loaded before installServerRuntimes()')
    } finally {
      delete host[key]
      warn.mockRestore()
    }
  })

  it('passes a render that throws on, as it threw', async () => {
    await expect(runRender({}, () => Promise.reject(new Error('boom')))).rejects.toThrow('boom')
  })

  it('sets the origin server modules build their asset URLs on: an origin only', () => {
    setRenderOrigin('https://mariner.example.com/')
    expect(global()!.origin).toBe('https://mariner.example.com')
    setRenderOrigin(undefined)
    expect(global()!.origin).toBeUndefined()
    expect(() => setRenderOrigin('mariner.example.com')).toThrow('an origin such as https://mariner.example.com')
    expect(() => setRenderOrigin('https://mariner.example.com/cdn')).toThrow('an origin has no path')
  })

  it('shares one global with every copy of mariner-fe/server, and refuses another protocol', async () => {
    const installed = global()!
    // Another copy's install is the same object: one storage per process
    expect(await runRender({ cargo: { x: 1 } }, () => global())).toBe(installed)
    const host = globalThis as unknown as Record<symbol, unknown>
    host[KEY] = { protocol: 2 }
    try {
      expect(() => setRenderOrigin('https://x.example')).toThrow('protocol 2')
    } finally {
      host[KEY] = installed
    }
  })
})
