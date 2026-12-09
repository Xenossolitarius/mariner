// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LighthouseRuntime } from './index'

// The page's Lighthouse after a server render (server rendering, experimental): each app's state script in the head
// (`mariner-fe/server`'s), read when the page's runtime is installed

const RUNTIME = Symbol.for('mariner.lighthouse')
const holder = globalThis as { [RUNTIME]?: LighthouseRuntime }

/** A fresh copy of the core, as the page's first app would load it */
const core = async () => {
  vi.resetModules()
  return import('./index')
}

const script = (app: string | null, json: string) =>
  `<script type="application/json" data-mariner="lighthouse"${app ? ` data-app="${app}"` : ''}>${json}</script>`

beforeEach(() => {
  Reflect.deleteProperty(holder, RUNTIME)
})

afterEach(() => {
  Reflect.deleteProperty(holder, RUNTIME)
  document.head.innerHTML = ''
  localStorage.clear()
  Reflect.deleteProperty(window, '__MARINER__')
  vi.restoreAllMocks()
})

describe("the page's Lighthouse starts from the server's state scripts", () => {
  it("restores every app's writes in document order, a later script winning; a definition keeps them", async () => {
    document.head.innerHTML = [
      script('shop', '{"state":{"cart":["a"],"theme":"dark"}}'),
      script('badge', '{"seen":[["cart",[]]]}'),
      script('shop', '{"state":{"cart":["a","b"]}}'),
      script('help', 'not json'),
      script('help', 'null'),
      '<script type="application/json" data-mariner="cargo" data-app="shop">{"state":{"cart":"cargo"}}</script>',
    ].join('')
    Object.assign(window, { __MARINER__: { lighthouse: { initial: { cart: [], theme: 'light' } } } })
    const lighthouse = await core()
    // Before any definition: the server's values, not the noted initial ones
    expect(lighthouse.lighthouse('cart').get()).toEqual(['a', 'b'])
    const cart = lighthouse.forApp('shop').defineBeacon('cart', { initial: [] as string[], owner: 'shop' })
    expect(cart.get()).toEqual(['a', 'b'])
    expect(lighthouse.lighthouse('theme').get()).toBe('dark')
    expect(lighthouse.inspect().beacons()).toContainEqual(
      expect.objectContaining({ key: 'cart', definer: 'shop', value: ['a', 'b'], writer: null }),
    )
  })

  it('logs the restore as the server’s writes', async () => {
    document.head.innerHTML = script('shop', '{"state":{"cart":["a"]}}')
    Object.assign(window, { __MARINER__: { lighthouse: { record: true } } })
    const lighthouse = await core()
    expect(lighthouse.inspect().log()).toEqual([
      expect.objectContaining({ type: 'write', key: 'cart', app: null, source: 'server' }),
    ])
  })

  it('keeps what each app rendered with for its bindings: its writes and what it saw, by app', async () => {
    document.head.innerHTML = [
      script('shop', '{"state":{"cart":["a"]},"seen":[["theme"]]}'),
      script('badge', '{"seen":[["cart",[]],["theme"]]}'),
      script('badge', '{"seen":[["cart",["x"]]]}'),
      script(null, '{"state":{"loose":1},"seen":[["cart",1]]}'),
    ].join('')
    const lighthouse = await core()
    expect(lighthouse.serverValue('shop', 'cart')).toEqual({ value: ['a'] })
    expect(lighthouse.serverValue('shop', 'theme')).toEqual({ value: undefined })
    expect(lighthouse.serverValue('badge', 'cart')).toEqual({ value: ['x'] })
    expect(lighthouse.serverValue('badge', 'theme')).toEqual({ value: undefined })
    // Nothing noted: the page's value is what it rendered
    expect(lighthouse.serverValue('badge', 'other')).toBeUndefined()
    expect(lighthouse.serverValue('help', 'cart')).toBeUndefined()
    expect(lighthouse.serverValue(null, 'cart')).toBeUndefined()
    // A script without its app restores the page's state still
    expect(lighthouse.lighthouse('loose').get()).toBe(1)
  })

  it("lets a persisted value override the server's at the definition", async () => {
    document.head.innerHTML = script('shop', '{"state":{"theme":"dark"}}')
    localStorage.setItem('mariner-lighthouse:theme', '"contrast"')
    const lighthouse = await core()
    const theme = lighthouse.forApp('shop').defineBeacon('theme', { initial: 'light', owner: 'shop', persist: 'local' })
    expect(theme.get()).toBe('contrast')
  })

  it('restores nothing without a script, and answers no server value', async () => {
    const lighthouse = await core()
    expect(lighthouse.lighthouse('cart').get()).toBeUndefined()
    expect(lighthouse.serverValue('shop', 'cart')).toBeUndefined()
  })
})

describe("a state script a streamed result brings after the page's runtime was installed: its restore", () => {
  it("writes the app's state as the server's and keeps what it saw; a beacon defined before takes it, one after keeps it", async () => {
    document.head.innerHTML = script('a', '{"state":{"a:x":1}}')
    Object.assign(window, { __MARINER__: { lighthouse: { record: true } } })
    const lighthouse = await core()
    const b = lighthouse.forApp('b')
    const early = b.defineBeacon('b:early', { initial: 0, owner: 'b' })
    const heard: unknown[] = []
    early.subscribe((value) => heard.push(value))
    expect(lighthouse.serverValue('b', 'b:count')).toBeUndefined()

    // As the island runtime hands it over: the script's state and seen (`[key]` for undefined)
    const { state, seen } = JSON.parse('{"state":{"b:count":5,"b:early":7},"seen":[["a:x",1],["p:stored"]]}') as {
      state: Record<string, unknown>
      seen: [string, unknown][]
    }
    holder[RUNTIME]!.restore!('b', state, seen)
    const late = b.defineBeacon('b:count', { initial: 0, owner: 'b' })
    expect(late.get()).toBe(5)
    expect(early.get()).toBe(7)
    expect(heard).toContain(7)
    expect(lighthouse.serverValue('b', 'b:count')).toEqual({ value: 5 })
    expect(lighthouse.serverValue('b', 'a:x')).toEqual({ value: 1 })
    expect(lighthouse.serverValue('b', 'p:stored')).toEqual({ value: undefined })
    // The first app's, from its script at the install, untouched; another app's keys are not its
    expect(lighthouse.serverValue('a', 'a:x')).toEqual({ value: 1 })
    expect(lighthouse.serverValue('a', 'b:count')).toBeUndefined()
    expect(lighthouse.inspect().log()).toContainEqual(
      expect.objectContaining({ type: 'write', key: 'b:count', app: null, source: 'server' }),
    )
  })

  it('merges a later script of the same app with what it had', async () => {
    const lighthouse = await core()
    // Installed on first use
    expect(lighthouse.serverValue('b', 'one')).toBeUndefined()
    const runtime = holder[RUNTIME]!
    runtime.restore!('b', { one: 1 })
    runtime.restore!('b', undefined, [['two', 2]])
    expect(lighthouse.serverValue('b', 'one')).toEqual({ value: 1 })
    expect(lighthouse.serverValue('b', 'two')).toEqual({ value: 2 })
    expect(lighthouse.lighthouse('one').get()).toBe(1)
  })
})
