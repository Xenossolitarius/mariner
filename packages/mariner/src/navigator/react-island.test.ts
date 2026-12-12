// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, it, expect, vi } from 'vitest'
import { act, createElement, Profiler, useState } from 'react'
import { loader } from '../island/element'
import { createReactNavigator, MarinerIsland } from './react'
import { createReactNavigator as createServerNavigator, MarinerIsland as ServerIsland } from './react-server'
import type { MountedNavigator, MountErrorDetail } from './types'
import { inner, innerText, refuseHtml, settle, stubIslands } from './inner-island.fixture'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged, as the generated types do
  interface MarinerIslands {
    'react-typed': { currency: 'EUR' | 'USD' }
  }
}

/** An app holding an island of `inner`, its `n` the island's props, and a counter of its own (a re-render) */
function Shop({ n = 1 }: { n?: number }) {
  const [clicks, setClicks] = useState(0)
  return createElement(
    'section',
    null,
    createElement('button', { onClick: () => setClicks((value) => value + 1) }, `clicks ${clicks}`),
    createElement(MarinerIsland, {
      name: 'inner',
      props: { n },
      fallback: 'Loading <inner>',
      id: 'inner-1',
      loading: 'eager',
      className: 'cart',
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
  act(async () => {
    element.querySelector('button')!.click()
  })

/** Starts the app inside act(), as React wants, then waits for its first commit */
const start = async (run: () => MountedNavigator<{ n?: number }>) => {
  let shop!: MountedNavigator<{ n?: number }>
  await act(async () => {
    shop = run()
  })
  await shop.ready
  return shop
}

const serverHtml = async (props: { n: number }) =>
  (await createServerNavigator(Shop, { name: 'shop' }).render!(props, { id: 'shop' })).html

beforeAll(() => {
  // Tells React that act() flushes its updates
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

beforeEach(stubIslands)

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('MarinerIsland (React)', () => {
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

  it('hydrates around the app the island mounted: kept, no mismatch, nothing logged, no update', async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    await settle()
    expect(innerText(element)).toBe('inner 1')
    const errors = errorsOn(element)
    // React's development build logs server HTML that differs from what it hydrates ("didn't match"): nothing here.
    // (Its note on two renderers comes from rendering on the server and hydrating in one process)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    await start(() => createReactNavigator(Shop, { name: 'shop' }).hydrate!(element, { n: 1 }))
    expect(innerText(element)).toBe('inner 1')
    expect(errors).toEqual([])
    expect(logged.mock.calls.flat().map(String).join(' ')).not.toMatch(/didn.t match|hydrat/i)
    expect([inner.mounts, inner.updates]).toEqual([1, []])
  })

  it("keeps the inner app over the outer app's re-renders, and gives it the outer app's new props", async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    await settle()
    const shop = await start(() => createReactNavigator(Shop, { name: 'shop' }).hydrate!(element, { n: 1 }))

    await click(element)
    expect(element.querySelector('button')!.textContent).toBe('clicks 1')
    expect(innerText(element)).toBe('inner 1')
    await act(async () => shop.update({ n: 2 }))
    expect(innerText(element)).toBe('inner 2')
    await click(element)
    expect(innerText(element)).toBe('inner 2')
    expect([inner.mounts, inner.updates, inner.unmounts]).toEqual([1, [{ n: 2 }], 0])
  })

  it('unmounts the inner app with the outer one', async () => {
    const element = host()
    element.innerHTML = await serverHtml({ n: 1 })
    await settle()
    const shop = await start(() => createReactNavigator(Shop, { name: 'shop' }).hydrate!(element, { n: 1 }))

    await act(async () => shop.unmount())
    await settle()
    expect(inner.unmounts).toBe(1)
    expect(element.querySelector('mariner-island')).toBeNull()
  })

  it('mounted client-only: the fallback, then the inner app, kept over re-renders and updated', async () => {
    const element = host()
    const shop = await start(() => createReactNavigator(Shop, { name: 'shop' }).mount(element, { n: 3 }))
    await settle()
    expect(innerText(element)).toBe('inner 3')

    await click(element)
    expect(innerText(element)).toBe('inner 3')
    await act(async () => shop.update({ n: 4 }))
    expect(innerText(element)).toBe('inner 4')
    await act(async () => shop.unmount())
    await settle()
    expect([inner.mounts, inner.updates, inner.unmounts]).toEqual([1, [{ n: 4 }], 1])
  })

  it('types the props by the MarinerIslands map for its name, as JSX checks them', () => {
    // Never called: what `<MarinerIsland name="react-typed" props={…} />` is checked against
    const check = () => [
      MarinerIsland({ name: 'react-typed', props: { currency: 'EUR' }, className: 'cart' }),
      // @ts-expect-error a currency the map's props do not allow
      MarinerIsland({ name: 'react-typed', props: { currency: 'GBP' } }),
      MarinerIsland({ name: 'not-in-the-map', props: { anything: 1 } }),
    ]
    expect(check).toBeTypeOf('function')
  })

  it('shows the fallback until the island mounts its app', async () => {
    vi.mocked(loader.import).mockReturnValue(new Promise(() => {}))
    const element = host()
    await start(() => createReactNavigator(Shop, { name: 'shop' }).mount(element, { n: 3 }))
    expect(element.querySelector('mariner-island')!.innerHTML).toBe('Loading &lt;inner&gt;')
  })

  it('writes no innerHTML in the browser: created with its fallback as text under Trusted Types', async () => {
    vi.mocked(loader.import).mockReturnValue(new Promise(() => {}))
    const element = host()
    const errors = errorsOn(element)
    refuseHtml()
    await start(() => createReactNavigator(Shop, { name: 'shop' }).mount(element, { n: 3 }))
    expect(errors).toEqual([])
    expect(element.querySelector('mariner-island')!.textContent).toBe('Loading <inner>')
  })

  it('hydrates and adds another island later under Trusted Types, rendering each once', async () => {
    const renders: string[] = []
    const Pair = ({ more = false }: { more?: boolean }) =>
      createElement(
        Profiler,
        { id: 'pair', onRender: (_, phase) => renders.push(phase) },
        createElement(MarinerIsland, { name: 'inner', id: 'one', props: { n: 1 } }),
        more && createElement(MarinerIsland, { name: 'inner', id: 'two', props: { n: 2 }, fallback: 'more' }),
      )
    const element = host()
    element.innerHTML = (await createServerNavigator(Pair, { name: 'pair' }).render!({}, { id: 'shop' })).html
    await settle()
    const errors = errorsOn(element)
    refuseHtml()
    let pair!: MountedNavigator<{ more?: boolean }>
    await act(async () => {
      pair = createReactNavigator(Pair, { name: 'pair' }).hydrate!(element, {})
    })
    expect(renders).toEqual(['mount'])
    await act(async () => pair.update({ more: true }))
    await settle()
    expect(errors).toEqual([])
    expect([...element.querySelectorAll('mariner-island')].map((island) => island.textContent)).toEqual([
      'inner 1',
      'inner 2',
    ])
    expect([inner.mounts, inner.updates]).toEqual([2, []])
  })
})
