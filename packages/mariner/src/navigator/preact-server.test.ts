// @vitest-environment jsdom
// Server rendering (experimental): `render` from `mariner-fe/navigator/preact/server`, `hydrate` from the browser
// entry, the HTML of one in the target of the other, as a page gets it
import { afterEach, describe, it, expect, expectTypeOf, vi } from 'vitest'
import { h, options } from 'preact'
import { useContext, useId, useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { createPreactNavigator } from './preact'
import { AppContext } from './preact-app'
import { createPreactNavigator as createServerNavigator } from './preact-server'
import type { MountErrorDetail, Navigator } from './types'

/** A button counting its clicks from `start`, labeled with its `title` prop */
function Counter({ title = 'untitled', start = 0 }: { title?: string; start?: number }) {
  const [count, setCount] = useState(start)
  return h('button', { onClick: () => setCount((value) => value + 1) }, `${title}: ${count}`)
}

/** A label and its input, tied by `useId` */
function Field({ label = 'Port' }: { label?: string }) {
  const id = useId()
  return h('p', null, h('label', { for: id }, label), h('input', { id }))
}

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

/** Lets the microtask that puts the fallback back run, and Preact's queued renders */
const settle = () => act(async () => {})

const measures = (name: string) => performance.getEntriesByName(name, 'measure') as PerformanceMeasure[]

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  performance.clearMeasures()
})

describe('createPreactNavigator: render (server entry) and hydrate', () => {
  it('render resolves to the HTML; hydrate adopts those nodes, ready settles, the app is interactive', async () => {
    const { html } = await createServerNavigator(Counter).render!({ title: 'Rope', start: 2 })
    expect(html).toBe('<button>Rope: 2</button>')

    const element = host(html)
    const button = element.querySelector('button')!
    const errors = errorsOn(element)
    const mounted = createPreactNavigator(Counter, { name: 'orders' }).hydrate!(element, { title: 'Rope', start: 2 })
    await expect(mounted.ready).resolves.toBeUndefined()

    expect(element.querySelector('button')).toBe(button)
    await act(() => button.click())
    expect(button.textContent).toBe('Rope: 3')
    expect(errors).toEqual([])
    expect(measures('mariner:orders:hydrate')).toHaveLength(1)
    expect(measures('mariner:orders:mount')).toHaveLength(0)

    mounted.update({ title: 'Chain', start: 2 })
    expect(button.textContent).toBe('Chain: 3')
    mounted.unmount()
    expect(element.innerHTML).toBe('')
  })

  it('the server entry mounts and hydrates as the browser one does: a drop-in for a server build', () => {
    const navigator = createServerNavigator(Counter)
    expect(Object.keys(navigator).sort()).toEqual(['hydrate', 'mount', 'render'])
    expect(Object.keys(createPreactNavigator(Counter)).sort()).toEqual(['hydrate', 'mount'])
    expectTypeOf(createServerNavigator(Counter)).toEqualTypeOf(createPreactNavigator(Counter))
    expectTypeOf(createServerNavigator<{ id: number }>(() => null)).toEqualTypeOf<Navigator<{ id: number }>>()

    const element = host('')
    navigator.mount(element, { title: 'Hull' })
    expect(element.textContent).toBe('Hull: 0')
  })

  it("useId with the island's id: hydrate finds the ids render gave, no mismatch", async () => {
    // `host` gives the target the id `island`, as the renderer gives render its island's id
    const { html } = await createServerNavigator(Field).render!(undefined, { id: 'island' })
    expect(html).toBe('<p><label for="P-island-0">Port</label><input id="P-island-0"/></p>')
    const element = host(html)
    const input = element.querySelector('input')!
    const errors = errorsOn(element)
    createPreactNavigator(Field).hydrate!(element)

    expect(errors).toEqual([])
    expect(element.querySelector('input')).toBe(input)
    // Preact keeps the server's attributes: the ids hydrating gave are the same, as a later render shows
    await act(() => {})
    expect(input.id).toBe('P-island-0')
  })

  it("two instances on a page give other ids: each counts from its target's id, Preact's own without one", () => {
    const navigator = createPreactNavigator(Field)
    const [first, second, plain] = [host(''), host(''), host('')]
    first.id = 'one'
    second.id = 'two'
    plain.removeAttribute('id')
    for (const element of [first, second, plain]) navigator.mount(element)
    const ids = [first, second, plain].map((element) => element.querySelector('input')!.id)
    expect(ids).toEqual(['P-one-0', 'P-two-0', 'P0-0'])
  })

  it('names the app in the tree it renders, as in the browser, never hydrating on the server', async () => {
    function Named() {
      const mount = useContext(AppContext)
      return h('p', null, `app ${mount.app} ${mount.hydrating}`)
    }
    expect((await createServerNavigator(Named, { name: 'orders' }).render!()).html).toBe('<p>app orders false</p>')
    expect((await createServerNavigator(Named).render!()).html).toBe('<p>app null false</p>')

    const element = host('<p>app orders false</p>')
    let seen = ''
    function Hydrated() {
      const mount = useContext(AppContext)
      seen ||= `${mount.app} ${mount.hydrating}`
      return h('p', null, 'app orders false')
    }
    createPreactNavigator(Hydrated, { name: 'orders' }).hydrate!(element)
    expect(seen).toBe('orders true')
  })

  it('waits for what suspends: the HTML has what it renders once its promise resolved, which hydrates', async () => {
    let port: string | undefined
    const loading = new Promise<void>((resolve) =>
      setTimeout(() => {
        port = 'Valletta'
        resolve()
      }, 5),
    )
    function Port() {
      if (!port) throw loading
      return h('p', null, port)
    }
    const { html } = await createServerNavigator(Port).render!()
    // Preact's markers around what suspended: hydrating finds them
    expect(html).toBe('<!--$s--><p>Valletta</p><!--/$s-->')

    const element = host(html)
    const paragraph = element.querySelector('p')
    const errors = errorsOn(element)
    createPreactNavigator(Port).hydrate!(element)
    expect(errors).toEqual([])
    expect(element.querySelector('p')).toBe(paragraph)
  })

  it('render rejects with the app’s error', async () => {
    function Broken(): null {
      throw new Error('capsized')
    }
    await expect(createServerNavigator(Broken).render!()).rejects.toThrow('capsized')
  })

  it('render rejects once its signal aborted, before or while it renders', async () => {
    const before = new AbortController()
    before.abort(new Error('gone'))
    await expect(createServerNavigator(Counter).render!({}, { signal: before.signal })).rejects.toThrow('gone')

    const pending = new Promise<void>(() => {})
    function Waiting(): null {
      throw pending
    }
    const during = new AbortController()
    const rendering = createServerNavigator(Waiting).render!({}, { signal: during.signal })
    during.abort(new Error('left'))
    await expect(rendering).rejects.toThrow('left')
  })

  it('a mismatch is a mariner:error (hydrate, mismatch): Preact creates the element, the app runs', async () => {
    const element = host('<p>stray</p>')
    const errors = errorsOn(element)
    const mounted = createPreactNavigator(Counter).hydrate!(element, { title: 'Rope' })
    await expect(mounted.ready).resolves.toBeUndefined()

    expect(errors.map(({ phase, info }) => `${phase} ${info}`)).toEqual(['hydrate mismatch'])
    expect((errors[0].error as Error).message).toBe(
      "Hydration mismatch: Preact created a <button> where the server's HTML has <p>",
    )
    // Preact leaves the server's nodes it did not take where they are
    expect(element.innerHTML).toBe('<button>Rope: 0</button><p>stray</p>')
    await act(() => element.querySelector('button')!.click())
    expect(element.querySelector('button')!.textContent).toBe('Rope: 1')
  })

  it("keeps the mismatch hook Preact's options had, and one put there later (preact/debug's)", () => {
    const hooks = options as { __m?: (vnode: unknown, excess: unknown) => void }
    const debug = vi.fn()
    const before = hooks.__m
    hooks.__m = debug
    try {
      const element = host('<p>stray</p>')
      const errors = errorsOn(element)
      createPreactNavigator(Counter).hydrate!(element)
      expect(debug).toHaveBeenCalledOnce()
      expect(errors).toHaveLength(1)
    } finally {
      hooks.__m = before
    }
  })

  it('a failed hydration: mariner:error says hydrate, ready rejects, the target gets the exact server HTML back', async () => {
    function Broken(): null {
      throw new Error('capsized')
    }
    const html = '<section class="card"><h2>Rough seas</h2><p>waves: 3</p></section>'
    const element = host(html)
    const errors = errorsOn(element)
    const mounted = createPreactNavigator(Broken, { name: 'chaos' }).hydrate!(element)
    await settle()

    await expect(mounted.ready).rejects.toThrow('capsized')
    expect(errors.map(({ phase }) => phase)).toEqual(['hydrate'])
    expect(element.innerHTML).toBe(html)
    expect(measures('mariner:chaos:hydrate')).toHaveLength(0)
    mounted.update({})
    mounted.unmount()
    expect(element.innerHTML).toBe(html)
  })
})
