// @vitest-environment jsdom
// The adapter first: it installs Lit's hydration support before Lit evaluates, as an app's navigator does
import { createLitNavigator, MarinerIsland } from './lit'
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { html, LitElement, render } from 'lit'
import { Holder } from './lit-fixtures/components'
import { deepQuery, serverDom } from './lit-fixtures/dom'
import { HOLDER_HTML } from './lit-fixtures/server-html'
import { inner, settle, stubIslands } from './inner-island.fixture'
import type { MountErrorDetail } from './types'

declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged, as the generated types do
  interface MarinerIslands {
    'lit-typed': { currency: 'EUR' | 'USD' }
  }
}

const host = () => {
  const element = document.createElement('div')
  element.id = 'shop'
  document.body.append(element)
  return element
}

const errorsOn = (element: HTMLElement) => {
  const errors: MountErrorDetail[] = []
  element.addEventListener('mariner:error', (event) => errors.push(event.detail as MountErrorDetail))
  return errors
}

/** The island in the holder's shadow DOM */
const islandIn = (element: Element) => deepQuery(element, 'mariner-island')!
const innerText = (element: Element) => islandIn(element).querySelector('b')?.textContent ?? null

beforeEach(stubIslands)

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('MarinerIsland (Lit)', () => {
  it('renders the island with its attributes, its fallback as escaped text, never writing it again', async () => {
    const element = document.createElement('div')
    // One template: what an app's render gives again
    const view = (options: Parameters<typeof MarinerIsland>[0]) => html`${MarinerIsland(options)}`
    const props = { name: 'inner', id: 'inner-2', props: { n: 1 }, fallback: 'Wait <here>', class: 'cart' } as const
    render(view(props), element)
    const island = element.querySelector('mariner-island')!
    expect(Object.fromEntries([...island.attributes].map(({ name, value }) => [name, value]))).toEqual({
      id: 'inner-2',
      name: 'inner',
      props: '{"n":1}',
      class: 'cart',
    })
    expect(island.textContent).toBe('Wait <here>')
    // The runtime's children stay through the app's renders; an attribute left out is removed
    island.replaceChildren(Object.assign(document.createElement('b'), { textContent: 'mounted' }))
    render(view({ ...props, props: { n: 2 }, fallback: 'Other', class: undefined }), element)
    expect(element.querySelector('mariner-island')).toBe(island)
    expect(island.textContent).toBe('mounted')
    expect(island.getAttribute('props')).toBe('{"n":2}')
    expect(island.hasAttribute('class')).toBe(false)
  })

  it('mounts the inner app in a mounted holder, its new props as updates, removed with the holder', async () => {
    const element = host()
    const mounted = createLitNavigator(Holder, { name: 'shop' }).mount(element, { n: 1 })
    await mounted.ready
    await settle()
    expect(innerText(element)).toBe('inner 1')

    ;(deepQuery(element, 'button') as HTMLButtonElement).click()
    await settle()
    expect(inner.mounts).toBe(1)
    expect(innerText(element)).toBe('inner 1')

    mounted.update({ n: 2 })
    await settle()
    expect(inner.updates).toEqual([{ n: 2 }])
    expect(innerText(element)).toBe('inner 2')

    mounted.unmount()
    await settle()
    expect(inner.unmounts).toBe(1)
  })

  it('hydrates around the app the island mounted: kept, no mismatch, its new props an update', async () => {
    const element = host()
    serverDom(element, HOLDER_HTML)
    await settle()
    expect(innerText(element)).toBe('inner 1')
    const mountedInner = islandIn(element).querySelector('b')
    const errors = errorsOn(element)

    const mounted = createLitNavigator(Holder, { name: 'shop' }).hydrate!(element, { n: 1 })
    await mounted.ready
    await settle()
    expect(errors).toEqual([])
    expect(inner.mounts).toBe(1)
    expect(islandIn(element).querySelector('b')).toBe(mountedInner)

    mounted.update({ n: 3 })
    await settle()
    expect(inner.updates).toEqual([{ n: 3 }])
    expect(innerText(element)).toBe('inner 3')
    expect(inner.mounts).toBe(1)
  })

  it('types the props by the island’s name', () => {
    class Typed extends LitElement {
      protected override render() {
        // @ts-expect-error -- `currency` is 'EUR' | 'USD'
        const wrong = MarinerIsland({ name: 'lit-typed', props: { currency: 'GBP' } })
        return html`${MarinerIsland({ name: 'lit-typed', props: { currency: 'EUR' } })}${wrong}`
      }
    }
    expect(Typed).toBeTypeOf('function')
  })
})
