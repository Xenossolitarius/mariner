// @vitest-environment jsdom
// Server rendering (experimental): `render` from `mariner-fe/navigator/vue/server`, `hydrate` from the browser
// entry, the HTML of one in the target of the other, as a page gets it
import { afterEach, describe, it, expect, expectTypeOf, vi } from 'vitest'
import { defineComponent, h, inject, nextTick, ref, useId, type App } from 'vue'
import type { MountErrorDetail, Navigator } from './types'
import { createVueNavigator } from './vue'
import { createVueNavigator as createServerNavigator } from './vue-server'

/** A button counting its clicks from `start`, labeled with its `title` prop */
const Counter = defineComponent({
  props: { title: { type: String, default: 'untitled' }, start: { type: Number, default: 0 } },
  setup(props) {
    const count = ref(props.start)
    return () => h('button', { onClick: () => count.value++ }, `${props.title}: ${count.value}`)
  },
})

/** A label and its input, tied by `useId` */
const Field = defineComponent({
  setup() {
    const id = useId()
    return () => h('p', [h('label', { for: id }, 'Port'), h('input', { id })])
  },
})

const host = (html: string) => {
  const element = document.createElement('div')
  element.id = 'island'
  element.innerHTML = html
  document.body.append(element)
  return element
}

const errorsOn = (element: HTMLElement) => {
  const details: MountErrorDetail[] = []
  element.addEventListener('mariner:error', (event) => {
    const { detail } = event
    if (detail.phase !== 'lighthouse' && detail.phase !== 'helm') details.push(detail)
  })
  return details
}

const measures = (name: string) => performance.getEntriesByName(name, 'measure') as PerformanceMeasure[]

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  performance.clearMeasures()
})

describe('createVueNavigator: render (server entry) and hydrate', () => {
  it('render resolves to the HTML; hydrate adopts those nodes, and the app is interactive', async () => {
    const server = createServerNavigator(Counter)
    const { html } = await server.render!({ title: 'Rope', start: 2 })
    expect(html).toBe('<button>Rope: 2</button>')

    const element = host(html)
    const button = element.querySelector('button')!
    const errors = errorsOn(element)
    const mounted = createVueNavigator(Counter, { name: 'catalog' }).hydrate!(element, { title: 'Rope', start: 2 })

    // The server's node, not a new one
    expect(element.querySelector('button')).toBe(button)
    expect(button.isConnected).toBe(true)
    button.click()
    await nextTick()
    expect(button.textContent).toBe('Rope: 3')
    expect(errors).toEqual([])
    expect(measures('mariner:catalog:hydrate')).toHaveLength(1)
    expect(measures('mariner:catalog:mount')).toHaveLength(0)

    mounted.update({ title: 'Chain', start: 2 })
    await nextTick()
    expect(button.textContent).toBe('Chain: 3')
    mounted.unmount()
    expect(element.innerHTML).toBe('')
  })

  it("useId with the island's id in the app's prefix: hydrate finds the ids render gave", async () => {
    // `host` gives the target the id `island`, as the renderer gives render its island's id
    const { html } = await createServerNavigator(Field).render!(undefined, { id: 'island' })
    expect(html).toBe('<p><label for="v-island-0">Port</label><input id="v-island-0"></p>')
    const element = host(html)
    const errors = errorsOn(element)
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    createVueNavigator(Field).hydrate!(element)
    expect(errors).toEqual([])
    expect(warned).not.toHaveBeenCalled()
  })

  it("without the island's id, render gives other ids than hydrating an island with an id finds: a mismatch", async () => {
    const { html } = await createServerNavigator(Field).render!()
    expect(html).toContain('id="v-0"')
    const element = host(html)
    const errors = errorsOn(element)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    createVueNavigator(Field).hydrate!(element)
    expect(errors.map(({ phase, info }) => [phase, info])).toContainEqual(['hydrate', 'mismatch'])
  })

  it("two instances on a page give other ids: each adds its target's id after the app's own prefix", () => {
    const navigator = createVueNavigator(Field, {
      setup: (app) => {
        app.config.idPrefix = 'tides'
      },
    })
    const [first, second, plain] = [host(''), host(''), host('')]
    first.id = 'one'
    second.id = 'two'
    plain.removeAttribute('id')
    for (const element of [first, second, plain]) navigator.mount(element)
    expect([first, second, plain].map((element) => element.querySelector('input')!.id)).toEqual([
      'tides-one-0',
      'tides-two-0',
      'tides-0',
    ])
  })

  it('the server entry mounts and hydrates as the browser one does: a drop-in for a server build', async () => {
    const navigator = createServerNavigator(Counter)
    expect(Object.keys(navigator).sort()).toEqual(['hydrate', 'mount', 'render'])
    expect(Object.keys(createVueNavigator(Counter)).sort()).toEqual(['hydrate', 'mount'])
    expectTypeOf(createServerNavigator(Counter)).toEqualTypeOf(createVueNavigator(Counter))
    expectTypeOf(createServerNavigator<{ id: number }>(Counter)).toEqualTypeOf<Navigator<{ id: number }>>()

    const element = host('')
    navigator.mount(element, { title: 'Hull' })
    expect(element.innerHTML).toBe('<button>Hull: 0</button>')
  })

  it('setup runs on each render, so every request gets its own plugins and state; the app is named', async () => {
    const apps: App[] = []
    const Named = defineComponent({
      setup: () => {
        const app = inject<string | null>(Symbol.for('mariner.app'))
        const store = inject<{ n: number }>('store')!
        store.n++
        return () => h('p', `${app} ${store.n}`)
      },
    })
    const navigator = createServerNavigator(Named, {
      name: 'catalog',
      setup: (app) => {
        apps.push(app)
        app.provide('store', { n: 0 })
      },
    })
    expect((await navigator.render!()).html).toBe('<p>catalog 1</p>')
    expect((await navigator.render!()).html).toBe('<p>catalog 1</p>')
    expect(apps).toHaveLength(2)
    expect(apps[0]).not.toBe(apps[1])
  })

  it('waits for async setup (Suspense) before it resolves', async () => {
    const Async = defineComponent({
      async setup() {
        await new Promise((resolve) => setTimeout(resolve, 5))
        return () => h('p', 'loaded')
      },
    })
    const Root = defineComponent({ setup: () => () => h('div', [h(Async)]) })
    expect((await createServerNavigator(Root).render!()).html).toBe('<div><p>loaded</p></div>')
  })

  it('render rejects with the app’s error, one Vue would only log, and calls the app’s own errorHandler', async () => {
    const own = vi.fn()
    const Broken = defineComponent({
      setup: () => () => {
        throw new Error('no rope')
      },
    })
    const navigator = createServerNavigator(Broken, { setup: (app) => (app.config.errorHandler = own) })
    await expect(navigator.render!()).rejects.toThrow('no rope')
    expect(own).toHaveBeenCalledOnce()
    await expect(createServerNavigator(Broken).render!()).rejects.toThrow('no rope')
  })

  it('render rejects once its signal aborted, before or while it renders', async () => {
    const controller = new AbortController()
    controller.abort(new Error('gone'))
    await expect(createServerNavigator(Counter).render!({}, { signal: controller.signal })).rejects.toThrow('gone')

    // An async setup that waits until the test lets it go: the abort does not wait for it
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    const Slow = defineComponent({
      async setup() {
        await gate
        return () => h('p', 'late')
      },
    })
    const later = new AbortController()
    const rendering = createServerNavigator(Slow).render!({}, { signal: later.signal })
    later.abort(new Error('timed out'))
    await expect(rendering).rejects.toThrow('timed out')
    release()
  })

  it('a mismatch is a mariner:error (hydrate, mismatch): Vue fixes it, the app runs, the warning still goes out', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const element = host('<button>Rope: 9</button>')
    const errors = errorsOn(element)
    createVueNavigator(Counter).hydrate!(element, { title: 'Rope' })

    expect(errors).toHaveLength(1)
    expect(errors[0]).toMatchObject({ app: 'navigator', phase: 'hydrate', info: 'mismatch' })
    expect((errors[0].error as Error).message).toMatch(/^Hydration text content mismatch/)
    expect(warn.mock.calls[0][0]).toMatch(/^\[Vue warn\]: Hydration text content mismatch/)
    expect(element.textContent).toBe('Rope: 0')
    element.querySelector('button')!.click()
    await nextTick()
    expect(element.textContent).toBe('Rope: 1')
  })

  it("a mismatch goes to the app's own warnHandler", () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const handler = vi.fn()
    const element = host('<button>Rope: 9</button>')
    createVueNavigator(Counter, { setup: (app) => (app.config.warnHandler = handler) }).hydrate!(element, {
      title: 'Rope',
    })
    expect(handler.mock.calls[0][0]).toMatch(/^Hydration text content mismatch/)
  })

  it('a failed hydration: mariner:error says hydrate, the target gets the exact server HTML back', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const Broken = defineComponent({
      setup: () => () => {
        throw new Error('capsized')
      },
    })
    const html = '<section class="card"><h2>Rough seas</h2><p>waves: 3</p></section>'
    const element = host(html)
    const errors = errorsOn(element)
    const mounted = createVueNavigator(Broken, { name: 'chaos' }).hydrate!(element)

    expect(errors.map(({ phase }) => phase)).toEqual(['hydrate'])
    expect((errors[0].error as Error).message).toBe('capsized')
    expect(element.innerHTML).toBe(html)
    expect(measures('mariner:chaos:hydrate')).toHaveLength(0)
    mounted.update({})
    mounted.unmount()
    expect(element.innerHTML).toBe(html)
  })
})
