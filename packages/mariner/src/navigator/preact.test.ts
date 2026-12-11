// @vitest-environment jsdom
import { afterEach, describe, it, expect, expectTypeOf, vi } from 'vitest'
import { Component, h } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import type { Navigator, MountErrorDetail, NavigatorProps } from './types'
import { createPreactNavigator } from './preact'

/** A button counting its clicks, labeled with its `title` prop */
function Counter({ title = 'untitled', note }: { title?: string; note?: string }) {
  const [count, setCount] = useState(0)
  return h('button', { onClick: () => setCount((value) => value + 1) }, `${title}: ${count}${note ? ` (${note})` : ''}`)
}

const host = (id: string) => {
  const element = document.createElement('div')
  element.id = id
  document.body.append(element)
  return element
}

const click = (element: Element) =>
  act(() => {
    element.querySelector('button')!.click()
  })

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  performance.clearMeasures()
})

/** The `mariner:error` events dispatched on `element` (and bubbling past it) */
const errorsOn = (element: HTMLElement) => {
  const details: MountErrorDetail[] = []
  element.addEventListener('mariner:error', (event) => {
    const { detail } = event
    if (detail.phase !== 'lighthouse' && detail.phase !== 'helm') details.push(detail)
  })
  return details
}

/** A component throwing while it renders, once `fail` is set */
const failing = (fail: { now: boolean }) =>
  function Failing({ title = '' }: { title?: string }) {
    if (fail.now) throw new Error(`broken ${title}`)
    return h('p', null, title)
  }

/** Lets the microtask that puts the fallback back run, and Preact's queued renders */
const settle = () => act(async () => {})

const measures = (name: string) => performance.getEntriesByName(name, 'measure') as PerformanceMeasure[]

describe('createPreactNavigator', () => {
  it('mounts into the element a CSS selector matches, with the props: on the page when mount() returns', () => {
    host('app')
    createPreactNavigator(Counter).mount('#app', { title: 'Hi' })

    expect(document.querySelector('#app')!.textContent).toBe('Hi: 0')
  })

  it('mounts into an element passed as it is, never adopting the fallback’s nodes', () => {
    const element = host('app')
    element.innerHTML = '<button>fallback</button>'
    const fallback = element.firstChild
    createPreactNavigator(Counter).mount(element)

    expect(element.textContent).toBe('untitled: 0')
    expect(element.firstChild).not.toBe(fallback)
    expect((fallback as Element).outerHTML).toBe('<button>fallback</button>')
  })

  it('throws naming the selector when no element matches', () => {
    expect(() => createPreactNavigator(Counter).mount('app')).toThrow(
      'mariner: no element matches the mount target "app"',
    )
  })

  it('mounts several instances at once, each with its own state', async () => {
    const first = host('first')
    const second = host('second')
    const navigator = createPreactNavigator(Counter)
    navigator.mount(first, { title: 'one' })
    navigator.mount(second, { title: 'two' })

    await click(first)
    await click(first)
    await click(second)

    expect(first.textContent).toBe('one: 2')
    expect(second.textContent).toBe('two: 1')
  })

  it('update renders the new props at once and keeps the state', async () => {
    const element = host('app')
    const mounted = createPreactNavigator(Counter).mount(element, { title: 'before' })
    await click(element)
    const button = element.querySelector('button')

    mounted.update({ title: 'after' })

    expect(element.textContent).toBe('after: 1')
    expect(element.querySelector('button')).toBe(button)
  })

  it('update replaces the props as a whole: a key left out is gone', () => {
    const element = host('app')
    const mounted = createPreactNavigator(Counter).mount(element, { title: 'Hi', note: 'new' })

    mounted.update({ note: 'kept' })
    expect(element.textContent).toBe('untitled: 0 (kept)')
  })

  it('unmount empties the target; unmount and update after it do nothing', () => {
    const element = host('app')
    const other = host('other')
    const navigator = createPreactNavigator(Counter)
    const mounted = navigator.mount(element, { title: 'gone' })
    navigator.mount(other, { title: 'stays' })

    mounted.unmount()
    mounted.unmount()
    mounted.update({ title: 'again' })

    expect(element.innerHTML).toBe('')
    expect(other.textContent).toBe('stays: 0')
  })

  it('infers the props from the component (functions, classes), or takes them explicitly', () => {
    expectTypeOf(createPreactNavigator(Counter)).toEqualTypeOf<Navigator<{ title?: string; note?: string }>>()
    expectTypeOf<NavigatorProps<ReturnType<typeof createPreactNavigator<{ id: number }>>>>().toEqualTypeOf<{
      id: number
    }>()

    class Clock extends Component<{ zone: string }> {
      render() {
        return h('p', null, this.props.zone)
      }
    }
    expectTypeOf(createPreactNavigator(Clock)).toEqualTypeOf<Navigator<{ zone: string }>>()
    // No props: mount takes none
    expectTypeOf(createPreactNavigator(() => null)).toEqualTypeOf<Navigator<Record<string, never>>>()
  })

  describe('errors: never the page', () => {
    it('a first render that throws: mariner:error says mount, ready rejects, the target shows its content again', async () => {
      const element = host('app')
      element.innerHTML = '<p>fallback</p>'
      const kept = element.firstChild
      const errors = errorsOn(document.body)
      const order: string[] = []
      element.addEventListener('mariner:error', () => order.push('mariner:error'))

      const mounted = createPreactNavigator(failing({ now: true }), { name: 'app3' }).mount(element, { title: 'x' })
      mounted.ready?.then(
        () => order.push('resolved'),
        (error: Error) => order.push(`rejected: ${error.message}`),
      )
      await settle()

      // The error first (an island relays it), then ready: nothing ever says it mounted
      expect(order).toEqual(['mariner:error', 'rejected: broken x'])
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ app: 'app3', instance: 1, phase: 'mount' })
      expect((errors[0].error as Error).message).toBe('broken x')
      expect(element.innerHTML).toBe('<p>fallback</p>')
      expect(element.firstChild).toBe(kept)
      mounted.update({ title: 'y' })
      mounted.unmount()
      expect(element.innerHTML).toBe('<p>fallback</p>')
    })

    it('a later render error: mariner:error says render, the app is unmounted and the fallback shows again', async () => {
      const fail = { now: false }
      const element = host('app')
      element.textContent = 'fallback'
      const errors = errorsOn(element)
      const mounted = createPreactNavigator(failing(fail)).mount(element, { title: 'ok' })
      expect(element.textContent).toBe('ok')

      fail.now = true
      mounted.update({ title: 'boom' })
      await settle()

      expect(errors.map(({ phase }) => phase)).toEqual(['render'])
      expect(element.textContent).toBe('fallback')
    })

    it('an effect that throws after the first commit: phase render, the fallback back', async () => {
      const element = host('app')
      element.textContent = 'fallback'
      const errors = errorsOn(element)
      function Effect() {
        useEffect(() => {
          throw new Error('effect broke')
        }, [])
        return h('p', null, 'effect')
      }
      await act(() => {
        createPreactNavigator(Effect).mount(element)
      })
      await settle()

      expect(errors.map(({ phase, error }) => [phase, (error as Error).message])).toEqual([['render', 'effect broke']])
      expect(element.textContent).toBe('fallback')
    })

    it('a state update that throws later: phase render', async () => {
      const element = host('app')
      const errors = errorsOn(element)
      function Bomb() {
        const [armed, arm] = useState(false)
        if (armed) throw new Error('clicked')
        return h('button', { onClick: () => arm(true) }, 'arm')
      }
      createPreactNavigator(Bomb).mount(element)
      await click(element)
      await settle()

      expect(errors.map(({ phase }) => phase)).toEqual(['render'])
      expect(element.innerHTML).toBe('')
    })

    it('another mount on the page keeps running when one fails', async () => {
      const broken = host('broken')
      const fine = host('fine')
      createPreactNavigator(failing({ now: true })).mount(broken)
      createPreactNavigator(Counter).mount(fine, { title: 'fine' })
      await settle()
      await click(fine)

      expect(fine.textContent).toBe('fine: 1')
    })
  })

  describe('ready: the first render is on the page', () => {
    it('resolves once mount() returned (Preact renders at once)', async () => {
      const element = host('app')
      const mounted = createPreactNavigator(Counter).mount(element, { title: 'ready' })
      expect(element.textContent).toBe('ready: 0')
      await expect(mounted.ready).resolves.toBeUndefined()
    })

    it('a failed first render is never an unhandled rejection', async () => {
      const unhandled = vi.fn()
      process.on('unhandledRejection', unhandled)
      try {
        createPreactNavigator(failing({ now: true })).mount(host('broken'))
        await settle()
        await new Promise((resolve) => setTimeout(resolve, 0))
        expect(unhandled).not.toHaveBeenCalled()
      } finally {
        process.off('unhandledRejection', unhandled)
      }
    })
  })

  describe('the release the page runs', () => {
    afterEach(() => {
      delete (globalThis as { __MARINER__?: unknown }).__MARINER__
    })

    it("puts the import map's release of the app in its measures and errors", async () => {
      Object.assign(globalThis, { __MARINER__: { releases: { 'released-preact': 'pr-7' } } })
      const element = host('app')
      createPreactNavigator(Counter, { name: 'released-preact' }).mount(element, { title: 'a' })
      expect(measures('mariner:released-preact:mount')[0].detail).toEqual({
        app: 'released-preact',
        instance: 1,
        id: 'app',
        release: 'pr-7',
      })

      const broken = host('broken')
      const brokenErrors = errorsOn(broken)
      createPreactNavigator(failing({ now: true }), { name: 'released-preact' }).mount(broken)
      await settle()
      expect(brokenErrors[0]).toMatchObject({ app: 'released-preact', instance: 2, phase: 'mount', release: 'pr-7' })
    })
  })

  describe('performance measures', () => {
    it('measures mount, each update and unmount, with the app, the instance and the element id', () => {
      const element = host('app')
      const mounted = createPreactNavigator(Counter, { name: 'timed-preact' }).mount(element, { title: 'a' })
      expect(measures('mariner:timed-preact:mount')).toHaveLength(1)
      expect(measures('mariner:timed-preact:mount')[0].detail).toEqual({ app: 'timed-preact', instance: 1, id: 'app' })

      mounted.update({ title: 'b' })
      mounted.update({ title: 'c' })
      expect(measures('mariner:timed-preact:update')).toHaveLength(2)

      mounted.unmount()
      expect(measures('mariner:timed-preact:unmount')).toHaveLength(1)
    })
  })
})
