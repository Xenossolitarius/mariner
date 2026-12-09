// @vitest-environment jsdom
import { afterEach, describe, it, expect, expectTypeOf, vi } from 'vitest'
import { defineComponent, h, inject, nextTick, ref, type App, type DefineComponent } from 'vue'
import { createPinia, defineStore } from 'pinia'
import { createRouter, createWebHistory, RouterView, useRoute } from 'vue-router'
import type { AnyProps, MountedNavigator, Navigator, MountErrorDetail, NavigatorProps } from './types'
import { createVueNavigator } from './vue'

/** A button counting its clicks, labeled with its `title` prop */
const Counter = defineComponent({
  props: { title: { type: String, default: 'untitled' }, note: String },
  setup(props) {
    const count = ref(0)
    return () =>
      h(
        'button',
        { onClick: () => count.value++ },
        `${props.title}: ${count.value}${props.note ? ` (${props.note})` : ''}`,
      )
  },
})

const host = (id: string) => {
  const element = document.createElement('div')
  element.id = id
  document.body.append(element)
  return element
}

const click = async (element: Element) => {
  element.querySelector('button')!.click()
  await nextTick()
}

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
  defineComponent({
    props: { title: String },
    setup: (props) => () => {
      if (fail.now) throw new Error(`broken ${props.title ?? ''}`)
      return h('p', props.title)
    },
  })

const measures = (name: string) => performance.getEntriesByName(name, 'measure') as PerformanceMeasure[]

describe('createVueNavigator', () => {
  it('mounts into the element a CSS selector matches, with the props', () => {
    host('app')
    createVueNavigator(Counter).mount('#app', { title: 'Hi' })

    expect(document.querySelector('#app')!.textContent).toBe('Hi: 0')
  })

  it('mounts into an element passed as it is', () => {
    const element = host('app')
    createVueNavigator(Counter).mount(element)

    expect(element.textContent).toBe('untitled: 0')
  })

  it('throws naming the selector when no element matches', () => {
    expect(() => createVueNavigator(Counter).mount('#missing')).toThrow(
      'mariner: no element matches the mount target "#missing"',
    )
  })

  it('mounts several instances at once, each its own app with its own state', async () => {
    const first = host('first')
    const second = host('second')
    const setup = vi.fn()
    const navigator = createVueNavigator(Counter, { setup })

    navigator.mount(first, { title: 'one' })
    navigator.mount(second, { title: 'two' })
    await click(first)
    await click(first)
    await click(second)

    expect(first.textContent).toBe('one: 2')
    expect(second.textContent).toBe('two: 1')
    expect(setup).toHaveBeenCalledTimes(2)
    expect(setup.mock.calls[0][0]).not.toBe(setup.mock.calls[1][0])
  })

  it('update re-renders with the new props and keeps the state', async () => {
    const element = host('app')
    const mounted = createVueNavigator(Counter).mount(element, { title: 'before' })
    await click(element)
    const button = element.querySelector('button')

    mounted.update({ title: 'after' })
    await nextTick()

    expect(element.textContent).toBe('after: 1')
    // The same element: patched, not mounted again
    expect(element.querySelector('button')).toBe(button)
  })

  it('update replaces the props as a whole: a key left out is gone', async () => {
    const element = host('app')
    const mounted = createVueNavigator(Counter).mount(element, { title: 'Hi', note: 'new' })
    expect(element.textContent).toBe('Hi: 0 (new)')

    mounted.update({ note: 'kept' })
    await nextTick()
    expect(element.textContent).toBe('untitled: 0 (kept)')
  })

  it('unmount removes the app; unmount and update after it do nothing', async () => {
    const element = host('app')
    const other = host('other')
    const navigator = createVueNavigator(Counter)
    const mounted = navigator.mount(element, { title: 'gone' })
    navigator.mount(other, { title: 'stays' })

    mounted.unmount()
    mounted.unmount()
    mounted.update({ title: 'again' })
    await nextTick()

    expect(element.innerHTML).toBe('')
    expect(other.textContent).toBe('stays: 0')
  })

  it('setup runs on each app before it mounts (plugins, provide)', () => {
    const element = host('app')
    const Reader = defineComponent({ setup: () => () => h('p', inject<string>('greeting')) })
    createVueNavigator(Reader, { setup: (app: App) => app.provide('greeting', 'provided') }).mount(element)

    expect(element.textContent).toBe('provided')
  })

  it("infers the props from the component, or takes them explicitly; mount returns the instance's handle", () => {
    type Inferred = NavigatorProps<ReturnType<typeof createVueNavigator<never, typeof Counter>>>
    expectTypeOf<Inferred>().toHaveProperty('title').toEqualTypeOf<string | undefined>()
    expectTypeOf<Inferred>().toHaveProperty('note').toEqualTypeOf<string | undefined>()
    // Vue's own props (class, style, key, ref) are not the navigator's; every prop here is optional
    expectTypeOf<Inferred>().not.toHaveProperty('class')
    expectTypeOf<Record<string, never>>().toExtend<Inferred>()

    const explicit = createVueNavigator<{ title?: string }>(Counter)
    expectTypeOf(explicit).toEqualTypeOf<Navigator<{ title?: string }>>()
    expectTypeOf(explicit.mount).returns.toEqualTypeOf<MountedNavigator<{ title?: string }>>()

    // A component TypeScript cannot see (a `.vue` file under a `declare module '*.vue'` shim)
    const untyped = createVueNavigator(Counter as never as ReturnType<typeof JSON.parse>)
    expectTypeOf(untyped).toEqualTypeOf<Navigator<AnyProps>>()
    // The shim Vue's templates write: `DefineComponent<{}, {}, any>`, whose `$props` is `any`
    // oxlint-disable-next-line typescript/no-explicit-any
    const shimmed = createVueNavigator(Counter as never as DefineComponent<{}, {}, any>)
    expectTypeOf(shimmed).toEqualTypeOf<Navigator<AnyProps>>()
  })

  describe('errors: never the page', () => {
    it('a first render that throws: the target shows its content again, mariner:error says mount', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const element = host('app')
      element.innerHTML = '<p>fallback</p>'
      const kept = element.firstChild
      const errors = errorsOn(document.body)

      const mounted = createVueNavigator(failing({ now: true }), { name: 'app1' }).mount(element, { title: 'x' })

      expect(element.innerHTML).toBe('<p>fallback</p>')
      expect(element.firstChild).toBe(kept)
      expect(errors).toHaveLength(1)
      expect(errors[0]).toMatchObject({ app: 'app1', instance: 1, phase: 'mount' })
      expect((errors[0].error as Error).message).toBe('broken x')
      expect(errors[0].info).toEqual(expect.any(String))
      expect(console.error).toHaveBeenCalledWith(expect.stringContaining('[mariner] app1:'), errors[0].error)
      // Failed: update and unmount leave the fallback alone
      mounted.update({ title: 'y' })
      mounted.unmount()
      expect(element.innerHTML).toBe('<p>fallback</p>')
    })

    it('setup that throws fails the mount the same way', () => {
      const element = host('app')
      element.textContent = 'fallback'
      const errors = errorsOn(element)

      createVueNavigator(Counter, {
        setup: () => {
          throw new Error('no plugin')
        },
      }).mount(element)

      expect(element.textContent).toBe('fallback')
      expect(errors.map(({ phase }) => phase)).toEqual(['mount'])
      expect((errors[0].error as Error).message).toBe('no plugin')
    })

    it("a later render error is reported as render, the app keeps running, and the app's own errorHandler still runs", async () => {
      const fail = { now: false }
      const own = vi.fn()
      const element = host('app')
      const errors = errorsOn(element)
      const mounted = createVueNavigator(failing(fail), {
        name: 'app1',
        setup: (app) => {
          app.config.errorHandler = own
        },
      }).mount(element, { title: 'ok' })
      expect(element.textContent).toBe('ok')

      fail.now = true
      mounted.update({ title: 'boom' })
      await nextTick()

      expect(errors.map(({ phase }) => phase)).toEqual(['render'])
      expect(own).toHaveBeenCalledWith(errors[0].error, expect.anything(), expect.any(String))
      fail.now = false
      mounted.update({ title: 'again' })
      await nextTick()
      expect(element.textContent).toBe('again')
    })

    it('names the app after the <mariner-island> it mounts in, else navigator; counts the instances', () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      const island = document.createElement('mariner-island')
      island.setAttribute('name', 'from-island')
      document.body.append(island)
      const plain = host('plain')
      const errors = errorsOn(document.body)
      const navigator = createVueNavigator(failing({ now: true }))

      navigator.mount(island)
      navigator.mount(plain)
      navigator.mount(plain)

      expect(errors.map(({ app }) => app)).toEqual(['from-island', 'navigator', 'navigator'])
      // Counted per app on the page: each mount of it is the next number
      expect(errors[0].instance).toBe(1)
      expect(errors[2].instance).toBe(errors[1].instance + 1)
    })
  })

  describe('performance measures', () => {
    it('measures mount, update (until Vue rendered: one per tick) and unmount, with the app, the instance and the element id', async () => {
      const element = host('app')
      const mounted = createVueNavigator(Counter, { name: 'timed-vue' }).mount(element, { title: 'a' })
      expect(measures('mariner:timed-vue:mount')).toHaveLength(1)
      expect(measures('mariner:timed-vue:mount')[0].detail).toEqual({ app: 'timed-vue', instance: 1, id: 'app' })

      mounted.update({ title: 'b' })
      mounted.update({ title: 'c' })
      expect(measures('mariner:timed-vue:update')).toHaveLength(0)
      await nextTick()
      expect(measures('mariner:timed-vue:update')).toHaveLength(1)

      mounted.unmount()
      expect(measures('mariner:timed-vue:unmount')).toHaveLength(1)

      // An element without an id: none in the detail
      createVueNavigator(Counter, { name: 'timed-vue' }).mount(document.createElement('div'), { title: 'x' }).unmount()
      expect(measures('mariner:timed-vue:mount')[1].detail).toEqual({ app: 'timed-vue', instance: 2 })
    })

    it("names the release the page's import map gives the app (window.__MARINER__), and none without one", () => {
      Object.assign(globalThis, { __MARINER__: { releases: { 'released-vue': 'canary-2' } } })
      try {
        createVueNavigator(Counter, { name: 'released-vue' }).mount(host('released'), { title: 'a' })
        createVueNavigator(Counter, { name: 'unreleased-vue' }).mount(host('unreleased'), { title: 'a' })
        expect(measures('mariner:released-vue:mount')[0].detail).toEqual({
          app: 'released-vue',
          instance: 1,
          id: 'released',
          release: 'canary-2',
        })
        expect(measures('mariner:unreleased-vue:mount')[0].detail).toEqual({
          app: 'unreleased-vue',
          instance: 1,
          id: 'unreleased',
        })
      } finally {
        delete (globalThis as { __MARINER__?: unknown }).__MARINER__
      }
    })

    it('without performance it mounts all the same', () => {
      vi.stubGlobal('performance', undefined)
      try {
        const element = host('app')
        createVueNavigator(Counter, { name: 'no-timeline' }).mount(element, { title: 'still' }).unmount()
        expect(element.innerHTML).toBe('')
      } finally {
        vi.unstubAllGlobals()
      }
    })
  })
})

describe('hydrate: a router and a pinia (server rendering, experimental)', () => {
  const Item = defineComponent(() => {
    const route = useRoute()
    return () => h('p', `item ${String(route.params.id)}`)
  })
  /** A router whose route's component loads (as a lazy route does): its first navigation ends a task later */
  const routerAt = (path: string) => {
    window.history.replaceState(null, '', path)
    return createRouter({
      history: createWebHistory(),
      routes: [{ path: '/items/:id', component: () => new Promise((resolve) => setTimeout(() => resolve(Item))) }],
    })
  }
  const hydrateMeasures = (app: string) => performance.getEntriesByName(`mariner:${app}:hydrate`, 'measure')

  it("waits for the app's router before it hydrates: no mismatch, ready and the measure then", async () => {
    const router = routerAt('/items/2')
    const element = host('routed')
    element.innerHTML = '<p>item 2</p>'
    const server = element.firstChild
    const errors = errorsOn(element)
    const warn = vi.spyOn(console, 'warn')

    const mounted = createVueNavigator(() => h(RouterView), {
      name: 'routed',
      setup: (app: App) => app.use(router),
    }).hydrate!(element)
    expect(mounted.ready).toBeInstanceOf(Promise)
    expect(hydrateMeasures('routed')).toHaveLength(0)
    await mounted.ready

    expect(element.innerHTML).toBe('<p>item 2</p>')
    expect(element.firstChild).toBe(server)
    expect(hydrateMeasures('routed')).toHaveLength(1)
    expect(errors).toEqual([])
    expect(warn).not.toHaveBeenCalled()
    mounted.unmount()
    window.history.replaceState(null, '', '/')
  })

  it('an unmount while the router gets ready: it never mounts, ready resolves; a mount waits for nothing', async () => {
    const router = routerAt('/items/3')
    const element = host('early')
    element.innerHTML = '<p>item 3</p>'
    const navigator = createVueNavigator(() => h(RouterView), { name: 'early', setup: (app: App) => app.use(router) })
    const mounted = navigator.hydrate!(element)
    mounted.unmount()
    await mounted.ready
    expect(hydrateMeasures('early')).toHaveLength(0)
    expect(element.innerHTML).toBe('<p>item 3</p>')

    expect(createVueNavigator(Counter).mount(host('plain')).ready).toBeUndefined()
    window.history.replaceState(null, '', '/')
  })

  it('gives the pinia the stores the page embedded that it does not hold yet, never one it holds', async () => {
    const script = document.createElement('script')
    script.type = 'application/json'
    script.setAttribute('data-mariner', 'pinia')
    script.setAttribute('data-app', 'cart')
    script.textContent = JSON.stringify({ cart: { items: ['x'] }, other: { on: true } })
    document.head.append(script)
    const useCart = defineStore('cart', { state: () => ({ items: [] as string[] }) })
    const Cart = defineComponent(() => {
      const cart = useCart()
      return () => h('p', cart.items.join(','))
    })
    const pinia = createPinia()
    const navigator = createVueNavigator(Cart, { name: 'cart', setup: (app: App) => app.use(pinia) })
    const warn = vi.spyOn(console, 'warn')

    const first = host('cart-1')
    first.innerHTML = '<p>x</p>'
    navigator.hydrate!(first)
    expect(pinia.state.value).toEqual({ cart: { items: ['x'] }, other: { on: true } })
    expect(warn).not.toHaveBeenCalled()

    // The app's second island on the same pinia: its stores as they are now, not the page's again
    useCart(pinia).items.push('y')
    const second = host('cart-2')
    second.innerHTML = '<p>x,y</p>'
    navigator.hydrate!(second)
    await nextTick()
    expect(second.innerHTML).toBe('<p>x,y</p>')
    expect(warn).not.toHaveBeenCalled()
    script.remove()
  })
})
