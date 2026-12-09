// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { LighthouseRuntime } from '../lighthouse/types'
import type { RenderedApp } from '../server/render/call'
import { inOrderMarkup } from '../server/render/page'
import {
  defineIsland,
  type IslandEventDetail,
  loader,
  type MarinerIslandElement,
  resetIslands,
  setIslandBase,
} from './element'

// A streamed page (server rendering, experimental): islands sent with `stream` and their fallback, each microfrontend's
// result appended later as `<template data-mariner-result>` + `<mariner-swap>`. Its own file: the first test defines
// the elements after the results are in the page, as a runtime that loads late finds them

/** A navigator that mounts (rendering `mounted: {title}`) and hydrates (keeping the nodes, recording them) */
const navigatorDouble = () => {
  const hydrations: { element: Element; props: Record<string, unknown>; nodes: Node[] }[] = []
  const mounts: { element: Element; props: Record<string, unknown> }[] = []
  const handle = () => ({ update: vi.fn(), unmount: vi.fn() })
  const navigator = {
    mount: vi.fn((element: Element, props: Record<string, unknown> = {}) => {
      mounts.push({ element, props })
      element.replaceChildren(`mounted: ${(props.title as string | undefined) ?? ''}`)
      return handle()
    }),
    hydrate: vi.fn((element: Element, props: Record<string, unknown> = {}) => {
      hydrations.push({ element, props, nodes: [...element.childNodes] })
      return handle()
    }),
  }
  return { navigator, hydrations, mounts }
}

/** A result as `streamedMarkup` writes it: the head part, then each island's template */
const result = (app: string, head: string, islands: string) =>
  `<template data-mariner-result="${app}">${head}${islands}</template><mariner-swap hidden></mariner-swap>`

const SERVER_HTML = '<article><h2>Compass</h2></article>'

let imports: Mock<(url: string) => Promise<{ navigator?: unknown }>>
let events: { type: string; id: string; detail: IslandEventDetail }[]
const record = (event: Event) =>
  events.push({
    type: event.type,
    id: (event.target as Element).id,
    detail: (event as CustomEvent<IslandEventDetail>).detail,
  })

beforeEach(() => {
  resetIslands()
  setIslandBase('https://mfe.test/')
  sessionStorage.setItem('mariner-choice:https://mfe.test/', '1')
  imports = vi.fn()
  vi.spyOn(loader, 'import').mockImplementation((url) => imports(url))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  events = []
  document.addEventListener('mariner-island:mount', record)
  document.addEventListener('mariner-island:error', record)
})

afterEach(() => {
  document.removeEventListener('mariner-island:mount', record)
  document.removeEventListener('mariner-island:error', record)
  document.head.replaceChildren()
  document.body.replaceChildren()
  Reflect.deleteProperty(globalThis, Symbol.for('mariner.lighthouse'))
  vi.restoreAllMocks()
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const append = (html: string) => document.body.insertAdjacentHTML('beforeend', html)
const island = (id: string) => document.getElementById(id) as MarinerIslandElement

/** The document still being parsed (a stream going on); `end()` ends it: `DOMContentLoaded` */
const streaming = () => {
  const state = vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading')
  return {
    end: () => {
      state.mockReturnValue('interactive')
      document.dispatchEvent(new Event('DOMContentLoaded'))
    },
  }
}

describe('a streamed page: each result swapped in and started as it arrives', () => {
  it('a runtime loading after the results swaps them before any island begins (defined first)', async () => {
    const { navigator, hydrations, mounts } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    append(
      `<mariner-island id="a" name="app1" stream props='{"title":"A"}'><p>loading a</p></mariner-island>` +
        `<mariner-island id="b" name="app1" stream props='{"title":"B"}'><p>loading b</p></mariner-island>` +
        result(
          'app1',
          '<script type="application/json" data-mariner="cargo" data-app="app1">{"ports":3}</script>',
          `<template data-mariner-island="a" src="https://cdn.test/app1/navigator-1.js" ssr>${SERVER_HTML}</template>`,
        ),
    )
    // The island's template is in the result's content, not the document
    const results = document.querySelector('template[data-mariner-result]') as HTMLTemplateElement
    const article = (results.content.querySelector('template[data-mariner-island="a"]') as HTMLTemplateElement).content
      .firstElementChild
    defineIsland()
    defineIsland()
    await settle()

    // a: the server's nodes hydrated, with the pinned src; b had no result, and the document is parsed: mounted
    expect(hydrations).toHaveLength(1)
    expect(hydrations[0].element).toBe(island('a'))
    expect(hydrations[0].nodes).toEqual([article])
    expect(island('a').hasAttribute('stream')).toBe(false)
    expect(island('a').getAttribute('src')).toBe('https://cdn.test/app1/navigator-1.js')
    expect(mounts.map((mount) => mount.element.id)).toEqual(['b'])
    expect(island('b').textContent).toBe('mounted: B')
    // b, with no result coming, began at once; a once its result swapped in (a microtask later)
    expect(imports.mock.calls.map(([url]) => url).sort()).toEqual([
      'https://cdn.test/app1/navigator-1.js',
      'https://mfe.test/app1/navigator.js',
    ])
    expect(
      events
        .map((event) => [event.type, event.id, event.detail.hydrated ?? false])
        .sort((x, y) => String(x[1]).localeCompare(String(y[1]))),
    ).toEqual([
      ['mariner-island:mount', 'a', true],
      ['mariner-island:mount', 'b', false],
    ])
    // The head part in the head, the templates and the marker gone
    expect(document.head.querySelector('script[data-mariner="cargo"]')?.textContent).toBe('{"ports":3}')
    expect(document.querySelector('template, mariner-swap')).toBeNull()
  })

  it('hydrates an island as its result arrives, before the document ends; one with none mounts at the end', async () => {
    const { navigator, hydrations, mounts } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    const stream = streaming()
    append(
      `<mariner-island id="fast" name="fast" stream props='{"title":"F"}'>loading</mariner-island>` +
        `<mariner-island id="never" name="never" stream props='{"title":"N"}'><p>loading never</p></mariner-island>`,
    )
    await settle()
    expect(imports).not.toHaveBeenCalled()

    append(
      result(
        'fast',
        '',
        `<template data-mariner-island="fast" src="/fast/navigator-1.js" ssr>${SERVER_HTML}</template>`,
      ),
    )
    await settle()
    expect(hydrations.map((one) => one.element.id)).toEqual(['fast'])
    expect(island('fast').innerHTML).toBe(SERVER_HTML)
    expect(mounts).toEqual([])
    expect(island('never').getAttribute('stream')).toBe('')

    stream.end()
    await settle()
    expect(mounts.map((mount) => mount.element.id)).toEqual(['never'])
    expect(island('never').hasAttribute('stream')).toBe(false)
    expect(island('never').textContent).toBe('mounted: N')
  })

  it('a result without HTML (its render failed) gives the attributes: the island mounts over its fallback at once', async () => {
    const { navigator, hydrations, mounts } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    streaming()
    append(`<mariner-island id="x" name="app1" stream props='{"title":"X"}'><p>loading</p></mariner-island>`)
    append(result('app1', '', '<template data-mariner-island="x" src="/app1/navigator-1.js"></template>'))
    await settle()
    expect(hydrations).toEqual([])
    expect(mounts.map((mount) => mount.element.id)).toEqual(['x'])
    // The pinned src, resolved against the page as any island's
    expect(imports).toHaveBeenCalledWith(new URL('/app1/navigator-1.js', document.baseURI).href)
    expect(island('x').hasAttribute('ssr')).toBe(false)
  })

  it('keeps the JSON scripts (its props) when the HTML goes in; the src it is given starts nothing twice', async () => {
    const { navigator, hydrations } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    streaming()
    append(
      `<mariner-island id="p" name="app1" stream><script type="application/json">{"title":"from script"}</script>loading</mariner-island>`,
    )
    append(
      result('app1', '', `<template data-mariner-island="p" src="/app1/navigator-1.js" ssr>${SERVER_HTML}</template>`),
    )
    await settle()
    expect(hydrations).toHaveLength(1)
    expect(hydrations[0].props).toEqual({ title: 'from script' })
    // The script went before hydrating, as for any ssr island: the app finds the HTML it rendered
    expect(island('p').innerHTML).toBe(SERVER_HTML)
    expect(imports).toHaveBeenCalledOnce()
  })

  it('waits for the result’s stylesheets (loaded or failed) before the HTML goes in', async () => {
    const { navigator, hydrations } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    streaming()
    append(`<mariner-island id="s" name="app1" stream>loading</mariner-island>`)
    append(
      result(
        'app1',
        '<link rel="stylesheet" href="/app1/style-1.css" data-mariner-css="app1" nonce="n"><link rel="stylesheet" href="/other.css">',
        `<template data-mariner-island="s" ssr>${SERVER_HTML}</template>`,
      ),
    )
    await settle()
    const [style, other] = document.head.querySelectorAll('link')
    expect(style.getAttribute('data-mariner-css')).toBe('app1')
    expect(island('s').getAttribute('stream')).toBe('arriving')
    expect(island('s').textContent).toBe('loading')

    style.dispatchEvent(new Event('load'))
    await settle()
    expect(island('s').getAttribute('stream')).toBe('arriving')
    other.dispatchEvent(new Event('error'))
    await settle()
    expect(island('s').hasAttribute('stream')).toBe(false)
    expect(hydrations.map((one) => one.element.id)).toEqual(['s'])
  })

  it('an island arriving at the end of the document keeps waiting for its stylesheets', async () => {
    const { navigator, hydrations, mounts } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    const stream = streaming()
    append(`<mariner-island id="late" name="app1" stream>loading</mariner-island>`)
    append(
      result(
        'app1',
        '<link rel="stylesheet" href="/s.css">',
        `<template data-mariner-island="late" ssr>${SERVER_HTML}</template>`,
      ),
    )
    stream.end()
    await settle()
    expect(mounts).toEqual([])
    document.head.querySelector('link')!.dispatchEvent(new Event('load'))
    await settle()
    expect(hydrations.map((one) => one.element.id)).toEqual(['late'])
  })

  it('a marker begins the islands before it that wait for the end of the document, not those after it', async () => {
    const { navigator, mounts } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    const stream = streaming()
    append(`<mariner-island id="before" name="plain">loading</mariner-island>`)
    append(`<div id="wrap"></div>`)
    await settle()
    expect(mounts).toEqual([])

    append(result('none', '', ''))
    append(`<mariner-island id="after" name="plain">loading</mariner-island>`)
    await settle()
    expect(mounts.map((mount) => mount.element.id)).toEqual(['before'])

    stream.end()
    await settle()
    expect(mounts.map((mount) => mount.element.id)).toEqual(['before', 'after'])
  })

  it('a marker inside an island (still parsing) does not begin it', async () => {
    const { navigator, mounts } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    const stream = streaming()
    append(`<mariner-island id="outer" name="plain">loading${result('none', '', '')}</mariner-island>`)
    await settle()
    expect(mounts).toEqual([])
    stream.end()
    await settle()
    expect(mounts.map((mount) => mount.element.id)).toEqual(['outer'])
  })

  it('an island removed before its result: the result goes, nothing starts', async () => {
    const { navigator } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    const stream = streaming()
    append(`<mariner-island id="gone" name="app1" stream>loading</mariner-island>`)
    island('gone').remove()
    await settle()
    append(result('app1', '', `<template data-mariner-island="gone" ssr>${SERVER_HTML}</template>`))
    stream.end()
    await settle()
    expect(imports).not.toHaveBeenCalled()
    expect(document.querySelector('template, mariner-swap')).toBeNull()
  })

  it("hands the result's Lighthouse state to the page's Lighthouse when one runs, else leaves it for its install", async () => {
    const { navigator } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    streaming()
    const state = (app: string, json: string) =>
      `<script type="application/json" data-mariner="lighthouse" data-app="${app}">${json}</script>`
    // No Lighthouse yet: the script stays in the head, which the runtime reads when installed
    append(result('first', state('first', '{"state":{"a":1}}'), ''))
    await settle()
    expect(document.head.querySelector('script[data-app="first"]')).not.toBeNull()

    const restore = vi.fn()
    const runtime = { protocol: 1, version: 'test', restore } as unknown as LighthouseRuntime
    ;(globalThis as { [key: symbol]: unknown })[Symbol.for('mariner.lighthouse')] = runtime
    append(result('second', state('second', '{"state":{"b":2},"seen":[["c"],["d",4]]}') + state('bad', 'nope'), ''))
    await settle()
    expect(restore.mock.calls).toEqual([['second', { b: 2 }, [['c'], ['d', 4]]]])
    expect(document.head.querySelectorAll('script[data-mariner="lighthouse"]')).toHaveLength(3)
  })

  it('a stray marker (no result before it) leaves the page and touches nothing else', async () => {
    streaming()
    append('<p id="text">text</p><mariner-swap hidden></mariner-swap>')
    await settle()
    expect(document.getElementById('text')).not.toBeNull()
    expect(document.querySelector('mariner-swap')).toBeNull()
  })
})

describe('a page streamed in order: each island in place, begun by the bare marker after it', () => {
  const part: RenderedApp = {
    app: 'app1',
    head: '<script type="application/json" data-mariner="cargo" data-app="app1">{"ports":3}</script>',
    islands: [
      {
        app: 'app1',
        id: 'a',
        html: SERVER_HTML,
        attributes: { src: 'https://cdn.test/app1/navigator-1.js', ssr: '' },
        ms: 1,
      },
      { app: 'app1', id: 'b', attributes: { src: 'https://cdn.test/app1/navigator-1.js' }, ms: 1, error: 'it threw' },
    ],
  }

  it('hydrates the island at its marker, before the document ends; its head part goes first; a failed one mounts', async () => {
    const { navigator, hydrations, mounts } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    const stream = streaming()
    // As the parser adds it: the head part and the island (its children with it), then its marker
    const [before, after] = inOrderMarkup(part, { id: 'a', props: { title: 'A' } }).split(
      /(?=<mariner-swap hidden><\/mariner-swap>$)/,
    )
    append(before!)
    await settle()
    expect(document.head.querySelector('script[data-mariner="cargo"]')?.textContent).toBe('{"ports":3}')
    expect(imports).not.toHaveBeenCalled()
    const server = island('a').firstElementChild
    append(after!)
    await settle()
    expect(hydrations.map((one) => [one.element.id, one.props])).toEqual([['a', { title: 'A' }]])
    expect(hydrations[0].nodes[0]).toBe(server)
    expect(imports.mock.calls).toEqual([['https://cdn.test/app1/navigator-1.js']])

    // A failed render: its fallback, no ssr; it mounts at its marker
    const failed = inOrderMarkup(part, { id: 'b', props: { title: 'B' }, fallback: '<p>loading b</p>', head: false })
    append(failed.slice(0, failed.lastIndexOf('<mariner-swap')))
    await settle()
    expect(mounts).toEqual([])
    append('<mariner-swap hidden></mariner-swap>')
    await settle()
    expect(mounts.map((mount) => mount.element.id)).toEqual(['b'])
    expect(island('b').textContent).toBe('mounted: B')
    expect(events.map((event) => [event.type, event.id, event.detail.hydrated ?? false])).toEqual([
      ['mariner-island:mount', 'a', true],
      ['mariner-island:mount', 'b', false],
    ])
    // Every marker gone (the head part's with its template, each bare one once it began its island): none is a box
    // in the page's layout, a grid of islands included
    expect(document.querySelector('mariner-swap, template')).toBeNull()
    stream.end()
  })

  it('a bare marker begins the island before it, then leaves the page', async () => {
    const { navigator, hydrations } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    streaming()
    document.body.innerHTML = '<main id="grid" style="display: grid"></main>'
    const grid = document.getElementById('grid')!
    for (const id of ['a', 'b'])
      grid.insertAdjacentHTML(
        'beforeend',
        inOrderMarkup({ ...part, islands: [{ ...part.islands[0], id }] }, { id, head: false }),
      )
    expect(grid.querySelectorAll('mariner-swap[hidden]')).toHaveLength(2)
    await settle()
    expect(hydrations.map((one) => one.element.id)).toEqual(['a', 'b'])
    expect([...grid.children].map((child) => child.localName)).toEqual(['mariner-island', 'mariner-island'])
  })

  it('an island the parser has passed already (a runtime that loaded late) begins at once', async () => {
    const { navigator, hydrations } = navigatorDouble()
    imports.mockResolvedValue({ navigator })
    streaming()
    append(
      inOrderMarkup(part, { id: 'a', props: { title: 'A' }, head: false }).replace(
        '<mariner-swap hidden></mariner-swap>',
        '<p>next</p>',
      ),
    )
    await settle()
    expect(hydrations.map((one) => one.element.id)).toEqual(['a'])
  })
})
