import { afterEach, describe, expect, it } from 'vitest'
import {
  devNavigatorModule,
  embeddedCargoSelector,
  embeddedFirstCargoModule,
  serverAssetUrl,
  serverCargoModule,
} from './code'
import { provideNavigator, runRender } from './scope'

const KEY = Symbol.for('mariner.render')
const host = globalThis as unknown as Record<symbol, unknown>
const evaluate = async (code: string) =>
  (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as { default: () => unknown }

afterEach(() => {
  delete host[KEY]
  delete (globalThis as { document?: unknown }).document
})

/** A cargo script as the module reads it, and a template carrying its JSON in `data-json` */
const script = (textContent: string) => ({ textContent, getAttribute: (_name: string): string | null => null })
const template = (json: string) => ({
  textContent: '',
  getAttribute: (name: string): string | null => (name === 'data-json' ? json : null),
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
    const read = async () => (await evaluateData(code)).default as () => unknown
    expect((await read())()).toBeNull()
    const selectors: string[] = []
    ;(globalThis as { document?: unknown }).document = {
      querySelectorAll: (selector: string) => {
        selectors.push(selector)
        return [script('{"user":"ada"}')]
      },
    }
    expect((await read())()).toEqual({ user: 'ada' })
    expect(selectors[0]).toBe(embeddedCargoSelector('app1'))
    ;(globalThis as { document?: unknown }).document = { querySelectorAll: () => [] }
    expect((await read())()).toBeNull()
  })

  it('gives the newest page view’s cargo after a client navigation: a script added or changed since, else the same', async () => {
    const scripts: ReturnType<typeof script>[] = [script('{"run":1}')]
    let looks = 0
    ;(globalThis as { document?: unknown }).document = {
      querySelectorAll: () => {
        looks++
        return scripts
      },
    }
    const useCargo = (
      await evaluateData(embeddedFirstCargoModule('app1', 'runtime', 'data:text/javascript,export default 0'))
    ).default as () => unknown
    const first = useCargo()
    expect(first).toEqual({ run: 1 })
    // One look per run of synchronous code: the components of one render read it once
    expect(useCargo()).toBe(first)
    expect(looks).toBe(2)
    await Promise.resolve()
    // The next page view's script, added (Next: the old one goes in the same commit) or the same one changed (Nuxt's head)
    scripts.push(script('{"run":2}'))
    expect(useCargo()).toEqual({ run: 2 })
    await Promise.resolve()
    scripts.splice(0, 1)
    expect(useCargo()).toEqual({ run: 2 })
    await Promise.resolve()
    scripts[0]!.textContent = '{"run":3}'
    expect(useCargo()).toEqual({ run: 3 })
    await Promise.resolve()
    // Gone (a page without it): the last one's
    scripts.length = 0
    expect(useCargo()).toEqual({ run: 3 })
  })

  it('reads a template’s data-json as a script’s text (what Next writes in the browser under Trusted Types)', async () => {
    const nodes = [script('{"run":1}')]
    ;(globalThis as { document?: unknown }).document = { querySelectorAll: () => nodes }
    const useCargo = (await evaluateData(embeddedFirstCargoModule('app1', 'page'))).default as () => unknown
    expect(useCargo()).toEqual({ run: 1 })
    await Promise.resolve()
    // A client navigation's template: fresh, the newest
    nodes.push(template('{"run":2}'))
    expect(useCargo()).toEqual({ run: 2 })
    await Promise.resolve()
    nodes[1] = template('')
    expect(useCargo()).toBeNull()
  })

  it('names the embedded cargo of an app: its script, or its template', () => {
    expect(embeddedCargoSelector('app1')).toBe(
      'script[type="application/json"][data-mariner="cargo"][data-app="app1"],template[data-mariner="cargo"][data-app="app1"]',
    )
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

  it("gives sail dev's module runner another app as the page view's module: its exports look it up at each use", async () => {
    // As Vite's module runner runs a module: its exports object (no prototype), sealed once it ran
    const exports = Object.create(null) as Record<string, unknown>
    const run = (
      await evaluate(
        `export default (__vite_ssr_exports__) => {\n${devNavigatorModule('cart', '__vite_ssr_exports__')}\n}\n`,
      )
    ).default as (exports: Record<string, unknown>) => void
    run(exports)
    Object.seal(exports)
    // Before any module of the app: the runner's check of the importer's names passes, a use says why it cannot
    expect('label' in exports).toBe(true)
    expect(() => exports.label).toThrow(/navigator:cart is not loaded here/)
    expect(exports.then).toBeUndefined()
    const cart = { default: 'cart default', label: 'cart v1' }
    expect(await runRender({ navigators: { cart } }, () => [exports.label, exports.default])).toEqual([
      'cart v1',
      'cart default',
    ])
    provideNavigator('cart', { label: 'cart v2' })
    expect(['label' in exports, 'other' in exports, exports.label]).toEqual([true, false, 'cart v2'])
  })
})
