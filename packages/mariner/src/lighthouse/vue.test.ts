// @vitest-environment jsdom
import { afterEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { createApp, defineComponent, effectScope, h, nextTick, type Ref } from 'vue'
import { createVueNavigator } from '../navigator/vue'
import { inspect, lighthouse, emit } from './index'
import { useLighthouse, useLighthouseEvent } from './vue'

const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

/** The slice `key` as `inspect()` sees it */
const sliceInfo = (key: string) =>
  inspect()
    .slices()
    .find((slice) => slice.key === key)

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

/** Shows the slice `key` and sets it on click */
const Counter = (key: string, options: { owner?: true | string } = {}) =>
  defineComponent({
    setup() {
      const count = useLighthouse<number>(key, { init: () => 0, ...options })
      return () => h('button', { onClick: () => (count.value += 1) }, String(count.value))
    },
  })

describe('useLighthouse (Vue)', () => {
  it('is a ref of the slice: a change re-renders, assigning it sets the slice for the page', async () => {
    const element = host()
    createVueNavigator(Counter('vue:count')).mount(element)
    const slice = lighthouse<number>('vue:count')
    expect(element.textContent).toBe('0')

    slice.set(5)
    await nextTick()
    expect(element.textContent).toBe('5')

    element.querySelector('button')!.click()
    await nextTick()
    expect(slice.get()).toBe(6)
    expect(element.textContent).toBe('6')
  })

  it('two apps on the page share the slice', async () => {
    const first = host()
    const second = host()
    createVueNavigator(Counter('vue:shared'), { name: 'one' }).mount(first)
    createVueNavigator(Counter('vue:shared'), { name: 'two' }).mount(second)

    first.querySelector('button')!.click()
    await nextTick()
    expect(second.textContent).toBe('1')
  })

  it('ends its subscription when the component unmounts', async () => {
    const element = host()
    const mounted = createVueNavigator(Counter('vue:gone'), { name: 'app1' }).mount(element)
    expect(sliceInfo('vue:gone')?.subscribers).toEqual([{ app: 'app1', count: 1 }])

    mounted.unmount()
    expect(sliceInfo('vue:gone')?.subscribers).toEqual([])
    lighthouse<number>('vue:gone').set(3)
    await nextTick()
    expect(element.textContent).toBe('')
  })

  it('attributes to the app createVueNavigator names: its writes, its subscriptions, owner: true', async () => {
    const inspector = inspect()
    const element = host()
    createVueNavigator(Counter('vue:owned', { owner: true }), { name: 'app1' }).mount(element)

    element.querySelector('button')!.click()
    await nextTick()
    expect(sliceInfo('vue:owned')).toMatchObject({ owner: 'app1', writer: 'app1', value: 1 })
    expect(inspector.log().filter((entry) => entry.type === 'write' && entry.key === 'vue:owned')).toEqual([
      expect.objectContaining({ app: 'app1', source: 'init' }),
      expect.objectContaining({ app: 'app1' }),
    ])
    // Another app may not write it (development: the assignment throws)
    let other!: Ref<number | undefined>
    const Other = defineComponent({
      setup() {
        other = useLighthouse<number>('vue:owned')
        return () => h('p', String(other.value))
      },
    })
    createVueNavigator(Other, { name: 'app2' }).mount(host())
    expect(other.value).toBe(1)
    expect(() => (other.value = 9)).toThrow('"vue:owned" is owned by app1, app2 may not write it')
    expect(lighthouse('vue:owned').get()).toBe(1)
  })

  it('a mount with no name (no option, no island) is the page: it may write the slice it claims', async () => {
    const element = host()
    createVueNavigator(Counter('vue:nameless', { owner: 'app1' })).mount(element)
    element.querySelector('button')!.click()
    await nextTick()
    // Not `navigator`, which would be another app than the owner and have its own writes refused
    expect(sliceInfo('vue:nameless')).toMatchObject({ owner: 'app1', writer: null, value: 1 })
  })

  it('a Vue app not mounted through the adapter is unattributed; outside a component too', async () => {
    const element = host()
    createApp(Counter('vue:plain')).mount(element)
    element.querySelector('button')!.click()
    await nextTick()
    expect(sliceInfo('vue:plain')).toMatchObject({ writer: null, value: 1 })

    const scope = effectScope()
    const ref = scope.run(() => useLighthouse<string>('vue:scoped'))!
    ref.value = 'set'
    expect(sliceInfo('vue:scoped')).toMatchObject({ writer: null, value: 'set' })
    scope.stop()
    expect(sliceInfo('vue:scoped')?.subscribers).toEqual([])
  })

  it("values are the slice's own (shallow, frozen in development)", () => {
    const scope = effectScope()
    const cart = scope.run(() => useLighthouse('vue:cart', { init: () => ({ items: [1] }) }))!
    expect(Object.isFrozen(cart.value)).toBe(true)
    expect(() => cart.value.items.push(2)).toThrow(TypeError)
    cart.value = { items: [...cart.value.items, 2] }
    expect(lighthouse<{ items: number[] }>('vue:cart').get()?.items).toEqual([1, 2])
    scope.stop()
  })

  it('types: the declared type, with init or not, or the explicit one', () => {
    const types = () => {
      expectTypeOf(useLighthouse('vue:t', { init: () => 1 })).toEqualTypeOf<Ref<number>>()
      expectTypeOf(useLighthouse<number>('vue:t')).toEqualTypeOf<Ref<number | undefined>>()
      expectTypeOf(useLighthouse('vue:t')).toEqualTypeOf<Ref<unknown>>()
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
