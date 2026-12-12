// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { h } from 'preact'
import { lazy, Suspense } from 'preact/compat'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { loader } from '../island/element'
import { createPreactNavigator, MarinerIsland } from './preact'
import { createPreactNavigator as createServerNavigator, MarinerIsland as ServerIsland } from './preact-server'
import type { MountErrorDetail } from './types'
import { inner, innerText, refuseHtml, settle, stubIslands } from './inner-island.fixture'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged, as the generated types do
  interface MarinerIslands {
    'preact-typed': { currency: 'EUR' | 'USD' }
  }
}

/** An app holding an island of `inner`, its `n` the island's props, and a counter of its own (a re-render) */
function Shop({ n = 1 }: { n?: number }) {
  const [clicks, setClicks] = useState(0)
  return h(
    'section',
    null,
    h('button', { onClick: () => setClicks((value) => value + 1) }, `clicks ${clicks}`),
    h(MarinerIsland, {
      name: 'inner',
      props: { n },
      fallback: 'Loading <inner>',
      id: 'inner-1',
      loading: 'eager',
      class: 'cart',
    }),
  )
}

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

const click = (element: Element) =>
  act(() => {
    element.querySelector('button')!.click()
  })

const serverHtml = async (props: { n: number }) =>
  (await createServerNavigator(Shop, { name: 'shop' }).render!(props, { id: 'shop' })).html

beforeEach(stubIslands)

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('MarinerIsland (Preact)', () => {
  it('is the same component in the server entry', () => {
    expect(ServerIsland).toBe(MarinerIsland)
  })

  it('renders on the server an island holding its fallback, its props as the attribute', async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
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
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    await settle()
    expect(innerText(element)).toBe('inner 1')
    const errors = errorsOn(element)

    await createPreactNavigator(Shop, { name: 'shop' }).hydrate!(element, { n: 1 }).ready
    expect(innerText(element)).toBe('inner 1')
    expect(errors).toEqual([])
    expect([inner.mounts, inner.updates]).toEqual([1, []])
  })

  it("keeps the inner app over the outer app's re-renders, and gives it the outer app's new props", async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    await settle()
    const shop = createPreactNavigator(Shop, { name: 'shop' }).hydrate!(element, { n: 1 })

    await click(element)
    expect(element.querySelector('button')!.textContent).toBe('clicks 1')
    expect(innerText(element)).toBe('inner 1')
    shop.update({ n: 2 })
    expect(innerText(element)).toBe('inner 2')
    await click(element)
    expect(innerText(element)).toBe('inner 2')
    expect([inner.mounts, inner.updates, inner.unmounts]).toEqual([1, [{ n: 2 }], 0])
  })

  it('unmounts the inner app with the outer one', async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    await settle()
    const shop = createPreactNavigator(Shop, { name: 'shop' }).hydrate!(element, { n: 1 })

    shop.unmount()
    await settle()
    expect(inner.unmounts).toBe(1)
    expect(element.querySelector('mariner-island')).toBeNull()
  })

  it('mounted client-only: the fallback, then the inner app, kept over re-renders and updated', async () => {
    const element = host()
    const shop = createPreactNavigator(Shop, { name: 'shop' }).mount(element, { n: 3 })
    await settle()
    expect(innerText(element)).toBe('inner 3')

    await click(element)
    expect(innerText(element)).toBe('inner 3')
    shop.update({ n: 4 })
    expect(innerText(element)).toBe('inner 4')
    shop.unmount()
    await settle()
    expect([inner.mounts, inner.updates, inner.unmounts]).toEqual([1, [{ n: 4 }], 1])
  })

  it('types the props by the MarinerIslands map for its name', () => {
    // Never called: what `<MarinerIsland name="preact-typed" props={…} />` is checked against
    const check = () => [
      MarinerIsland({ name: 'preact-typed', props: { currency: 'EUR' }, class: 'cart' }),
      // @ts-expect-error a currency the map's props do not allow
      MarinerIsland({ name: 'preact-typed', props: { currency: 'GBP' } }),
      MarinerIsland({ name: 'not-in-the-map', props: { anything: 1 } }),
    ]
    expect(check).toBeTypeOf('function')
  })

  it('shows the fallback until the island mounts its app', () => {
    vi.mocked(loader.import).mockReturnValue(new Promise(() => {}))
    const element = host()
    createPreactNavigator(Shop, { name: 'shop' }).mount(element, { n: 3 })
    expect(element.querySelector('mariner-island')!.innerHTML).toBe('Loading &lt;inner&gt;')
  })

  it('writes no innerHTML in the browser: created with its fallback as text under Trusted Types', () => {
    vi.mocked(loader.import).mockReturnValue(new Promise(() => {}))
    const element = host()
    const errors = errorsOn(element)
    refuseHtml()
    createPreactNavigator(Shop, { name: 'shop' }).mount(element, { n: 3 })
    expect(errors).toEqual([])
    const island = element.querySelector('mariner-island')!
    expect(island.textContent).toBe('Loading <inner>')
    expect(island.getAttributeNames()).not.toContain('textcontent')
  })

  it('hydrates and adds another island later under Trusted Types', async () => {
    const Pair = ({ more = false }: { more?: boolean }) =>
      h('div', null, [
        h(MarinerIsland, { name: 'inner', id: 'one', props: { n: 1 } }),
        more && h(MarinerIsland, { name: 'inner', id: 'two', props: { n: 2 }, fallback: 'more' }),
      ])
    const element = host()
    element.innerHTML = (await createServerNavigator(Pair, { name: 'pair' }).render!({}, { id: 'shop' })).html
    await settle()
    const errors = errorsOn(element)
    refuseHtml()
    const pair = createPreactNavigator(Pair, { name: 'pair' }).hydrate!(element, {})
    pair.update({ more: true })
    await settle()
    expect(errors).toEqual([])
    expect([...element.querySelectorAll('mariner-island')].map((island) => island.textContent)).toEqual([
      'inner 1',
      'inner 2',
    ])
    expect([inner.mounts, inner.updates]).toEqual([2, []])
  })

  it('keeps the app in an island of a lazy part, hydrated once its code is there', async () => {
    const Part = () => h('aside', null, h(MarinerIsland, { name: 'inner', id: 'late', props: { n: 5 } }))
    let arrive!: () => void
    const page = (part: typeof Part) => () =>
      h(
        'div',
        null,
        h(MarinerIsland, { name: 'inner', id: 'one', props: { n: 1 } }),
        h(Suspense, { fallback: null }, h(part, null)),
      )
    const element = host()
    element.innerHTML = (await createServerNavigator(page(Part), { name: 'page' }).render!({}, { id: 'shop' })).html
    await settle()
    const late = element.querySelector('#late > b')
    expect(late?.textContent).toBe('inner 5')

    const Lazy = lazy(
      () => new Promise<{ default: typeof Part }>((resolve) => (arrive = () => resolve({ default: Part }))),
    )
    createPreactNavigator(page(Lazy as unknown as typeof Part), { name: 'page' }).hydrate!(element, {})
    await act(async () => {
      arrive()
      await settle()
    })
    await settle()
    expect(element.querySelector('#late > b')).toBe(late)
    expect([inner.mounts, inner.unmounts]).toEqual([2, 0])
  })
})
