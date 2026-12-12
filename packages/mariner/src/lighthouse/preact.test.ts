// @vitest-environment jsdom
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { h, render } from 'preact'
import { useMemo, useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import type { MountedNavigator } from '../navigator/types'
import { createPreactNavigator } from '../navigator/preact'
import { defineBeacon, emit, forApp, inspect, lighthouse, type TaskUpdate } from './index'
import { useLighthouse, useLighthouseEvent, useLighthousePending } from './preact'

const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

const click = (element: Element) =>
  act(() => {
    element.querySelector('button')!.click()
  })

/** The beacon `key` as `inspect()` sees it */
const beaconInfo = (key: string) =>
  inspect()
    .beacons()
    .find((beacon) => beacon.key === key)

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
    return h('button', { onClick: () => lighthouse<number, Inc>(key).inc() }, String(count))
  }

const mount = async <Props extends object>(navigator: { mount(target: Element): MountedNavigator<Props> }) => {
  const element = host()
  let mounted!: MountedNavigator<Props>
  await act(() => {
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

describe('useLighthousePending (Preact)', () => {
  const busy = (key: string, renders: string[] = []) =>
    function Busy() {
      const pending = useLighthousePending(key)
      expectTypeOf(pending).toEqualTypeOf<boolean>()
      renders.push(pending ? 'busy' : 'idle')
      return h('p', null, pending ? 'busy' : 'idle')
    }

  it('is true while a call of a task runs, whichever app made it', async () => {
    const { beacon, end } = defineSlow('preact:slow')
    const renders: string[] = []
    const { element } = await mount(createPreactNavigator(busy('preact:slow', renders), { name: 'app1' }))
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
    const { beacon, end } = defineSlow('preact:slow-hydrate')
    const call = beacon.load()
    const element = host()
    element.innerHTML = '<p>idle</p>'
    const server = element.firstElementChild
    const errors: unknown[] = []
    element.addEventListener('mariner:error', (event) => errors.push(event.detail))
    const renders: string[] = []
    await act(async () => {
      createPreactNavigator(busy('preact:slow-hydrate', renders)).hydrate!(element)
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
    const { beacon } = defineSlow('preact:older')
    asOlder('app-older', 'preact:older')
    const { element } = await mount(createPreactNavigator(busy('preact:older'), { name: 'app-older' }))
    await act(async () => void beacon.load())
    expect(element.textContent).toBe('idle')
  })
})

describe('useLighthouse (Preact)', () => {
  it("is the beacon's value: a change re-renders; writes go through the beacon", async () => {
    const beacon = defineCounter('preact:count')
    const { element } = await mount(createPreactNavigator(counter('preact:count')))
    expect(element.textContent).toBe('0')

    await act(() => beacon.set(5))
    expect(element.textContent).toBe('5')
    await click(element)
    expect(beacon.get()).toBe(6)
    expect(element.textContent).toBe('6')

    function Plain() {
      const value = useLighthouse<string | undefined>('preact:plain')
      return h('p', null, value ?? 'none')
    }
    const plain = await mount(createPreactNavigator(Plain))
    expect(plain.element.textContent).toBe('none')
    await act(() => lighthouse<string>('preact:plain').set('value'))
    expect(plain.element.textContent).toBe('value')
  })

  it('two apps (mounts) on the page share the beacon', async () => {
    defineCounter('preact:shared')
    const first = await mount(createPreactNavigator(counter('preact:shared'), { name: 'one' }))
    const second = await mount(createPreactNavigator(counter('preact:shared'), { name: 'two' }))
    await click(first.element)
    expect(second.element.textContent).toBe('1')
  })

  it('select: renders the selected value, again only when it changes (Object.is)', async () => {
    const cart = defineBeacon('preact:cart', { initial: { items: ['a'], note: '' } })
    const renders = vi.fn()
    function Count() {
      const count = useLighthouse('preact:cart', (value: { items: string[]; note: string }) => value.items.length)
      renders()
      return h('p', null, String(count))
    }
    const { element } = await mount(createPreactNavigator(Count))
    expect(element.textContent).toBe('1')
    expect(renders).toHaveBeenCalledTimes(1)

    await act(() => cart.update((value) => ({ ...value, note: 'changed' })))
    expect(renders).toHaveBeenCalledTimes(1)
    await act(() => cart.update((value) => ({ ...value, items: [...value.items, 'b'] })))
    expect(element.textContent).toBe('2')
    expect(renders).toHaveBeenCalledTimes(2)
  })

  it('a select that builds a new object each time renders once per change, with no loop', async () => {
    const pair = defineBeacon('preact:pair', { initial: { a: 1, b: 2 } })
    const renders = vi.fn()
    function Pair() {
      const texts = useLighthouse('preact:pair', (value: { a: number; b: number }) => [
        String(value.a),
        String(value.b),
      ])
      renders()
      return h('p', null, texts.join(','))
    }
    const { element } = await mount(createPreactNavigator(Pair))
    await act(() => pair.set({ a: 3, b: 4 }))
    expect(element.textContent).toBe('3,4')
    expect(renders).toHaveBeenCalledTimes(2)
  })

  it('a value changed between the render and the subscription is rendered', async () => {
    const beacon = defineCounter('preact:between')
    function Reader() {
      const value = useLighthouse<number>('preact:between')
      // A write after this render read the beacon, before the layout effect subscribes
      if (value === 0) beacon.set(1)
      return h('p', null, String(value))
    }
    const { element } = await mount(createPreactNavigator(Reader))
    expect(element.textContent).toBe('1')
  })

  it('ends its subscription when the component unmounts', async () => {
    defineCounter('preact:gone')
    const { mounted } = await mount(createPreactNavigator(counter('preact:gone'), { name: 'app1' }))
    expect(beaconInfo('preact:gone')?.subscribers).toEqual([{ app: 'app1', count: 1 }])
    await act(() => mounted.unmount())
    expect(beaconInfo('preact:gone')?.subscribers).toEqual([])
  })

  it('attributes to the app createPreactNavigator names: its subscriptions', async () => {
    const owned = defineCounter('preact:owned', 'app1')
    await mount(createPreactNavigator(counter('preact:owned'), { name: 'app3' }))
    expect(beaconInfo('preact:owned')?.subscribers).toEqual([{ app: 'app3', count: 1 }])
    // app3 calls the action (its own write, through it), never sets the beacon
    forApp('app3').lighthouse<number, Inc>('preact:owned').inc()
    expect(beaconInfo('preact:owned')).toMatchObject({ owners: ['app1'], writer: 'app3', action: 'inc', value: 1 })
    expect(owned.get()).toBe(1)
  })

  it('a tree not mounted through the adapter is unattributed', async () => {
    defineCounter('preact:plain-root')
    const element = host()
    await act(() => render(h(counter('preact:plain-root'), null), element))
    expect(beaconInfo('preact:plain-root')?.subscribers).toEqual([{ app: null, count: 1 }])
    await act(() => render(null, element))
  })

  it('a beacon defined during a render updates the readers that subscribed before', async () => {
    function Reader() {
      const value = useLighthouse<number | undefined>('preact:late')
      return h('p', null, String(value))
    }
    function Owner() {
      // A definition that runs while Preact renders (a lazy module's, say)
      const beacon = useMemo(() => defineBeacon('preact:late', { initial: 42 }), [])
      return h('b', null, String(beacon.get()))
    }
    let show!: (shown: boolean) => void
    function Page() {
      const [shown, setShown] = useState(false)
      show = setShown
      return h('div', null, h(Reader, null), shown && h(Owner, null))
    }
    const error = vi.spyOn(console, 'error')
    const { element } = await mount(createPreactNavigator(Page))
    expect(element.textContent).toBe('undefined')

    await act(() => show(true))
    expect(element.textContent).toBe('4242')
    expect(error).not.toHaveBeenCalled()
  })

  it('types: the declared value (and the selection), or the explicit one', () => {
    const types = () => {
      expectTypeOf(useLighthouse('typed:cart')).toEqualTypeOf<{ items: string[] }>()
      expectTypeOf(useLighthouse('typed:cart', (cart) => cart.items.length)).toEqualTypeOf<number>()
      expectTypeOf(useLighthouse('typed:count')).toEqualTypeOf<number>()
      expectTypeOf(useLighthouse<number>('preact:t')).toEqualTypeOf<number>()
      expectTypeOf(useLighthouse('preact:t', (value: string) => value.length)).toEqualTypeOf<number>()
      expectTypeOf(useLighthouse('preact:t')).toEqualTypeOf<unknown>()
    }
    expect(types).toBeTypeOf('function')
  })
})

describe('useLighthouseEvent (Preact)', () => {
  it('always calls the latest listener, subscribed in a layout effect, until unmounted; attributed', async () => {
    const heard: unknown[] = []
    let rename!: (name: string) => void
    function Listener() {
      const [name, setName] = useState('first')
      rename = setName
      useLighthouseEvent<number>('preact:ping', (payload) => heard.push([name, payload]))
      useLighthouseEvent('preact:broken', () => {
        throw new Error('listener broke')
      })
      return h('p', null, name)
    }
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const errors: unknown[] = []
    document.addEventListener('mariner:error', (event) => errors.push(event.detail))
    const { mounted } = await mount(createPreactNavigator(Listener, { name: 'app1' }))

    emit('preact:ping', 1)
    await act(() => rename('second'))
    emit('preact:ping', 2)
    emit('preact:broken')
    await act(() => mounted.unmount())
    emit('preact:ping', 3)

    expect(heard).toEqual([
      ['first', 1],
      ['second', 2],
    ])
    expect(errors).toEqual([expect.objectContaining({ app: 'app1', info: 'listener', event: 'preact:broken' })])
  })

  it('hears an event emitted as soon as mount() returned (no frame between)', () => {
    const heard: number[] = []
    function Listener() {
      useLighthouseEvent<number>('preact:early', (payload) => heard.push(payload))
      return null
    }
    const mounted = createPreactNavigator(Listener).mount(host())
    emit('preact:early', 1)
    mounted.unmount()
    emit('preact:early', 2)
    expect(heard).toEqual([1])
  })
})
