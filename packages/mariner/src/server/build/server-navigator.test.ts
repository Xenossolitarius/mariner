import { afterEach, describe, expect, it } from 'vitest'
import { rolldown, type Plugin } from 'rolldown'
import type { MarinerProject } from '../../setup'
import { provideNavigator, runRender } from '../render/scope'
import { serverModulePlugin } from './server-module'

// Server rendering (experimental): another app imported by an `ssr` app's server module (`navigator:{app}`), bundled
// by Rolldown as a server build bundles it, then run: every use of the import reads the module of the page view

const KEY = Symbol.for('mariner.render')
const host = globalThis as unknown as Record<symbol, { navigators?: Map<string, object> } | undefined>

const project = { mariner: 'shop', root: '/ws/shop', navigator: 'navigator.ts' } as MarinerProject

/** The shop's sources, in memory */
const sources: Record<string, string> = {
  '/ws/shop/navigator.ts': [
    "import cartDefault, { price, label } from 'navigator:cart'",
    "import * as cart from 'navigator:cart'",
    'export const read = () => ({ price: price(2), label, default: cartDefault, spread: cart.label })',
    "export const later = async () => (await import('navigator:cart')).label",
    "export const has = () => 'label' in cart",
    '',
  ].join('\n'),
}

const memory: Plugin = {
  name: 'memory',
  resolveId: (id) => (Object.hasOwn(sources, id) ? id : null),
  load: (id) => sources[id] ?? null,
}

let evaluations = 0
const bundled = async () => {
  const bundle = await rolldown({
    input: '/ws/shop/navigator.ts',
    plugins: [serverModulePlugin(project) as unknown as Plugin, memory],
    platform: 'neutral',
  })
  const { output } = await bundle.generate({ format: 'es', codeSplitting: false })
  await bundle.close()
  const code = `${output[0].code}\n// ${evaluations++}\n`
  return (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as {
    read: () => Record<string, unknown>
    later: () => Promise<unknown>
    has: () => boolean
  }
}

const cartModule = (edition: string) => ({
  default: `cart ${edition} default`,
  price: (n: number) => `${n} × ${edition}`,
  label: `cart ${edition}`,
})

afterEach(() => {
  host[KEY]?.navigators?.clear()
})

describe('another app in a server module (server rendering, experimental)', () => {
  it("reads the page view's module of the app at each use: named, default and namespace imports", async () => {
    const shop = await bundled()
    const v1 = cartModule('v1')
    const v2 = cartModule('v2')
    expect(await runRender({ navigators: { cart: v1 } }, () => shop.read())).toEqual({
      price: '2 × v1',
      label: 'cart v1',
      default: 'cart v1 default',
      spread: 'cart v1',
    })
    // Another page view, another release: the same module evaluated once
    expect(await runRender({ navigators: { cart: v2 } }, () => shop.read())).toMatchObject({
      price: '2 × v2',
      default: 'cart v2 default',
    })
    expect(await runRender({ navigators: { cart: v2 } }, () => shop.has())).toBe(true)
  })

  it("gives a dynamic import the module's names (its default the namespace: Rolldown's Node interop)", async () => {
    const shop = await bundled()
    expect(await runRender({ navigators: { cart: cartModule('v3') } }, () => shop.later())).toBe('cart v3')
  })

  it('reads the last module the process loaded outside a page view, and says why it cannot otherwise', async () => {
    const shop = await bundled()
    expect(() => shop.read()).toThrow(/navigator:cart is not loaded here/)
    provideNavigator('cart', cartModule('v4'))
    expect(shop.read()).toMatchObject({ label: 'cart v4' })
    provideNavigator('cart', cartModule('v5'))
    expect(shop.read()).toMatchObject({ label: 'cart v5' })
  })
})
