import { describe, expect, it } from 'vitest'
import { rendersOnServer, ssrConfigProblem, withoutSsrFlag } from './ssr'

describe('ssr (server rendering, experimental)', () => {
  it('opts an app in with ssr: true; absent or false renders in the browser only', () => {
    expect(rendersOnServer({ ssr: true })).toBe(true)
    expect(rendersOnServer({ ssr: false })).toBe(false)
    expect(rendersOnServer({})).toBe(false)
  })

  it("refuses anything but a boolean (Vite's ssr options go in environments.ssr): the app's build fails", () => {
    expect(ssrConfigProblem(undefined)).toBeUndefined()
    expect(ssrConfigProblem(true)).toBeUndefined()
    expect(ssrConfigProblem({ noExternal: true })).toBe(
      'ssr must be true or false (server rendering), got {"noExternal":true}. Vite\'s ssr options go in environments.ssr',
    )
    expect(() => rendersOnServer({ ssr: 'yes' })).toThrow(TypeError)
  })

  it("leaves Mariner's flag out of a config Vite takes, and anything else as it is", () => {
    const config = { mariner: 'app1', ssr: true, base: '/x/' }
    expect(withoutSsrFlag(config)).toEqual({ mariner: 'app1', base: '/x/' })
    const plain: { mariner: string; ssr?: boolean } = { mariner: 'app1' }
    expect(withoutSsrFlag(plain)).toBe(plain)
  })
})
