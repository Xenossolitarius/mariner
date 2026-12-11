// @vitest-environment jsdom
// Server rendering (experimental): `render` from `mariner-fe/navigator/solid/server`, `hydrate` from the browser
// entry, the HTML of one in the target of the other, as a page gets it. The server's components are the fixtures
// compiled for the server (`?server`, with Solid's server modules: vitest.config.ts), the browser's the same files
// compiled for the browser (hydratable)
import { afterEach, beforeEach, describe, it, expect, expectTypeOf, vi } from 'vitest'
import { createSolidNavigator } from './solid'
import { createSolidNavigator as createServerNavigator } from './solid-server'
import type { MountErrorDetail, Navigator } from './types'
import Greeting from './solid-fixtures/Greeting.jsx'
import ServerGreeting from './solid-fixtures/Greeting.jsx?server'
import ServerTitled from './solid-fixtures/Titled.jsx?server'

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

/** Its button's count after a click (Solid applies its writes in a microtask) */
const click = async (element: Element) => {
  element.querySelector('button')!.click()
  await Promise.resolve()
  return element.querySelector('button')!.textContent
}

/** Lets hydration end (Solid's `onHydrationEnd`, a microtask) and what follows it run */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const measures = (name: string) => performance.getEntriesByName(name, 'measure') as PerformanceMeasure[]

/** Greeting's HTML as the server entry renders it, for the island `id` */
const rendered = async (props: Record<string, unknown>, id = 'island', name?: string) =>
  (await createServerNavigator(ServerGreeting, { ...(name && { name }) }).render!(props, { id })).html

beforeEach(() => {
  // Solid's development builds say what they contained or missed
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  performance.clearMeasures()
})

describe('createSolidNavigator: render (server entry) and hydrate', () => {
  it('render resolves to the HTML; hydrate adopts those nodes, the app is interactive', async () => {
    const html = await rendered({ title: 'Rope' }, 'island', 'orders')
    expect(html).toBe(
      '<section _hk=solid-island-0002 id="solid-island-0000" data-app="orders"><h1>Rope</h1><button>0</button>' +
        '<!--$--><!--/--></section>',
    )

    const element = host(html)
    const button = element.querySelector('button')!
    const errors = errorsOn(element)
    const mounted = createSolidNavigator(Greeting, { name: 'orders' }).hydrate!(element, { title: 'Rope' })
    await settle()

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

  it('the server entry has mount and hydrate as the browser one does: a drop-in for a server build', () => {
    // Its mount is the browser entry's (here over Solid's server build, which renders no DOM: not mounted here)
    const navigator = createServerNavigator(ServerGreeting)
    expect(Object.keys(navigator).sort()).toEqual(['hydrate', 'mount', 'render'])
    expectTypeOf(createServerNavigator(Greeting)).toEqualTypeOf(createSolidNavigator(Greeting))
    expectTypeOf(createServerNavigator<{ id: number }>(Greeting as never)).toEqualTypeOf<Navigator<{ id: number }>>()
  })

  it("the keys and createUniqueId() with the island's id: solid-{id}-…, which hydrate reads back, no mismatch", async () => {
    const [one, two] = [await rendered({}, 'one'), await rendered({}, 'two')]
    expect(one).toContain('<section _hk=solid-one-0002 id="solid-one-0000"')
    expect(two).toContain('<section _hk=solid-two-0002 id="solid-two-0000"')
    // Without an id: Solid's own, unprefixed
    expect((await createServerNavigator(ServerGreeting).render!({})).html).toContain('<section _hk=0002 id="0000"')

    // Two islands of the app on one page, each hydrating its own nodes, one after the other's hydration ended
    const [first, second] = [host(one, 'one'), host(two, 'two')]
    const sections = [first.querySelector('section'), second.querySelector('section')]
    const errors = errorsOn(document.body)
    createSolidNavigator(Greeting).hydrate!(first)
    await settle()
    createSolidNavigator(Greeting).hydrate!(second)
    await settle()

    expect(errors).toEqual([])
    expect([first.querySelector('section'), second.querySelector('section')]).toEqual(sections)
    expect(await click(second)).toBe('1')
    expect(first.querySelector('button')!.textContent).toBe('0')
  })

  it('names the app in the tree it renders, as in the browser', async () => {
    expect(await rendered({}, 'island', 'orders')).toContain('data-app="orders"')
    expect(await rendered({})).toContain('data-app=""')
  })

  it("the app's useHead tags are the head, which the page puts in its own", async () => {
    const result = await createServerNavigator(ServerTitled).render!({ title: 'Deck' }, { id: 'deck' })
    expect(result).toEqual({ html: '<p _hk=solid-deck-0000>Deck</p>', head: '<title data-dh="title">Deck</title>' })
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

  it("a mismatch is a mariner:error (hydrate, mismatch): the app is rendered again in the server HTML's place", async () => {
    // Another component's HTML: nodes Solid's hydration never claims
    const element = host((await createServerNavigator(ServerTitled).render!({}, { id: 'island' })).html)
    const errors = errorsOn(element)
    createSolidNavigator(Greeting).hydrate!(element, { title: 'Rope' })
    await settle()

    expect(errors.map(({ phase, info }) => `${phase} ${info}`)).toEqual(['hydrate mismatch'])
    expect((errors[0].error as Error).message).toBe(
      "Hydration mismatch: the server's HTML did not match the app's, the app was rendered again",
    )
    expect(element.querySelector('p')).toBeNull()
    expect(element.querySelector('h1')!.textContent).toBe('Rope')
    expect(await click(element)).toBe('1')
  })

  it('a target with no server HTML of Solid’s: a mismatch too, the app mounted in its place', () => {
    const element = host('<p>Loading…</p>')
    const errors = errorsOn(element)
    createSolidNavigator(Greeting).hydrate!(element, { title: 'Rope' })

    expect(errors.map(({ phase, info }) => `${phase} ${info}`)).toEqual(['hydrate mismatch'])
    expect((errors[0].error as Error).message).toBe(
      "Hydration mismatch: the target holds no server HTML of Solid's (no element with the instance's hydration key)",
    )
    expect(element.textContent).not.toContain('Loading')
    expect(element.querySelector('h1')!.textContent).toBe('Rope')
  })

  it('a failed hydration: mariner:error says hydrate, the target gets the exact server HTML back', async () => {
    const element = host(await rendered({ title: 'Rough seas' }))
    // The server's HTML as the page holds it
    const html = element.innerHTML
    const errors = errorsOn(element)
    const mounted = createSolidNavigator(Greeting, { name: 'chaos' }).hydrate!(element, { fail: 'init' })
    await settle()

    expect(errors.map(({ phase, error }) => [phase, (error as Error).message])).toEqual([['hydrate', 'broken at init']])
    expect(element.innerHTML).toBe(html)
    expect(measures('mariner:chaos:hydrate')).toHaveLength(0)
    mounted.update({})
    mounted.unmount()
    expect(element.innerHTML).toBe(html)

    // The page's Solid goes on: another island hydrates
    const next = host(await rendered({ title: 'Calm' }, 'calm'), 'calm')
    const nextErrors = errorsOn(next)
    createSolidNavigator(Greeting).hydrate!(next, { title: 'Calm' })
    await settle()
    expect(nextErrors).toEqual([])
    expect(await click(next)).toBe('1')
  })
})
