// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest'
import type { DevOverlayPage } from '../../preview/shared'
import {
  createDevClientScript,
  devClientPath,
  devLighthousePath,
  devHelmPath,
  refreshRuntimes,
  usesReactRefresh,
  usesVue,
} from './dev-client'

type Renderer = { setRefreshHandler: (handler: unknown) => void; scheduleRefresh: () => void }
type Hook = {
  renderers: Map<number, Renderer>
  inject: (renderer: Renderer) => number
  __mariner?: boolean
}
type RefreshGlobals = {
  $RefreshReg$?: unknown
  $RefreshSig$?: () => (type: unknown) => unknown
  __vite_plugin_react_preamble_installed__?: boolean
  __REACT_DEVTOOLS_GLOBAL_HOOK__?: Hook
}

const globals = window as unknown as RefreshGlobals

/** What the scripts `run` ran loaded with `import()` (the URLs) */
const imported = vi.fn((_url: string) => Promise.resolve({}))

/**
 * Runs the script as a classic script of the page would, `document.currentScript` being the tag that loaded it.
 * Its `import()` calls go to {@link imported} (jsdom loads no module)
 */
const run = (source: string, src?: string) => {
  const tag = document.createElement('script')
  if (src) tag.src = src
  document.head.append(tag)
  const current = vi.spyOn(document, 'currentScript', 'get').mockReturnValue(src ? tag : null)
  try {
    // oxlint-disable-next-line typescript/no-implied-eval -- the generated script, run as the page would
    new Function('__import', source.replace(/\bimport\(/g, '__import('))(imported)
  } finally {
    current.mockRestore()
  }
  return tag
}

const importMapOf = () =>
  JSON.parse(document.querySelector('script[type="importmap"]')!.textContent!) as { imports: Record<string, string> }

afterEach(() => {
  imported.mockClear()
  document.head.replaceChildren()
  delete globals.$RefreshReg$
  delete globals.$RefreshSig$
  delete globals.__vite_plugin_react_preamble_installed__
  delete globals.__REACT_DEVTOOLS_GLOBAL_HOOK__
  delete (window as { __VUE_HMR_RUNTIME__?: unknown }).__VUE_HMR_RUNTIME__
})

type VueHmr = {
  createRecord: (id: string, definition: object) => boolean
  rerender: (id: string, render: () => string) => void
  reload: (id: string, definition: object) => void
}

/** A Vue copy as its runtime-core is in development: its own records, its global set as it loads (the last one wins) */
const vueCopy = () => {
  const records = new Map<string, { definition: { render?: () => string }; instances: Set<{ html: string }> }>()
  const runtime: VueHmr = {
    createRecord: (id, definition) => {
      if (records.has(id)) return false
      records.set(id, { definition, instances: new Set() })
      return true
    },
    rerender: (id, render) => {
      const record = records.get(id)
      if (!record) return
      record.definition.render = render
      for (const instance of record.instances) instance.html = render()
    },
    reload: (id, definition) => {
      const record = records.get(id)
      if (!record) return
      Object.assign(record.definition, definition)
      for (const instance of record.instances) instance.html = record.definition.render!()
    },
  }
  ;(window as { __VUE_HMR_RUNTIME__?: VueHmr }).__VUE_HMR_RUNTIME__ = runtime
  return {
    runtime,
    /** A component instance this copy renders (its own record, made when missing: Vue's registerHMR) */
    mount: (id: string, definition: { render: () => string }) => {
      if (!records.has(id)) records.set(id, { definition, instances: new Set() })
      const instance = { html: definition.render() }
      records.get(id)!.instances.add(instance)
      return instance
    },
  }
}

const vueGlobal = () => (window as { __VUE_HMR_RUNTIME__?: VueHmr }).__VUE_HMR_RUNTIME__

describe('createDevClientScript', () => {
  it('adds an import map after itself naming every app, on the origin and base it was loaded from', () => {
    const source = createDevClientScript({
      apps: ['app1', 'shared'],
      refresh: [],
      url: 'http://localhost:3000/importmap.js',
    })
    const tag = run(source, 'http://192.168.1.20:3000/mfe/importmap.js')

    expect(tag.nextElementSibling?.getAttribute('type')).toBe('importmap')
    expect(importMapOf()).toEqual({
      imports: {
        'navigator:app1': 'http://192.168.1.20:3000/mfe/app1/navigator.js',
        'navigator:shared': 'http://192.168.1.20:3000/mfe/shared/navigator.js',
      },
    })
    // No React app: no preamble, no module script
    expect(globals.$RefreshReg$).toBeUndefined()
    expect(document.querySelectorAll('script[type="module"]')).toHaveLength(0)
    expect(source).not.toContain('Refresh')
  })

  it("maps mariner-fe/lighthouse to the core the dev server serves, next to itself: the URL the apps' facades import", () => {
    const source = createDevClientScript({
      apps: ['app1'],
      refresh: [],
      url: 'http://localhost:3000/importmap.js',
      lighthouse: '_shared/mariner-fe@2/lighthouse.js',
    })
    run(source, 'http://192.168.1.20:3000/mfe/importmap.js')
    expect(importMapOf().imports).toEqual({
      'navigator:app1': 'http://192.168.1.20:3000/mfe/app1/navigator.js',
      'mariner-fe/lighthouse': 'http://192.168.1.20:3000/mfe/_shared/mariner-fe@2/lighthouse.js',
    })
  })

  it("maps mariner-fe/helm to the dev core and notes the apps' routes for the page (window.__MARINER__.helm.routes)", () => {
    const page = window as unknown as {
      __MARINER__?: { helm?: { base?: string; routes?: Record<string, Record<string, string>> } }
    }
    page.__MARINER__ = { helm: { base: '/app', routes: { host: { home: '/' } } } }
    const source = createDevClientScript({
      apps: ['shop'],
      refresh: [],
      url: 'http://localhost:3000/importmap.js',
      helm: '_shared/mariner-fe@2/helm.js',
      routes: { shop: { product: '/shop/:id' } },
    })
    run(source, 'http://localhost:3000/mfe/importmap.js')
    expect(importMapOf().imports['mariner-fe/helm']).toBe('http://localhost:3000/mfe/_shared/mariner-fe@2/helm.js')
    // Merged into what the page set
    expect(page.__MARINER__?.helm).toEqual({
      base: '/app',
      routes: { host: { home: '/' }, shop: { product: '/shop/:id' } },
    })
    // Typed params beside the patterns
    const typed = createDevClientScript({
      apps: ['shop'],
      refresh: [],
      url: 'http://localhost:3000/importmap.js',
      routes: { shop: { product: { path: '/shop/:id', params: { id: 'number' } } } },
    })
    page.__MARINER__ = {}
    run(typed, 'http://localhost:3000/mfe/importmap.js')
    expect(page.__MARINER__?.helm).toEqual({
      routes: { shop: { product: '/shop/:id' } },
      params: { shop: { product: { id: 'number' } } },
    })
    delete page.__MARINER__
    expect(createDevClientScript({ apps: ['a'], refresh: [], url: 'http://x/importmap.js', routes: {} })).not.toContain(
      'routes',
    )
  })

  it("notes the apps' beacons for the page (window.__MARINER__.lighthouse), merged, the page's own kept", () => {
    const page = window as unknown as { __MARINER__?: { lighthouse?: object } }
    page.__MARINER__ = { lighthouse: { initial: { theme: 'dark' } } }
    const source = createDevClientScript({
      apps: ['app1'],
      refresh: [],
      url: 'http://localhost:3000/importmap.js',
      beacons: { initial: { cart: [], theme: 'light' }, actions: { cart: ['add', 'clear'] } },
    })
    run(source, 'http://localhost:3000/importmap.js')
    expect(page.__MARINER__?.lighthouse).toEqual({
      record: true,
      initial: { theme: 'dark', cart: [] },
      actions: { cart: ['add', 'clear'] },
    })
    delete page.__MARINER__
    expect(createDevClientScript({ apps: ['a'], refresh: [], url: 'http://x/importmap.js' })).not.toContain('beacons')
  })

  it('inserts an importmap-shim on a page that runs es-module-shims in shim mode, and only there', () => {
    const source = createDevClientScript({ apps: ['app1'], refresh: [], url: 'http://localhost:3000/importmap.js' })
    const page = window as unknown as { esmsInitOptions?: object }
    page.esmsInitOptions = { shimMode: true }
    try {
      expect(run(source, 'http://localhost:3000/importmap.js').nextElementSibling?.getAttribute('type')).toBe(
        'importmap-shim',
      )
    } finally {
      delete page.esmsInitOptions
    }
    document.head.replaceChildren()
    expect(run(source, 'http://localhost:3000/importmap.js').nextElementSibling?.getAttribute('type')).toBe('importmap')
  })

  it('falls back to its own URL without document.currentScript (loaded as a module)', () => {
    run(createDevClientScript({ apps: ['app1'], refresh: [], url: 'http://localhost:3000/importmap.js' }))

    expect(document.head.lastElementChild?.getAttribute('type')).toBe('importmap')
    expect(importMapOf().imports['navigator:app1']).toBe('http://localhost:3000/app1/navigator.js')
  })

  it("installs React Fast Refresh's preamble synchronously and injects every app's runtime", () => {
    const tag = run(
      createDevClientScript({
        apps: ['app3', 'app5'],
        refresh: ['app3/@react-refresh', '_fleet/react/@react-refresh'],
        url: 'http://localhost:3000/importmap.js',
      }),
      'http://localhost:3000/importmap.js',
    )

    // What plugin-react's modules check before they run, set before any module does
    expect(typeof globals.$RefreshReg$).toBe('function')
    expect(globals.$RefreshSig$!()('type')).toBe('type')
    expect(globals.__vite_plugin_react_preamble_installed__).toBe(true)
    // The runtimes: a module after the import map, injecting each into the global hook
    const runtimes = tag.nextElementSibling!.nextElementSibling as HTMLScriptElement
    expect(runtimes.type).toBe('module')
    expect(runtimes.textContent).toBe(
      [
        'import { injectIntoGlobalHook as inject0 } from "http://localhost:3000/app3/@react-refresh"',
        'import { injectIntoGlobalHook as inject1 } from "http://localhost:3000/_fleet/react/@react-refresh"',
        'inject0(window)',
        'inject1(window)',
        '',
      ].join('\n'),
    )
  })

  it("reaches every Vue copy's hot updates (the apps', the page's own: Nuxt's), whichever loaded last", () => {
    // The page's Vue loaded before the script (its runtime kept), an app's after; then the page's own again (Nuxt)
    const page = vueCopy()
    const source = createDevClientScript({
      apps: ['tides'],
      refresh: [],
      vue: true,
      url: 'http://localhost:3000/importmap.js',
    })
    run(source, 'http://localhost:3000/importmap.js')
    const app = vueCopy()
    const late = vueCopy()
    expect(vueGlobal()).not.toBe(late.runtime)
    // An app's component: its module makes the record through the global, its Vue renders it
    const chart = { render: () => 'calm' }
    expect(vueGlobal()!.createRecord('chart', chart)).toBe(true)
    const shown = app.mount('chart', chart)
    const header = page.mount('header', { render: () => 'header' })
    vueGlobal()!.rerender('chart', () => 'rising')
    expect(shown.html).toBe('rising')
    vueGlobal()!.reload('chart', { render: () => 'ebbing' })
    expect(shown.html).toBe('ebbing')
    expect(header.html).toBe('header')
    // Run again: not wrapped twice
    run(source, 'http://localhost:3000/importmap.js')
    vueGlobal()!.rerender('chart', () => 'slack')
    expect(shown.html).toBe('slack')
    expect(usesVue([{ name: 'vite:react-refresh' }, { name: 'vite:vue' }])).toBe(true)
    expect(usesVue([{ name: 'vite:vue-jsx' }])).toBe(true)
    expect(usesVue([{ name: 'vite:react-refresh' }])).toBe(false)
  })

  it("leaves Vue's global alone without a Vue app", () => {
    run(createDevClientScript({ apps: ['logbook'], refresh: [], url: 'http://localhost:3000/importmap.js' }))
    const only = vueCopy()
    expect(vueGlobal()).toBe(only.runtime)
  })

  it('records each renderer in its hook, for a runtime injected after react-dom loaded', () => {
    run(
      createDevClientScript({
        apps: ['app3'],
        refresh: ['app3/@react-refresh'],
        url: 'http://localhost:3000/importmap.js',
      }),
    )
    const hook = globals.__REACT_DEVTOOLS_GLOBAL_HOOK__!
    const renderer = { setRefreshHandler: vi.fn(), scheduleRefresh: vi.fn() }

    const id = hook.inject(renderer)

    expect(hook.renderers.get(id)).toBe(renderer)
  })

  it("keeps every runtime's refresh handler on a renderer: a type resolves through the runtime that knows it", () => {
    run(
      createDevClientScript({
        apps: ['a', 'b'],
        refresh: ['a/@react-refresh', 'b/@react-refresh'],
        url: 'http://x/importmap.js',
      }),
    )
    const set = vi.fn()
    const renderer = { setRefreshHandler: set, scheduleRefresh: vi.fn() }
    globals.__REACT_DEVTOOLS_GLOBAL_HOOK__!.inject(renderer)
    const typeA = () => null
    const typeB = () => null
    const familyA = { current: typeA }
    const familyB = { current: typeB }
    const resolveA = (type: unknown) => (type === typeA ? familyA : undefined)
    const resolveB = (type: unknown) => (type === typeB ? familyB : undefined)

    // Runtime A refreshes, then runtime B: each sets its own handler on every renderer
    renderer.setRefreshHandler(resolveA)
    renderer.setRefreshHandler(resolveB)
    renderer.setRefreshHandler(resolveA)

    const installed = set.mock.lastCall![0] as (type: unknown) => unknown
    expect(installed(typeA)).toBe(familyA)
    expect(installed(typeB)).toBe(familyB)
    expect(installed(() => null)).toBeUndefined()
  })

  it('wraps a hook the React DevTools extension installed, once however often the script runs', () => {
    const inject = vi.fn(() => 7)
    const hook = { renderers: new Map(), inject } as unknown as Hook
    globals.__REACT_DEVTOOLS_GLOBAL_HOOK__ = hook
    const source = createDevClientScript({
      apps: ['app3'],
      refresh: ['app3/@react-refresh'],
      url: 'http://x/importmap.js',
    })

    run(source)
    run(source)

    const renderer = { setRefreshHandler: vi.fn(), scheduleRefresh: vi.fn() }
    expect(hook.inject(renderer)).toBe(7)
    expect(inject).toHaveBeenCalledOnce()
    expect(hook.__mariner).toBe(true)
  })

  it('puts the map and the refresh module through the Trusted Types policy "mariner", created once', () => {
    const createScript = vi.fn((text: string) => ({ trusted: text }))
    const createPolicy = vi.fn(() => ({ createScript }))
    const page = window as unknown as { trustedTypes?: unknown }
    page.trustedTypes = { createPolicy }
    // jsdom takes any value as text: the policy's object is what the browser checks
    const text = vi.spyOn(HTMLScriptElement.prototype, 'textContent', 'set')
    try {
      run(
        createDevClientScript({ apps: ['app3'], refresh: ['app3/@react-refresh'], url: 'http://x/importmap.js' }),
        'http://x/importmap.js',
      )
      expect(createPolicy).toHaveBeenCalledOnce()
      expect(createPolicy).toHaveBeenCalledWith('mariner', { createScript: expect.any(Function) })
      expect(createScript.mock.calls.map(([script]) => script.split('\n')[0])).toEqual([
        '{"imports":{"navigator:app3":"http://x/app3/navigator.js"}}',
        'import { injectIntoGlobalHook as inject0 } from "http://x/app3/@react-refresh"',
      ])
      expect(text.mock.calls.map(([value]) => typeof value)).toEqual(['object', 'object'])
    } finally {
      text.mockRestore()
      delete page.trustedTypes
    }
  })

  it('without the policy (not allowed by the CSP), says so and sets the text: the browser decides', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const page = window as unknown as { trustedTypes?: unknown }
    page.trustedTypes = {
      createPolicy: () => {
        throw new TypeError('Policy "mariner" disallowed')
      },
    }
    try {
      run(createDevClientScript({ apps: ['app1'], refresh: [], url: 'http://x/importmap.js' }), 'http://x/importmap.js')
      expect(importMapOf().imports['navigator:app1']).toBe('http://x/app1/navigator.js')
      expect(warn).toHaveBeenCalledWith(
        'Mariner: no Trusted Types policy "mariner" (allow it with trusted-types mariner):',
        expect.any(TypeError),
      )
    } finally {
      delete page.trustedTypes
      warn.mockRestore()
    }
  })

  it("gives Vite's dev client the page's nonce: a csp-nonce meta tag when the page has none", () => {
    const page = window as unknown as { __MARINER__?: { nonce?: string } }
    page.__MARINER__ = { nonce: 'page-nonce' }
    const source = createDevClientScript({ apps: ['app1'], refresh: [], url: 'http://x/importmap.js' })
    run(source, 'http://x/importmap.js')
    const metas = () => [...document.head.querySelectorAll('meta[property="csp-nonce"]')]
    expect(metas().map((meta) => meta.getAttribute('nonce'))).toEqual(['page-nonce'])
    expect(document.querySelector('script[type="importmap"]')!.getAttribute('nonce')).toBe('page-nonce')

    // One there already: the page's, left as it is
    run(source, 'http://x/importmap.js')
    expect(metas()).toHaveLength(1)

    // No nonce anywhere: no meta tag
    delete page.__MARINER__
    document.head.replaceChildren()
    run(source, 'http://x/importmap.js')
    expect(metas()).toEqual([])
  })

  it("notes the island runtime for the page: the dev server's, readable, with mariner-fe's version", () => {
    const page = window as unknown as { __MARINER__?: { island?: unknown } }
    run(
      createDevClientScript({
        apps: ['app1'],
        refresh: [],
        url: 'http://localhost:3000/mfe/importmap.js',
        island: { version: '3.0.0' },
      }),
      'http://192.168.1.20:3000/mfe/importmap.js',
    )
    expect(page.__MARINER__?.island).toEqual({
      url: 'http://192.168.1.20:3000/mfe/mariner-island.js',
      version: '3.0.0',
    })
    delete page.__MARINER__
  })

  it('with ?island (next dev, nuxt dev) loads the island runtime too: a module after the map and the preamble', () => {
    const page = window as unknown as { __MARINER__?: unknown }
    const source = createDevClientScript({
      apps: ['app3'],
      refresh: ['app3/@react-refresh'],
      url: 'http://localhost:3000/mfe/importmap.js',
    })
    run(source, 'http://localhost:3000/mfe/importmap.js?island')
    const modules = [...document.querySelectorAll('script[type="module"]')].map((script) => script.textContent)
    expect(modules).toEqual([
      expect.stringContaining(
        'import { injectIntoGlobalHook as inject0 } from "http://localhost:3000/mfe/app3/@react-refresh"',
      ),
      'import "http://localhost:3000/mfe/mariner-island.js"',
    ])
    expect(globals.__vite_plugin_react_preamble_installed__).toBe(true)
    // Without it (a host page loads the runtime with a tag of its own): none
    document.head.replaceChildren()
    run(source, 'http://localhost:3000/mfe/importmap.js?islands=no')
    expect(document.querySelectorAll('script[type="module"]')).toHaveLength(1)
    delete page.__MARINER__
  })

  it("starts Lighthouse's log for the overlay, keeping what the page set (an explicit no too)", () => {
    const page = window as unknown as { __MARINER__?: { nonce?: string; lighthouse?: { record?: boolean } } }
    const source = createDevClientScript({ apps: [], refresh: [], url: 'http://localhost:3000/importmap.js' })
    delete page.__MARINER__
    run(source)
    expect(page.__MARINER__).toEqual({ lighthouse: { record: true } })
    page.__MARINER__ = { nonce: 'n', lighthouse: {} }
    run(source)
    expect(page.__MARINER__).toEqual({ nonce: 'n', lighthouse: { record: true } })
    page.__MARINER__ = { lighthouse: { record: false } }
    run(source)
    expect(page.__MARINER__.lighthouse).toEqual({ record: false })
    delete page.__MARINER__
  })

  it("removes sail dev's CSS links of an app once its island mounted; a build's link, other apps' stay", () => {
    run(createDevClientScript({ apps: ['app1', 'app2'], refresh: [], url: 'http://localhost:3000/importmap.js' }))
    document.head.insertAdjacentHTML(
      'beforeend',
      [
        '<link rel="stylesheet" href="http://localhost:3000/app1/a.css" data-mariner-css="app1" data-mariner-dev>',
        '<link rel="stylesheet" href="http://localhost:3000/app1/b.css" data-mariner-css="app1" data-mariner-dev>',
        '<link rel="stylesheet" href="http://localhost:3000/app2/c.css" data-mariner-css="app2" data-mariner-dev>',
        '<link rel="stylesheet" href="/app1/style-1.css" data-mariner-css="app1">',
      ].join(''),
    )
    const hrefs = () => [...document.querySelectorAll('link')].map((link) => link.getAttribute('href'))
    const island = document.createElement('mariner-island')
    document.body.append(island)
    island.dispatchEvent(
      new CustomEvent('mariner-island:mount', { bubbles: true, detail: { name: 'app1', src: '', hydrated: true } }),
    )
    expect(hrefs()).toEqual(['http://localhost:3000/app2/c.css', '/app1/style-1.css'])
    // Again (the preview panel removes them too): nothing more to do
    island.dispatchEvent(new CustomEvent('mariner-island:mount', { bubbles: true, detail: { name: 'app1', src: '' } }))
    expect(hrefs()).toHaveLength(2)
    island.remove()
  })

  it("warns once when an app rendered on the server under another Helm base than the page's", () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    run(createDevClientScript({ apps: ['help'], refresh: [], url: 'http://localhost:3000/importmap.js' }))
    const data = (base: string) =>
      `<script type="application/json" data-mariner="lighthouse" data-app="help">${JSON.stringify({ seen: [['mariner:helm:data', { path: '/a', search: '', base }]] })}</script>`
    document.head.insertAdjacentHTML('beforeend', data('/store'))
    const holder = globalThis as unknown as Record<symbol, unknown>
    let base = '/store'
    holder[Symbol.for('mariner.helm')] = { forApp: () => ({ base }) }
    const island = document.createElement('mariner-island')
    document.body.append(island)
    const mount = () =>
      island.dispatchEvent(
        new CustomEvent('mariner-island:mount', { bubbles: true, detail: { name: 'help', src: '' } }),
      )
    mount()
    expect(warn).not.toHaveBeenCalled()
    base = '/other'
    mount()
    // Once per script run (the earlier tests' scripts listen too), never again
    const warned = warn.mock.calls.length
    expect(warned).toBeGreaterThan(0)
    mount()
    expect(warn).toHaveBeenCalledTimes(warned)
    expect(new Set(warn.mock.calls.map(([message]) => String(message)))).toEqual(
      new Set([
        '[mariner] helm: help rendered on the server under the base "/store", and the page\'s Helm base is "/other": give the render call the page\'s base (its loaders\' data is for another route)',
      ]),
    )
    island.remove()
    document.head.querySelector('script[data-mariner="lighthouse"]')?.remove()
    delete holder[Symbol.for('mariner.helm')]
    warn.mockRestore()
  })

  it("says how to load it, with the dev server's URL", () => {
    expect(createDevClientScript({ apps: [], refresh: [], url: 'http://localhost:3000/importmap.js' })).toContain(
      '// <script src="http://localhost:3000/importmap.js"></script>',
    )
  })
})

describe('createDevClientScript: the dev overlay', () => {
  type Dev = DevOverlayPage & { recording?: boolean; loading?: boolean }
  const page = window as unknown as { __MARINER__?: { dev?: Dev } }
  const overlay = { versions: { app1: '1.2.0' }, preview: '_preview' }
  const start = (src = 'http://localhost:3000/importmap.js') => {
    run(createDevClientScript({ apps: ['app1', 'app3'], refresh: [], url: src, overlay }), src)
    return page.__MARINER__!.dev!
  }
  const press = (target: EventTarget = document.body, init: KeyboardEventInit = {}) =>
    target.dispatchEvent(
      new KeyboardEvent('keydown', { altKey: true, shiftKey: true, code: 'KeyM', bubbles: true, ...init }),
    )
  /** The overlay modules the script loaded (`import()`, no script element: nothing for Trusted Types) */
  const overlayLoads = () => imported.mock.calls.map(([url]) => url)

  afterEach(() => {
    delete page.__MARINER__
    sessionStorage.clear()
    window.history.replaceState(null, '', '/')
    document.body.replaceChildren()
  })

  it('without the option, there is none: no recorder, no shortcut', () => {
    const source = createDevClientScript({ apps: ['app1'], refresh: [], url: 'http://localhost:3000/importmap.js' })
    run(source)
    expect(page.__MARINER__?.dev).toBeUndefined()
    expect(source).not.toContain('mariner-overlay')
  })

  it('keeps the apps, their versions and where the dev server is, as the page reached it', () => {
    const dev = start('http://192.168.1.20:3000/mfe/importmap.js')
    expect(dev).toMatchObject({
      mode: 'dev',
      dir: 'http://192.168.1.20:3000/mfe/',
      apps: ['app1', 'app3'],
      versions: { app1: '1.2.0' },
      preview: '_preview',
      nonce: '',
      errors: [],
      loaded: {},
    })
    expect(dev.open).toBeUndefined()
  })

  it('records each error once (an island reports its app’s own), the islands’ states, the last 50', () => {
    const dev = start()
    const island = document.createElement('mariner-island')
    document.body.append(island)
    const notify = vi.fn()
    dev.notify = notify

    const error = new Error('broken render')
    // The island hears its app's mariner:error first and reports it as its own: one entry
    island.dispatchEvent(
      new CustomEvent('mariner-island:error', {
        bubbles: true,
        detail: { name: 'app3', src: '', phase: 'mount', error, release: 'r7' },
      }),
    )
    island.dispatchEvent(
      new CustomEvent('mariner:error', { bubbles: true, detail: { app: 'app3', instance: 1, phase: 'mount', error } }),
    )
    expect(dev.errors).toEqual([
      {
        at: expect.any(Number),
        type: 'mariner-island:error',
        app: 'app3',
        phase: 'mount',
        release: 'r7',
        message: 'broken render',
      },
    ])
    expect(dev.islands.get(island)).toBe('mount failed')

    island.dispatchEvent(new CustomEvent('mariner-island:mount', { bubbles: true, detail: { name: 'app3', src: '' } }))
    expect(dev.islands.get(island)).toBe('mounted')
    expect(notify).toHaveBeenCalledTimes(2)

    for (let i = 0; i < 60; i++) {
      document.dispatchEvent(
        new CustomEvent('mariner:error', { detail: { app: 'app1', phase: 'render', error: new Error(`e${i}`) } }),
      )
    }
    expect(dev.errors).toHaveLength(50)
    expect(dev.errors.at(-1)!.message).toBe('e59')
  })

  it('Alt+Shift+M imports the overlay module once (no script element), keeps the nonce for it; again closes it; never while typing in a field', () => {
    const meta = document.createElement('meta')
    meta.setAttribute('property', 'csp-nonce')
    meta.setAttribute('nonce', 'n0nce')
    document.head.append(meta)
    const dev = start()
    expect(dev.nonce).toBe('n0nce')

    const input = document.createElement('input')
    document.body.append(input)
    press(input)
    press(document.body, { ctrlKey: true })
    expect(overlayLoads()).toEqual([])

    press()
    expect(dev.open).toBe(true)
    expect(overlayLoads()).toEqual(['http://localhost:3000/mariner-overlay.js'])
    expect(document.querySelectorAll('script[type="module"]')).toHaveLength(0)
    expect(sessionStorage.getItem('mariner-overlay')).toBe('1')

    // Once the module is there, it shows and hides the overlay itself
    const render = vi.fn()
    dev.render = render
    press()
    press()
    expect(render.mock.calls).toEqual([[false], [true]])
    expect(overlayLoads()).toHaveLength(1)
  })

  it('a module that fails to load is said, and the next open tries again', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    imported.mockRejectedValueOnce(new Error('404'))
    const dev = start()
    press()
    await vi.waitFor(() => expect(dev.loading).toBe(false))
    expect(error).toHaveBeenCalledWith(
      'Mariner: the overlay did not load from http://localhost:3000/mariner-overlay.js',
      expect.any(Error),
    )
    press()
    press()
    expect(overlayLoads()).toHaveLength(2)
    error.mockRestore()
  })

  it('opens as the page loads with ?mariner-overlay, or when it was open before a reload; =0 closes it', () => {
    window.history.replaceState(null, '', '/?x=1&mariner-overlay')
    expect(start().open).toBe(true)
    expect(overlayLoads()).toHaveLength(1)

    delete page.__MARINER__
    document.head.replaceChildren()
    window.history.replaceState(null, '', '/')
    // Remembered for the tab: a reload keeps it open
    expect(start().open).toBe(true)

    delete page.__MARINER__
    document.head.replaceChildren()
    window.history.replaceState(null, '', '/?mariner-overlay=0')
    expect(start().open).toBeUndefined()
    expect(overlayLoads()).toHaveLength(2)
    expect(sessionStorage.getItem('mariner-overlay')).toBe('')
  })

  it('records once however often the script runs', () => {
    const dev = start()
    start()
    document.dispatchEvent(new CustomEvent('mariner:error', { detail: { app: 'app1', phase: 'render', error: 'x' } }))
    expect(dev.errors).toHaveLength(1)
    expect(page.__MARINER__!.dev).toBe(dev)
  })
})

describe('usesReactRefresh', () => {
  it('finds @vitejs/plugin-react (or -swc) among the resolved plugins', () => {
    expect(usesReactRefresh([{ name: 'vite:vue' }, { name: 'vite:react-refresh' }])).toBe(true)
    expect(usesReactRefresh([{ name: 'vite:react-swc' }])).toBe(true)
    expect(usesReactRefresh([{ name: 'vite:vue' }])).toBe(false)
    expect(usesReactRefresh(undefined)).toBe(false)
  })
})

describe('devClientPath', () => {
  it('is importmap.js at the root, as a build writes it', () => {
    expect(devClientPath('')).toBe('/importmap.js')
    expect(devClientPath('/mfe')).toBe('/mfe/importmap.js')
  })
})

describe('devLighthousePath', () => {
  it("is the core's stable URL in the shared dir, at the apps' mariner-fe line (the newest), else the running one's", () => {
    expect(devLighthousePath(['2'], '3')).toBe('_shared/mariner-fe@2/lighthouse.js')
    expect(devLighthousePath(['2', '10', '9'], '2')).toBe('_shared/mariner-fe@10/lighthouse.js')
    expect(devLighthousePath([], '0.4')).toBe('_shared/mariner-fe@0.4/lighthouse.js')
  })
})

describe('devHelmPath', () => {
  it("is the stable URL of Helm's core in the shared dir, at the apps' mariner-fe line", () => {
    expect(devHelmPath(['2', '10'], '2')).toBe('_shared/mariner-fe@10/helm.js')
    expect(devHelmPath([], '3')).toBe('_shared/mariner-fe@3/helm.js')
  })
})

describe('refreshRuntimes', () => {
  it("is each React Vite server's runtime once: an isolated app's own, a shared fleet's one for its apps", () => {
    expect(
      refreshRuntimes(
        [
          { base: '/mfe/app1' },
          { base: '/mfe/app3', reactRefresh: true },
          { base: '/mfe/app5', fleetBase: '/mfe/_fleet/react', reactRefresh: true },
          { base: '/mfe/app6', fleetBase: '/mfe/_fleet/react', reactRefresh: true },
        ],
        '/mfe',
      ),
    ).toEqual(['app3/@react-refresh', '_fleet/react/@react-refresh'])
    expect(refreshRuntimes([{ base: '/app1' }], '')).toEqual([])
  })
})
