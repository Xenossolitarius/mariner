// @vitest-environment jsdom
import { afterEach, describe, it, expect, vi } from 'vitest'
import type { DevOverlayPage } from '../../preview/shared'
import { createDevClientScript, devClientPath, refreshRuntimes, usesReactRefresh } from './dev-client'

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

/** Runs the script as a classic script of the page would, `document.currentScript` being the tag that loaded it */
const run = (source: string, src?: string) => {
  const tag = document.createElement('script')
  if (src) tag.src = src
  document.head.append(tag)
  const current = vi.spyOn(document, 'currentScript', 'get').mockReturnValue(src ? tag : null)
  try {
    // oxlint-disable-next-line typescript/no-implied-eval -- the generated script, run as the page would
    new Function(source)()
  } finally {
    current.mockRestore()
  }
  return tag
}

const importMapOf = () =>
  JSON.parse(document.querySelector('script[type="importmap"]')!.textContent!) as { imports: Record<string, string> }

afterEach(() => {
  document.head.replaceChildren()
  delete globals.$RefreshReg$
  delete globals.$RefreshSig$
  delete globals.__vite_plugin_react_preamble_installed__
  delete globals.__REACT_DEVTOOLS_GLOBAL_HOOK__
})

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
  const overlayScripts = () => [...document.head.querySelectorAll<HTMLScriptElement>('script[type="module"]')]

  afterEach(() => {
    delete page.__MARINER__
    sessionStorage.clear()
    window.history.replaceState(null, '', '/')
    document.body.replaceChildren()
  })

  it('without the option, there is none: no recorder, no shortcut', () => {
    const source = createDevClientScript({ apps: ['app1'], refresh: [], url: 'http://localhost:3000/importmap.js' })
    run(source)
    expect(page.__MARINER__).toBeUndefined()
    expect(source).not.toContain('mariner-overlay')
  })

  it('keeps the apps, their versions and where the dev server is, as the page reached it', () => {
    const dev = start('http://192.168.1.20:3000/mfe/importmap.js')
    expect(dev).toMatchObject({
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

  it('Alt+Shift+M loads the overlay module once, with the nonce; again closes it; never while typing in a field', () => {
    const meta = document.createElement('meta')
    meta.setAttribute('property', 'csp-nonce')
    meta.setAttribute('nonce', 'n0nce')
    document.head.append(meta)
    const dev = start()

    const input = document.createElement('input')
    document.body.append(input)
    press(input)
    press(document.body, { ctrlKey: true })
    expect(overlayScripts()).toHaveLength(0)

    press()
    expect(dev.open).toBe(true)
    expect(overlayScripts().map((script) => [script.src, script.getAttribute('nonce')])).toEqual([
      ['http://localhost:3000/mariner-overlay.js', 'n0nce'],
    ])
    expect(sessionStorage.getItem('mariner-overlay')).toBe('1')

    // Once the module is there, it shows and hides the overlay itself
    const render = vi.fn()
    dev.render = render
    press()
    press()
    expect(render.mock.calls).toEqual([[false], [true]])
    expect(overlayScripts()).toHaveLength(1)
  })

  it('opens as the page loads with ?mariner-overlay, or when it was open before a reload; =0 closes it', () => {
    window.history.replaceState(null, '', '/?x=1&mariner-overlay')
    expect(start().open).toBe(true)
    expect(overlayScripts()).toHaveLength(1)

    delete page.__MARINER__
    document.head.replaceChildren()
    window.history.replaceState(null, '', '/')
    // Remembered for the tab: a reload keeps it open
    expect(start().open).toBe(true)

    delete page.__MARINER__
    document.head.replaceChildren()
    window.history.replaceState(null, '', '/?mariner-overlay=0')
    expect(start().open).toBeUndefined()
    expect(overlayScripts()).toHaveLength(0)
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
