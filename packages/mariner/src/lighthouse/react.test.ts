// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest'
import { act, createElement, StrictMode, useState } from 'react'
import { createRoot } from 'react-dom/client'
import type { MountedNavigator } from '../navigator/types'
import { createReactNavigator } from '../navigator/react'
import { emit, inspect, lighthouse } from './index'
import { type SetLighthouse, useLighthouse, useLighthouseEvent } from './react'

const host = () => {
  const element = document.createElement('div')
  document.body.append(element)
  return element
}

const click = (element: Element) =>
  act(async () => {
    element.querySelector('button')!.click()
  })

/** The slice `key` as `inspect()` sees it */
const sliceInfo = (key: string) =>
  inspect()
    .slices()
    .find((slice) => slice.key === key)

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

/** Shows the slice `key` and adds one on click (an updater) */
const counter = (key: string, owner?: true) =>
  function Counter() {
    const [count, setCount] = useLighthouse<number>(key, { init: () => 0, owner })
    return createElement('button', { onClick: () => setCount((value) => value + 1) }, String(count))
  }

const mount = async <Props extends object>(navigator: { mount(target: Element): MountedNavigator<Props> }) => {
  const element = host()
  let mounted!: MountedNavigator<Props>
  await act(async () => {
    mounted = navigator.mount(element)
  })
  return { element, mounted }
}

describe('useLighthouse (React)', () => {
  it('is [value, set]: a change re-renders, set takes a value or an updater', async () => {
    const { element } = await mount(createReactNavigator(counter('react:count')))
    const slice = lighthouse<number>('react:count')
    expect(element.textContent).toBe('0')

    await act(async () => slice.set(5))
    expect(element.textContent).toBe('5')
    await click(element)
    expect(slice.get()).toBe(6)
    expect(element.textContent).toBe('6')

    let set!: SetLighthouse<string | undefined>
    function Plain() {
      const [value, setValue] = useLighthouse<string>('react:plain')
      set = setValue
      return createElement('p', null, value ?? 'none')
    }
    const plain = await mount(createReactNavigator(Plain))
    expect(plain.element.textContent).toBe('none')
    await act(async () => set('value'))
    expect(plain.element.textContent).toBe('value')
  })

  it('two apps (roots) on the page share the slice', async () => {
    const first = await mount(createReactNavigator(counter('react:shared'), { name: 'one' }))
    const second = await mount(createReactNavigator(counter('react:shared'), { name: 'two' }))
    await click(first.element)
    expect(second.element.textContent).toBe('1')
  })

  it('select: renders the selected value, again only when it changes (Object.is)', async () => {
    const cart = lighthouse('react:cart', () => ({ items: ['a'], note: '' }))
    const renders = vi.fn()
    function Count() {
      const [count] = useLighthouse<{ items: string[]; note: string }, number>('react:cart', {
        select: (value) => value?.items.length ?? 0,
      })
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
    const cart = lighthouse('react:pair', () => ({ a: 1, b: 2 }))
    const renders = vi.fn()
    function Pair() {
      const [pair] = useLighthouse<{ a: number; b: number }, string[]>('react:pair', {
        select: (value) => [String(value?.a), String(value?.b)],
      })
      renders()
      return createElement('p', null, pair.join(','))
    }
    const { element } = await mount(createReactNavigator(Pair))
    await act(async () => cart.set({ a: 3, b: 4 }))
    expect(element.textContent).toBe('3,4')
    expect(renders).toHaveBeenCalledTimes(2)
  })

  it('ends its subscription when the component unmounts', async () => {
    const { mounted } = await mount(createReactNavigator(counter('react:gone'), { name: 'app1' }))
    expect(sliceInfo('react:gone')?.subscribers).toEqual([{ app: 'app1', count: 1 }])
    await act(async () => mounted.unmount())
    expect(sliceInfo('react:gone')?.subscribers).toEqual([])
  })

  it('attributes to the app createReactNavigator names: its writes, its subscriptions, owner: true', async () => {
    const inspector = inspect()
    const { element } = await mount(createReactNavigator(counter('react:owned', true), { name: 'app1' }))
    await click(element)
    expect(sliceInfo('react:owned')).toMatchObject({ owner: 'app1', writer: 'app1', value: 1 })
    expect(inspector.log().filter((entry) => entry.type === 'write' && entry.key === 'react:owned')).toEqual([
      expect.objectContaining({ app: 'app1', source: 'init' }),
      expect.objectContaining({ app: 'app1' }),
    ])
  })

  it('a mount with no name (no option, no island) is the page: it may write the slice it claims', async () => {
    function Nameless() {
      const [count, setCount] = useLighthouse<number>('react:nameless', { init: () => 0, owner: 'app1' })
      return createElement('button', { onClick: () => setCount((value) => value + 1) }, String(count))
    }
    const { element } = await mount(createReactNavigator(Nameless))
    await click(element)
    // Not `navigator`, which would be another app than the owner and have its own writes refused
    expect(sliceInfo('react:nameless')).toMatchObject({ owner: 'app1', writer: null, value: 1 })
  })

  it('a root not mounted through the adapter is unattributed', async () => {
    const element = host()
    const root = createRoot(element)
    await act(async () => root.render(createElement(counter('react:plain-root'))))
    await click(element)
    expect(sliceInfo('react:plain-root')).toMatchObject({ writer: null, value: 1 })
    await act(async () => root.unmount())
  })

  it('an init during a render updates the readers that subscribed before, after that render (StrictMode too)', async () => {
    function Reader() {
      const [value] = useLighthouse<number>('react:late')
      return createElement('p', null, String(value))
    }
    function Owner() {
      const [value] = useLighthouse('react:late', { init: () => 42 })
      return createElement('b', null, String(value))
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

    // The owner renders in the tree the reader subscribed in, and creates the slice while React renders it
    await act(async () => show(true))
    expect(element.textContent).toBe('4242')
    // No "Cannot update a component while rendering a different component"
    expect(error).not.toHaveBeenCalled()
    await act(async () => root.unmount())
  })

  it('types: the declared type, with init or not, a selection, the explicit one', () => {
    const types = () => {
      expectTypeOf(useLighthouse('react:t', { init: () => 1 })).toEqualTypeOf<[number, SetLighthouse<number>]>()
      expectTypeOf(useLighthouse<number>('react:t')).toEqualTypeOf<
        [number | undefined, SetLighthouse<number | undefined>]
      >()
      expectTypeOf(useLighthouse('react:t', { init: () => 'x', select: (value) => value.length })).toEqualTypeOf<
        [number, SetLighthouse<string>]
      >()
      expectTypeOf(useLighthouse('react:t')).toEqualTypeOf<[unknown, SetLighthouse<unknown>]>()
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
