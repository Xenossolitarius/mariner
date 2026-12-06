// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DevOverlayPage } from '../preview/shared'
import { marinerMeasures, mountedInstances, OVERLAY_TAG, releasesLine, startOverlay } from './overlay'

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
