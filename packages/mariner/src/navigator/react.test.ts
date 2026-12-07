// @vitest-environment jsdom
import { afterEach, beforeAll, describe, it, expect, expectTypeOf, vi } from 'vitest'
import { act, Component, createElement, memo, useState } from 'react'
import type { MountedNavigator, Navigator, MountErrorDetail, NavigatorProps } from './types'
import { createReactNavigator } from './react'

/** A button counting its clicks, labeled with its `title` prop */
function Counter({ title = 'untitled', note }: { title?: string; note?: string }) {
  const [count, setCount] = useState(0)
  return createElement(
    'button',
    { onClick: () => setCount((value) => value + 1) },
    `${title}: ${count}${note ? ` (${note})` : ''}`,
  )
}

const host = (id: string) => {
  const element = document.createElement('div')
  element.id = id
  document.body.append(element)
  return element
}

const click = (element: Element) =>
  act(async () => {
    element.querySelector('button')!.click()
  })

beforeAll(() => {
  // Tells React that act() flushes its updates
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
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
    return createElement('p', null, title)
  }

/** Lets the microtask that puts the fallback back run */
const settle = () => act(async () => {})

const measures = (name: string) => performance.getEntriesByName(name, 'measure') as PerformanceMeasure[]

describe('createReactNavigator', () => {
  it('mounts into the element a CSS selector matches (a selector, not an element id), with the props', async () => {
    host('app')
    await act(async () => {
      createReactNavigator(Counter).mount('#app', { title: 'Hi' })
    })

    expect(document.querySelector('#app')!.textContent).toBe('Hi: 0')
  })

  it('mounts into an element passed as it is', async () => {
    const element = host('app')
    await act(async () => {
      createReactNavigator(Counter).mount(element)
    })

    expect(element.textContent).toBe('untitled: 0')
  })

  it('throws naming the selector when no element matches', () => {
    expect(() => createReactNavigator(Counter).mount('app')).toThrow(
      'mariner: no element matches the mount target "app"',
    )
  })

  it('mounts several instances at once, each its own root with its own state', async () => {
    const first = host('first')
    const second = host('second')
    const navigator = createReactNavigator(Counter)

    await act(async () => {
      navigator.mount(first, { title: 'one' })
      navigator.mount(second, { title: 'two' })
    })
    await click(first)
    await click(first)
    await click(second)

    expect(first.textContent).toBe('one: 2')
    expect(second.textContent).toBe('two: 1')
  })

  it('update renders the new props and keeps the state', async () => {
    const element = host('app')
    let mounted!: MountedNavigator<{ title?: string }>
    await act(async () => {
      mounted = createReactNavigator(Counter).mount(element, { title: 'before' })
    })
    await click(element)
    const button = element.querySelector('button')

    await act(async () => mounted.update({ title: 'after' }))

    expect(element.textContent).toBe('after: 1')
    expect(element.querySelector('button')).toBe(button)
  })

  it('update replaces the props as a whole: a key left out is gone', async () => {
    const element = host('app')
    let mounted!: MountedNavigator<{ title?: string; note?: string }>
    await act(async () => {
      mounted = createReactNavigator(Counter).mount(element, { title: 'Hi', note: 'new' })
    })

    await act(async () => mounted.update({ note: 'kept' }))
    expect(element.textContent).toBe('untitled: 0 (kept)')
  })

  it('unmount removes the root; unmount and update after it do nothing', async () => {
    const element = host('app')
    const other = host('other')
    const navigator = createReactNavigator(Counter)
    let mounted!: MountedNavigator<{ title?: string }>
    await act(async () => {
      mounted = navigator.mount(element, { title: 'gone' })
      navigator.mount(other, { title: 'stays' })
    })

    await act(async () => {
      mounted.unmount()
      mounted.unmount()
      mounted.update({ title: 'again' })
    })

    expect(element.innerHTML).toBe('')
    expect(other.textContent).toBe('stays: 0')
  })

  it('infers the props from the component (functions, classes, memo), or takes them explicitly', () => {
    expectTypeOf(createReactNavigator(Counter)).toEqualTypeOf<Navigator<{ title?: string; note?: string }>>()
    expectTypeOf<NavigatorProps<ReturnType<typeof createReactNavigator<{ id: number }>>>>().toEqualTypeOf<{
      id: number
    }>()

    class Clock extends Component<{ zone: string }> {
      render() {
        return this.props.zone
      }
    }
    expectTypeOf(createReactNavigator(Clock)).toEqualTypeOf<Navigator<{ zone: string }>>()
    expectTypeOf(createReactNavigator(memo(Counter))).toEqualTypeOf<Navigator<{ title?: string; note?: string }>>()
    // No props: mount takes none
    expectTypeOf(createReactNavigator(() => null)).toEqualTypeOf<Navigator<Record<string, never>>>()
  })

  describe('errors: never the page', () => {
    it('a first render that throws: mariner:error says mount, ready rejects, the target shows its content again', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const element = host('app')
      element.innerHTML = '<p>fallback</p>'
      const kept = element.firstChild
      const errors = errorsOn(document.body)
      const order: string[] = []
      element.addEventListener('mariner:error', () => order.push('mariner:error'))

      let mounted!: MountedNavigator<{ title?: string }>
      await act(async () => {
        mounted = createReactNavigator(failing({ now: true }), { name: 'app3' }).mount(element, { title: 'x' })
        // React has not rendered yet: nothing failed so far
        expect(errors).toHaveLength(0)
        mounted.ready?.then(
          () => order.push('resolved'),
          (error: Error) => order.push(`rejected: ${error.message}`),
        )
      })
      await settle()

      // The error first (an island relays it), then ready: nothing ever says it mounted
      expect(order).toEqual(['mariner:error', 'rejected: broken x'])
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ app: 'app3', instance: 1, phase: 'mount' })
      expect((errors[0].error as Error).message).toBe('broken x')
      expect(errors[0].info).toContain('Failing')
      expect(element.innerHTML).toBe('<p>fallback</p>')
      expect(element.firstChild).toBe(kept)
      await act(async () => {
        mounted.update({ title: 'y' })
        mounted.unmount()
      })
      expect(element.innerHTML).toBe('<p>fallback</p>')
    })

    it('a later render error: mariner:error says render, the app is unmounted and the fallback shows again', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const fail = { now: false }
      const element = host('app')
      element.textContent = 'fallback'
      const errors = errorsOn(element)
      let mounted!: MountedNavigator<{ title?: string }>
      await act(async () => {
        mounted = createReactNavigator(failing(fail)).mount(element, { title: 'ok' })
      })
      expect(element.textContent).toBe('ok')

      fail.now = true
      await act(async () => mounted.update({ title: 'boom' }))
      await settle()

      expect(errors.map(({ phase }) => phase)).toEqual(['render'])
      expect(element.textContent).toBe('fallback')
    })

    it('another root on the page keeps running when one fails', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const broken = host('broken')
      const fine = host('fine')
      await act(async () => {
        createReactNavigator(failing({ now: true })).mount(broken)
        createReactNavigator(Counter).mount(fine, { title: 'fine' })
      })
      await settle()
      await click(fine)

      expect(fine.textContent).toBe('fine: 1')
    })
  })

  describe('ready: the first render is on the page', () => {
    it('resolves at the first commit, after mount() returned', async () => {
      const element = host('app')
      let committed = false
      let mounted!: MountedNavigator<{ title?: string }>
      await act(async () => {
        mounted = createReactNavigator(Counter).mount(element, { title: 'ready' })
        void mounted.ready?.then(() => (committed = element.textContent === 'ready: 0'))
        expect(element.textContent).toBe('')
      })
      await mounted.ready
      expect(committed).toBe(true)
    })

    it('resolves when unmounted before the first commit, and is never an unhandled rejection', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const unhandled = vi.fn()
      process.on('unhandledRejection', unhandled)
      try {
        const element = host('app')
        const early = createReactNavigator(Counter).mount(element)
        early.unmount()
        await expect(early.ready).resolves.toBeUndefined()

        // Nobody awaits this one's ready: its rejection is handled all the same
        await act(async () => {
          createReactNavigator(failing({ now: true })).mount(host('broken'))
        })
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
      vi.spyOn(console, 'error').mockImplementation(() => {})
      Object.assign(globalThis, { __MARINER__: { releases: { 'released-react': 'pr-7' } } })
      const element = host('app')
      const errors = errorsOn(element)
      await act(async () => {
        createReactNavigator(Counter, { name: 'released-react' }).mount(element, { title: 'a' })
      })
      expect(measures('mariner:released-react:mount')[0].detail).toEqual({
        app: 'released-react',
        instance: 1,
        id: 'app',
        release: 'pr-7',
      })

      const broken = host('broken')
      const brokenErrors = errorsOn(broken)
      await act(async () => {
        createReactNavigator(failing({ now: true }), { name: 'released-react' }).mount(broken)
      })
      await settle()
      expect(brokenErrors[0]).toMatchObject({ app: 'released-react', instance: 2, phase: 'mount', release: 'pr-7' })
      expect(errors).toEqual([])
    })
  })

  describe('performance measures', () => {
    it('measures mount and update until React committed, and unmount, with the app, the instance and the element id', async () => {
      const element = host('app')
      let mounted!: MountedNavigator<{ title?: string }>
      await act(async () => {
        mounted = createReactNavigator(Counter, { name: 'timed-react' }).mount(element, { title: 'a' })
        // Not committed yet
        expect(measures('mariner:timed-react:mount')).toHaveLength(0)
      })
      expect(measures('mariner:timed-react:mount')).toHaveLength(1)
      expect(measures('mariner:timed-react:mount')[0].detail).toEqual({ app: 'timed-react', instance: 1, id: 'app' })

      await act(async () => {
        mounted.update({ title: 'b' })
        mounted.update({ title: 'c' })
      })
      expect(measures('mariner:timed-react:update')).toHaveLength(1)

      await act(async () => mounted.unmount())
      expect(measures('mariner:timed-react:unmount')).toHaveLength(1)
    })
  })
})
