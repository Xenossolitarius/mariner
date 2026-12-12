// @vitest-environment jsdom
// The Svelte bindings with real Svelte, mounted through `createSvelteNavigator` (the mount's app in its context), on
// the page's Lighthouse. A component that uses them is a `.svelte` file: `svelte-fixtures/Reader.svelte`, compiled
// for the browser, and for the server (`?server`: vitest.config.ts) to hydrate what the server entry rendered
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { flushSync, mount as svelteMount, unmount as svelteUnmount } from 'svelte'
import { createSvelteNavigator } from '../navigator/svelte'
import { createSvelteNavigator as createServerNavigator } from '../navigator/svelte-server'
import { defineBeacon, emit, forApp, inspect, type TaskUpdate } from './index'
import { useLighthouse, useLighthouseEvent, useLighthousePending, type LighthouseValue } from './svelte'
import Pending from './svelte-fixtures/Pending.svelte'
import ServerPending from './svelte-fixtures/Pending.svelte?server'
import Reader from './svelte-fixtures/Reader.svelte'
import ServerReader from './svelte-fixtures/Reader.svelte?server'

const host = (html = '') => {
  const element = document.createElement('div')
  element.innerHTML = html
  document.body.append(element)
  return element
}

const click = (element: Element) => {
  element.querySelector('button')!.click()
  flushSync()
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

/** A beacon with a task `load` that adds one when `end` is called */
const defineSlow = (key: string) => {
  let end!: () => void
  const beacon = defineBeacon(key, {
    initial: 0,
    tasks: {
      load: () =>
        new Promise<TaskUpdate<number>>((resolve) => {
          end = () => resolve((n) => n + 1)
        }),
    },
  })
  return { beacon, end: () => end() }
}

/** The app's handle of the beacon as an older copy of Lighthouse hands it out: it knows no tasks */
const asOlder = (app: string, key: string) => {
  delete (forApp(app).lighthouse(key) as { pending?: unknown }).pending
}

describe('useLighthousePending (Svelte)', () => {
  it('is true while a call of a task runs, whichever app made it', async () => {
    const { beacon, end } = defineSlow('svelte:slow')
    const element = host()
    const seen: unknown[] = []
    createSvelteNavigator(Pending, { name: 'app1' }).mount(element, { key: 'svelte:slow', seen })
    const call = beacon.load()
    flushSync()
    expect(element.textContent).toBe('busy')
    end()
    expect(await call).toBe(true)
    flushSync()
    expect(element.textContent).toBe('idle')
    expect(seen[0]).toBe(false)
    expectTypeOf(useLighthousePending).returns.toEqualTypeOf<LighthouseValue<boolean>>()
  })

  it("hydrates as the server rendered it (no task runs there), then shows the page's", async () => {
    const key = 'svelte:slow-hydrate'
    const { html } = await createServerNavigator(ServerPending, { name: 'svelte-busy' }).render!({ key })
    const { beacon, end } = defineSlow(key)
    const call = beacon.load()
    const element = host(html)
    const server = element.querySelector('p')
    const seen: unknown[] = []
    const errors: unknown[] = []
    element.addEventListener('mariner:error', (event) => errors.push(event.detail))
    createSvelteNavigator(Pending, { name: 'svelte-busy' }).hydrate!(element, { key, seen })
    flushSync()
    expect(seen[0]).toBe(false)
    expect(element.textContent).toBe('busy')
    expect(element.querySelector('p')).toBe(server)
    expect(errors).toEqual([])
    end()
    await call
    flushSync()
    expect(element.textContent).toBe('idle')
  })

  it("is never true with an older copy's Lighthouse on the page", () => {
    const { beacon } = defineSlow('svelte:older')
    asOlder('app-older', 'svelte:older')
    const element = host()
    createSvelteNavigator(Pending, { name: 'app-older' }).mount(element, { key: 'svelte:older' })
    void beacon.load()
    flushSync()
    expect(element.textContent).toBe('idle')
  })
})

describe('useLighthouse (Svelte)', () => {
  it("is the beacon's value as .current: a change updates what reads it; writes go through the beacon", () => {
    const counter = defineCounter('svelte:count')
    const element = host()
    createSvelteNavigator(Reader).mount(element, { key: 'svelte:count' })
    expect(element.textContent).toBe('0')

    click(element)
    expect(element.textContent).toBe('1')
    counter.set(5)
    flushSync()
    expect(element.textContent).toBe('5')
  })

  it('two apps (mounts) on the page share the beacon', () => {
    defineCounter('svelte:shared')
    const [first, second] = [host(), host()]
    createSvelteNavigator(Reader, { name: 'svelte-a' }).mount(first, { key: 'svelte:shared' })
    createSvelteNavigator(Reader, { name: 'svelte-b' }).mount(second, { key: 'svelte:shared' })
    click(first)
    expect(second.textContent).toBe('1')
  })

  it('select: shows the selected value', () => {
    const counter = defineCounter('svelte:select')
    const element = host()
    const seen: unknown[] = []
    createSvelteNavigator(Reader).mount(element, {
      key: 'svelte:select',
      select: (n: number) => (n % 2 ? 'odd' : 'even'),
      seen,
    })
    expect(element.textContent).toBe('even')
    counter.set(3)
    flushSync()
    expect(element.textContent).toBe('odd')
    expect(seen).toEqual(['even', 'odd'])
  })

  it('subscribes while mounted, attributed to the app createSvelteNavigator names; ends with the component', async () => {
    defineCounter('svelte:attributed')
    const element = host()
    const mounted = createSvelteNavigator(Reader, { name: 'svelte-glow' }).mount(element, { key: 'svelte:attributed' })
    expect(beaconInfo('svelte:attributed')!.subscribers).toEqual([{ app: 'svelte-glow', count: 1 }])

    // Svelte lets a subscription go a microtask after its last reader
    mounted.unmount()
    await Promise.resolve()
    expect(beaconInfo('svelte:attributed')!.subscribers).toEqual([])
  })

  it('a component not mounted through the adapter is unattributed (the page)', () => {
    defineCounter('svelte:plain')
    const element = host()
    const app = svelteMount(Reader, { target: element, props: { key: 'svelte:plain' } })
    flushSync()
    expect(beaconInfo('svelte:plain')!.subscribers).toEqual([{ app: null, count: 1 }])
    void svelteUnmount(app)
  })

  it('a beacon defined after the component read it updates it', () => {
    const element = host()
    createSvelteNavigator(Reader).mount(element, { key: 'svelte:later' })
    expect(element.textContent).toBe('undefined')
    defineCounter('svelte:later').set(2)
    flushSync()
    expect(element.textContent).toBe('2')
  })

  it('renders on the server with the value the render sees, subscribing to nothing', async () => {
    defineCounter('svelte:server').set(4)
    const { html } = await createServerNavigator(ServerReader, { name: 'svelte-ssr' }).render!({ key: 'svelte:server' })
    expect(html).toContain('<button>4</button>')
    expect(beaconInfo('svelte:server')!.subscribers).toEqual([])
  })

  it("hydrating, shows what the app's server render read (serverValue), then the page's value", async () => {
    const counter = defineCounter('svelte:hydrate')
    counter.set(5)
    const { html } = await createServerNavigator(ServerReader, { name: 'svelte-hyd' }).render!({
      key: 'svelte:hydrate',
    })
    // The page's value moved on before the island hydrated; the app's state script said what its render read
    counter.set(7)
    const runtime = (globalThis as Record<symbol, { restore(app: string, state: object, seen: unknown[]): void }>)[
      Symbol.for('mariner.lighthouse')
    ]
    runtime.restore('svelte-hyd', {}, [['svelte:hydrate', 5]])

    const element = host(html)
    const button = element.querySelector('button')
    const seen: unknown[] = []
    const errors: unknown[] = []
    element.addEventListener('mariner:error', (event) => errors.push(event.detail))
    createSvelteNavigator(Reader, { name: 'svelte-hyd' }).hydrate!(element, { key: 'svelte:hydrate', seen })
    flushSync()

    expect(seen).toEqual([5, 7])
    expect(element.querySelector('button')).toBe(button)
    expect(element.textContent).toBe('7')
    expect(errors).toEqual([])
  })

  it('types: the declared value (and the selection), or the explicit one', () => {
    // Never called: the overloads as a component's script sees them
    const check = () => {
      expectTypeOf(useLighthouse<number>('svelte:any')).toEqualTypeOf<LighthouseValue<number>>()
      expectTypeOf(useLighthouse<number, string>('svelte:any', (n) => String(n))).toEqualTypeOf<
        LighthouseValue<string>
      >()
    }
    expect(check).toBeTypeOf('function')
  })
})

describe('useLighthouseEvent (Svelte)', () => {
  it('hears the events emitted while mounted, from its mount on, with who emitted them', () => {
    const element = host()
    const heard: unknown[] = []
    const mounted = createSvelteNavigator(Reader, { name: 'svelte-ears' }).mount(element, {
      key: 'svelte:events',
      event: 'svelte:ping',
      heard,
    })
    // As soon as mount() returned
    forApp('svelte-mouth').emit('svelte:ping', 1)
    emit('svelte:ping', 2)
    mounted.unmount()
    emit('svelte:ping', 3)
    expect(heard).toEqual([
      [1, 'svelte-mouth'],
      [2, null],
    ])
    expect(useLighthouseEvent).toBeTypeOf('function')
  })
})
