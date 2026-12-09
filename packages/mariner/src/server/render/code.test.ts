import { afterEach, describe, expect, it } from 'vitest'
import { embeddedCargoSelector, embeddedFirstCargoModule, serverAssetUrl, serverCargoModule } from './code'

const KEY = Symbol.for('mariner.render')
const host = globalThis as unknown as Record<symbol, unknown>
const evaluate = async (code: string) =>
  (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as { default: () => unknown }

afterEach(() => {
  delete host[KEY]
  delete (globalThis as { document?: unknown }).document
})

/** Each evaluation its own module (a data: URL of the same code is evaluated once) */
let evaluations = 0
const evaluateData = async (code: string) =>
  (await import(`data:text/javascript;base64,${Buffer.from(`${code}// ${evaluations++}\n`).toString('base64')}`)) as {
    default: unknown
  }

describe("the code of an ssr app's builds", () => {
  it("gives a server module's build cargo as a function returning the data", async () => {
    const read = (await evaluate(serverCargoModule('app1', 'build', { a: 1 }))).default
    expect(read()).toEqual({ a: 1 })
    expect((await evaluate(serverCargoModule('app1', 'build', undefined))).default()).toBeNull()
  })

  it("gives a page app's server module the page view's value, null outside one", async () => {
    const read = (await evaluate(serverCargoModule('app1', 'page', undefined))).default
    expect(read()).toBeNull()
    host[KEY] = { protocol: 1, scope: () => ({ cargo: { app1: { user: 'ada' } } }) }
    expect(read()).toEqual({ user: 'ada' })
  })

  it("reads a page app's browser cargo from the page's script only: else null, never an import", async () => {
    const code = embeddedFirstCargoModule('app1', 'page')
    expect(code).not.toContain('import')
    expect((await evaluateData(code)).default).toBeNull()
    const selectors: string[] = []
    ;(globalThis as { document?: unknown }).document = {
      querySelector: (selector: string) => {
        selectors.push(selector)
        return { textContent: '{"user":"ada"}' }
      },
    }
    expect((await evaluateData(code)).default).toEqual({ user: 'ada' })
    expect(selectors).toEqual([embeddedCargoSelector('app1')])
    ;(globalThis as { document?: unknown }).document = { querySelector: () => null }
    expect((await evaluateData(code)).default).toBeNull()
  })

  it('names the embedded cargo of an app', () => {
    expect(embeddedCargoSelector('app1')).toBe('script[type="application/json"][data-mariner="cargo"][data-app="app1"]')
  })

  it("builds an asset URL on the render global's origin (read when evaluated), else the build's public URL", async () => {
    const url = async (fallback: string) =>
      (await evaluate(`export default () => ${serverAssetUrl(fallback, '/cdn/app1/logo-abc.png')}\n`)).default
    expect((await url(''))()).toBe('/cdn/app1/logo-abc.png')
    const withPublicUrl = await url('https://cdn.example')
    expect(withPublicUrl()).toBe('https://cdn.example/cdn/app1/logo-abc.png')
    host[KEY] = { protocol: 1, origin: 'https://mariner.example' }
    expect(withPublicUrl()).toBe('https://mariner.example/cdn/app1/logo-abc.png')
  })
})
