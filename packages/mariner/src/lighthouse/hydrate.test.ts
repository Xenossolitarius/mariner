// @vitest-environment jsdom
// Server rendering (experimental): the bindings (React, Vue, Preact) hydrate an island with what its app's server
// render read (the app's state script: `serverValue`), then show the page's value. A persisted beacon (`undefined` on
// the server) and another app's beacon (its noted `initial` on the server) hydrate with no mismatch
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { h as preactH } from 'preact'
import { act as preactAct } from 'preact/test-utils'
import { defineComponent, h, nextTick } from 'vue'
import { createPreactNavigator } from '../navigator/preact'
import { createReactNavigator } from '../navigator/react'
import { createVueNavigator } from '../navigator/vue'
import type { MountErrorDetail } from '../navigator/types'
import { forApp } from './index'
import { useLighthouse as usePreactLighthouse } from './preact'
import { useLighthouse as useReactLighthouse } from './react'
import { useLighthouse as useVueLighthouse } from './vue'

const script = (app: string, state: object) =>
  `<script type="application/json" data-mariner="lighthouse" data-app="${app}">${JSON.stringify(state)}</script>`

/** What an island renders of a value: a string or number as it is, anything else `none` */
const label = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : 'none')

const host = (html: string) => {
  const element = document.createElement('div')
  element.innerHTML = html
  document.body.append(element)
  return element
}

/** The `mariner:error`s on `element`, and React's recoverable errors and the console's (mismatches), together */
const problems = (element: HTMLElement) => {
  const found: string[] = []
  element.addEventListener('mariner:error', (event) => {
    const { phase, info } = (event as CustomEvent<MountErrorDetail>).detail
    found.push(`${phase} ${info ?? ''}`)
  })
  for (const method of ['error', 'warn'] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => void found.push(args.map(String).join(' ')))
  return found
}

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  // The page as the server sent it: shop wrote its cart, read its persisted prefs (`undefined` there) and its own title
  // at its initial (nothing wrote it); badge read shop's cart at its noted `initial`. The visitor's stored prefs differ
  // from the server's
  document.head.innerHTML =
    script('shop', { state: { cart: ['rope'] }, seen: [['prefs'], ['title', 'Harbor']] }) +
    script('badge', { seen: [['cart', []]] })
  localStorage.setItem('mariner-lighthouse:prefs', '"dark"')
  const shop = forApp('shop')
  shop.defineBeacon('prefs', { initial: 'light', owner: 'shop', persist: 'local' })
  shop.defineBeacon('cart', { initial: [] as string[], owner: 'shop' })
  shop.defineBeacon('note', { initial: 'hello', owner: 'shop' })
  shop.defineBeacon('title', { initial: 'Harbor', owner: 'shop' })
})

/** Every island a test started, unmounted after it: no subscription outlives its test */
const started: { unmount(): void }[] = []
const keep = <T extends { unmount(): void }>(handle: T) => (started.push(handle), handle)

afterEach(() => {
  for (const handle of started.splice(0)) handle.unmount()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('useLighthouse (React) hydrates with what the server read', () => {
  const show = (key: string, renders: string[], select?: (value: never) => unknown) =>
    function Shown() {
      const value = select ? useReactLighthouse(key, select) : useReactLighthouse(key)
      const text = label(value)
      renders.push(text)
      return createElement('p', null, text)
    }

  it("a persisted beacon: undefined, as the server rendered it, then the visitor's stored value", async () => {
    const renders: string[] = []
    const element = host('<p>none</p>')
    const found = problems(element)
    const onRecoverableError = vi.fn()
    await act(async () => {
      keep(
        createReactNavigator(show('prefs', renders), { name: 'shop', root: { onRecoverableError } }).hydrate!(element),
      )
    })
    expect(found).toEqual([])
    expect(onRecoverableError).not.toHaveBeenCalled()
    expect(renders[0]).toBe('none')
    expect(element.textContent).toBe('dark')
  })

  it("another app's beacon: its noted initial, as the server rendered it, then the page's value; with select", async () => {
    const renders: string[] = []
    const element = host('<p>0</p>')
    const found = problems(element)
    await act(async () => {
      keep(
        createReactNavigator(
          show('cart', renders, (cart: string[]) => cart.length),
          { name: 'badge' },
        ).hydrate!(element),
      )
    })
    expect(found).toEqual([])
    expect(renders[0]).toBe('0')
    expect(element.textContent).toBe('1')
  })

  it("the app's own beacon the page changed before it hydrates: its initial, as the server read it, then the page's value", async () => {
    forApp('shop').lighthouse<string>('title').set('Port')
    const renders: string[] = []
    const element = host('<p>Harbor</p>')
    const found = problems(element)
    await act(async () => {
      keep(createReactNavigator(show('title', renders), { name: 'shop' }).hydrate!(element))
    })
    expect(found).toEqual([])
    expect(renders[0]).toBe('Harbor')
    expect(element.textContent).toBe('Port')
  })

  it("nothing restored for the key (the app's own beacon at its value): the page's value at once", async () => {
    const renders: string[] = []
    const element = host('<p>hello</p>')
    const found = problems(element)
    await act(async () => {
      keep(createReactNavigator(show('note', renders), { name: 'shop' }).hydrate!(element))
    })
    expect(found).toEqual([])
    expect(renders).toEqual(['hello'])
  })

  it("a mount (no server HTML) renders the page's value at once, state script or not", async () => {
    const renders: string[] = []
    const element = host('')
    await act(async () => {
      keep(createReactNavigator(show('prefs', renders), { name: 'shop' }).mount(element))
    })
    expect(renders).toEqual(['dark'])
    expect(element.textContent).toBe('dark')
  })
})

describe('useLighthouse (Vue) hydrates with what the server read', () => {
  const show = (key: string, renders: string[], select?: (value: never) => unknown) =>
    defineComponent({
      setup() {
        const value = select ? useVueLighthouse(key, select) : useVueLighthouse(key)
        return () => {
          const text = label(value.value)
          renders.push(text)
          return h('p', text)
        }
      },
    })

  it("a persisted beacon: undefined, as the server rendered it, then the visitor's stored value", async () => {
    const renders: string[] = []
    const element = host('<p>none</p>')
    const found = problems(element)
    keep(createVueNavigator(show('prefs', renders), { name: 'shop' }).hydrate!(element))
    await nextTick()
    expect(found).toEqual([])
    expect(renders).toEqual(['none', 'dark'])
    expect(element.textContent).toBe('dark')
  })

  it("another app's beacon: its noted initial, as the server rendered it, then the page's value; with select", async () => {
    const renders: string[] = []
    const element = host('<p>0</p>')
    const found = problems(element)
    keep(
      createVueNavigator(
        show('cart', renders, (cart: string[]) => cart.length),
        { name: 'badge' },
      ).hydrate!(element),
    )
    await nextTick()
    expect(found).toEqual([])
    expect(renders).toEqual(['0', '1'])
    expect(element.textContent).toBe('1')
  })

  it('a change while it hydrates waits for the mount: the server value first, then the newest', async () => {
    const renders: string[] = []
    const element = host('')
    const found = problems(element)
    const Writer = defineComponent({
      setup() {
        // A component before it, hydrating in the same pass, adds to the cart (as its owner)
        forApp('shop')
          .lighthouse<string[]>('cart')
          .update((cart) => [...cart, 'net'])
        return () => h('i')
      },
    })
    const Shown = show('cart', renders, (cart: string[]) => cart.length)
    const Both = defineComponent({ setup: () => () => h('div', [h(Writer), h(Shown)]) })
    element.innerHTML = '<div><i></i><p>0</p></div>'
    keep(createVueNavigator(Both, { name: 'badge' }).hydrate!(element))
    await nextTick()
    expect(found).toEqual([])
    expect(renders).toEqual(['0', '2'])
    forApp('shop').lighthouse<string[]>('cart').set(['rope'])
  })

  it("the app's own beacon the page changed before it hydrates: its initial, as the server read it, then the page's value", async () => {
    forApp('shop').lighthouse<string>('title').set('Port')
    const renders: string[] = []
    const element = host('<p>Harbor</p>')
    const found = problems(element)
    keep(createVueNavigator(show('title', renders), { name: 'shop' }).hydrate!(element))
    await nextTick()
    expect(found).toEqual([])
    expect(renders).toEqual(['Harbor', 'Port'])
    expect(element.textContent).toBe('Port')
  })

  it("nothing restored for the key (the app's own beacon at its value): the page's value at once", async () => {
    const renders: string[] = []
    const element = host('<p>hello</p>')
    const found = problems(element)
    keep(createVueNavigator(show('note', renders), { name: 'shop' }).hydrate!(element))
    await nextTick()
    expect(found).toEqual([])
    expect(renders).toEqual(['hello'])
  })

  it("a mount (no server HTML) renders the page's value at once, state script or not", async () => {
    const renders: string[] = []
    const element = host('')
    keep(createVueNavigator(show('prefs', renders), { name: 'shop' }).mount(element))
    await nextTick()
    expect(renders).toEqual(['dark'])
  })
})

describe('useLighthouse (Preact) hydrates with what the server read', () => {
  const show = (key: string, renders: string[], select?: (value: never) => unknown) =>
    function Shown() {
      const value = select ? usePreactLighthouse(key, select) : usePreactLighthouse(key)
      const text = label(value)
      renders.push(text)
      return preactH('p', null, text)
    }

  it("a persisted beacon: undefined, as the server rendered it, then the visitor's stored value", async () => {
    const renders: string[] = []
    const element = host('<p>none</p>')
    const found = problems(element)
    await preactAct(() => {
      keep(createPreactNavigator(show('prefs', renders), { name: 'shop' }).hydrate!(element))
    })
    expect(found).toEqual([])
    expect(renders).toEqual(['none', 'dark'])
    expect(element.textContent).toBe('dark')
  })

  it("another app's beacon: its noted initial, as the server rendered it, then the page's value; with select", async () => {
    const renders: string[] = []
    const element = host('<p>0</p>')
    const found = problems(element)
    await preactAct(() => {
      keep(
        createPreactNavigator(
          show('cart', renders, (cart: string[]) => cart.length),
          { name: 'badge' },
        ).hydrate!(element),
      )
    })
    expect(found).toEqual([])
    expect(renders).toEqual(['0', '1'])
    expect(element.textContent).toBe('1')
  })

  it("the app's own beacon the page changed before it hydrates: its initial, as the server read it, then the page's value", async () => {
    forApp('shop').lighthouse<string>('title').set('Port')
    const renders: string[] = []
    const element = host('<p>Harbor</p>')
    const found = problems(element)
    await preactAct(() => {
      keep(createPreactNavigator(show('title', renders), { name: 'shop' }).hydrate!(element))
    })
    expect(found).toEqual([])
    expect(renders).toEqual(['Harbor', 'Port'])
    expect(element.textContent).toBe('Port')
  })

  it("nothing restored for the key (the app's own beacon at its value): the page's value at once", async () => {
    const renders: string[] = []
    const element = host('<p>hello</p>')
    const found = problems(element)
    await preactAct(() => {
      keep(createPreactNavigator(show('note', renders), { name: 'shop' }).hydrate!(element))
    })
    expect(found).toEqual([])
    expect(renders).toEqual(['hello'])
  })

  it("a mount (no server HTML) renders the page's value at once, state script or not", async () => {
    const renders: string[] = []
    const element = host('')
    await preactAct(() => {
      keep(createPreactNavigator(show('prefs', renders), { name: 'shop' }).mount(element))
    })
    expect(renders).toEqual(['dark'])
    expect(element.textContent).toBe('dark')
  })
})
