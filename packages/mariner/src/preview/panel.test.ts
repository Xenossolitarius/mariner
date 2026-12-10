// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, it, expect, vi } from 'vitest'
import type { MarinerIslandElement } from '../island/element'
import { HELM_GLOBAL } from '../helm/exports'
import { CSS_DEV_ATTRIBUTE, CSS_LINK_ATTRIBUTE } from '../constants/render'
import {
  type IslandTimings,
  mountedState,
  parsePropsInput,
  previewHelmBase,
  recordErrors,
  renderedState,
  resetPanel,
  startPreviewPanel,
  PANEL_TAG,
  type PanelConfig,
  takeMeasures,
} from './panel'
import { CSS_DEV_LINK, CSS_LINK } from './shared'

const config: PanelConfig = {
  mode: 'dev',
  base: '/_preview',
  apps: ['app1', 'app2'],
  available: ['app1', 'app2', 'app3'],
}

class FakeEventSource {
  static last: FakeEventSource | null = null
  listeners: ((event: MessageEvent) => void)[] = []
  constructor(public url: string) {
    FakeEventSource.last = this
  }
  addEventListener(_type: string, listener: (event: MessageEvent) => void) {
    this.listeners.push(listener)
  }
  close() {}
}

/** A page as the server writes it: islands, then the panel's element */
const page = (islands: string, settings: PanelConfig = config) => {
  document.body.innerHTML =
    `<main>${islands}</main>` + `<${PANEL_TAG} config='${JSON.stringify(settings)}'></${PANEL_TAG}>`
  return startPreviewPanel()
}

/** An island as the page writes it (no runtime here: a plain element, its props an expando property) */
const island = (app: string, n = 1) =>
  `<mariner-island id="mariner-preview-${app}-${n}" name="${app}" data-mariner-preview="${app}"><p>Loading…</p></mariner-island>`

const byId = (id: string) => document.getElementById(id) as MarinerIslandElement
const click = (root: ShadowRoot, selector: string) => (root.querySelector(selector) as HTMLButtonElement).click()

beforeAll(() => {
  recordErrors()
})
beforeEach(() => {
  vi.stubGlobal('EventSource', FakeEventSource)
  sessionStorage.clear()
})
afterEach(() => {
  resetPanel()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('parsePropsInput', () => {
  it('takes a JSON object (empty text is {}), and says why anything else is not props', () => {
    expect(parsePropsInput('{ "title": "Hi", "n": 2 }')).toEqual({ props: { title: 'Hi', n: 2 } })
    expect(parsePropsInput('  ')).toEqual({ props: {} })
    expect(parsePropsInput('{ title: 1 }')).toEqual({ error: expect.stringMatching(/^Not JSON: /) })
    expect(parsePropsInput('[1]')).toEqual({ error: 'Props are a JSON object' })
    expect(parsePropsInput('null')).toEqual({ error: 'Props are a JSON object' })
    expect(parsePropsInput('"text"')).toEqual({ error: 'Props are a JSON object' })
  })
})

describe('previewHelmBase', () => {
  type Page = { __MARINER__?: { helm?: { base?: string; routes?: object } } }
  const holder = globalThis as unknown as Record<symbol, unknown> & Page
  afterEach(() => {
    delete holder.__MARINER__
    delete holder[Symbol.for(HELM_GLOBAL)]
    history.replaceState(null, '', '/')
  })

  it("sets the page's Helm base to the page's path before the apps load; a route below it stays", () => {
    history.replaceState(null, '', '/_preview/app1/shop/42?tab=reviews#top')
    const routes = { app1: {} }
    holder.__MARINER__ = { helm: { routes } }
    previewHelmBase({ ...config, helmBase: '/_preview/app1' })
    expect(location.pathname + location.search + location.hash).toBe('/_preview/app1/shop/42?tab=reviews#top')
    // The object importmap.js made, changed
    expect(holder.__MARINER__).toEqual({ helm: { routes, base: '/_preview/app1' } })
  })

  it('the old forms move to the base: ?apps= dropped, the rest of the query and the hash kept', () => {
    history.replaceState({ kept: 1 }, '', '/_preview?apps=app1,app3&debug=1#x')
    previewHelmBase({ ...config, helmBase: '/_preview/app1,app3' })
    expect(location.pathname + location.search + location.hash).toBe('/_preview/app1,app3?debug=1#x')
    expect(history.state).toEqual({ kept: 1 })
    history.replaceState(null, '', '/_preview/')
    previewHelmBase({ ...config, helmBase: '/_preview/@all' })
    expect(location.pathname + location.search).toBe('/_preview/@all')
    // A page that names none (an older server) is left alone
    history.replaceState(null, '', '/_preview')
    previewHelmBase(config)
    expect(location.pathname).toBe('/_preview')
    expect(holder.__MARINER__).toEqual({ helm: { base: '/_preview/@all' } })
  })

  it('a Helm already on the page (protocol 1) takes the base at once; another protocol is left alone', () => {
    history.replaceState(null, '', '/_preview/app1')
    const setBase = vi.fn()
    holder[Symbol.for(HELM_GLOBAL)] = { protocol: 1, forApp: () => ({ setBase }) }
    previewHelmBase({ ...config, helmBase: '/_preview/app1' })
    expect(setBase).toHaveBeenCalledWith('/_preview/app1')
    holder[Symbol.for(HELM_GLOBAL)] = { protocol: 2, forApp: () => ({ setBase }) }
    previewHelmBase({ ...config, helmBase: '/_preview/app1' })
    expect(setBase).toHaveBeenCalledTimes(1)
  })

  it('the panel sets it as it starts', () => {
    history.replaceState(null, '', '/_preview?apps=app1,app2')
    document.body.innerHTML = `<${PANEL_TAG} config='${JSON.stringify({ ...config, helmBase: '/_preview/app1,app2' })}'></${PANEL_TAG}>`
    startPreviewPanel()
    expect(location.pathname).toBe('/_preview/app1,app2')
    expect(holder.__MARINER__?.helm).toEqual({ base: '/_preview/app1,app2' })
  })
})

describe('takeMeasures', () => {
  it("keeps each island's last import, mount, update and unmount, by the id its measures name", () => {
    const timings: IslandTimings = new Map()
    const entry = (name: string, duration: number, detail: unknown) =>
      ({ name, duration, detail, entryType: 'measure' }) as unknown as PerformanceMeasure
    const changed = takeMeasures(timings, [
      entry('mariner:app1:import', 12.34, { app: 'app1', src: '/app1/navigator.js', id: 'one' }),
      entry('mariner:app1:mount', 4.06, { app: 'app1', instance: 1, id: 'one' }),
      entry('mariner:app1:update', 1, { app: 'app1', instance: 1, id: 'one' }),
      entry('mariner:app1:update', 2.25, { app: 'app1', instance: 1, id: 'one' }),
      entry('mariner:app2:mount', 3, { app: 'app2', instance: 1, id: 'two' }),
      // No id (an element without one), another phase, not Mariner's: left out
      entry('mariner:app2:mount', 9, { app: 'app2', instance: 2 }),
      entry('mariner:app2:render', 9, { id: 'two' }),
      entry('other', 9, { id: 'two' }),
    ])
    expect([...changed]).toEqual(['one', 'two'])
    expect(Object.fromEntries([...timings].map(([id, phases]) => [id, Object.fromEntries(phases)]))).toEqual({
      one: { import: 12.3, mount: 4.1, update: 2.3 },
      two: { mount: 3 },
    })
  })
})

describe('startPreviewPanel', () => {
  it("shows each island's last measures next to its props, as they come", async () => {
    performance.clearMeasures()
    performance.measure('mariner:app1:mount', {
      start: 0,
      duration: 4,
      detail: { app: 'app1', id: 'mariner-preview-app1-1' },
    })
    const root = page(island('app1') + island('app1', 2))
    const timings = (id: string) =>
      [...root.querySelectorAll(`[data-island="${id}"] .timings [data-phase]`)].map((span) => span.textContent)
    expect(root.querySelector('[data-island="mariner-preview-app1-1"] .timings')!.getAttribute('aria-label')).toBe(
      'Measures of mariner-preview-app1-1',
    )
    expect(timings('mariner-preview-app1-1')).toEqual(['mount 4 ms'])
    expect(timings('mariner-preview-app1-2')).toEqual([])

    performance.measure('mariner:app1:import', {
      start: 0,
      duration: 10,
      detail: { app: 'app1', id: 'mariner-preview-app1-2' },
    })
    performance.measure('mariner:app1:update', {
      start: 0,
      duration: 1.5,
      detail: { app: 'app1', id: 'mariner-preview-app1-1' },
    })
    await vi.waitFor(() => expect(timings('mariner-preview-app1-1')).toEqual(['mount 4 ms', 'update 1.5 ms']))
    expect(timings('mariner-preview-app1-2')).toEqual(['import 10 ms'])
    performance.clearMeasures()
  })

  it("gives its styles the page's CSP nonce (Vite's meta tag), when there is one", () => {
    expect(page(island('app1')).querySelector('style')!.hasAttribute('nonce')).toBe(false)
    resetPanel()

    const meta = document.createElement('meta')
    meta.setAttribute('property', 'csp-nonce')
    meta.setAttribute('nonce', 'panel-nonce')
    document.head.append(meta)
    try {
      expect(page(island('app1')).querySelector('style')!.getAttribute('nonce')).toBe('panel-nonce')
    } finally {
      meta.remove()
    }
  })

  it("renders in its element's shadow root: each app, its islands, and links to every app", () => {
    const root = page(island('app1') + island('app2'))
    expect(document.querySelector(PANEL_TAG)!.shadowRoot).toBe(root)
    expect([...root.querySelectorAll('.app')].map((app) => app.getAttribute('data-app'))).toEqual(['app1', 'app2'])
    expect(root.querySelector('[data-app="app1"] .instance code')!.textContent).toBe('#mariner-preview-app1-1')
    expect(root.querySelector('header .mode')!.textContent).toBe('dev')
    expect([...root.querySelectorAll('nav a')].map((a) => a.getAttribute('href'))).toEqual([
      '/_preview',
      '/_preview/app1',
      '/_preview/app2',
      '/_preview/app3',
    ])
    // Nothing of it is in the page's DOM
    expect(document.querySelector('.panel')).toBeNull()
    expect(FakeEventSource.last!.url).toBe('/_preview/@events')
  })

  it("sets the island's props from the editor, and shows why when they are not an object", () => {
    const root = page(island('app1'))
    const target = byId('mariner-preview-app1-1')
    const editor = root.querySelector('textarea') as HTMLTextAreaElement
    expect(editor.getAttribute('aria-label')).toBe('Props of mariner-preview-app1-1')
    expect(editor.value).toBe('{}')

    editor.value = '{ "title": "Hello" }'
    click(root, '[data-action="apply"]')
    expect(target.props).toEqual({ title: 'Hello' })
    expect(root.querySelector('[role="alert"]')!.textContent).toBe('')

    editor.value = '{ broken'
    click(root, '[data-action="apply"]')
    expect(root.querySelector('[role="alert"]')!.textContent).toMatch(/^Not JSON: /)
    expect(target.props).toEqual({ title: 'Hello' })
  })

  it('unmounts an island (out of the page, a marker in its place) and remounts it where it was', () => {
    const root = page(island('app1') + '<p id="after">after</p>')
    const target = byId('mariner-preview-app1-1')
    click(root, '[data-action="unmount"]')
    expect(target.isConnected).toBe(false)
    expect(root.querySelector('.state')!.textContent).toBe('unmounted')
    expect(document.querySelector('main')!.firstChild!.nodeType).toBe(Node.COMMENT_NODE)

    click(root, '[data-action="remount"]')
    expect(target.isConnected).toBe(true)
    expect(target.nextElementSibling!.id).toBe('after')
    expect(root.querySelector('[data-action="unmount"]')!.textContent).toBe('Unmount')
  })

  it('adds an instance after the last one, with its props and a fallback, and controls it too', () => {
    const root = page(island('app1') + '<p id="after">after</p>')
    byId('mariner-preview-app1-1').props = { title: 'Hi' }
    click(root, '[data-app="app1"] [data-action="add"]')
    const added = byId('mariner-preview-app1-2')
    expect(added.previousElementSibling!.id).toBe('mariner-preview-app1-1')
    expect(added.getAttribute('name')).toBe('app1')
    expect(added.getAttribute('data-mariner-preview')).toBe('app1')
    expect(added.props).toEqual({ title: 'Hi' })
    expect(added.textContent).toBe('Loading app1…')
    expect(root.querySelectorAll('[data-app="app1"] .instance')).toHaveLength(2)

    // After the last one, unmounted or not
    click(root, '[data-island="mariner-preview-app1-2"] [data-action="unmount"]')
    click(root, '[data-app="app1"] [data-action="add"]')
    const third = byId('mariner-preview-app1-3')
    expect(third.nextElementSibling!.id).toBe('after')
  })

  it('adds the first instance of an app with none before the panel', () => {
    const root = page(island('app1'))
    click(root, '[data-app="app2"] [data-action="add"]')
    expect(byId('mariner-preview-app2-1').nextElementSibling!.tagName.toLowerCase()).toBe(PANEL_TAG)
  })

  it("shows each island's state from its events", () => {
    const root = page(island('app1'))
    const target = byId('mariner-preview-app1-1')
    target.dispatchEvent(new CustomEvent('mariner-island:mount', { bubbles: true, detail: {} }))
    expect(root.querySelector('.state')!.textContent).toBe('mounted')
    target.dispatchEvent(
      new CustomEvent('mariner-island:error', { bubbles: true, detail: { name: 'app1', phase: 'update', error: 'x' } }),
    )
    expect(root.querySelector('.state')!.textContent).toBe('update failed')
    expect(root.querySelector('.state')!.classList.contains('failed')).toBe(true)
  })

  it("lists the islands' errors and the page's uncaught ones, with a count, until cleared", () => {
    const root = page(island('app1'))
    const errors = root.querySelector('.errors-block') as HTMLElement
    expect(errors.hidden).toBe(true)
    byId('mariner-preview-app1-1').dispatchEvent(
      new CustomEvent('mariner-island:error', {
        bubbles: true,
        detail: { name: 'app1', url: '/app1/navigator.js', phase: 'mount', error: new Error('boom') },
      }),
    )
    window.dispatchEvent(new ErrorEvent('error', { message: 'Uncaught TypeError: x is undefined' }))
    expect([...root.querySelectorAll('.errors li')].map((li) => li.textContent)).toEqual([
      'app1 · mount boom',
      'window Uncaught TypeError: x is undefined',
    ])
    expect(root.querySelector('.badge')!.textContent).toBe('2 errors')
    expect(errors.hidden).toBe(false)

    click(root, '[data-action="clear"]')
    expect(root.querySelectorAll('.errors li')).toHaveLength(0)
    expect((root.querySelector('.badge') as HTMLElement).hidden).toBe(true)
  })

  it("reads an app's cargo once one of its islands mounted, and again on Refresh", async () => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      Response.json({ cargo: true, run: { data: { user: 'Ada' }, ms: 4, at: Date.now() } }),
    )
    vi.stubGlobal('fetch', fetch)
    const root = page(island('app1') + island('app2'))
    byId('mariner-preview-app2-1').dispatchEvent(new CustomEvent('mariner-island:mount', { bubbles: true }))
    byId('mariner-preview-app1-1').dispatchEvent(new CustomEvent('mariner-island:mount', { bubbles: true }))
    byId('mariner-preview-app1-1').dispatchEvent(new CustomEvent('mariner-island:mount', { bubbles: true }))
    await vi.waitFor(() =>
      expect(root.querySelector('[data-app="app1"] .cargo-details .state')!.textContent).toMatch(/^Ran at .* in 4 ms$/),
    )
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(['/_preview/@cargo/app2', '/_preview/@cargo/app1'])
    expect(JSON.parse(root.querySelector('[data-app="app1"] pre.cargo')!.textContent!)).toEqual({ user: 'Ada' })

    fetch.mockImplementation(async () => Response.json({ cargo: 'build' }))
    click(root, '[data-app="app1"] [data-action="cargo"]')
    await vi.waitFor(() =>
      expect(root.querySelector('[data-app="app1"] .cargo-details .state')!.textContent).toBe(
        'In navigator.js since the build (cargo mode build)',
      ),
    )
    expect((root.querySelector('[data-app="app1"] pre.cargo') as HTMLElement).hidden).toBe(true)

    // sail serve names the mode of a cargo it runs per request
    fetch.mockImplementation(async () =>
      Response.json({ cargo: true, mode: 'inline', run: { data: { user: 'Grace' }, ms: 2, at: Date.now() } }),
    )
    click(root, '[data-app="app1"] [data-action="cargo"]')
    await vi.waitFor(() =>
      expect(root.querySelector('[data-app="app1"] .cargo-details .state')!.textContent).toMatch(
        /^Inline in navigator\.js, per request\. Ran at .* in 2 ms$/,
      ),
    )
    expect(JSON.parse(root.querySelector('[data-app="app1"] pre.cargo')!.textContent!)).toEqual({ user: 'Grace' })

    // Cargo from the page: a build's says so (no run); sail dev's sample says it is one
    fetch.mockImplementation(async () => Response.json({ cargo: 'page' }))
    click(root, '[data-app="app1"] [data-action="cargo"]')
    await vi.waitFor(() =>
      expect(root.querySelector('[data-app="app1"] .cargo-details .state')!.textContent).toBe(
        'From the page (cargo mode page): a render call gives it, or the backend embeds it',
      ),
    )
    fetch.mockImplementation(async () =>
      Response.json({ cargo: true, mode: 'page', run: { data: { sample: true }, ms: 3, at: Date.now() } }),
    )
    click(root, '[data-app="app1"] [data-action="cargo"]')
    await vi.waitFor(() =>
      expect(root.querySelector('[data-app="app1"] .cargo-details .state')!.textContent).toMatch(
        /^From the page \(cargo mode page\); else cargo\.ts, sample data in sail dev\. Ran at .* in 3 ms$/,
      ),
    )
  })

  it('remembers being collapsed for the session', () => {
    const root = page(island('app1'))
    const toggle = root.querySelector('header button') as HTMLButtonElement
    toggle.click()
    expect(root.querySelector('.panel')!.classList.contains('collapsed')).toBe(true)
    expect(toggle.getAttribute('aria-label')).toBe('Expand the panel')
    const again = page(island('app1'))
    expect(again.querySelector('.panel')!.classList.contains('collapsed')).toBe(true)
  })
})

describe('startPreviewPanel — server rendering (sail dev)', () => {
  const ssrConfig: PanelConfig = {
    ...config,
    ssr: {
      on: true,
      apps: ['app1'],
      renders: {
        'mariner-preview-app1-1': { ms: 12 },
        'mariner-preview-app1-2': { ms: 3, error: 'boom. The island fell back to rendering in the browser' },
        'mariner-preview-app1-3': { ms: 2, error: 'boom. The island fell back to rendering in the browser' },
      },
    },
  }
  const states = (root: ShadowRoot) =>
    [...root.querySelectorAll('[data-app="app1"] .instance .state')].map((s) => s.textContent)
  const mount = (id: string, hydrated?: true) =>
    byId(id).dispatchEvent(
      new CustomEvent('mariner-island:mount', {
        bubbles: true,
        detail: { name: 'app1', ...(hydrated && { hydrated }) },
      }),
    )

  it("shows each island's server render, then hydrated or mounted; a failure once in the errors", () => {
    const root = page(island('app1', 1) + island('app1', 2) + island('app1', 3), ssrConfig)
    expect(states(root)).toEqual(['server-rendered in 12 ms', 'server render failed', 'server render failed'])
    mount('mariner-preview-app1-1', true)
    mount('mariner-preview-app1-2')
    expect(states(root).slice(0, 2)).toEqual([
      'hydrated · server 12 ms',
      'mounted in the browser (server render failed)',
    ])
    expect([...root.querySelectorAll('.errors li')].map((li) => li.textContent)).toEqual([
      'app1 · server render boom. The island fell back to rendering in the browser',
    ])
    expect(root.querySelector('.ssr')!.textContent).toBe('Server rendering on (app1)Turn off')
  })

  it('offers turning it on where it is off; nothing of it on a page without such apps', () => {
    const off = page(island('app1'), { ...config, ssr: { on: false, apps: ['app1'], renders: {} } })
    expect(off.querySelector('.ssr')!.textContent).toBe('Server rendering off (app1)Turn on')
    expect(states(off)).toEqual(['loading'])
    expect(page(island('app1')).querySelector('.ssr')).toBeNull()
  })

  it('lists a hydration mismatch as one: the app runs on', () => {
    const root = page(island('app1'), ssrConfig)
    byId('mariner-preview-app1-1').dispatchEvent(
      new CustomEvent('mariner-island:error', {
        bubbles: true,
        detail: { name: 'app1', phase: 'hydrate', info: 'mismatch', error: new Error('Hydration failed') },
      }),
    )
    expect(states(root)).toEqual(['hydrated with a mismatch'])
    mount('mariner-preview-app1-1', true)
    expect(states(root)).toEqual(['hydrated with a mismatch · server 12 ms'])
    expect(root.querySelector('.instance .state')!.classList.contains('failed')).toBe(true)
    expect([...root.querySelectorAll('.errors li')].map((li) => li.textContent)).toEqual([
      'app1 · hydration mismatch Hydration failed',
    ])
  })

  it("removes sail dev's CSS links of an app once one of its islands mounted (its own styles are on); a build's stay", () => {
    page(island('app1') + island('app2'), ssrConfig)
    document.head.innerHTML = [
      `<link rel="stylesheet" href="/a.css" ${CSS_LINK}="app1" ${CSS_DEV_LINK}>`,
      `<link rel="stylesheet" href="/b.css" ${CSS_LINK}="app2" ${CSS_DEV_LINK}>`,
      // A build's CSS file (sail serve --preview): the app's code skipped its styles for it
      `<link rel="stylesheet" href="/app1/style-1.css" ${CSS_LINK}="app1">`,
    ].join('')
    mount('mariner-preview-app1-1', true)
    expect([...document.querySelectorAll('link')].map((link) => link.getAttribute('href'))).toEqual([
      '/b.css',
      '/app1/style-1.css',
    ])
    expect(CSS_LINK).toBe(CSS_LINK_ATTRIBUTE)
    expect(CSS_DEV_LINK).toBe(CSS_DEV_ATTRIBUTE)
    document.head.innerHTML = ''
  })

  it('words the states', () => {
    expect(renderedState(undefined)).toBe('loading')
    expect(mountedState(false, undefined, false)).toBe('mounted')
    expect(mountedState(true, undefined, false)).toBe('hydrated')
    expect(mountedState(true, { ms: 4 }, true)).toBe('hydrated with a mismatch · server 4 ms')
    // A kept render the render service replayed (ssr: { cache })
    expect(renderedState({ ms: 1, cached: true })).toBe('server-rendered in 1 ms (kept)')
    expect(mountedState(true, { ms: 1, cached: true }, false)).toBe('hydrated · server 1 ms (kept)')
  })

  it("lists an app whose renders differ for the same inputs once (sail dev's check of ssr: { cache })", () => {
    const varies = 'app1: an island rendered other HTML'
    const root = page(island('app1', 1) + island('app1', 2), {
      ...config,
      ssr: {
        on: true,
        apps: ['app1'],
        renders: { 'mariner-preview-app1-1': { ms: 2, varies }, 'mariner-preview-app1-2': { ms: 1, varies } },
      },
    })
    expect(states(root)).toEqual(['server-rendered in 2 ms', 'server-rendered in 1 ms'])
    expect([...root.querySelectorAll('.errors li')].map((li) => li.textContent)).toEqual([
      `app1 · server cache ${varies}`,
    ])
  })

  it('keeps the hydrate measure as the other phases', () => {
    const timings: IslandTimings = new Map()
    const measure = { name: 'mariner:app1:hydrate', duration: 4.26, detail: { id: 'x' } } as unknown as PerformanceEntry
    expect([...takeMeasures(timings, [measure])]).toEqual(['x'])
    expect(timings.get('x')?.get('hydrate')).toBe(4.3)
  })
})
