// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { loader } from '../island/element'
import { createSolidNavigator, MarinerIsland } from './solid'
import { createSolidNavigator as createServerNavigator, MarinerIsland as ServerIsland } from './solid-server'
import type { MountErrorDetail } from './types'
import { inner, innerText, settle, stubIslands } from './inner-island.fixture'
import Holder from './solid-fixtures/Holder.jsx'
import ServerHolder from './solid-fixtures/Holder.jsx?server'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged, as the generated types do
  interface MarinerIslands {
    'solid-typed': { currency: 'EUR' | 'USD' }
  }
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

/** The holder's button clicked, Solid's update in */
const click = async (element: Element) => {
  element.querySelector('button')!.click()
  await Promise.resolve()
}

const serverHtml = async (props: { n: number }) =>
  (await createServerNavigator(ServerHolder, { name: 'shop' }).render!(props, { id: 'shop' })).html

beforeEach(stubIslands)

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('MarinerIsland (Solid)', () => {
  it('is in the server entry too', () => {
    // Here the server entry's copy (Solid's server build): the same module in an app's server build
    expect(ServerIsland).toBeTypeOf('function')
    expect(MarinerIsland).toBeTypeOf('function')
  })

  it('renders on the server an island holding its fallback (escaped), its props as the attribute', async () => {
    const html = await serverHtml({ n: 1 })
    expect(html).toContain('>Loading &lt;inner></mariner-island>')
    const element = host()
    element.innerHTML = html
    const island = element.querySelector('mariner-island')!
    expect(Object.fromEntries([...island.attributes].map(({ name, value }) => [name, value]))).toEqual({
      _hk: expect.stringMatching(/^solid-shop-/),
      class: 'cart',
      id: 'inner-1',
      name: 'inner',
      loading: 'eager',
      props: '{"n":1}',
    })
    expect(island.textContent).toBe('Loading <inner>')
  })

  it('hydrates around the app the island mounted: kept, no mismatch, no update', async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    await settle()
    expect(innerText(element)).toBe('inner 1')
    const errors = errorsOn(element)

    createSolidNavigator(Holder, { name: 'shop' }).hydrate!(element, { n: 1 })
    await settle()
    expect(innerText(element)).toBe('inner 1')
    expect(errors).toEqual([])
    expect([inner.mounts, inner.updates]).toEqual([1, []])
  })

  it('hydrates before the island mounted its app: the island mounts it once', async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    const errors = errorsOn(element)
    createSolidNavigator(Holder, { name: 'shop' }).hydrate!(element, { n: 1 })
    await settle()

    expect(innerText(element)).toBe('inner 1')
    expect(errors).toEqual([])
    expect([inner.mounts, inner.updates]).toEqual([1, []])
  })

  it("keeps the inner app over the outer app's re-renders, and gives it the outer app's new props", async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    await settle()
    const shop = createSolidNavigator(Holder, { name: 'shop' }).hydrate!(element, { n: 1 })
    await settle()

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
    const shop = createSolidNavigator(Holder, { name: 'shop' }).hydrate!(element, { n: 1 })
    await settle()

    shop.unmount()
    await settle()
    expect(inner.unmounts).toBe(1)
    expect(element.querySelector('mariner-island')).toBeNull()
  })

  it('mounted client-only: the fallback, then the inner app, kept over re-renders and updated', async () => {
    const element = host()
    const shop = createSolidNavigator(Holder, { name: 'shop' }).mount(element, { n: 3 })
    await settle()
    expect(innerText(element)).toBe('inner 3')
    expect(element.querySelector('mariner-island')!.className).toBe('cart')

    await click(element)
    expect(innerText(element)).toBe('inner 3')
    shop.update({ n: 4 })
    expect(innerText(element)).toBe('inner 4')
    shop.unmount()
    await settle()
    expect([inner.mounts, inner.updates, inner.unmounts]).toEqual([1, [{ n: 4 }], 1])
  })

  it('types the props by the MarinerIslands map for its name', () => {
    // Never called: what `<MarinerIsland name="solid-typed" props={…} />` is checked against
    const check = () => [
      MarinerIsland({ name: 'solid-typed', props: { currency: 'EUR' }, class: 'cart' }),
      // @ts-expect-error a currency the map's props do not allow
      MarinerIsland({ name: 'solid-typed', props: { currency: 'GBP' } }),
      MarinerIsland({ name: 'not-in-the-map', props: { anything: 1 } }),
    ]
    expect(check).toBeTypeOf('function')
  })

  it('shows the fallback until the island mounts its app', () => {
    vi.mocked(loader.import).mockReturnValue(new Promise(() => {}))
    const element = host()
    createSolidNavigator(Holder, { name: 'shop' }).mount(element, { n: 3 })
    expect(element.querySelector('mariner-island')!.innerHTML).toBe('Loading &lt;inner&gt;')
  })
})
