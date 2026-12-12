// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LIGHTHOUSE_GLOBAL } from '../lighthouse/exports'
import { createRuntime } from '../lighthouse/runtime'
import type { MarinerPage } from '../navigator/types'
import type { DevOverlayPage } from '../preview/shared'
import { HELM_GLOBAL } from '../helm/exports'
import { installNavigation, uninstallNavigation } from '../helm/navigation-double'
import { createRuntime as createHelmRuntime } from '../helm/runtime'
import {
  logLine,
  marinerMeasures,
  mountedInstances,
  navigationLine,
  OVERLAY_TAG,
  pageLighthouse,
  pageHelm,
  readersLine,
  releasesLine,
  helmApps,
  startOverlay,
  valuePreview,
  writerLine,
} from './overlay'

type Page = { __MARINER__?: MarinerPage & { releases?: Record<string, string>; dev?: DevOverlayPage } }
const page = window as unknown as Page

const devPage = (overrides: Partial<DevOverlayPage> = {}): DevOverlayPage => {
  const dev: DevOverlayPage = {
    mode: 'dev',
    dir: 'http://localhost:3000/',
    apps: ['app1', 'app2', 'app3'],
    versions: { app1: '1.2.0', app3: '0.4.0' },
    preview: '_preview',
    nonce: '',
    errors: [],
    islands: new WeakMap(),
    loaded: { app1: 120 },
    ...overrides,
  }
  page.__MARINER__ = { dev }
  return dev
}

const measure = (name: string, detail: Record<string, unknown>) => performance.measure(name, { start: 0, detail })

const shadow = () => document.querySelector(OVERLAY_TAG)!.shadowRoot!
const text = (selector: string) => shadow().querySelector(selector)?.textContent ?? null

afterEach(() => {
  delete page.__MARINER__
  document.body.replaceChildren()
  document.head.replaceChildren()
  performance.clearMeasures()
  vi.restoreAllMocks()
})

describe('marinerMeasures', () => {
  it("reads the page's mariner:{app}:{phase} measures with their instance and release, nothing else", () => {
    measure('mariner:app1:mount', { app: 'app1', instance: 1 })
    measure('mariner:app3:import', { app: 'app3', src: '/app3/navigator.js', release: 'r2' })
    measure('other:thing', {})

    expect(marinerMeasures()).toEqual([
      { app: 'app1', phase: 'mount', ms: expect.any(Number), at: 0, instance: 1 },
      { app: 'app3', phase: 'import', ms: expect.any(Number), at: 0, release: 'r2' },
    ])
  })

  it('counts the instances mounted now: mounted and not unmounted since', () => {
    const at = { ms: 1, at: 0 }
    const measures = [
      { app: 'app1', phase: 'mount', instance: 1, ...at },
      { app: 'app1', phase: 'mount', instance: 2, ...at },
      { app: 'app1', phase: 'update', instance: 2, ...at },
      { app: 'app1', phase: 'unmount', instance: 1, ...at },
      { app: 'app2', phase: 'mount', instance: 1, ...at },
    ]
    expect(mountedInstances(measures, 'app1')).toBe(1)
    expect(mountedInstances(measures, 'app2')).toBe(1)
    expect(mountedInstances(measures, 'app3')).toBe(0)
  })
})

describe('startOverlay', () => {
  it('does nothing without the dev importmap.js', () => {
    expect(startOverlay()).toBeNull()
    expect(document.querySelector(OVERLAY_TAG)).toBeNull()
  })

  it('is hidden until shown, in a shadow root whose style carries the page’s nonce', () => {
    devPage({ nonce: 'n0nce' })
    const overlay = startOverlay()!

    const host = document.querySelector<HTMLElement>(OVERLAY_TAG)!
    expect(host.hidden).toBe(true)
    expect(shadow().querySelector('style')!.getAttribute('nonce')).toBe('n0nce')
    // Its markup stays in its shadow root: the page's selectors never see it
    expect(document.querySelector('.overlay')).toBeNull()

    overlay.render(true)
    expect(host.hidden).toBe(false)
  })

  it('lists the navigators on the page (version, release, islands, instances) and the apps running elsewhere', () => {
    const dev = devPage({ open: true })
    page.__MARINER__!.releases = { app3: 'canary-7' }
    const vue = Object.assign(document.createElement('mariner-island'), { id: 'cart' })
    vue.setAttribute('name', 'app1')
    const react = document.createElement('mariner-island')
    react.setAttribute('src', 'http://localhost:3000/app3/navigator.js')
    document.body.append(vue, react)
    dev.islands.set(vue, 'mounted')
    dev.islands.set(react, 'mount failed')
    measure('mariner:app1:mount', { app: 'app1', instance: 1 })
    measure('mariner:app1:mount', { app: 'app1', instance: 2 })
    measure('mariner:app1:unmount', { app: 'app1', instance: 2 })

    startOverlay()

    expect([...shadow().querySelectorAll('[data-app]')].map((block) => block.getAttribute('data-app'))).toEqual([
      'app1',
      'app3',
    ])
    expect(text('[data-app="app1"] [data-version]')).toBe('1.2.0')
    expect(text('[data-app="app1"] .muted:not([data-version])')).toMatch(
      /^navigator\.js at 120 ms · 1 instance mounted · last unmount [\d.]+ ms$/,
    )
    expect(text('[data-app="app1"] [data-island="cart"]')).toBe('#cart mounted')
    expect(text('[data-app="app3"] [data-release]')).toBe('release canary-7')
    expect(shadow().querySelector('[data-app="app3"] .state.failed')!.textContent).toBe('mount failed')
    expect(text('[data-elsewhere]')).toBe('Running, not on this page: app2')
  })

  it('shows the errors recorded, newest first, with a count; Clear empties them', () => {
    devPage({
      open: true,
      errors: [
        { at: 0, type: 'mariner:error', app: 'app1', phase: 'render', message: 'first' },
        { at: 0, type: 'mariner-island:error', app: 'app3', phase: 'import', message: 'second', release: 'r1' },
      ],
    })
    startOverlay()

    expect(text('.badge')).toBe('2 errors')
    expect([...shadow().querySelectorAll('.errors li strong')].map((strong) => strong.textContent)).toEqual([
      'app3 · import',
      'app1 · render',
    ])
    expect(text('.errors li')).toMatch(/second .* · release r1$/)

    shadow().querySelector<HTMLButtonElement>('[data-action="clear"]')!.click()
    expect(shadow().querySelector('.errors')).toBeNull()
    expect(shadow().querySelector<HTMLElement>('.badge')!.hidden).toBe(true)
  })

  it('reads an app’s cargo from the dev server when its Cargo opens, and keeps it open as it updates', async () => {
    const dev = devPage({ open: true })
    const fetch = vi.fn(async () =>
      Response.json({ cargo: true, run: { data: { user: 'ada' }, ms: 3, at: Date.now() } }),
    )
    vi.stubGlobal('fetch', fetch)
    try {
      startOverlay()
      const cargo = shadow().querySelector<HTMLDetailsElement>('[data-app="app1"] details')!
      cargo.open = true
      cargo.dispatchEvent(new Event('toggle'))
      await vi.waitFor(() => expect(text('[data-app="app1"] pre')).toContain('"user": "ada"'))

      expect(fetch).toHaveBeenCalledWith('http://localhost:3000/_preview/@cargo/app1', { cache: 'no-store' })
      expect(text('[data-app="app1"] details .state')).toMatch(/^Ran at .* in 3 ms$/)
      expect(shadow().querySelector<HTMLDetailsElement>('[data-app="app1"] details')!.open).toBe(true)

      // A change re-renders: the cargo stays read, not read again
      dev.notify!()
      await new Promise((resolve) => setTimeout(resolve, 80))
      expect(fetch).toHaveBeenCalledOnce()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("a build's overlay shows each app's releases in place of the cargo: live, canary, the one the page runs", () => {
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    devPage({
      open: true,
      mode: 'build',
      versions: {},
      preview: undefined,
      history: {
        app1: {
          live: 'r2',
          canary: { release: 'r3', share: 10 },
          recent: [
            { id: 'r3', at: '2026-12-03T10:00:00.000Z' },
            { id: 'r2', at: '2026-12-02T10:00:00.000Z' },
            { id: 'r1', at: '2026-12-01T10:00:00.000Z' },
          ],
        },
      },
    })
    page.__MARINER__!.releases = { app1: 'r3', app3: 'x' }
    measure('mariner:app1:mount', { app: 'app1', instance: 1 })
    measure('mariner:app3:mount', { app: 'app3', instance: 1 })
    try {
      startOverlay()
      expect(text('header strong')).toBe('Mariner')
      expect(shadow().querySelector('[role="dialog"]')!.getAttribute('aria-label')).toBe('Mariner overlay')
      expect(text('[data-app="app1"] [data-release]')).toBe('release r3')
      expect(text('[data-app="app1"] [data-history]')).toBe('live r2 · canary r3 (10%)')
      expect(text('[data-app="app1"] summary')).toBe('Releases (3)')
      const rows = [...shadow().querySelectorAll('[data-app="app1"] [data-release-id]')]
      expect(
        rows.map((row) => [
          row.getAttribute('data-release-id'),
          [...row.querySelectorAll('.tag')].map((tag) => tag.textContent),
        ]),
      ).toEqual([
        ['r3', ['canary 10%', 'this page']],
        ['r2', ['live']],
        ['r1', []],
      ])
      expect(rows[0].hasAttribute('data-running')).toBe(true)
      // An app the map knows no release of
      expect(text('[data-app="app3"] [data-history]')).toBe('No releases recorded')
      // No cargo: nothing to read from a preview server
      expect(shadow().querySelector('[data-action="cargo"]')).toBeNull()
      expect(fetch).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('says the live release and a canary in one line', () => {
    expect(releasesLine(undefined)).toBe('No releases recorded')
    expect(releasesLine({ live: null, canary: null, recent: [] })).toBe('no live release')
    expect(releasesLine({ live: 'a', canary: null, recent: [] })).toBe('live a')
  })

  it('close asks importmap.js to hide it (remembered for the tab)', () => {
    const dev = devPage({ open: true })
    dev.show = vi.fn()
    startOverlay()
    shadow().querySelector<HTMLButtonElement>('[data-action="close"]')!.click()
    expect(dev.show).toHaveBeenCalledWith(false)
  })
})

describe("the overlay's Lighthouse section", () => {
  const holder = globalThis as unknown as Record<symbol, unknown>
  const install = () => (holder[Symbol.for(LIGHTHOUSE_GLOBAL)] = createRuntime())
  const settle = () => new Promise((resolve) => setTimeout(resolve, 80))
  afterEach(() => {
    delete holder[Symbol.for(LIGHTHOUSE_GLOBAL)]
  })

  it("reads the page's runtime, never loads one: none, or one of another protocol, is no Lighthouse on this page", () => {
    devPage({ open: true })
    startOverlay()
    expect(text('[data-lighthouse="none"]')).toBe('No Lighthouse on this page')
    holder[Symbol.for(LIGHTHOUSE_GLOBAL)] = { protocol: 2, inspect: vi.fn() }
    expect(pageLighthouse()).toBeNull()
    install()
    expect(pageLighthouse()).toBe(holder[Symbol.for(LIGHTHOUSE_GLOBAL)])
  })

  it('shows a beacon’s tasks, how many run, and how long one took in the log', async () => {
    const runtime = install()
    let load = (_item: string) => {}
    const cart = runtime.forApp('app1').defineBeacon('cart', {
      initial: [] as string[],
      tasks: {
        addById: async (_, _id: string) => {
          const item = await new Promise<string>((resolve) => (load = resolve))
          return (items) => [...items, item]
        },
      },
    })
    devPage({ open: true })
    startOverlay()
    expect(text('[data-beacon="cart"] [data-tasks]')).toBe('async addById()')
    expect(text('[data-beacon="cart"] [data-actions]')).toBeNull()
    expect(text('[data-beacon="cart"] [data-pending]')).toBeNull()
    const call = cart.addById('42')
    await settle()
    expect(text('[data-beacon="cart"] [data-pending]')).toBe('1 running')
    load('lamp')
    await call
    await settle()
    expect(text('[data-beacon="cart"] [data-pending]')).toBeNull()
    expect(text('[data-entry="write"]')).toMatch(/^cart · app1 · addById\(\) · \d+ ms /)
  })

  it('lists each beacon (owners, actions, value, last writer with its action and time, readers by app) and the log, newest first, live', async () => {
    const runtime = install()
    const cart = runtime.forApp('app1').defineBeacon('cart', {
      initial: { items: ['a'], total: 1 },
      owner: ['app1', 'app2'],
      actions: { clear: () => ({ items: [] as string[], total: 0 }), keep: (value) => value },
    })
    runtime.forApp('app2').lighthouse('user')
    runtime
      .forApp('app2')
      .lighthouse('cart')
      .subscribe(() => {})
    runtime.forApp('app3').effect(() => void runtime.forApp('app3').lighthouse('cart').get())
    runtime.forApp('app3').effect(() => void runtime.forApp('app3').lighthouse('cart').get())
    devPage({ open: true })
    startOverlay()

    expect([...shadow().querySelectorAll('[data-beacon]')].map((beacon) => beacon.getAttribute('data-beacon'))).toEqual(
      ['cart', 'user'],
    )
    expect(text('[data-lighthouse] .row .muted')).toMatch(/ · 2 beacons$/)
    expect(text('[data-beacon="cart"] [data-owners]')).toBe('owned by app1, app2')
    expect(text('[data-beacon="cart"] [data-actions]')).toBe('clear() keep()')
    expect(text('[data-beacon="cart"] [data-undefined]')).toBeNull()
    expect(text('[data-beacon="cart"] [data-value]')).toBe('{"items":["a"],"total":1}')
    expect(text('[data-beacon="cart"] [data-writer]')).toMatch(/^set by app1 at .+ · read by app2, app3 ×2$/)
    expect(text('[data-beacon="user"] [data-owners]')).toBeNull()
    expect(text('[data-beacon="user"] [data-actions]')).toBeNull()
    expect(text('[data-beacon="user"] [data-undefined]')).toBe('not defined')
    expect(text('[data-beacon="user"] [data-writer]')).toBe('not set')

    // Opening the overlay started the log: the writes since are in it (an action call by its caller), and it draws
    // them as they come
    cart.update((value) => ({ ...value, total: 2 }))
    runtime.forApp('app2').emit('cart:checkout')
    runtime.forApp('app3').lighthouse<unknown, { keep: (value: unknown) => unknown }>('cart').keep()
    runtime.forApp('app3').lighthouse<unknown, { clear: () => unknown }>('cart').clear()
    await settle()
    expect(text('[data-beacon="cart"] [data-value]')).toBe('{"items":[],"total":0}')
    expect(text('[data-beacon="cart"] [data-writer]')).toMatch(
      /^set by app3 via clear\(\) at .+ · read by app2, app3 ×2$/,
    )
    expect(text('[data-key="lighthouse-log"] summary')).toBe('Log (4)')
    expect([...shadow().querySelectorAll('[data-entry]')].map((entry) => entry.firstChild!.textContent)).toEqual([
      'cart · app3 · clear() · items, total',
      'cart · app3 · keep() · unchanged',
      'event cart:checkout · app2',
      'cart · app1 · total',
    ])
  })

  it('dev: a beacon is set from its JSON (the page writing it, whoever owns it), bad JSON says why, nothing redrawn while editing', async () => {
    const runtime = install()
    runtime.forApp('app1').defineBeacon('cart', { initial: { total: 1 }, owner: 'app1' })
    devPage({ open: true })
    startOverlay()
    const area = () => shadow().querySelector<HTMLTextAreaElement>('[data-beacon="cart"] textarea')!
    const edit = () => shadow().querySelector<HTMLDetailsElement>('[data-beacon="cart"] details')!
    expect(text('[data-beacon="cart"] summary')).toBe('Edit')
    edit().open = true
    edit().dispatchEvent(new Event('toggle'))
    expect(JSON.parse(area().value)).toEqual({ total: 1 })

    const editing = area()
    editing.focus()
    editing.value = '{"total": 5}'
    editing.dispatchEvent(new Event('input'))
    runtime.forApp('app1').lighthouse('cart').set({ total: 2 })
    await settle()
    // Still the one being typed in
    expect(area()).toBe(editing)
    expect(text('[data-beacon="cart"] [data-value]')).toBe('{"total":1}')

    shadow().querySelector<HTMLButtonElement>('[data-beacon="cart"] [data-action="set"]')!.click()
    expect(runtime.forApp(null).lighthouse('cart').peek()).toEqual({ total: 5 })
    expect(text('[data-beacon="cart"] [data-value]')).toBe('{"total":5}')
    expect(text('[data-beacon="cart"] [data-writer]')).toMatch(/^set by page at /)
    // The edit stays open, its text the value now
    expect(edit().open).toBe(true)
    expect(JSON.parse(area().value)).toEqual({ total: 5 })

    area().value = '{ nope'
    area().dispatchEvent(new Event('input'))
    shadow().querySelector<HTMLButtonElement>('[data-beacon="cart"] [data-action="set"]')!.click()
    expect(text('[data-beacon="cart"] .error')).toMatch(/JSON/)
    expect(runtime.forApp(null).lighthouse('cart').peek()).toEqual({ total: 5 })
  })

  it("a build's overlay shows the beacons without editing them, and starts the log when it opens", async () => {
    const runtime = install()
    const cart = runtime.forApp('app1').defineBeacon('cart', { initial: 1 })
    devPage({ open: false, mode: 'build', history: {} })
    const overlay = startOverlay()!
    cart.set(2)
    overlay.render(true)
    cart.set(3)
    await settle()
    expect(text('[data-beacon="cart"] [data-value]')).toBe('3')
    expect(shadow().querySelector('textarea')).toBeNull()
    // Only what was written once it opened
    expect(
      runtime
        .inspect()
        .log()
        .map((entry) => entry.type === 'write' && entry.key),
    ).toEqual(['cart'])
    expect(text('[data-key="lighthouse-log"] summary')).toBe('Log (1)')
  })

  it('says a value in one line (cut), who wrote and reads a beacon, and what a log entry was', () => {
    expect(valuePreview({ a: 'x'.repeat(200) }, 20)).toBe('{"a":"xxxxxxxxxxxxx…')
    expect(valuePreview(undefined)).toBe('undefined')
    expect(valuePreview(10n)).toBe('10')
    const readers = {
      subscribers: [
        { app: 'app1', count: 1 },
        { app: null, count: 1 },
      ],
      readers: [{ app: 'app1', count: 2 }],
    }
    expect(readersLine(readers)).toBe('app1 ×3, page')
    expect(writerLine({ ...readers, subscribers: [], readers: [] })).toBe('not set')
    expect(writerLine({ ...readers, writer: undefined })).toBe('not set · read by app1 ×3, page')
    expect(writerLine({ subscribers: [], readers: [], writer: 'app3', action: 'clear', at: 0 })).toMatch(
      /^set by app3 via clear\(\) at \S/,
    )
    expect(logLine({ type: 'write', key: 'cart', app: null, at: 0, source: 'persist' })).toBe('cart · page · persist')
    expect(logLine({ type: 'write', key: 'cart', app: 'app3', at: 0, action: 'add', changed: ['items'] })).toBe(
      'cart · app3 · add() · items',
    )
    expect(logLine({ type: 'event', name: 'go', app: 'app1', at: 0 })).toBe('event go · app1')
  })
})

describe("the overlay's Helm section", () => {
  const holder = globalThis as unknown as Record<symbol, unknown>
  let helm: ReturnType<typeof createHelmRuntime> | undefined
  const install = () => (holder[Symbol.for(HELM_GLOBAL)] = helm = createHelmRuntime())
  const settle = () => new Promise((resolve) => setTimeout(resolve, 80))
  const lines = (selector: string) => [...shadow().querySelectorAll(selector)].map((node) => node.textContent)
  beforeEach(() => {
    history.replaceState(null, '', '/')
    installNavigation()
  })
  afterEach(() => {
    helm?.close()
    helm = undefined
    delete holder[Symbol.for(HELM_GLOBAL)]
    delete holder[Symbol.for(LIGHTHOUSE_GLOBAL)]
    uninstallNavigation()
    history.replaceState(null, '', '/')
  })

  it("reads the page's Helm, never loads one: none, or one of another protocol, is no Helm on this page", () => {
    devPage({ open: true })
    startOverlay()
    expect(text('[data-helm="none"]')).toBe('No Helm on this page')
    holder[Symbol.for(HELM_GLOBAL)] = { protocol: 2, inspect: vi.fn() }
    expect(pageHelm()).toBeNull()
    install()
    expect(pageHelm()).toBe(helm)
  })

  it("lists the tables by app (live, the map's), each live app's match and the navigations, newest first, live", async () => {
    devPage({ open: true })
    page.__MARINER__!.helm = { base: '/app', routes: { app3: { product: '/p/:id' } } }
    install()
    const shop = helm!.forApp('shop').defineRoutes({ home: '/shop', product: '/shop/:id' })
    const stop = shop.subscribe(() => {})
    helm!.forApp('cart').defineRoutes({ cart: '/cart' })
    helm!.forApp('shop').addGuard((navigation) => navigation.to.pathname !== '/app/shop/7')
    startOverlay()

    expect(text('[data-helm] .row .muted')).toBe(`${helm!.version} · base /app`)
    expect(lines('[data-routes] > .row')).toEqual(['app3map', 'shoplive', 'cartnot live'])
    expect(lines('[data-routes="shop"] li')).toEqual(['home /shop', 'product /shop/:id'])
    expect(text('[data-routes="shop"] [data-match]')).toBeNull()

    await helm!.forApp('shop').navigate('/app/shop/42').finished
    await helm!
      .forApp(null)
      .navigate('/app/shop/7')
      .finished.catch(() => {})
    await settle()
    expect(text('[data-routes="shop"] [data-match]')).toBe('matches product {"id":"42"}')
    expect(text('[data-routes="cart"] [data-match]')).toBeNull()
    expect(text('[data-key="helm-log"] summary')).toBe('Navigations (2)')
    expect(lines('[data-navigation]').map((line) => line!.replace(/ · \d+ ms .*$/, ''))).toEqual([
      '/app/shop/42 → /app/shop/7 · page · refused by shop',
      '/ → /app/shop/42 · shop · committed',
    ])

    // Not drawn again while the focus is in it: once it leaves
    const summary = shadow().querySelector<HTMLElement>('[data-key="helm-log"] summary')!
    summary.tabIndex = 0
    summary.focus()
    stop()
    await settle()
    expect(text('[data-routes="shop"] > .row')).toBe('shoplive')
    summary.blur()
    await settle()
    expect(text('[data-routes="shop"] > .row')).toBe('shopnot live')
  })

  it('says a navigation in one line, and groups the tables by app with its match', () => {
    const entry = { type: 'push', app: null, ms: 3, at: 0 } as const
    const origin = 'https://shop.example'
    expect(
      navigationLine({ ...entry, from: `${origin}/a`, to: 'https://elsewhere.example/b', status: 'aborted' }, origin),
    ).toBe('/a → https://elsewhere.example/b · page · aborted · 3 ms')
    expect(navigationLine({ ...entry, from: '/a', to: '/b', status: 'refused', refusedBy: null })).toBe(
      '/a → /b · page · refused by page · 3 ms',
    )
    expect(
      helmApps(
        [
          { app: 'shop', live: true, routes: { home: '/' } },
          { app: null, live: false, routes: { '/x': '/x' } },
          { app: 'shop', live: false, routes: { list: '/list' } },
        ],
        [{ app: 'shop', name: 'home', params: {} }],
      ),
    ).toEqual(
      new Map([
        [
          'shop',
          {
            tables: [
              { app: 'shop', live: true, routes: { home: '/' } },
              { app: 'shop', live: false, routes: { list: '/list' } },
            ],
            match: { app: 'shop', name: 'home', params: {} },
          },
        ],
        ['page', { tables: [{ app: null, live: false, routes: { '/x': '/x' } }] }],
      ]),
    )
  })
})
