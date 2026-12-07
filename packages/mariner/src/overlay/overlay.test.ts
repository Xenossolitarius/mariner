// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LIGHTHOUSE_GLOBAL } from '../lighthouse/exports'
import { createRuntime } from '../lighthouse/runtime'
import type { DevOverlayPage } from '../preview/shared'
import {
  logLine,
  marinerMeasures,
  mountedInstances,
  OVERLAY_TAG,
  pageLighthouse,
  readersLine,
  releasesLine,
  startOverlay,
  valuePreview,
} from './overlay'

type Page = { __MARINER__?: { releases?: Record<string, string>; dev?: DevOverlayPage } }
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

  it('lists each slice (owner, value, last writer and time, readers by app) and the log, newest first, live', async () => {
    const runtime = install()
    const cart = runtime.forApp('app1').lighthouse('cart', () => ({ items: ['a'], total: 1 }), { owner: true })
    runtime.forApp('app2').lighthouse('user')
    runtime
      .forApp('app2')
      .lighthouse('cart')
      .subscribe(() => {})
    runtime.forApp('app3').effect(() => void runtime.forApp('app3').lighthouse('cart').get())
    runtime.forApp('app3').effect(() => void runtime.forApp('app3').lighthouse('cart').get())
    devPage({ open: true })
    startOverlay()

    expect([...shadow().querySelectorAll('[data-slice]')].map((slice) => slice.getAttribute('data-slice'))).toEqual([
      'cart',
      'user',
    ])
    expect(text('[data-slice="cart"] [data-owner]')).toBe('owner app1')
    expect(text('[data-slice="cart"] [data-value]')).toBe('{"items":["a"],"total":1}')
    expect(text('[data-slice="cart"] [data-writer]')).toMatch(/^set by app1 at .+ · read by app2, app3 ×2$/)
    expect(text('[data-slice="user"] [data-owner]')).toBeNull()
    expect(text('[data-slice="user"] [data-writer]')).toBe('not set')

    // Opening the overlay started the log: the writes since are in it, and it draws them as they come
    cart.update((value) => ({ ...value!, total: 2 }))
    runtime.forApp('app2').emit('cart:checkout')
    await settle()
    expect(text('[data-slice="cart"] [data-value]')).toBe('{"items":["a"],"total":2}')
    expect(text('[data-key="lighthouse-log"] summary')).toBe('Log (2)')
    expect([...shadow().querySelectorAll('[data-entry]')].map((entry) => entry.firstChild!.textContent)).toEqual([
      'event cart:checkout · app2',
      'cart · app1 · total',
    ])
  })

  it('dev: a slice is set from its JSON (the page writing it), bad JSON says why, nothing redrawn while editing', async () => {
    const runtime = install()
    runtime.forApp('app1').lighthouse('cart', () => ({ total: 1 }), { owner: true })
    devPage({ open: true })
    startOverlay()
    const area = () => shadow().querySelector<HTMLTextAreaElement>('[data-slice="cart"] textarea')!
    const edit = () => shadow().querySelector<HTMLDetailsElement>('[data-slice="cart"] details')!
    expect(text('[data-slice="cart"] summary')).toBe('Edit')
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
    expect(text('[data-slice="cart"] [data-value]')).toBe('{"total":1}')

    shadow().querySelector<HTMLButtonElement>('[data-slice="cart"] [data-action="set"]')!.click()
    expect(runtime.forApp(null).lighthouse('cart').peek()).toEqual({ total: 5 })
    expect(text('[data-slice="cart"] [data-value]')).toBe('{"total":5}')
    expect(text('[data-slice="cart"] [data-writer]')).toMatch(/^set by page at /)
    // The edit stays open, its text the value now
    expect(edit().open).toBe(true)
    expect(JSON.parse(area().value)).toEqual({ total: 5 })

    area().value = '{ nope'
    area().dispatchEvent(new Event('input'))
    shadow().querySelector<HTMLButtonElement>('[data-slice="cart"] [data-action="set"]')!.click()
    expect(text('[data-slice="cart"] .error')).toMatch(/JSON/)
    expect(runtime.forApp(null).lighthouse('cart').peek()).toEqual({ total: 5 })
  })

  it("a build's overlay shows the slices without editing them, and starts the log when it opens", async () => {
    const runtime = install()
    const cart = runtime.forApp('app1').lighthouse('cart', () => 1)
    devPage({ open: false, mode: 'build', history: {} })
    const overlay = startOverlay()!
    cart.set(2)
    overlay.render(true)
    cart.set(3)
    await settle()
    expect(text('[data-slice="cart"] [data-value]')).toBe('3')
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

  it('says a value in one line (cut), who reads a slice, and what a log entry was', () => {
    expect(valuePreview({ a: 'x'.repeat(200) }, 20)).toBe('{"a":"xxxxxxxxxxxxx…')
    expect(valuePreview(undefined)).toBe('undefined')
    expect(valuePreview(10n)).toBe('10')
    expect(
      readersLine({
        subscribers: [
          { app: 'app1', count: 1 },
          { app: null, count: 1 },
        ],
        readers: [{ app: 'app1', count: 2 }],
      }),
    ).toBe('app1 ×3, page')
    expect(logLine({ type: 'write', key: 'cart', app: null, at: 0, source: 'persist' })).toBe('cart · page · persist')
    expect(logLine({ type: 'event', name: 'go', app: 'app1', at: 0 })).toBe('event go · app1')
  })
})
