// @vitest-environment jsdom
// Server rendering (experimental): `render` from `mariner-fe/navigator/react/server`, `hydrate` from the browser
// entry, the HTML of one in the target of the other, as a page gets it
import { afterEach, beforeAll, describe, it, expect, expectTypeOf, vi } from 'vitest'
import { act, createElement, lazy, Suspense, useContext, useId, useState } from 'react'
import { createReactNavigator } from './react'
import { AppContext } from './react-app'
import { createReactNavigator as createServerNavigator } from './react-server'
import type { MountErrorDetail, Navigator } from './types'

/** A button counting its clicks from `start`, labeled with its `title` prop */
function Counter({ title = 'untitled', start = 0 }: { title?: string; start?: number }) {
  const [count, setCount] = useState(start)
  return createElement('button', { onClick: () => setCount((value) => value + 1) }, `${title}: ${count}`)
}

/** A label and its input, tied by `useId` */
function Field({ label = 'Port' }: { label?: string }) {
  const id = useId()
  return createElement(
    'p',
    null,
    createElement('label', { htmlFor: id }, label),
    createElement('input', { id, defaultValue: '' }),
  )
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

/** Lets the microtask that puts the fallback back run */
const settle = () => act(async () => {})

const measures = (name: string) => performance.getEntriesByName(name, 'measure') as PerformanceMeasure[]

beforeAll(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
})

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  performance.clearMeasures()
})

describe('createReactNavigator: render (server entry) and hydrate', () => {
  it('render resolves to the HTML; hydrate adopts those nodes, ready settles, the app is interactive', async () => {
    const { html } = await createServerNavigator(Counter).render!({ title: 'Rope', start: 2 })
    expect(html).toBe('<button>Rope: 2</button>')

    const element = host(html)
    const button = element.querySelector('button')!
    const errors = errorsOn(element)
    let mounted!: ReturnType<NonNullable<Navigator<{ title?: string; start?: number }>['hydrate']>>
    await act(async () => {
      mounted = createReactNavigator(Counter, { name: 'orders' }).hydrate!(element, { title: 'Rope', start: 2 })
    })
    await expect(mounted.ready).resolves.toBeUndefined()

    expect(element.querySelector('button')).toBe(button)
    expect(button.isConnected).toBe(true)
    await act(async () => button.click())
    expect(button.textContent).toBe('Rope: 3')
    expect(errors).toEqual([])
    expect(measures('mariner:orders:hydrate')).toHaveLength(1)
    expect(measures('mariner:orders:mount')).toHaveLength(0)

    await act(async () => mounted.update({ title: 'Chain', start: 2 }))
    expect(button.textContent).toBe('Chain: 3')
    await act(async () => mounted.unmount())
    expect(element.innerHTML).toBe('')
  })

  it('the server entry mounts and hydrates as the browser one does: a drop-in for a server build', async () => {
    const navigator = createServerNavigator(Counter)
    expect(Object.keys(navigator).sort()).toEqual(['hydrate', 'mount', 'render'])
    expect(Object.keys(createReactNavigator(Counter)).sort()).toEqual(['hydrate', 'mount'])
    expectTypeOf(createServerNavigator(Counter)).toEqualTypeOf(createReactNavigator(Counter))
    expectTypeOf(createServerNavigator<{ id: number }>(() => null)).toEqualTypeOf<Navigator<{ id: number }>>()

    const element = host('')
    await act(async () => {
      navigator.mount(element, { title: 'Hull' })
    })
    expect(element.textContent).toBe('Hull: 0')
  })

  it("useId with the root options' identifierPrefix and the island's id: hydrate finds the ids render gave", async () => {
    const root = { identifierPrefix: 'orders-' }
    // `host` gives the target the id `island`, as the renderer gives render its island's id
    const { html } = await createServerNavigator(Field, { root }).render!(undefined, { id: 'island' })
    const element = host(html)
    const input = element.querySelector('input')!
    expect(input.id).toMatch(/^_?orders-island-/)
    expect(element.querySelector('label')!.htmlFor).toBe(input.id)

    const errors = errorsOn(element)
    // React's development build logs an attribute that differs (and keeps the server's): nothing here
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => {
      createReactNavigator(Field, { root }).hydrate!(element)
    })
    expect(errors).toEqual([])
    expect(logged.mock.calls.flat().map(String).join(' ')).not.toMatch(/didn.t match/)
    expect(element.querySelector('input')).toBe(input)
  })

  it("without the island's id, render gives other ids than hydrating an island with an id finds", async () => {
    const { html } = await createServerNavigator(Field).render!()
    const element = host(html)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await act(async () => {
      createReactNavigator(Field).hydrate!(element)
    })
    expect(logged.mock.calls.flat().map(String).join(' ')).toMatch(/didn.t match/)
  })

  it("two instances on a page give other ids: each adds its target's id, none without one", async () => {
    const navigator = createReactNavigator(Field, { root: { identifierPrefix: 'log-' } })
    const [first, second, plain] = [host(''), host(''), host('')]
    first.id = 'one'
    second.id = 'two'
    plain.removeAttribute('id')
    await act(async () => {
      for (const element of [first, second, plain]) navigator.mount(element)
    })
    const ids = [first, second, plain].map((element) => element.querySelector('input')!.id)
    expect(ids[0]).toMatch(/^_?log-one-/)
    expect(ids[1]).toMatch(/^_?log-two-/)
    expect(ids[2]).toMatch(/^_?log-[^ot]/)
    expect(new Set(ids).size).toBe(3)
  })

  it('names the app in the tree it renders, as in the browser', async () => {
    function Named() {
      return createElement('p', null, `app ${useContext(AppContext)}`)
    }
    expect((await createServerNavigator(Named, { name: 'orders' }).render!()).html).toBe('<p>app orders</p>')
    expect((await createServerNavigator(Named).render!()).html).toBe('<p>app null</p>')
  })

  it('waits for Suspense: the HTML has what the lazy component renders', async () => {
    const Port = lazy(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      return { default: () => createElement('p', null, 'Valletta') }
    })
    function Ports() {
      return createElement(Suspense, { fallback: createElement('p', null, 'loading') }, createElement(Port))
    }
    const { html } = await createServerNavigator(Ports).render!()
    expect(html).toContain('<p>Valletta</p>')
    expect(html).not.toContain('loading')
  })

  it('render rejects with the app’s error, one inside a Suspense boundary too', async () => {
    function Broken(): null {
      throw new Error('no rope')
    }
    await expect(createServerNavigator(Broken).render!()).rejects.toThrow('no rope')
    function Wrapped() {
      return createElement(Suspense, { fallback: null }, createElement(Broken))
    }
    await expect(createServerNavigator(Wrapped).render!()).rejects.toThrow('no rope')
  })

  it('render rejects once its signal aborted, before or while it renders', async () => {
    const controller = new AbortController()
    controller.abort(new Error('gone'))
    await expect(createServerNavigator(Counter).render!({}, { signal: controller.signal })).rejects.toThrow('gone')

    // A lazy component that never loads, inside Suspense and at the root: React stops, render rejects
    const Never = lazy(() => new Promise<{ default: () => null }>(() => {}))
    function Waiting() {
      return createElement(Suspense, { fallback: createElement('p', null, 'loading') }, createElement(Never))
    }
    for (const component of [Waiting, Never]) {
      const later = new AbortController()
      const rendering = createServerNavigator(component).render!({}, { signal: later.signal })
      await new Promise((resolve) => setTimeout(resolve, 5))
      later.abort(new Error('timed out'))
      await expect(rendering).rejects.toThrow('timed out')
    }
  })

  describe('in parts (context.stream: a page written in order)', () => {
    /** A lazy port that loads when `open()` is called, in a Suspense boundary after a heading */
    const gated = (fail = false) => {
      let open!: () => void
      const gate = new Promise<void>((resolve) => (open = resolve))
      const Port = lazy(async () => {
        await gate
        if (fail) throw new Error('no harbour')
        return { default: () => createElement('p', null, 'Valletta') }
      })
      function Ports() {
        return createElement(
          'div',
          null,
          createElement('h2', null, 'Ports'),
          createElement(Suspense, { fallback: createElement('p', null, 'loading') }, createElement(Port)),
        )
      }
      return { Ports, open }
    }
    const all = async (rest: AsyncIterable<string>) => {
      const parts: string[] = []
      for await (const part of rest) parts.push(part)
      return parts
    }

    it('the shell first (the fallback in place), then the part once it resolved, with the nonce and the island’s ids', async () => {
      const { Ports, open } = gated()
      const { html, rest } = await createServerNavigator(Ports, { root: { identifierPrefix: 'p-' } }).render!(
        {},
        { stream: true, nonce: 'n0nce', id: 'island' },
      )
      expect(html).toContain('<h2>Ports</h2>')
      expect(html).toContain('loading')
      expect(html).not.toContain('Valletta')
      // React's own script at the shell's end (when the reveals start) carries the nonce too
      for (const script of html.matchAll(/<script[^>]*>/g)) expect(script[0]).toContain('nonce="n0nce"')
      expect(rest).toBeDefined()
      open()
      const parts = await all(rest!)
      const after = parts.join('')
      expect(after).toContain('<p>Valletta</p>')
      expect(after).toContain('nonce="n0nce"')
      // React's ids carry the island's prefix, as useId does: two islands on a page never share one
      const ids = [...(html + after).matchAll(/ id="([^"]+)"/g)].map((match) => match[1]!)
      expect(ids.length).toBeGreaterThan(0)
      for (const id of ids) expect(id.startsWith('p-island-')).toBe(true)
    })

    it('nothing waiting: the whole HTML and no rest, as without parts', async () => {
      const { html, rest } = await createServerNavigator(Counter).render!({ title: 'Ropes' }, { stream: true })
      expect(html).toBe((await createServerNavigator(Counter).render!({ title: 'Ropes' })).html)
      expect(rest).toBeUndefined()
    })

    it('an error after the shell: React hands that part to the browser, and the rest throws it at its end', async () => {
      const { Ports, open } = gated(true)
      const { html, rest } = await createServerNavigator(Ports).render!({}, { stream: true })
      expect(html).toContain('loading')
      open()
      const parts: string[] = []
      await expect(
        (async () => {
          for await (const part of rest!) parts.push(part)
        })(),
      ).rejects.toThrow('no harbour')
      // React's instruction rendering that boundary in the browser went out first
      expect(parts.join('')).toContain('<script')
    })

    it('an error before the shell rejects as without parts', async () => {
      function Broken(): null {
        throw new Error('no rope')
      }
      function Wrapped() {
        return createElement(Suspense, { fallback: null }, createElement(Broken))
      }
      await expect(createServerNavigator(Wrapped).render!({}, { stream: true })).rejects.toThrow('no rope')
    })

    it('aborted after the shell: the rest ends, React handing what waits to the browser, and throws the reason', async () => {
      const { Ports } = gated()
      const controller = new AbortController()
      const { rest } = await createServerNavigator(Ports).render!({}, { stream: true, signal: controller.signal })
      const iterator = rest![Symbol.asyncIterator]()
      const next = iterator.next()
      controller.abort(new Error('timed out'))
      const parts: string[] = []
      await expect(
        (async () => {
          let result = await next
          while (!result.done) {
            parts.push(result.value)
            result = await iterator.next()
          }
        })(),
      ).rejects.toThrow('timed out')
      expect(parts.join('')).toContain('<script')
    })

    it('without stream the nonce is not used and the HTML is whole', async () => {
      const { Ports, open } = gated()
      open()
      const { html, rest } = await createServerNavigator(Ports).render!({}, { nonce: 'n0nce' })
      expect(html).toContain('Valletta')
      expect(html).not.toContain('nonce')
      expect(rest).toBeUndefined()
    })
  })

  it('a mismatch is a mariner:error (hydrate, mismatch): React renders over it, the app runs', async () => {
    const recoverable = vi.fn()
    const element = host('<button>Rope: 9</button><p>stray</p>')
    const errors = errorsOn(element)
    let mounted!: ReturnType<NonNullable<Navigator<{ title?: string }>['hydrate']>>
    await act(async () => {
      mounted = createReactNavigator(Counter, { root: { onRecoverableError: recoverable } }).hydrate!(element, {
        title: 'Rope',
      })
    })
    await expect(mounted.ready).resolves.toBeUndefined()

    expect(errors.map(({ phase, info }) => `${phase} ${info}`)).toEqual(['hydrate mismatch'])
    expect(recoverable).toHaveBeenCalledOnce()
    expect(element.textContent).toBe('Rope: 0')
    await act(async () => element.querySelector('button')!.click())
    expect(element.textContent).toBe('Rope: 1')
  })

  it('without onRecoverableError, a mismatch goes to the page’s reportError, as React does', async () => {
    const report = vi.fn()
    vi.stubGlobal('reportError', report)
    const element = host('<p>stray</p>')
    await act(async () => {
      createReactNavigator(Counter).hydrate!(element, { title: 'Rope' })
    })
    expect(report).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
  })

  it("waits for the holds of its app's hydration (a router loading first), then adopts the server's nodes", async () => {
    const holds = new Map<string, Set<Promise<void>>>()
    vi.stubGlobal(Symbol.for('mariner.hydration.holds') as unknown as string, holds)
    let release!: () => void
    holds.set('held', new Set([new Promise<void>((resolve) => (release = resolve))]))
    const element = host('<button>Rope: 2</button>')
    const button = element.querySelector('button')!
    const errors = errorsOn(element)
    let mounted!: ReturnType<NonNullable<Navigator<{ title?: string; start?: number }>['hydrate']>>
    await act(async () => {
      mounted = createReactNavigator(Counter, { name: 'held' }).hydrate!(element, { title: 'Rope', start: 2 })
    })
    // Held: not hydrated (a click does nothing), the server's nodes in place
    await act(async () => button.click())
    expect(button.textContent).toBe('Rope: 2')
    // Another app's hold, and an app's mount, are not held
    const other = host('')
    await act(async () => {
      createReactNavigator(Counter, { name: 'held' }).mount(other, { title: 'Mast' })
    })
    expect(other.textContent).toBe('Mast: 0')
    await act(async () => release())
    await expect(mounted.ready).resolves.toBeUndefined()
    expect(element.querySelector('button')).toBe(button)
    await act(async () => button.click())
    expect(button.textContent).toBe('Rope: 3')
    expect(errors).toEqual([])
    expect(measures('mariner:held:hydrate')).toHaveLength(1)
    await act(async () => mounted.unmount())
    vi.unstubAllGlobals()
  })

  it('a failed hydration: mariner:error says hydrate, ready rejects, the target gets the exact server HTML back', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(globalThis, 'reportError').mockImplementation(() => {})
    function Broken(): null {
      throw new Error('capsized')
    }
    const html = '<section class="card"><h2>Rough seas</h2><p>waves: 3</p></section>'
    const element = host(html)
    const errors = errorsOn(element)
    let mounted!: ReturnType<NonNullable<Navigator['hydrate']>>
    await act(async () => {
      mounted = createReactNavigator(Broken, { name: 'chaos' }).hydrate!(element)
    })
    await settle()

    await expect(mounted.ready).rejects.toThrow('capsized')
    expect(errors.filter(({ info }) => info !== 'mismatch').map(({ phase }) => phase)).toEqual(['hydrate'])
    expect(element.innerHTML).toBe(html)
    expect(measures('mariner:chaos:hydrate')).toHaveLength(0)
    await act(async () => {
      mounted.update({})
      mounted.unmount()
    })
    expect(element.innerHTML).toBe(html)
  })
})
