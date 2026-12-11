// @vitest-environment jsdom
// The adapter first: it installs Lit's hydration support before Lit evaluates, as an app's navigator does
import { createLitNavigator, type LitProps } from './lit'
import { LitElement } from 'lit'
import { afterEach, describe, it, expect, expectTypeOf, vi } from 'vitest'
import { Broken, Counter, List } from './lit-fixtures/components'
import { deepQuery, serverDom, textOf } from './lit-fixtures/dom'
import { COUNTER_HTML, LIST_HTML } from './lit-fixtures/server-html'
import { rootAt } from './lit-root'
import type { MountErrorDetail } from './types'

const host = (id: string) => {
  const element = document.createElement('div')
  element.id = id
  document.body.append(element)
  return element
}

/** The `mariner:error` events dispatched on `element` (and bubbling past it) */
const errorsOn = (element: HTMLElement) => {
  const details: MountErrorDetail[] = []
  element.addEventListener('mariner:error', (event) => {
    const { detail } = event
    if (detail.phase !== 'lighthouse' && detail.phase !== 'helm') details.push(detail)
  })
  return details
}

/** Lit's updates (a microtask each) and the adapter's after them */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The first button in `element`'s app, clicked, and its text once Lit updated */
const click = async (element: Element) => {
  ;(deepQuery(element, 'button') as HTMLButtonElement).click()
  await settle()
  return deepQuery(element, 'button')!.textContent
}

const measures = (name: string) => performance.getEntriesByName(name, 'measure') as PerformanceMeasure[]

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  performance.clearMeasures()
})

describe('createLitNavigator', () => {
  it('renders the component under mariner-{name} with the props: ready once its first update ended', async () => {
    const element = host('app')
    const mounted = createLitNavigator(Counter, { name: 'counter' }).mount('#app', { title: 'Hi', start: 2 })
    await mounted.ready

    const root = element.querySelector('mariner-counter')!
    expect(root).not.toBeNull()
    expect(textOf(element)).toBe('Hi: 2 Hi')
    // Its nested element rendered its own shadow DOM
    expect(deepQuery(element, 'span')!.textContent).toBe('Hi')
  })

  it('mounts into an element passed as it is, never adopting the fallback’s nodes', async () => {
    const element = host('app')
    element.innerHTML = '<p>fallback</p>'
    const fallback = element.firstChild!
    await createLitNavigator(Counter, { name: 'counter' }).mount(element).ready
    expect(fallback.isConnected).toBe(false)
    expect(textOf(element)).toBe('Counter: 0 Counter')
  })

  it('mounts twice on a page, each instance with its state; update keeps it, a key left out its default', async () => {
    const navigator = createLitNavigator(Counter, { name: 'counter' })
    const one = navigator.mount(host('one'), { title: 'One' })
    const two = navigator.mount(host('two'), { title: 'Two' })
    await Promise.all([one.ready, two.ready])

    expect(await click(document.querySelector('#one')!)).toBe('1')
    expect(await click(document.querySelector('#one')!)).toBe('2')
    one.update({ title: 'Changed' })
    await settle()
    expect(textOf(document.querySelector('#one')!)).toBe('Changed: 2 Changed')
    expect(textOf(document.querySelector('#two')!)).toBe('Two: 0 Two')
    one.update({})
    await settle()
    expect(textOf(document.querySelector('#one')!)).toBe('Counter: 2 Counter')
  })

  it('unmounts: the target emptied, unmount again and update after it doing nothing', async () => {
    const element = host('app')
    const mounted = createLitNavigator(Counter, { name: 'counter' }).mount(element, { title: 'Hi' })
    await mounted.ready
    mounted.unmount()
    expect(element.childNodes).toHaveLength(0)
    mounted.unmount()
    mounted.update({ title: 'Back' })
    await settle()
    expect(element.childNodes).toHaveLength(0)
    // Mounted again afterwards, from the start
    await createLitNavigator(Counter, { name: 'counter' }).mount(element, { title: 'Again' }).ready
    expect(textOf(element)).toBe('Again: 0 Again')
  })

  it('measures mount, update and unmount, with the target’s id', async () => {
    const element = host('measured')
    const mounted = createLitNavigator(Counter, { name: 'measured-app' }).mount(element, { title: 'Hi' })
    await mounted.ready
    mounted.update({ title: 'Next' })
    await settle()
    mounted.unmount()

    for (const phase of ['mount', 'update', 'unmount']) {
      const [entry] = measures(`mariner:measured-app:${phase}`)
      expect(entry, phase).toBeDefined()
      expect(entry!.detail).toMatchObject({ app: 'measured-app', id: 'measured' })
    }
  })

  it('takes the app’s name and its tag from the island it mounts in', async () => {
    const island = document.createElement('mariner-island')
    island.setAttribute('name', 'Island App')
    document.body.append(island)
    await createLitNavigator(List).mount(island, { items: ['x'] }).ready
    expect(island.querySelector('mariner-island-app')).not.toBeNull()
  })

  it('throws only for a target that matches nothing', () => {
    expect(() => createLitNavigator(Counter).mount('#nowhere')).toThrow('no element matches')
  })

  it('a failed first render puts back what the target held: mount phase, ready rejecting', async () => {
    const element = host('app')
    element.innerHTML = '<p>fallback</p>'
    const errors = errorsOn(element)
    const mounted = createLitNavigator(Broken, { name: 'broken' }).mount(element, { broken: true })

    await expect(mounted.ready).rejects.toThrow('broken on purpose')
    expect(element.innerHTML).toBe('<p>fallback</p>')
    expect(errors).toEqual([expect.objectContaining({ app: 'broken', phase: 'mount', error: expect.any(Error) })])
    // The handle does nothing after
    mounted.update({})
    mounted.unmount()
    expect(element.innerHTML).toBe('<p>fallback</p>')
  })

  it('a later update that throws is a render error: the app runs on', async () => {
    const element = host('app')
    const errors = errorsOn(element)
    const mounted = createLitNavigator(Broken, { name: 'broken' }).mount(element, { breakAt: 1 })
    await mounted.ready
    ;(deepQuery(element, 'button') as HTMLButtonElement).click()
    await settle()

    expect(errors).toEqual([expect.objectContaining({ app: 'broken', phase: 'render' })])
    expect(element.querySelector('mariner-broken')).not.toBeNull()
    mounted.update({ breakAt: 5 })
    await settle()
    expect(deepQuery(element, 'button')!.textContent).toBe('1')
  })

  it('types the props from the component’s properties, or explicitly', () => {
    expectTypeOf<LitProps<typeof Counter>>().toEqualTypeOf<{ title?: string; start?: number; count?: number }>()
    const typed = createLitNavigator(Counter)
    expectTypeOf(typed.mount).parameter(1).toEqualTypeOf<LitProps<typeof Counter> | undefined>()
    const explicit = createLitNavigator<{ title: string }>(Counter)
    expectTypeOf(explicit.mount).parameter(1).toEqualTypeOf<{ title: string } | undefined>()
    // A literal `state: true` and a private property are not props
    class Card extends LitElement {
      static override properties = { label: {}, open: { state: true as const }, secret: {} }
      declare label: string
      declare open: boolean
      declare private secret: number
    }
    expectTypeOf<LitProps<typeof Card>>().toEqualTypeOf<{ label?: string }>()
    // A type that does not say its properties (decorators): its public fields, not its methods nor LitElement's
    class Decorated extends LitElement {
      label = ''
      count = 0
      protected internal = 1
      reset() {}
    }
    expectTypeOf<LitProps<typeof Decorated>>().toEqualTypeOf<{ label?: string; count?: number }>()
  })
})

describe('createLitNavigator hydrate (server rendering)', () => {
  it('adopts the server’s nodes: no error, its shadow DOM kept, interactive, measured', async () => {
    const element = host('app')
    serverDom(element, COUNTER_HTML)
    const root = element.querySelector('mariner-counter')!
    const button = root.shadowRoot!.querySelector('button')!
    const errors = errorsOn(element)

    const mounted = createLitNavigator(Counter, { name: 'counter' }).hydrate!(element, { title: 'Hello <b>', start: 3 })
    await mounted.ready

    expect(errors).toEqual([])
    expect(element.querySelector('mariner-counter')).toBe(root)
    expect(root.shadowRoot!.querySelector('button')).toBe(button)
    expect(textOf(element)).toBe('Hello <b>: 3 Hello <b>')
    // The nested element hydrated too: its deferral lifted
    expect(deepQuery(element, 'lit-fixture-badge')!.hasAttribute('defer-hydration')).toBe(false)
    expect(await click(element)).toBe('4')
    expect(root.shadowRoot!.querySelector('button')).toBe(button)
    expect(measures('mariner:counter:hydrate')).toHaveLength(1)
    mounted.update({ title: 'Next', start: 3 })
    await settle()
    expect(textOf(element)).toBe('Next: 4 Next')
  })

  it('keeps a value that differs as the server wrote it (Lit checks no value), then updates it', async () => {
    const element = host('app')
    serverDom(element, COUNTER_HTML)
    const errors = errorsOn(element)
    const mounted = createLitNavigator(Counter, { name: 'counter' }).hydrate!(element, { title: 'Other', start: 3 })
    await mounted.ready
    expect(errors).toEqual([])
    mounted.update({ title: 'Later', start: 3 })
    await settle()
    expect(textOf(element)).toBe('Later: 3 Later')
  })

  it('renders again over another structure: a mismatch, the app running on', async () => {
    const element = host('app')
    serverDom(element, LIST_HTML)
    const errors = errorsOn(element)
    const mounted = createLitNavigator(List, { name: 'list' }).hydrate!(element, { items: [] })
    await mounted.ready

    expect(errors).toEqual([expect.objectContaining({ app: 'list', phase: 'hydrate', info: 'mismatch' })])
    expect(textOf(element)).toBe('none')
    mounted.update({ items: ['c'] })
    await settle()
    expect(textOf(element)).toBe('c')
  })

  it('renders again over a target holding no server HTML of Lit’s: a mismatch', async () => {
    const element = host('app')
    element.innerHTML = '<p>not Lit</p>'
    const errors = errorsOn(element)
    await createLitNavigator(List, { name: 'list' }).hydrate!(element, { items: ['a'] }).ready
    expect(errors).toEqual([expect.objectContaining({ phase: 'hydrate', info: 'mismatch' })])
    expect(textOf(element)).toBe('a')
  })

  it('renders again under its own tag when the server’s root is another component’s', async () => {
    rootAt(List, 'mariner-list')
    const element = host('app')
    serverDom(element, LIST_HTML)
    const errors = errorsOn(element)
    await createLitNavigator(Counter, { name: 'list' }).hydrate!(element, { title: 'Mine' }).ready
    expect(errors).toEqual([
      expect.objectContaining({
        phase: 'hydrate',
        info: 'mismatch',
        error: expect.objectContaining({ message: expect.stringContaining('mariner-list') }),
      }),
    ])
    expect(element.querySelector('mariner-list-2')).not.toBeNull()
    expect(textOf(element)).toBe('Mine: 0 Mine')
  })

  it('a hydration that fails, and fails again, puts back the server’s HTML: phase hydrate', async () => {
    const element = host('app')
    serverDom(element, LIST_HTML)
    const before = element.innerHTML
    const errors = errorsOn(element)
    rootAt(Broken, 'mariner-broken-hydrate')
    const mounted = createLitNavigator(Broken, { name: 'broken-hydrate' }).hydrate!(element, { broken: true })
    await expect(mounted.ready).rejects.toThrow('broken on purpose')
    expect(errors).toEqual([expect.objectContaining({ phase: 'hydrate', error: expect.any(Error) })])
    expect(errors[0]).not.toHaveProperty('info')
    expect(element.innerHTML).toBe(before)
  })
})
