// @vitest-environment jsdom
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { type ComputedRef, createApp, defineComponent, effectScope, h, nextTick } from 'vue'
import { createVueNavigator } from '../navigator/vue'
import { defineBeacon, emit, forApp, inspect, lighthouse, type TaskUpdate } from './index'
import { useLighthouse, useLighthouseEvent, useLighthousePending } from './vue'

const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

/** The beacon `key` as `inspect()` sees it */
const beaconInfo = (key: string) =>
  inspect()
    .beacons()
    .find((beacon) => beacon.key === key)

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

/** A counter beacon, owned by `owner` (the definer), with an `inc` action */
const defineCounter = (key: string, owner?: string) =>
  forApp(owner ?? null).defineBeacon(key, {
    initial: 0,
    ...(owner && { owner }),
    actions: { inc: (n) => n + 1 },
  })

/** Shows the beacon `key` (with `select`, what it selects) and calls its `inc` on click */
const Counter = (key: string, select?: (value: number) => unknown) =>
  defineComponent({
    setup() {
      const count = select ? useLighthouse<number, unknown>(key, select) : useLighthouse<number>(key)
      const beacon = lighthouse<number, { inc: (n: number) => number }>(key)
      return () => h('button', { onClick: () => beacon.inc() }, String(count.value))
    },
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

describe('useLighthousePending (Vue)', () => {
  const Busy = (key: string) =>
    defineComponent({
      setup() {
        const busy = useLighthousePending(key)
        expectTypeOf(busy).toEqualTypeOf<ComputedRef<boolean>>()
        return () => h('p', busy.value ? 'busy' : 'idle')
      },
    })

  it('is true while a call of a task runs, whichever app made it, until the component is gone', async () => {
    const { beacon, end } = defineSlow('vue:slow')
    const element = host()
    const mounted = createVueNavigator(Busy('vue:slow'), { name: 'app1' }).mount(element)
    expect(element.textContent).toBe('idle')
    const call = beacon.load()
    await nextTick()
    expect(element.textContent).toBe('busy')
    end()
    expect(await call).toBe(true)
    await nextTick()
    expect(element.textContent).toBe('idle')
    mounted.unmount()
  })

  it("hydrates as the server rendered it (no task runs there), then shows the page's", async () => {
    const { beacon, end } = defineSlow('vue:slow-hydrate')
    const call = beacon.load()
    const element = host()
    element.innerHTML = '<p>idle</p>'
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    createVueNavigator(Busy('vue:slow-hydrate')).hydrate!(element)
    await nextTick()
    expect(element.textContent).toBe('busy')
    end()
    await call
    await nextTick()
    expect(element.textContent).toBe('idle')
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  it("is never true with an older copy's Lighthouse on the page", async () => {
    const { beacon } = defineSlow('vue:older')
    asOlder('app-older', 'vue:older')
    const element = host()
    createVueNavigator(Busy('vue:older'), { name: 'app-older' }).mount(element)
    void beacon.load()
    await nextTick()
    expect(element.textContent).toBe('idle')
  })
})

describe('useLighthouse (Vue)', () => {
  it("is a read-only ref of the beacon's value: a change re-renders; writes go through the beacon", async () => {
    const counter = defineCounter('vue:count')
    const element = host()
    createVueNavigator(Counter('vue:count')).mount(element)
    expect(element.textContent).toBe('0')

    counter.set(5)
    await nextTick()
    expect(element.textContent).toBe('5')

    element.querySelector('button')!.click()
    await nextTick()
    expect(counter.get()).toBe(6)
    expect(element.textContent).toBe('6')
  })

  it('select: what the component uses of the value, computed again only for another value', async () => {
    const cart = defineBeacon('vue:cart', {
      initial: [] as number[],
      actions: { add: (items, price: number) => [...items, price] },
    })
    const select = vi.fn((items: number[]) => items.length)
    let count!: ComputedRef<number>
    const renders = vi.fn()
    const Summary = defineComponent({
      setup() {
        count = useLighthouse<number[], number>('vue:cart', select)
        return () => {
          renders()
          return h('p', String(count.value))
        }
      },
    })
    const element = host()
    createVueNavigator(Summary).mount(element)
    expect(element.textContent).toBe('0')
    cart.add(24)
    await nextTick()
    expect(element.textContent).toBe('1')
    expect(select).toHaveBeenCalledTimes(2)
    // Another array of the same length: computed again, but the render stays (Vue compares the result)
    cart.set([58])
    await nextTick()
    expect(select).toHaveBeenCalledTimes(3)
    expect(renders).toHaveBeenCalledTimes(2)
  })

  it('two apps on the page share the beacon', async () => {
    defineCounter('vue:shared')
    const first = host()
    const second = host()
    createVueNavigator(Counter('vue:shared'), { name: 'one' }).mount(first)
    createVueNavigator(Counter('vue:shared'), { name: 'two' }).mount(second)

    first.querySelector('button')!.click()
    await nextTick()
    expect(second.textContent).toBe('1')
  })

  it('ends its subscription when the component unmounts', async () => {
    defineCounter('vue:gone')
    const element = host()
    const mounted = createVueNavigator(Counter('vue:gone'), { name: 'app1' }).mount(element)
    expect(beaconInfo('vue:gone')?.subscribers).toEqual([{ app: 'app1', count: 1 }])

    mounted.unmount()
    expect(beaconInfo('vue:gone')?.subscribers).toEqual([])
    lighthouse<number>('vue:gone').set(3)
    await nextTick()
    expect(element.textContent).toBe('')
  })

  it('attributes to the app createVueNavigator names: its subscriptions; its action calls (core) through the app', async () => {
    const owned = defineCounter('vue:owned', 'app1')
    const element = host()
    createVueNavigator(Counter('vue:owned'), { name: 'app2' }).mount(element)
    expect(beaconInfo('vue:owned')?.subscribers).toEqual([{ app: 'app2', count: 1 }])
    // The component's own reads are its app's; a write by app2 is refused (it calls the actions instead)
    expect(() => forApp('app2').lighthouse<number>('vue:owned').set(9)).toThrow('owned by app1: app2 may not set it')
    expect(owned.get()).toBe(0)
  })

  it('the ref is read-only: assigning it changes nothing (Vue warns)', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    defineCounter('vue:readonly')
    const scope = effectScope()
    const count = scope.run(() => useLighthouse<number>('vue:readonly'))!
    ;(count as unknown as { value: number }).value = 7
    expect(lighthouse('vue:readonly').get()).toBe(0)
    expect(warn).toHaveBeenCalled()
    scope.stop()
  })

  it('a Vue app not mounted through the adapter is unattributed; outside a component too', async () => {
    defineCounter('vue:plain')
    const element = host()
    createApp(Counter('vue:plain')).mount(element)
    expect(beaconInfo('vue:plain')?.subscribers).toEqual([{ app: null, count: 1 }])

    const scope = effectScope()
    const ref = scope.run(() => useLighthouse<string>('vue:scoped'))!
    expect(ref.value).toBeUndefined()
    lighthouse<string>('vue:scoped').set('set')
    expect(ref.value).toBe('set')
    scope.stop()
    expect(beaconInfo('vue:scoped')?.subscribers).toEqual([])
  })

  it("values are the beacon's own (shallow, frozen in development, never made reactive)", () => {
    const value = { items: [1] }
    defineBeacon('vue:frozen', { initial: value })
    const scope = effectScope()
    const cart = scope.run(() => useLighthouse<{ items: number[] }>('vue:frozen'))!
    expect(cart.value).toBe(value)
    expect(Object.isFrozen(cart.value)).toBe(true)
    expect(() => cart.value.items.push(2)).toThrow(TypeError)
    scope.stop()
  })

  it('types: the declared value (and the selection), or the explicit one', () => {
    const types = () => {
      expectTypeOf(useLighthouse('typed:cart')).toEqualTypeOf<ComputedRef<{ items: string[] }>>()
      expectTypeOf(useLighthouse('typed:cart', (cart) => cart.items.length)).toEqualTypeOf<ComputedRef<number>>()
      expectTypeOf(useLighthouse('typed:count')).toEqualTypeOf<ComputedRef<number>>()
      expectTypeOf(useLighthouse<number>('vue:t')).toEqualTypeOf<ComputedRef<number>>()
      expectTypeOf(useLighthouse('vue:t', (value: string[]) => value.length)).toEqualTypeOf<ComputedRef<number>>()
      expectTypeOf(useLighthouse('vue:t')).toEqualTypeOf<ComputedRef<unknown>>()
    }
    expect(types).toBeTypeOf('function')
  })
})

describe('useLighthouseEvent (Vue)', () => {
  it('hears the events until the component unmounts; the listener is attributed', () => {
    const heard: unknown[] = []
    const Listener = defineComponent({
      setup() {
        useLighthouseEvent<number>('vue:ping', (payload, meta) => heard.push([payload, meta.app]))
        useLighthouseEvent('vue:broken', () => {
          throw new Error('listener broke')
        })
        return () => h('p')
      },
    })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const errors: unknown[] = []
    document.addEventListener('mariner:error', (event) => errors.push(event.detail))
    const mounted = createVueNavigator(Listener, { name: 'app1' }).mount(host())

    emit('vue:ping', 1)
    emit('vue:broken')
    mounted.unmount()
    emit('vue:ping', 2)

    expect(heard).toEqual([[1, null]])
    expect(errors).toEqual([expect.objectContaining({ app: 'app1', info: 'listener', event: 'vue:broken' })])
  })
})
