// @vitest-environment jsdom
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { loader } from '../island/element'
import { createSvelteNavigator, MarinerIsland } from './svelte'
import { createSvelteNavigator as createServerNavigator, MarinerIsland as ServerIsland } from './svelte-server'
import type { MountErrorDetail } from './types'
import { inner, innerText, settle, stubIslands } from './inner-island.fixture'
import Holder from './svelte-fixtures/Holder.svelte'
import ServerHolder from './svelte-fixtures/Holder.svelte?server'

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

/** The holder's button clicked, Svelte's update in */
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

describe('MarinerIsland (Svelte)', () => {
  it('is the same component in the server entry', () => {
    expect(ServerIsland).toBe(MarinerIsland)
  })

  it('renders on the server an island holding its fallback, its props as the attribute', async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    const island = element.querySelector('mariner-island')!
    expect(Object.fromEntries([...island.attributes].map(({ name, value }) => [name, value]))).toEqual({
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

    createSvelteNavigator(Holder, { name: 'shop' }).hydrate!(element, { n: 1 })
    await settle()
    expect(innerText(element)).toBe('inner 1')
    expect(errors).toEqual([])
    expect([inner.mounts, inner.updates]).toEqual([1, []])
  })

  it('hydrates before the island mounted its app: the island mounts it once', async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    const errors = errorsOn(element)
    createSvelteNavigator(Holder, { name: 'shop' }).hydrate!(element, { n: 1 })
    await settle()

    expect(innerText(element)).toBe('inner 1')
    expect(errors).toEqual([])
    expect([inner.mounts, inner.updates]).toEqual([1, []])
  })

  it("keeps the inner app over the outer app's re-renders, and gives it the outer app's new props", async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    await settle()
    const shop = createSvelteNavigator(Holder, { name: 'shop' }).hydrate!(element, { n: 1 })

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
    const shop = createSvelteNavigator(Holder, { name: 'shop' }).hydrate!(element, { n: 1 })

    shop.unmount()
    await settle()
    expect(inner.unmounts).toBe(1)
    expect(element.querySelector('mariner-island')).toBeNull()
  })

  it('mounted client-only: the fallback, then the inner app, kept over re-renders and updated', async () => {
    const element = host()
    const shop = createSvelteNavigator(Holder, { name: 'shop' }).mount(element, { n: 3 })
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

  it('shows the fallback until the island mounts its app', () => {
    vi.mocked(loader.import).mockReturnValue(new Promise(() => {}))
    const element = host()
    createSvelteNavigator(Holder, { name: 'shop' }).mount(element, { n: 3 })
    expect(element.querySelector('mariner-island')!.innerHTML).toBe('Loading &lt;inner&gt;')
  })
})
