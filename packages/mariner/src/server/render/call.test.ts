import { describe, expect, it } from 'vitest'
import { base64url } from '../utils/sha256'
import { checkRenderInput, decodeContext, decodeContexts, encodeContext, sentCargo } from './call'

const token = (value: unknown) => base64url(new TextEncoder().encode(JSON.stringify(value)))
const context = { v: 1, releases: {}, cargo: {}, apps: [] }

describe("a page view's context (server rendering, experimental)", () => {
  it("carries each app's Lighthouse state", () => {
    const state = { shop: { cart: ['a'] }, help: {} }
    expect(decodeContext(encodeContext({ v: 1, releases: {}, cargo: {}, apps: ['shop'], state }))).toEqual({
      v: 1,
      releases: {},
      cargo: {},
      apps: ['shop'],
      state,
    })
    expect(decodeContext(token(context))).toEqual(context)
  })

  it('is no context with a state that is not a record of records', () => {
    expect(decodeContext(token({ ...context, state: [] }))).toBeNull()
    expect(decodeContext(token({ ...context, state: { shop: ['a'] } }))).toBeNull()
    expect(decodeContext(token({ ...context, state: { shop: 1 } }))).toBeNull()
  })
})

describe("calls per microfrontend: the context's tokens merged, the backend's seed", () => {
  const shop = encodeContext({
    v: 1,
    releases: { shop: 'v1' },
    cargo: { shop: { n: 1 } },
    apps: ['shop'],
    seed: 'seed-1',
    varies: true,
    state: { shop: { 'shop:cart': ['a'] } },
  })
  const cart = encodeContext({ v: 1, releases: { cart: 'c1' }, cargo: { cart: 2 }, apps: ['cart'], seed: 'seed-1' })
  const help = encodeContext({ v: 1, releases: { help: null }, cargo: {}, apps: ['help'], state: { help: { x: 1 } } })

  it("merges the tokens of a page view's parallel calls: their apps are disjoint", () => {
    expect(decodeContexts([shop, cart, help])).toEqual({
      v: 1,
      releases: { shop: 'v1', cart: 'c1', help: null },
      cargo: { shop: { n: 1 }, cart: 2 },
      apps: ['shop', 'cart', 'help'],
      seed: 'seed-1',
      varies: true,
      state: { shop: { 'shop:cart': ['a'] }, help: { x: 1 } },
    })
    // One token, as a string or alone in an array: as it is
    expect(decodeContexts(cart)).toEqual(decodeContext(cart))
    expect(decodeContexts([cart])).toEqual(decodeContext(cart))
  })

  it('leaves out a token that is not one, a later token winning for an app two name', () => {
    expect(decodeContexts(['not a token', cart])).toEqual(decodeContext(cart))
    expect(decodeContexts(['', 'x'])).toBeNull()
    expect(decodeContexts([])).toBeNull()
    expect(decodeContexts(undefined)).toBeNull()
    const again = encodeContext({ v: 1, releases: { cart: 'c2' }, cargo: { cart: 3 }, apps: ['cart'] })
    expect(decodeContexts([cart, again])).toMatchObject({
      releases: { cart: 'c2' },
      cargo: { cart: 3 },
      seed: 'seed-1',
    })
  })

  it('takes a context array and a seed, and refuses what they are not', () => {
    expect(checkRenderInput({ islands: [], context: [shop, cart], seed: 'AbC_-9' })).toMatchObject({ seed: 'AbC_-9' })
    expect(() => checkRenderInput({ islands: [], context: [shop, 1] })).toThrow(/context: a string, or an array/)
    expect(() => checkRenderInput({ islands: [], context: {} })).toThrow(TypeError)
    expect(() => checkRenderInput({ islands: [], seed: 'a b' })).toThrow(/seed:/)
    expect(() => checkRenderInput({ islands: [], seed: 'x'.repeat(65) })).toThrow(/seed:/)
    expect(() => checkRenderInput({ islands: [], seed: 12 })).toThrow(/seed:/)
  })
})

describe("a call's cargo (server rendering, experimental)", () => {
  it("gives an app's value, null included; undefined, or no key, is none", () => {
    const input = { cargo: { shop: { user: 'ada' }, cart: null, none: undefined } }
    expect(sentCargo(input, 'shop')).toEqual({ value: { user: 'ada' } })
    expect(sentCargo(input, 'cart')).toEqual({ value: null })
    expect(sentCargo(input, 'none')).toBeUndefined()
    expect(sentCargo(input, 'other')).toBeUndefined()
    expect(sentCargo({}, 'shop')).toBeUndefined()
    expect(sentCargo({ cargo: { toString: 1 } }, 'valueOf')).toBeUndefined()
  })
})
