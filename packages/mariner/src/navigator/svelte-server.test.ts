// @vitest-environment jsdom
// Server rendering (experimental): `render` from `mariner-fe/navigator/svelte/server`, `hydrate` from the browser
// entry, the HTML of one in the target of the other, as a page gets it. The server's components are the fixtures
// compiled for the server (`?server`, with Svelte's server modules: vitest.config.ts), the browser's the same files
// compiled for the browser
import { afterEach, describe, it, expect, expectTypeOf, vi } from 'vitest'
import { createSvelteNavigator } from './svelte'
import { createSvelteNavigator as createServerNavigator } from './svelte-server'
import type { MountErrorDetail, Navigator } from './types'
import Greeting from './svelte-fixtures/Greeting.svelte'
import ServerGreeting from './svelte-fixtures/Greeting.svelte?server'
import ServerTitled from './svelte-fixtures/Titled.svelte?server'

const host = (html: string, id = 'island') => {
  const element = document.createElement('div')
  element.id = id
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

/** Its button's count after a click (Svelte updates the DOM in a microtask) */
const click = async (element: Element) => {
  element.querySelector('button')!.click()
  await Promise.resolve()
  return element.querySelector('button')!.textContent
}

const measures = (name: string) => performance.getEntriesByName(name, 'measure') as PerformanceMeasure[]

/** Greeting's HTML as the server entry renders it */
const rendered = async (props: Record<string, unknown>, id?: string, name?: string) =>
  (await createServerNavigator(ServerGreeting, { ...(name && { name }) }).render!(props, id ? { id } : undefined)).html

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  performance.clearMeasures()
})

describe('createSvelteNavigator: render (server entry) and hydrate', () => {
  it('render resolves to the HTML; hydrate adopts those nodes, the app is interactive', async () => {
    const html = await rendered({ title: 'Rope' })
    expect(html).toBe(
      '<!--[--><!--[--><!--[--><!--$s1--><section id="s1" data-app="" data-extra=""><h1>Rope</h1> <button>0</button>' +
        ' <!--[-1--><!--]--></section><!--]--><!--]--><!--]-->',
    )

    const element = host(html)
    const button = element.querySelector('button')!
    const errors = errorsOn(element)
    const mounted = createSvelteNavigator(Greeting, { name: 'orders' }).hydrate!(element, { title: 'Rope' })

    expect(element.querySelector('button')).toBe(button)
    expect(await click(element)).toBe('1')
    expect(errors).toEqual([])
    expect(mounted.ready).toBeUndefined()
    expect(measures('mariner:orders:hydrate')).toHaveLength(1)
    expect(measures('mariner:orders:mount')).toHaveLength(0)

    mounted.update({ title: 'Chain' })
    expect(element.querySelector('h1')!.textContent).toBe('Chain')
    expect(button.textContent).toBe('1')
    mounted.unmount()
    expect(element.querySelector('section')).toBeNull()
  })

  it('the server entry mounts and hydrates as the browser one does: a drop-in for a server build', () => {
    const navigator = createServerNavigator(Greeting)
    expect(Object.keys(navigator).sort()).toEqual(['hydrate', 'mount', 'render'])
    expectTypeOf(createServerNavigator(Greeting)).toEqualTypeOf(createSvelteNavigator(Greeting))
    expectTypeOf(createServerNavigator<{ id: number }>(Greeting as never)).toEqualTypeOf<Navigator<{ id: number }>>()

    const element = host('')
    navigator.mount(element, { title: 'Hull' })
    expect(element.querySelector('h1')!.textContent).toBe('Hull')
  })

  it("$props.id() with the island's id: S-{id}-…, which hydrate reads back, no mismatch", async () => {
    const html = await rendered({}, 'island')
    expect(html).toContain('<!--$S-island-s1--><section id="S-island-s1"')
    // Two dashes never in a comment: the server's prefix is the id with runs of dashes made one
    expect(await rendered({}, 'a--b')).toContain('<section id="S-a-b-s1"')

    const element = host(html)
    const section = element.querySelector('section')!
    const errors = errorsOn(element)
    createSvelteNavigator(Greeting).hydrate!(element)
    expect(errors).toEqual([])
    expect(element.querySelector('section')).toBe(section)
    expect(section.id).toBe('S-island-s1')
  })

  it('names the app in the tree it renders, as in the browser, never hydrating on the server', async () => {
    expect(await rendered({}, undefined, 'orders')).toContain('data-app="orders"')
    const withContext = createServerNavigator(ServerGreeting, { context: new Map([['extra', 'lamp']]) })
    expect((await withContext.render!({})).html).toContain('data-extra="lamp"')
  })

  it("the app's <svelte:head> is the head, which the page puts in its own", async () => {
    const result = await createServerNavigator(ServerTitled).render!({ title: 'Deck' })
    expect(result.html).toBe('<!--[--><!--[--><!--[--><p>Deck</p><!--]--><!--]--><!--]-->')
    expect(result.head).toMatch(/^<!--\w+--><!----><title>Deck<\/title>$/)
    // Without one: no head
    expect(await createServerNavigator(ServerGreeting).render!({})).not.toHaveProperty('head')
  })

  it('render rejects with the app’s error, whether it starts or renders', async () => {
    await expect(createServerNavigator(ServerGreeting).render!({ fail: 'init' })).rejects.toThrow('broken at init')
    await expect(createServerNavigator(ServerGreeting).render!({ fail: 'render' })).rejects.toThrow(
      'broken in a render',
    )
  })

  it('render rejects once its signal aborted, before or while it renders', async () => {
    const before = new AbortController()
    before.abort(new Error('gone'))
    await expect(createServerNavigator(ServerGreeting).render!({}, { signal: before.signal })).rejects.toThrow('gone')

    const during = new AbortController()
    const rendering = createServerNavigator(ServerGreeting).render!({}, { signal: during.signal })
    during.abort(new Error('left'))
    await expect(rendering).rejects.toThrow('left')
  })

  it("a mismatch is a mariner:error (hydrate, mismatch): Svelte renders the app again in the server HTML's place", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    // Another component's HTML: Svelte finds nodes it did not render
    const element = host((await createServerNavigator(ServerTitled).render!({})).html)
    const errors = errorsOn(element)
    createSvelteNavigator(Greeting).hydrate!(element, { title: 'Rope' })

    expect(errors.map(({ phase, info }) => `${phase} ${info}`)).toEqual(['hydrate mismatch'])
    expect((errors[0].error as Error).message).toBe(
      "Hydration mismatch: Svelte rendered the app again over the server's HTML",
    )
    expect(element.querySelector('p')).toBeNull()
    expect(element.querySelector('h1')!.textContent).toBe('Rope')
    expect(await click(element)).toBe('1')
  })

  it('a target with no server HTML of Svelte’s: a mismatch too, the app mounted in its place', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const element = host('<p>Loading…</p>')
    const errors = errorsOn(element)
    createSvelteNavigator(Greeting).hydrate!(element, { title: 'Rope' })

    expect(errors.map(({ phase, info }) => `${phase} ${info}`)).toEqual(['hydrate mismatch'])
    expect((errors[0].error as Error).message).toBe(
      "Hydration mismatch: the target holds no server HTML of Svelte's (no <!--[--> marker)",
    )
    expect(element.textContent).not.toContain('Loading')
    expect(element.querySelector('h1')!.textContent).toBe('Rope')
  })

  it('a failed hydration: mariner:error says hydrate, the target gets the exact server HTML back', async () => {
    const html = await rendered({ title: 'Rough seas' })
    const element = host(html)
    const errors = errorsOn(element)
    const mounted = createSvelteNavigator(Greeting, { name: 'chaos' }).hydrate!(element, { fail: 'init' })

    expect(errors.map(({ phase, error }) => [phase, (error as Error).message])).toEqual([['hydrate', 'broken at init']])
    expect(element.innerHTML).toBe(html)
    expect(measures('mariner:chaos:hydrate')).toHaveLength(0)
    mounted.update({})
    mounted.unmount()
    expect(element.innerHTML).toBe(html)
  })
})
