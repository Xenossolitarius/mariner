// @vitest-environment node
// Lit's server render in Node: Lit's builds for servers (`node/`, over its DOM shim), as a server module bundles them
import { describe, it, expect, expectTypeOf } from 'vitest'
import { createLitNavigator, MarinerIsland } from './lit-server'
import { createLitNavigator as createBrowserNavigator, MarinerIsland as BrowserIsland } from './lit'
import { Broken, Counter, Holder, List, Reader, RouteReader } from './lit-fixtures/components'
import { COUNTER_HTML, HOLDER_HTML, LIST_HTML, READER_HTML, ROUTE_HTML } from './lit-fixtures/server-html'
import { forApp as lighthouseFor, inspect } from '../lighthouse/index'
import { forApp as helmFor } from '../helm/index'

describe('createLitNavigator (server entry)', () => {
  it('renders the root template: the root element under mariner-{name}, its shadow DOM declarative and clonable', async () => {
    const navigator = createLitNavigator(Counter, { name: 'counter' })
    const { html, head } = await navigator.render!({ title: 'Hello <b>', start: 3 }, {})

    expect(html).toBe(COUNTER_HTML)
    expect(head).toBeUndefined()
    // Escaped text, the nested element's shadow DOM deferred until its host hydrates
    expect(html).toContain('Hello &lt;b&gt;')
    expect(html).toContain('<lit-fixture-badge  defer-hydration><template shadowroot="open"')
    expect(html.match(/shadowrootclonable/g)).toHaveLength(2)
  })

  it('renders the same HTML again for the same props, and other HTML for others', async () => {
    const navigator = createLitNavigator(List, { name: 'list' })
    expect((await navigator.render!({ items: ['a', 'b'] }, {})).html).toBe(LIST_HTML)
    expect((await navigator.render!({ items: ['a', 'b'] }, {})).html).toBe(LIST_HTML)
    expect((await navigator.render!({ items: [] }, {})).html).toContain('<p>none</p>')
  })

  it('renders an island inside the app: the element with its attributes and its fallback, escaped', async () => {
    const { html } = await createLitNavigator(Holder, { name: 'shop' }).render!({ n: 1 }, {})
    expect(html).toBe(HOLDER_HTML)
    expect(html).toContain('props="{&quot;n&quot;:1}"')
    expect(html).toContain('>Loading &lt;inner&gt;</mariner-island')
    expect(MarinerIsland).toBe(BrowserIsland)
  })

  it('gives each component a tag of its own: another component named alike takes mariner-{name}-2', async () => {
    class Other extends List {}
    const { html } = await createLitNavigator(Other, { name: 'list' }).render!({ items: [] }, {})
    expect(html).toContain('<mariner-list-2 >')
    // The first keeps its tag
    expect((await createLitNavigator(List, { name: 'list' }).render!({ items: [] }, {})).html).toContain(
      '<mariner-list >',
    )
  })

  it('names the root mariner-lit without a name', async () => {
    const { html } = await createLitNavigator(List).render!({}, {})
    expect(html).toContain('<mariner-lit >')
  })

  it('rejects with the app’s error', async () => {
    const navigator = createLitNavigator(Broken, { name: 'broken' })
    await expect(navigator.render!({ broken: true }, {})).rejects.toThrow('broken on purpose')
    // And renders again once the app does not throw
    expect((await navigator.render!({}, {})).html).toContain('<button >')
  })

  it('rejects with the signal’s reason, aborted before or while it renders', async () => {
    const navigator = createLitNavigator(Counter, { name: 'counter' })
    const before = new AbortController()
    before.abort(new Error('gone'))
    await expect(navigator.render!({}, { signal: before.signal })).rejects.toThrow('gone')
    const during = new AbortController()
    const rendering = navigator.render!({}, { signal: during.signal })
    during.abort(new Error('left'))
    await expect(rendering).rejects.toThrow('left')
  })

  it('keeps the browser’s mount and hydrate, its types those of the browser entry', () => {
    const navigator = createLitNavigator(Counter, { name: 'counter' })
    expect(navigator.mount).toBeTypeOf('function')
    expect(navigator.hydrate).toBeTypeOf('function')
    expectTypeOf(createLitNavigator).toEqualTypeOf(createBrowserNavigator)
  })

  it('renders the Lighthouse binding with the value the render sees, subscribing to nothing', async () => {
    lighthouseFor('lit-hyd').defineBeacon('lit:hydrate', { initial: 5 })
    const { html } = await createLitNavigator(Reader, { name: 'lit-hyd' }).render!({}, {})
    expect(html).toBe(READER_HTML)
    expect(
      inspect()
        .beacons()
        .find((beacon) => beacon.key === 'lit:hydrate')!.subscribers,
    ).toEqual([])
  })

  it('renders the Helm binding: the link’s href, another app’s route followed by name', async () => {
    helmFor('help').defineRoutes({ topic: '/help/:id' })
    const { html } = await createLitNavigator(RouteReader, { name: 'lit-route' }).render!({}, {})
    expect(html).toBe(ROUTE_HTML)
    expect(html).toContain('<a href="/help/tides" >')
  })
})
