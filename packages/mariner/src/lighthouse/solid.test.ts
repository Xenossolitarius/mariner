// @vitest-environment jsdom
// The Solid bindings with real Solid 2, mounted through `createSolidNavigator` (the mount's app in its context), on
// the page's Lighthouse. A component that uses them is a `.jsx` file: `solid-fixtures/Reader.jsx`, compiled for the
// browser, and for the server (`?server`: vitest.config.ts) to hydrate what the server entry rendered
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { type Accessor, flush } from 'solid-js'
import { render as solidRender } from '@solidjs/web'
import { createSolidNavigator } from '../navigator/solid'
import { createSolidNavigator as createServerNavigator } from '../navigator/solid-server'
import { emit, forApp, inspect } from './index'
import { useLighthouse, useLighthouseEvent } from './solid'
import Reader from './solid-fixtures/Reader.jsx'
import ServerReader from './solid-fixtures/Reader.jsx?server'

const host = (html = '', id?: string) => {
  const element = document.createElement('div')
  if (id) element.id = id
  element.innerHTML = html
  document.body.append(element)
  return element
}

const click = (element: Element) => {
  element.querySelector('button')!.click()
  flush()
}

/** The beacon `key` as `inspect()` sees it */
const beaconInfo = (key: string) =>
  inspect()
    .beacons()
    .find((beacon) => beacon.key === key)

/** A counter beacon, owned by `owner` (the definer), with an `inc` action */
const defineCounter = (key: string, owner?: string) =>
  forApp(owner ?? null).defineBeacon(key, {
    initial: 0,
    ...(owner && { owner }),
    actions: { inc: (n: number) => n + 1 },
  })

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('useLighthouse (Solid)', () => {
  it("is the beacon's value as an accessor: a change updates what reads it; writes go through the beacon", () => {
    const counter = defineCounter('solid:count')
    const element = host()
    createSolidNavigator(Reader).mount(element, { key: 'solid:count' })
    expect(element.textContent).toBe('0')

    click(element)
    expect(element.textContent).toBe('1')
    counter.set(5)
    flush()
    expect(element.textContent).toBe('5')
  })

  it('two apps (mounts) on the page share the beacon', () => {
    defineCounter('solid:shared')
    const [first, second] = [host(), host()]
    createSolidNavigator(Reader, { name: 'solid-a' }).mount(first, { key: 'solid:shared' })
    createSolidNavigator(Reader, { name: 'solid-b' }).mount(second, { key: 'solid:shared' })
    click(first)
    expect(second.textContent).toBe('1')
  })

  it('select: shows the selected value, following only a change of it', () => {
    const counter = defineCounter('solid:select')
    const element = host()
    const seen: unknown[] = []
    createSolidNavigator(Reader).mount(element, {
      key: 'solid:select',
      select: (n: number) => (n % 2 ? 'odd' : 'even'),
      seen,
    })
    expect(element.textContent).toBe('even')
    counter.set(3)
    flush()
    expect(element.textContent).toBe('odd')
    counter.set(5)
    flush()
    expect(seen).toEqual(['even', 'odd'])
  })

  it('subscribes once settled, attributed to the app createSolidNavigator names; ends with the component', () => {
    defineCounter('solid:attributed')
    const element = host()
    const mounted = createSolidNavigator(Reader, { name: 'solid-glow' }).mount(element, { key: 'solid:attributed' })
    expect(beaconInfo('solid:attributed')!.subscribers).toEqual([{ app: 'solid-glow', count: 1 }])

    mounted.unmount()
    expect(beaconInfo('solid:attributed')!.subscribers).toEqual([])
  })

  it('a component not mounted through the adapter is unattributed (the page)', () => {
    defineCounter('solid:plain')
    const element = host()
    const dispose = solidRender(() => Reader({ key: 'solid:plain' }), element)
    flush()
    expect(beaconInfo('solid:plain')!.subscribers).toEqual([{ app: null, count: 1 }])
    dispose()
  })

  it('a beacon defined after the component read it updates it', () => {
    const element = host()
    createSolidNavigator(Reader).mount(element, { key: 'solid:later' })
    expect(element.textContent).toBe('undefined')
    defineCounter('solid:later').set(2)
    flush()
    expect(element.textContent).toBe('2')
  })

  it('renders on the server with the value the render sees, subscribing to nothing', async () => {
    defineCounter('solid:server').set(4)
    const { html } = await createServerNavigator(ServerReader, { name: 'solid-ssr' }).render!({ key: 'solid:server' })
    expect(html).toContain('>4</button>')
    expect(beaconInfo('solid:server')!.subscribers).toEqual([])
  })

  it("hydrating, shows what the app's server render read (serverValue), then the page's value", async () => {
    const counter = defineCounter('solid:hydrate')
    counter.set(5)
    const { html } = await createServerNavigator(ServerReader, { name: 'solid-hyd' }).render!(
      { key: 'solid:hydrate' },
      { id: 'hyd' },
    )
    // The page's value moved on before the island hydrated; the app's state script said what its render read
    counter.set(7)
    const runtime = (globalThis as Record<symbol, { restore(app: string, state: object, seen: unknown[]): void }>)[
      Symbol.for('mariner.lighthouse')
    ]
    runtime.restore('solid-hyd', {}, [['solid:hydrate', 5]])

    const element = host(html, 'hyd')
    const button = element.querySelector('button')
    const seen: unknown[] = []
    const errors: unknown[] = []
    element.addEventListener('mariner:error', (event) => errors.push(event.detail))
    createSolidNavigator(Reader, { name: 'solid-hyd' }).hydrate!(element, { key: 'solid:hydrate', seen })
    await new Promise((resolve) => setTimeout(resolve, 0))

    expect(seen).toEqual([5, 7])
    expect(element.querySelector('button')).toBe(button)
    expect(element.textContent).toBe('7')
    expect(errors).toEqual([])
  })

  it('types: the declared value (and the selection), or the explicit one', () => {
    // Never called: the overloads as a component sees them
    const check = () => {
      expectTypeOf(useLighthouse<number>('solid:any')).toEqualTypeOf<Accessor<number>>()
      expectTypeOf(useLighthouse<number, string>('solid:any', (n) => String(n))).toEqualTypeOf<Accessor<string>>()
    }
    expect(check).toBeTypeOf('function')
  })
})

describe('useLighthouseEvent (Solid)', () => {
  it('hears the events emitted while mounted, from its mount on, with who emitted them', () => {
    const element = host()
    const heard: unknown[] = []
    const mounted = createSolidNavigator(Reader, { name: 'solid-ears' }).mount(element, {
      key: 'solid:events',
      event: 'solid:ping',
      heard,
    })
    // As soon as mount() returned
    forApp('solid-mouth').emit('solid:ping', 1)
    emit('solid:ping', 2)
    mounted.unmount()
    emit('solid:ping', 3)
    expect(heard).toEqual([
      [1, 'solid-mouth'],
      [2, null],
    ])
    expect(useLighthouseEvent).toBeTypeOf('function')
  })
})
