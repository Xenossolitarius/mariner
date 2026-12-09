import { afterEach, describe, expect, it } from 'vitest'
import { embeddedCargoSelector, serverAssetUrl, serverCargoModule } from './code'

const KEY = Symbol.for('mariner.render')
const host = globalThis as unknown as Record<symbol, unknown>
const evaluate = async (code: string) =>
  (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as { default: () => unknown }

afterEach(() => {
  delete host[KEY]
})

describe("the code of an ssr app's builds", () => {
  it("gives a server module's build cargo as a function returning the data", async () => {
    const read = (await evaluate(serverCargoModule('app1', 'build', { a: 1 }))).default
    expect(read()).toEqual({ a: 1 })
    expect((await evaluate(serverCargoModule('app1', 'build', undefined))).default()).toBeNull()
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
