// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { act, createElement, StrictMode, useMemo, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { MountedNavigator } from '../navigator/types'
import { createReactNavigator } from '../navigator/react'
import { defineBeacon, emit, forApp, inspect, lighthouse, type TaskUpdate } from './index'
import { useLighthouse, useLighthouseEvent, useLighthousePending } from './react'

const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

const click = (element: Element) =>
  act(async () => {
    element.querySelector('button')!.click()
  })

/** The beacon `key` as `inspect()` sees it */
const beaconInfo = (key: string) =>
  inspect()
    .beacons()
    .find((beacon) => beacon.key === key)

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

type Inc = { inc: (n: number) => number }

/** A counter beacon, owned by `owner` (the definer), with an `inc` action */
const defineCounter = (key: string, owner?: string) =>
  forApp(owner ?? null).defineBeacon(key, {
    initial: 0,
    ...(owner && { owner }),
    actions: { inc: (n) => n + 1 },
  })

/** Shows the beacon `key` and calls its `inc` on click (the core's `lighthouse`, as an app's code imports it) */
const counter = (key: string) =>
  function Counter() {
    const count = useLighthouse<number>(key)
    return createElement('button', { onClick: () => lighthouse<number, Inc>(key).inc() }, String(count))
  }

const mount = async <Props extends object>(navigator: { mount(target: Element): MountedNavigator<Props> }) => {
  const element = host()
  let mounted!: MountedNavigator<Props>
  await act(async () => {
    mounted = navigator.mount(element)
  })
  return { element, mounted }
}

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

describe('useLighthousePending (React)', () => {
  const busy = (key: string, renders: string[] = []) =>
    function Busy() {
      const pending = useLighthousePending(key)
      expectTypeOf(pending).toEqualTypeOf<boolean>()
      renders.push(pending ? 'busy' : 'idle')
      return createElement('p', null, pending ? 'busy' : 'idle')
    }

  it('is true while a call of a task runs, whichever app made it', async () => {
    const { beacon, end } = defineSlow('react:slow')
    const renders: string[] = []
    const { element } = await mount(createReactNavigator(busy('react:slow', renders), { name: 'app1' }))
    let call!: Promise<boolean>
    await act(async () => {
      call = beacon.load()
    })
    expect(element.textContent).toBe('busy')
    await act(async () => {
      end()
      await call
    })
    expect(element.textContent).toBe('idle')
    expect(renders).toEqual(['idle', 'busy', 'idle'])
  })

  it("hydrates as the server rendered it (no task runs there), then shows the page's", async () => {
    const { beacon, end } = defineSlow('react:slow-hydrate')
    const call = beacon.load()
    const element = host()
    element.innerHTML = '<p>idle</p>'
    const server = element.firstElementChild
    const errors: unknown[] = []
    element.addEventListener('mariner:error', (event) => errors.push(event.detail))
    const renders: string[] = []
    await act(async () => {
      createReactNavigator(busy('react:slow-hydrate', renders)).hydrate!(element)
    })
    expect(renders).toEqual(['idle', 'busy'])
    expect(element.firstElementChild).toBe(server)
    expect(errors).toEqual([])
    await act(async () => {
      end()
      await call
    })
    expect(element.textContent).toBe('idle')
  })

  it("is never true with an older copy's Lighthouse on the page", async () => {
    const { beacon } = defineSlow('react:older')
    asOlder('app-older', 'react:older')
    const { element } = await mount(createReactNavigator(busy('react:older'), { name: 'app-older' }))
    await act(async () => void beacon.load())
    expect(element.textContent).toBe('idle')
  })
})

describe('useLighthouse (React)', () => {
  it("is the beacon's value: a change re-renders; writes go through the beacon", async () => {
    const beacon = defineCounter('react:count')
    const { element } = await mount(createReactNavigator(counter('react:count')))
    expect(element.textContent).toBe('0')

    await act(async () => beacon.set(5))
    expect(element.textContent).toBe('5')
    await click(element)
    expect(beacon.get()).toBe(6)
    expect(element.textContent).toBe('6')

    function Plain() {
      const value = useLighthouse<string | undefined>('react:plain')
      return createElement('p', null, value ?? 'none')
    }
    const plain = await mount(createReactNavigator(Plain))
    expect(plain.element.textContent).toBe('none')
    await act(async () => lighthouse<string>('react:plain').set('value'))
    expect(plain.element.textContent).toBe('value')
  })

  it('two apps (roots) on the page share the beacon', async () => {
    defineCounter('react:shared')
    const first = await mount(createReactNavigator(counter('react:shared'), { name: 'one' }))
    const second = await mount(createReactNavigator(counter('react:shared'), { name: 'two' }))
    await click(first.element)
    expect(second.element.textContent).toBe('1')
  })

  it('select: renders the selected value, again only when it changes (Object.is)', async () => {
    const cart = defineBeacon('react:cart', { initial: { items: ['a'], note: '' } })
    const renders = vi.fn()
    function Count() {
      const count = useLighthouse('react:cart', (value: { items: string[]; note: string }) => value.items.length)
      renders()
      return createElement('p', null, String(count))
    }
    const { element } = await mount(createReactNavigator(Count))
    expect(element.textContent).toBe('1')
    expect(renders).toHaveBeenCalledTimes(1)

    await act(async () => cart.update((value) => ({ ...value, note: 'changed' })))
    expect(renders).toHaveBeenCalledTimes(1)
    await act(async () => cart.update((value) => ({ ...value, items: [...value.items, 'b'] })))
    expect(element.textContent).toBe('2')
    expect(renders).toHaveBeenCalledTimes(2)
  })

  it('a select that builds a new object each time renders once per change, with no loop', async () => {
    const pair = defineBeacon('react:pair', { initial: { a: 1, b: 2 } })
    const renders = vi.fn()
    function Pair() {
      const texts = useLighthouse('react:pair', (value: { a: number; b: number }) => [String(value.a), String(value.b)])
      renders()
      return createElement('p', null, texts.join(','))
    }
    const { element } = await mount(createReactNavigator(Pair))
    await act(async () => pair.set({ a: 3, b: 4 }))
    expect(element.textContent).toBe('3,4')
    expect(renders).toHaveBeenCalledTimes(2)
  })

  it('ends its subscription when the component unmounts', async () => {
    defineCounter('react:gone')
    const { mounted } = await mount(createReactNavigator(counter('react:gone'), { name: 'app1' }))
    expect(beaconInfo('react:gone')?.subscribers).toEqual([{ app: 'app1', count: 1 }])
    await act(async () => mounted.unmount())
    expect(beaconInfo('react:gone')?.subscribers).toEqual([])
  })

  it('attributes to the app createReactNavigator names: its subscriptions', async () => {
    const owned = defineCounter('react:owned', 'app1')
    await mount(createReactNavigator(counter('react:owned'), { name: 'app3' }))
    expect(beaconInfo('react:owned')?.subscribers).toEqual([{ app: 'app3', count: 1 }])
    // app3 calls the action (its own write, through it), never sets the beacon
    forApp('app3').lighthouse<number, Inc>('react:owned').inc()
    expect(beaconInfo('react:owned')).toMatchObject({ owners: ['app1'], writer: 'app3', action: 'inc', value: 1 })
    expect(owned.get()).toBe(1)
  })

  it('a root not mounted through the adapter is unattributed', async () => {
    defineCounter('react:plain-root')
    const element = host()
    const root = createRoot(element)
    await act(async () => root.render(createElement(counter('react:plain-root'))))
    expect(beaconInfo('react:plain-root')?.subscribers).toEqual([{ app: null, count: 1 }])
    await act(async () => root.unmount())
  })

  it('a beacon defined during a render updates the readers that subscribed before, after that render (StrictMode too)', async () => {
    function Reader() {
      const value = useLighthouse<number | undefined>('react:late')
      return createElement('p', null, String(value))
    }
    function Owner() {
      // A definition that runs while React renders (a lazy module's, say)
      const beacon = useMemo(() => defineBeacon('react:late', { initial: 42 }), [])
      return createElement('b', null, String(beacon.get()))
    }
    let show!: (shown: boolean) => void
    function Page() {
      const [shown, setShown] = useState(false)
      show = setShown
      return createElement('div', null, createElement(Reader), shown && createElement(Owner))
    }
    const error = vi.spyOn(console, 'error')
    const element = host()
    const root = createRoot(element)
    await act(async () => root.render(createElement(StrictMode, null, createElement(Page))))
    expect(element.textContent).toBe('undefined')

    await act(async () => show(true))
    expect(element.textContent).toBe('4242')
    // No "Cannot update a component while rendering a different component"
    expect(error).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })

  it('types: the declared value (and the selection), or the explicit one', () => {
    const types = () => {
      expectTypeOf(useLighthouse('typed:cart')).toEqualTypeOf<{ items: string[] }>()
      expectTypeOf(useLighthouse('typed:cart', (cart) => cart.items.length)).toEqualTypeOf<number>()
      expectTypeOf(useLighthouse('typed:count')).toEqualTypeOf<number>()
      expectTypeOf(useLighthouse<number>('react:t')).toEqualTypeOf<number>()
      expectTypeOf(useLighthouse('react:t', (value: string) => value.length)).toEqualTypeOf<number>()
      expectTypeOf(useLighthouse('react:t')).toEqualTypeOf<unknown>()
    }
    expect(types).toBeTypeOf('function')
  })
})

describe('useLighthouseEvent (React)', () => {
  it('always calls the latest listener, subscribed in an effect, until unmounted; attributed', async () => {
    const heard: unknown[] = []
    let rename!: (name: string) => void
    function Listener() {
      const [name, setName] = useState('first')
      rename = setName
      useLighthouseEvent<number>('react:ping', (payload) => heard.push([name, payload]))
      useLighthouseEvent('react:broken', () => {
        throw new Error('listener broke')
      })
      return createElement('p', null, name)
    }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const errors: unknown[] = []
    document.addEventListener('mariner:error', (event) => errors.push(event.detail))
    const { mounted } = await mount(createReactNavigator(Listener, { name: 'app1' }))

    emit('react:ping', 1)
    await act(async () => rename('second'))
    emit('react:ping', 2)
    emit('react:broken')
    await act(async () => mounted.unmount())
    emit('react:ping', 3)

    expect(heard).toEqual([
      ['first', 1],
      ['second', 2],
    ])
    expect(errors).toEqual([expect.objectContaining({ app: 'app1', info: 'listener', event: 'react:broken' })])
  })
})
