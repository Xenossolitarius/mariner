// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import type { MountErrorDetail } from './types'
import { createVueNavigator, MarinerIsland } from './vue'
import { createVueNavigator as createServerNavigator, MarinerIsland as ServerIsland } from './vue-server'
import { inner, innerText, settle, stubIslands } from './inner-island.fixture'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged, as the generated types do
  interface MarinerIslands {
    'vue-typed': { currency: 'EUR' | 'USD' }
  }
}

/** An app holding an island of `inner`, its `n` the island's props, and a counter of its own (a re-render) */
const Shop = defineComponent({
  props: { n: { type: Number, default: 1 } },
  setup(props) {
    const clicks = ref(0)
    return () =>
      h('section', [
        h('button', { onClick: () => clicks.value++ }, `clicks ${clicks.value}`),
        h(MarinerIsland, {
          name: 'inner',
          props: { n: props.n },
          fallback: 'Loading <inner>',
          id: 'inner-1',
          loading: 'eager',
          class: 'cart',
        }),
      ])
  },
})

const host = () => {
  const element = document.createElement('div')
  element.id = 'shop'
  document.body.append(element)
  return element
}

/** The `mariner:error` events reaching `element` */
const errorsOn = (element: HTMLElement) => {
  const errors: MountErrorDetail[] = []
  element.addEventListener('mariner:error', (event) => errors.push(event.detail as MountErrorDetail))
  return errors
}

const click = async (element: Element) => {
  element.querySelector('button')!.click()
  await nextTick()
}

beforeEach(stubIslands)

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('MarinerIsland (Vue)', () => {
  it('is the same component in the server entry', () => {
    expect(ServerIsland).toBe(MarinerIsland)
  })

  it('renders on the server an island holding its fallback, its props as the attribute', async () => {
    const { html } = await createServerNavigator(Shop, { name: 'shop' }).render!({ n: 1 })
    const element = host()
    element.innerHTML = html
    const island = element.querySelector('mariner-island')!
    expect(Object.fromEntries([...island.attributes].map(({ name, value }) => [name, value]))).toEqual({
      id: 'inner-1',
      name: 'inner',
      loading: 'eager',
      props: '{"n":1}',
      class: 'cart',
    })
    expect(island.textContent).toBe('Loading <inner>')
  })

  it('hydrates around the app the island mounted: kept, no mismatch, no update', async () => {
    const { html } = await createServerNavigator(Shop, { name: 'shop' }).render!({ n: 1 })
    const element = host()
    element.innerHTML = html
    await settle()
    expect(innerText(element)).toBe('inner 1')
    const errors = errorsOn(element)

    createVueNavigator(Shop, { name: 'shop' }).hydrate!(element, { n: 1 })
    await settle()
    expect(innerText(element)).toBe('inner 1')
    expect(errors).toEqual([])
    expect([inner.mounts, inner.updates]).toEqual([1, []])
  })

  it('hydrates before the island mounted its app: the fallback stays until it does', async () => {
    const { html } = await createServerNavigator(Shop, { name: 'shop' }).render!({ n: 1 })
    const element = document.createElement('div')
    element.innerHTML = html
    const errors = errorsOn(element)
    // Not in the document yet: the island has not started
    createVueNavigator(Shop, { name: 'shop' }).hydrate!(element, { n: 1 })
    expect(element.querySelector('mariner-island')!.textContent).toBe('Loading <inner>')
    document.body.append(element)
    await settle()
    expect(innerText(element)).toBe('inner 1')
    expect(errors).toEqual([])
  })

  it("keeps the inner app over the outer app's re-renders, and gives it the outer app's new props", async () => {
    const { html } = await createServerNavigator(Shop, { name: 'shop' }).render!({ n: 1 })
    const element = host()
    element.innerHTML = html
    await settle()
    const shop = createVueNavigator(Shop, { name: 'shop' }).hydrate!(element, { n: 1 })
    await settle()

    await click(element)
    expect(element.querySelector('button')!.textContent).toBe('clicks 1')
    expect(innerText(element)).toBe('inner 1')
    shop.update({ n: 2 })
    await nextTick()
    expect(innerText(element)).toBe('inner 2')
    expect(element.querySelector('mariner-island')!.getAttribute('props')).toBe('{"n":2}')
    await click(element)
    expect(innerText(element)).toBe('inner 2')
    expect([inner.mounts, inner.updates, inner.unmounts]).toEqual([1, [{ n: 2 }], 0])
  })

  it('unmounts the inner app with the outer one', async () => {
    const { html } = await createServerNavigator(Shop, { name: 'shop' }).render!({ n: 1 })
    const element = host()
    element.innerHTML = html
    await settle()
    const shop = createVueNavigator(Shop, { name: 'shop' }).hydrate!(element, { n: 1 })
    await settle()

    shop.unmount()
    await settle()
    expect(inner.unmounts).toBe(1)
    expect(element.querySelector('mariner-island')).toBeNull()
  })

  it('mounted client-only: the fallback, then the inner app, kept over re-renders and updated', async () => {
    const element = host()
    const shop = createVueNavigator(Shop, { name: 'shop' }).mount(element, { n: 3 })
    expect(element.querySelector('mariner-island')!.textContent).toBe('Loading <inner>')
    await settle()
    expect(innerText(element)).toBe('inner 3')

    await click(element)
    expect(innerText(element)).toBe('inner 3')
    shop.update({ n: 4 })
    await nextTick()
    expect(innerText(element)).toBe('inner 4')
    shop.unmount()
    await settle()
    expect([inner.mounts, inner.updates, inner.unmounts]).toEqual([1, [{ n: 4 }], 1])
  })

  it('types the props by the MarinerIslands map for its name, as a template type checker reads the component', () => {
    // Never called: what Golar and vue-tsc check a template against (the component's generic constructor)
    const check = () => [
      new MarinerIsland({ name: 'vue-typed', props: { currency: 'EUR' } }),
      // @ts-expect-error a currency the map's props do not allow
      new MarinerIsland({ name: 'vue-typed', props: { currency: 'GBP' } }),
      new MarinerIsland({ name: 'not-in-the-map', props: { anything: 1 } }),
    ]
    expect(check).toBeTypeOf('function')
  })

  it('an island without props has no props attribute', async () => {
    const Bare = defineComponent(() => () => h(MarinerIsland, { src: '/inner/navigator.js' }))
    const { html } = await createServerNavigator(Bare).render!({})
    expect(html).toBe('<mariner-island src="/inner/navigator.js"></mariner-island>')
  })
})
