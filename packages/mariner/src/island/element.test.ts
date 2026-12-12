// @vitest-environment jsdom
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  it,
  expect,
  expectTypeOf,
  onTestFinished,
  vi,
  type Mock,
} from 'vitest'
import type { AnyProps } from '../navigator/types'
import {
  defineIsland,
  ISLAND_TAG,
  islandBase,
  type IslandErrorDetail,
  type IslandEventDetail,
  loader,
  MarinerIslandElement,
  mountIsland,
  navigatorUrl,
  parseProps,
  resetIslands,
  setIslandBase,
} from './element'

// What `sail generate` writes into .mariner/mariner.d.ts for a TypeScript app: its navigator's props
declare global {
  // oxlint-disable-next-line typescript/consistent-type-definitions -- merged, as the generated types do
  interface MarinerIslands {
    'typed-app': { title?: string }
  }
}

// Created before <mariner-island> is defined, its props set as a plain property: the upgrade must take them
const early = document.createElement(ISLAND_TAG) as MarinerIslandElement
;(early as { props?: unknown }).props = { title: 'set before define' }
// …and one whose props are the attribute's JSON, as React 19 and Vue set a string on a custom element's property
const earlyJson = document.createElement(ISLAND_TAG) as MarinerIslandElement
;(earlyJson as { props?: unknown }).props = '{"title":"JSON before define"}'

beforeAll(() => {
  defineIsland()
  defineIsland() // twice: no error
})

const titleOf = (props: Record<string, unknown>) => (typeof props.title === 'string' ? props.title : '')

/** A navigator recording its mounts; each mount renders `title` and returns a handle of mocks */
const fakeNavigator = () => {
  const mounts: { element: Element; props: Record<string, unknown>; update: Mock; unmount: Mock }[] = []
  const navigator = {
    mount: vi.fn((element: Element, props: Record<string, unknown> = {}) => {
      element.replaceChildren(`app: ${titleOf(props)}`)
      const mount = {
        element,
        props,
        update: vi.fn((next: Record<string, unknown>) => element.replaceChildren(`app: ${titleOf(next)}`)),
        unmount: vi.fn(() => element.replaceChildren()),
      }
      mounts.push(mount)
      return { update: mount.update, unmount: mount.unmount }
    }),
  }
  return { navigator, mounts }
}

let imports: Mock<(url: string) => Promise<{ navigator?: unknown }>>
let errors: ReturnType<typeof vi.spyOn>

beforeEach(() => {
  resetIslands()
  setIslandBase('https://mfe.test/')
  // A server without a release choice, known for the tab: the islands import navigator.js at once
  sessionStorage.setItem('mariner-choice:https://mfe.test/', '1')
  imports = vi.fn()
  vi.spyOn(loader, 'import').mockImplementation((url) => imports(url))
  vi.spyOn(loader, 'fetch').mockRejectedValue(new TypeError('no choice in unit tests'))
  errors = vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** Lets imports resolve and the island mount */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const island = (html: string) => {
  document.body.insertAdjacentHTML('beforeend', html)
  return document.body.lastElementChild as MarinerIslandElement
}

describe('parseProps', () => {
  it('reads a JSON object; nothing or blank is no props', () => {
    expect(parseProps('{"title":"Hi","n":1}')).toEqual({ title: 'Hi', n: 1 })
    expect(parseProps(null)).toEqual({})
    expect(parseProps('  ')).toEqual({})
  })

  it('throws for invalid JSON and for JSON that is not an object', () => {
    expect(() => parseProps('{title}')).toThrow(SyntaxError)
    expect(() => parseProps('[1]')).toThrow('props must be a JSON object, got [1]')
    expect(() => parseProps('null')).toThrow('props must be a JSON object')
  })
})

describe('navigatorUrl', () => {
  it('resolves a name against the base, src against the page; src wins', () => {
    setIslandBase('https://cdn.test/mfe')
    expect(islandBase()).toBe('https://cdn.test/mfe/')
    expect(navigatorUrl('app1', null)).toBe('https://cdn.test/mfe/app1/navigator.js')
    expect(navigatorUrl('app1', '/other/navigator.js')).toBe(new URL('/other/navigator.js', document.baseURI).href)
    expect(navigatorUrl(null, null)).toBeNull()
  })

  it("defaults the base to the directory of the module's own URL", () => {
    resetIslands()
    expect(islandBase()).toMatch(/\/src\/island\/$/)
  })
})

describe('<mariner-island>', () => {
  it('mounts the named app into itself with its props, replacing the fallback, and says so', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const mounted = vi.fn()
    document.addEventListener('mariner-island:mount', mounted, { once: true })

    const element = island(`<mariner-island name="app1" props='{"title":"Hi"}'><p>loading</p></mariner-island>`)
    expect(element.textContent).toBe('loading')
    await settle()

    expect(imports).toHaveBeenCalledWith('https://mfe.test/app1/navigator.js')
    expect(navigator.mount).toHaveBeenCalledWith(element, { title: 'Hi' })
    expect(element.textContent).toBe('app: Hi')
    expect((mounted.mock.calls[0][0] as CustomEvent).detail).toEqual({
      name: 'app1',
      src: 'https://mfe.test/app1/navigator.js',
    })
  })

  it('takes src instead of a name', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    island(`<mariner-island src="https://other.test/app9/navigator.js"></mariner-island>`)
    await settle()

    expect(imports).toHaveBeenCalledWith('https://other.test/app9/navigator.js')
    expect(navigator.mount).toHaveBeenCalledOnce()
  })

  it('gives each island of one app its own instance, importing the module once', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const first = island(`<mariner-island name="app1" props='{"title":"one"}'></mariner-island>`)
    const second = island(`<mariner-island name="app1" props='{"title":"two"}'></mariner-island>`)
    await settle()

    expect(imports).toHaveBeenCalledOnce()
    expect(mounts.map((mount) => mount.element)).toEqual([first, second])
    expect([first.textContent, second.textContent]).toEqual(['app: one', 'app: two'])
  })

  it('updates the app when the props attribute or property changes, never mounting again', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const element = island(`<mariner-island name="app1" props='{"title":"Hi"}'></mariner-island>`)
    await settle()

    element.setAttribute('props', '{"title":"attribute"}')
    expect(mounts[0].update).toHaveBeenLastCalledWith({ title: 'attribute' })
    const onClick = () => {}
    element.props = { title: 'property', onClick }
    expect(mounts[0].update).toHaveBeenLastCalledWith({ title: 'property', onClick })
    expect(element.props).toEqual({ title: 'property', onClick })
    expect(element.textContent).toBe('app: property')
    expect(navigator.mount).toHaveBeenCalledOnce()
  })

  it('takes JSON on the props property as the attribute takes it (React 19 and Vue set a string there)', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const element = island(`<mariner-island name="app1" props='{"title":"Hi"}'></mariner-island>`)
    await settle()

    ;(element as { props: unknown }).props = '{"title":"json"}'
    expect(mounts[0].update).toHaveBeenLastCalledWith({ title: 'json' })
    expect(element.props).toEqual({ title: 'json' })
    ;(element as { props: unknown }).props = ''
    expect(mounts[0].update).toHaveBeenLastCalledWith({})
    // Not a JSON object: a props error, the app keeps the props it has
    const failed = vi.fn()
    element.addEventListener('mariner-island:error', failed)
    ;(element as { props: unknown }).props = '[1]'
    expect((failed.mock.calls[0][0] as CustomEvent<IslandErrorDetail>).detail.phase).toBe('props')
    expect(mounts[0].update).toHaveBeenCalledTimes(2)
    expect(navigator.mount).toHaveBeenCalledOnce()
  })

  it('a JSON string set as the props property before the element was defined is used', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    earlyJson.setAttribute('name', 'app1')
    document.body.append(earlyJson)
    await settle()

    expect(navigator.mount).toHaveBeenCalledWith(earlyJson, { title: 'JSON before define' })
  })

  it('props set before the update comes in are the ones it mounts with', async () => {
    const { navigator } = fakeNavigator()
    let resolve!: (module: { navigator: unknown }) => void
    imports.mockReturnValue(new Promise((done) => (resolve = done)))
    const element = island(`<mariner-island name="app1" props='{"title":"first"}'></mariner-island>`)
    element.setAttribute('props', '{"title":"latest"}')
    resolve({ navigator })
    await settle()

    expect(navigator.mount).toHaveBeenCalledWith(element, { title: 'latest' })
  })

  it('a props property set before the element was defined is used', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    early.setAttribute('name', 'app1')
    document.body.append(early)
    await settle()

    expect(navigator.mount).toHaveBeenCalledWith(early, { title: 'set before define' })
  })

  it('unmounts the app once removed', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const element = island(`<mariner-island name="app1"></mariner-island>`)
    await settle()

    element.remove()
    expect(mounts[0].unmount).not.toHaveBeenCalled() // a microtask later: it may be a move
    await Promise.resolve()
    expect(mounts[0].unmount).toHaveBeenCalledOnce()

    // Updates after that go nowhere
    element.setAttribute('props', '{"title":"late"}')
    expect(mounts[0].update).not.toHaveBeenCalled()
  })

  it('a move (removed and put back in the same task) keeps the app', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const element = island(`<mariner-island name="app1"></mariner-island>`)
    await settle()

    const box = document.createElement('section')
    document.body.append(box)
    box.append(element)
    await settle()

    expect(mounts[0].unmount).not.toHaveBeenCalled()
    expect(navigator.mount).toHaveBeenCalledOnce()
    expect(element.textContent).toBe('app: ')
  })

  it('put back in a later task, it mounts again, showing the fallback meanwhile', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const element = island(`<mariner-island name="app1"><i>wait</i></mariner-island>`)
    await settle()
    element.remove()
    await settle()

    document.body.append(element)
    expect(element.textContent).toBe('wait')
    await settle()
    expect(mounts).toHaveLength(2)
    expect(mounts[0].unmount).toHaveBeenCalledOnce()
  })

  it('removed while its module loads, it never mounts', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const element = island(`<mariner-island name="app1"></mariner-island>`)
    element.remove()
    await settle()

    expect(navigator.mount).not.toHaveBeenCalled()
  })

  it('a new name or src unmounts the app and mounts the other, the fallback showing between', async () => {
    const first = fakeNavigator()
    const second = fakeNavigator()
    imports.mockImplementation(async (url) => (url.includes('/app1/') ? first : second))
    const element = island(`<mariner-island name="app1"><i>wait</i></mariner-island>`)
    await settle()

    element.setAttribute('name', 'app2')
    expect(first.mounts[0].unmount).toHaveBeenCalledOnce()
    expect(element.textContent).toBe('wait')
    await settle()
    expect(second.navigator.mount).toHaveBeenCalledWith(element, {})

    element.setAttribute('src', 'https://other.test/x/navigator.js')
    await settle()
    expect(second.mounts[0].unmount).toHaveBeenCalledOnce()
    expect(imports).toHaveBeenLastCalledWith('https://other.test/x/navigator.js')
  })

  describe('failures keep the fallback, log the name and dispatch mariner-island:error', () => {
    const failure = async (html: string) => {
      const failed = vi.fn()
      document.addEventListener('mariner-island:error', failed, { once: true })
      const element = island(html)
      await settle()
      return { element, detail: (failed.mock.calls[0]?.[0] as CustomEvent<IslandErrorDetail> | undefined)?.detail }
    }

    it('the module does not load', async () => {
      imports.mockRejectedValue(new TypeError('Failed to fetch dynamically imported module'))
      const { element, detail } = await failure(`<mariner-island name="app1"><b>fallback</b></mariner-island>`)

      expect(element.textContent).toBe('fallback')
      expect(detail).toMatchObject({ name: 'app1', phase: 'import', src: 'https://mfe.test/app1/navigator.js' })
      expect(errors).toHaveBeenCalledWith('[mariner-island] app1: import failed', expect.any(TypeError))

      // The next island tries again
      imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
      island(`<mariner-island name="app1"></mariner-island>`)
      await settle()
      expect(imports).toHaveBeenCalledTimes(2)
    })

    it('the module exports no navigator', async () => {
      imports.mockResolvedValue({ somethingElse: 1 } as never)
      const { element, detail } = await failure(`<mariner-island name="app1">fallback</mariner-island>`)

      expect(element.textContent).toBe('fallback')
      expect(detail?.phase).toBe('navigator')
      expect(String(detail?.error)).toContain('exports no navigator with a mount function')
    })

    it('mount throws (the fallback is put back over whatever it left)', async () => {
      imports.mockResolvedValue({
        navigator: {
          mount: (element: Element) => {
            element.replaceChildren('half')
            throw new Error('boom')
          },
        },
      })
      const { element, detail } = await failure(`<mariner-island name="app1"><b>fallback</b></mariner-island>`)

      expect(element.innerHTML).toBe('<b>fallback</b>')
      expect(detail).toMatchObject({ phase: 'mount', error: new Error('boom') })
    })

    it('props that are not a JSON object: nothing loads until they are', async () => {
      const { navigator } = fakeNavigator()
      imports.mockResolvedValue({ navigator })
      const { element, detail } = await failure(`<mariner-island name="app1" props="{oops}">fallback</mariner-island>`)

      expect(detail?.phase).toBe('props')
      expect(imports).not.toHaveBeenCalled()
      expect(element.textContent).toBe('fallback')

      element.setAttribute('props', '{"title":"fixed"}')
      await settle()
      expect(navigator.mount).toHaveBeenCalledWith(element, { title: 'fixed' })
    })

    it('invalid props on a mounted app leave it as it is', async () => {
      const { navigator, mounts } = fakeNavigator()
      imports.mockResolvedValue({ navigator })
      const element = island(`<mariner-island name="app1" props='{"title":"ok"}'></mariner-island>`)
      await settle()
      const failed = vi.fn()
      element.addEventListener('mariner-island:error', failed)

      element.setAttribute('props', '[]')
      expect(mounts[0].update).not.toHaveBeenCalled()
      expect((failed.mock.calls[0][0] as CustomEvent<IslandErrorDetail>).detail.phase).toBe('props')
      expect(element.textContent).toBe('app: ok')
    })

    it('neither name nor src', async () => {
      const { detail } = await failure(`<mariner-island>fallback</mariner-island>`)
      expect(detail).toMatchObject({ phase: 'src', name: '', src: '' })
    })

    it("an adapter's mariner:error is the island's: mount puts no mariner-island:mount out, render is reported later", async () => {
      // As the adapters do: report on the target, put the fallback back, return a handle that does nothing
      let report: ((phase: string) => void) | undefined
      imports.mockResolvedValue({
        navigator: {
          mount: (element: Element, props: Record<string, unknown> = {}) => {
            report = (phase) =>
              element.dispatchEvent(
                new CustomEvent('mariner:error', {
                  bubbles: true,
                  detail: { app: 'app1', instance: 1, phase, error: new Error(phase) },
                }),
              )
            if (props.fail) report('mount')
            else element.replaceChildren('app')
            return { update() {}, unmount() {} }
          },
        },
      })
      const events: string[] = []
      document.addEventListener('mariner-island:mount', () => events.push('mount'))
      document.addEventListener('mariner-island:error', (event) => events.push(`error:${event.detail.phase}`))

      island(`<mariner-island name="app1" props='{"fail":true}'>fallback</mariner-island>`)
      await settle()
      expect(events).toEqual(['error:mount'])

      const working = island(`<mariner-island name="app1">fallback</mariner-island>`)
      await settle()
      report?.('render')
      expect(events).toEqual(['error:mount', 'mount', 'error:render'])
      expect(working.textContent).toBe('app')
      // The adapter logged it already
      expect(errors).not.toHaveBeenCalled()
    })

    it("waits for the handle's ready (React commits later): mount once it resolves, never when it fails", async () => {
      // As the React adapter does: the first render comes after mount() returned, and ready says how it went
      const later: { resolve: () => void; reject: (error: unknown) => void }[] = []
      imports.mockResolvedValue({
        navigator: {
          mount: (element: Element) => {
            const ready = new Promise<void>((resolve, reject) => later.push({ resolve, reject }))
            ready.catch(() => {})
            return {
              ready,
              update() {},
              unmount: () => element.replaceChildren(),
            }
          },
        },
      })
      const events: string[] = []
      document.addEventListener('mariner-island:mount', (event) => events.push(`mount:${event.detail.name}`))
      document.addEventListener('mariner-island:error', (event) =>
        events.push(`error:${event.detail.name}:${event.detail.phase}`),
      )
      const mounted = mountIsland(document.body.appendChild(document.createElement('div')), { name: 'react' })
      const failing = island(`<mariner-island name="failing">fallback</mariner-island>`)
      await settle()
      expect(events).toEqual([])

      // The adapter's failure: mariner:error first (the island relays it), then ready rejects
      failing.dispatchEvent(
        new CustomEvent('mariner:error', {
          bubbles: true,
          detail: { app: 'failing', instance: 1, phase: 'mount', error: new Error('render') },
        }),
      )
      later[1].reject(new Error('render'))
      later[0].resolve()
      await settle()

      expect(events).toEqual(['error:failing:mount', 'mount:react'])
      await expect(mounted.ready).resolves.toEqual({ mounted: true })
      expect(failing.textContent).toBe('fallback')
    })

    it("a hand-written navigator's ready that rejects is a mount error: unmounted, the fallback back", async () => {
      const unmount = vi.fn()
      imports.mockResolvedValue({
        navigator: {
          mount: (element: Element) => {
            element.replaceChildren('half rendered')
            return { ready: Promise.reject(new Error('no data')), update() {}, unmount }
          },
        },
      })
      const result = mountIsland(document.body.appendChild(document.createElement('div')), {
        name: 'manual',
        fallback: 'Unavailable',
      })
      await expect(result.ready).resolves.toMatchObject({ mounted: false, phase: 'mount' })
      expect(unmount).toHaveBeenCalledOnce()
      expect(result.element?.textContent).toBe('Unavailable')
      expect(errors).toHaveBeenCalledWith('[mariner-island] manual: mount failed', new Error('no data'))
    })

    it('removed while it waits for ready: no mount event, the app is unmounted', async () => {
      let resolve!: () => void
      const unmount = vi.fn()
      imports.mockResolvedValue({
        navigator: {
          mount: () => ({ ready: new Promise<void>((done) => (resolve = done)), update() {}, unmount }),
        },
      })
      const mounted = vi.fn()
      document.addEventListener('mariner-island:mount', mounted)
      const element = island(`<mariner-island name="slow"></mariner-island>`)
      await settle()
      element.remove()
      await settle()
      resolve()
      await settle()
      expect(unmount).toHaveBeenCalledOnce()
      expect(mounted).not.toHaveBeenCalled()
      document.removeEventListener('mariner-island:mount', mounted)
    })

    it("a mariner:error from an island inside the app is that island's, not this one's", async () => {
      imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
      const outer = island(`<mariner-island name="outer"></mariner-island>`)
      await settle()
      const inner = document.createElement('div')
      outer.append(inner)
      const failed = vi.fn()
      outer.addEventListener('mariner-island:error', failed)

      inner.dispatchEvent(new CustomEvent('mariner:error', { bubbles: true, detail: { phase: 'render', error: 1 } }))
      expect(failed).not.toHaveBeenCalled()
    })

    it('timeout: a module that takes longer is an import error; a later island may use it', async () => {
      vi.useFakeTimers()
      try {
        let loaded!: (module: { navigator: unknown }) => void
        imports.mockReturnValue(new Promise((resolve) => (loaded = resolve)))
        const failed = vi.fn()
        document.addEventListener('mariner-island:error', failed, { once: true })
        const element = island(`<mariner-island name="slow" timeout="500">fallback</mariner-island>`)

        await vi.advanceTimersByTimeAsync(499)
        expect(failed).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        const detail = (failed.mock.calls[0][0] as CustomEvent<IslandErrorDetail>).detail
        expect(detail.phase).toBe('import')
        expect(detail.error).toMatchObject({ name: 'TimeoutError', message: expect.stringContaining('within 500 ms') })
        expect(element.textContent).toBe('fallback')

        const { navigator } = fakeNavigator()
        loaded({ navigator })
        await vi.advanceTimersByTimeAsync(0)
        expect(element.textContent).toBe('fallback')
        island(`<mariner-island name="slow" timeout="500"></mariner-island>`)
        await vi.advanceTimersByTimeAsync(0)
        expect(navigator.mount).toHaveBeenCalledOnce()
      } finally {
        vi.useRealTimers()
      }
    })

    it('update and unmount that throw are reported', async () => {
      imports.mockResolvedValue({
        navigator: {
          mount: () => ({
            update: () => {
              throw new Error('update failed')
            },
            unmount: () => {
              throw new Error('unmount failed')
            },
          }),
        },
      })
      const element = island(`<mariner-island name="app1"></mariner-island>`)
      await settle()
      const phases: string[] = []
      document.addEventListener('mariner-island:error', (event) => phases.push(event.detail.phase))

      element.props = { title: 'x' }
      element.remove()
      await settle()
      // Detached: its error event no longer reaches the document
      expect(phases).toEqual(['update'])
      expect(errors).toHaveBeenCalledWith('[mariner-island] app1: unmount failed', expect.any(Error))
    })
  })

  it('a v1 navigator (mount returns nothing) mounts, with one warning for all its islands', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const mount = vi.fn((element: Element) => element.replaceChildren('v1'))
    imports.mockResolvedValue({ navigator: { mount, unmount: vi.fn() } })
    const mounted = vi.fn()
    document.addEventListener('mariner-island:mount', mounted)

    const element = island(`<mariner-island name="old"></mariner-island>`)
    island(`<mariner-island name="old"></mariner-island>`)
    await settle()
    element.setAttribute('props', '{"title":"ignored"}')
    document.removeEventListener('mariner-island:mount', mounted)

    expect(mount).toHaveBeenCalledTimes(2)
    expect(mounted).toHaveBeenCalledTimes(2)
    expect(element.textContent).toBe('v1')
    expect(warn).toHaveBeenCalledOnce()
    expect(warn.mock.calls[0][0]).toContain(
      'https://mfe.test/old/navigator.js: mount() returned no { update, unmount }',
    )
  })

  it('loading="visible" loads once the element scrolls into view', async () => {
    let report!: (entries: { isIntersecting: boolean }[]) => void
    const disconnect = vi.fn()
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(callback: typeof report) {
          report = callback
        }
        observe() {}
        disconnect = disconnect
      },
    )
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    island(`<mariner-island name="app1" loading="visible"></mariner-island>`)
    await settle()
    expect(imports).not.toHaveBeenCalled()

    report([{ isIntersecting: false }])
    expect(imports).not.toHaveBeenCalled()
    report([{ isIntersecting: true }])
    await settle()
    expect(disconnect).toHaveBeenCalled()
    expect(navigator.mount).toHaveBeenCalledOnce()
  })

  it('loading="visible", removed before it is seen, stops watching', async () => {
    const disconnect = vi.fn()
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect = disconnect
      },
    )
    const element = island(`<mariner-island name="app1" loading="visible"></mariner-island>`)
    element.remove()
    await settle()
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it('loading="idle" loads when the page is idle (requestIdleCallback, else a timeout)', async () => {
    let idle!: () => void
    vi.stubGlobal('requestIdleCallback', (callback: () => void) => ((idle = callback), 1))
    vi.stubGlobal('cancelIdleCallback', () => {})
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    island(`<mariner-island name="app1" loading="idle"></mariner-island>`)
    await settle()
    expect(imports).not.toHaveBeenCalled()

    idle()
    await settle()
    expect(navigator.mount).toHaveBeenCalledOnce()

    vi.unstubAllGlobals()
    vi.useFakeTimers()
    try {
      island(`<mariner-island name="app2" loading="idle"></mariner-island>`)
      expect(imports).toHaveBeenCalledOnce()
      vi.advanceTimersByTime(200)
      expect(imports).toHaveBeenLastCalledWith('https://mfe.test/app2/navigator.js')
    } finally {
      vi.useRealTimers()
    }
  })

  it('measures the import of its navigator module: mariner:{name}:import', async () => {
    performance.clearMeasures()
    imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
    island(`<mariner-island name="measured"></mariner-island>`)
    await settle()

    const [entry] = performance.getEntriesByName('mariner:measured:import', 'measure') as PerformanceMeasure[]
    expect(entry.detail).toEqual({ app: 'measured', src: 'https://mfe.test/measured/navigator.js' })
    vi.stubGlobal('performance', undefined)
    island(`<mariner-island name="measured"></mariner-island>`)
    await settle()
    expect(document.querySelectorAll('mariner-island')[1].textContent).toBe('app: ')
  })

  it('is the element HTMLElementTagNameMap names', () => {
    const element: MarinerIslandElement = document.createElement('mariner-island')
    expect(element).toBeInstanceOf(MarinerIslandElement)
    expectTypeOf(document.createElement('mariner-island')).toEqualTypeOf<MarinerIslandElement>()
  })

  it('types its props by the MarinerIslands map, and its events', () => {
    expectTypeOf<MarinerIslandElement<'typed-app'>['props']>().toEqualTypeOf<{ title?: string }>()
    expectTypeOf<MarinerIslandElement<'unknown-app'>['props']>().toEqualTypeOf<AnyProps>()
    expectTypeOf<MarinerIslandElement['props']>().toEqualTypeOf<AnyProps>()
    const element = document.createElement('mariner-island')
    element.addEventListener('mariner-island:error', (event) => {
      expectTypeOf(event.detail).toEqualTypeOf<IslandErrorDetail>()
    })
    expect(element.props).toEqual({})
  })
})

describe('props from a JSON script', () => {
  afterEach(() => performance.clearMeasures())

  const json = (props: string, attributes = '') => `<script type="application/json"${attributes}>${props}</script>`

  it('reads a <script type="application/json"> child before mounting, when there is no props attribute', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const element = island(
      `<mariner-island name="app1">${json('{"title":"from the template"}')}<p>loading</p></mariner-island>`,
    )
    await settle()
    expect(navigator.mount).toHaveBeenCalledWith(element, { title: 'from the template' })
    expect(element.props).toEqual({ title: 'from the template' })
    expect(element.textContent).toBe('app: from the template')
  })

  it("takes what a template engine's JSON escaping writes (Django's json_script: < > & as \\u003C …)", async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const escaped = '{"title": "\\u003C/script\\u003E \\u0026 \\u0027"}'
    island(`<mariner-island name="app1">${json(escaped, ' id="hero-props"')}</mariner-island>`)
    await settle()
    expect(navigator.mount.mock.calls[0][1]).toEqual({ title: "</script> & '" })
  })

  it('the props attribute wins, and so does the property', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const attribute = island(
      `<mariner-island name="app1" props='{"title":"attribute"}'>${json('{"title":"script"}')}</mariner-island>`,
    )
    const property = document.createElement(ISLAND_TAG) as MarinerIslandElement
    property.setAttribute('name', 'app1')
    property.innerHTML = json('{"title":"script"}')
    property.props = { title: 'property' }
    document.body.append(property)
    await settle()
    expect(navigator.mount).toHaveBeenCalledWith(attribute, { title: 'attribute' })
    expect(navigator.mount).toHaveBeenCalledWith(property, { title: 'property' })
  })

  it('only a direct child of type application/json; one data-mariner names another use of (cargo) is not props', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    island(
      `<mariner-island name="app1"><div>${json('{"title":"nested"}')}</div>${json('{"title":"text"}').replace('application/json', 'text/plain')}${json('{"title":"cargo"}', ' data-mariner="cargo"')}</mariner-island>`,
    )
    island(`<mariner-island name="app1">${json('{"title":"marked"}', ' data-mariner="props"')}</mariner-island>`)
    await settle()
    expect(navigator.mount.mock.calls.map(([, props]) => props)).toEqual([{}, { title: 'marked' }])
  })

  it('a script that is not a JSON object fails as the attribute does (props): nothing loads until props are valid', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const failed = vi.fn()
    document.addEventListener('mariner-island:error', failed, { once: true })
    const element = island(`<mariner-island name="app1">${json('["not", "an object"]')}fallback</mariner-island>`)
    await settle()
    expect((failed.mock.calls[0][0] as CustomEvent<IslandErrorDetail>).detail.phase).toBe('props')
    expect(imports).not.toHaveBeenCalled()

    element.setAttribute('props', '{"title":"fixed"}')
    await settle()
    expect(navigator.mount).toHaveBeenCalledWith(element, { title: 'fixed' })
  })

  it('keeps the props it read when the island loads another app', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const element = island(`<mariner-island name="app1">${json('{"title":"kept"}')}</mariner-island>`)
    await settle()
    element.setAttribute('name', 'app2')
    await settle()
    expect(navigator.mount.mock.calls.map(([, props]) => props)).toEqual([{ title: 'kept' }, { title: 'kept' }])
  })
})

describe('props from a script props-from names', () => {
  afterEach(() => {
    document.head.replaceChildren()
    performance.clearMeasures()
  })

  const shared = (id: string, props: string) => {
    document.body.insertAdjacentHTML('beforeend', `<script type="application/json" id="${id}">${props}</script>`)
    return document.getElementById(id) as HTMLScriptElement
  }

  it('islands sharing one script mount with its props, and update together (never mounting again) when it changes', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const script = shared('cart-props', '{"title":"one"}')
    const first = island(`<mariner-island name="app1" props-from="cart-props"></mariner-island>`)
    const second = island(`<mariner-island name="app2" props-from="cart-props"></mariner-island>`)
    await settle()
    expect(mounts.map(({ props }) => props)).toEqual([{ title: 'one' }, { title: 'one' }])
    expect(first.props).toEqual({ title: 'one' })

    script.textContent = '{"title":"two"}'
    await settle()
    expect(mounts.map(({ update }) => update.mock.calls)).toEqual([[[{ title: 'two' }]], [[{ title: 'two' }]]])
    expect(navigator.mount).toHaveBeenCalledTimes(2)
    expect(second.textContent).toBe('app: two')
    // Each island has its own copy: a change to one is not the other's
    expect(first.props).not.toBe(second.props)

    // A text node changed in place is a change too
    script.firstChild!.nodeValue = '{"title":"three"}'
    await settle()
    expect(first.textContent).toBe('app: three')
  })

  it('the props attribute or property wins over props-from, which wins over a JSON script child', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const script = shared('p', '{"title":"from"}')
    island(`<mariner-island name="a" props='{"title":"attribute"}' props-from="p"></mariner-island>`)
    const property = document.createElement(ISLAND_TAG) as MarinerIslandElement
    property.setAttribute('name', 'b')
    property.setAttribute('props-from', 'p')
    property.props = { title: 'property' }
    document.body.append(property)
    const child = island(
      `<mariner-island name="c" props-from="p"><script type="application/json">{"title":"child"}</script></mariner-island>`,
    )
    await settle()
    expect(mounts.map(({ props }) => props)).toEqual([{ title: 'attribute' }, { title: 'property' }, { title: 'from' }])

    // The script changing does not touch an island with props of its own
    script.textContent = '{"title":"changed"}'
    await settle()
    expect(mounts[0].update).not.toHaveBeenCalled()
    expect(mounts[1].update).not.toHaveBeenCalled()
    expect(child.textContent).toBe('app: changed')
  })

  it('removing the props attribute goes back to the script; setting props-from again reads it again', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    shared('p', '{"title":"script"}')
    const element = island(`<mariner-island name="a" props='{"title":"own"}' props-from="p"></mariner-island>`)
    await settle()
    element.removeAttribute('props')
    await settle()
    expect(mounts[0].update).toHaveBeenLastCalledWith({ title: 'script' })

    // The page replaced the script: the island still watches the old one until props-from is set again
    document.getElementById('p')!.remove()
    shared('p', '{"title":"replaced"}')
    await settle()
    expect(element.textContent).toBe('app: script')
    element.setAttribute('props-from', 'p')
    await settle()
    expect(element.textContent).toBe('app: replaced')
    expect(navigator.mount).toHaveBeenCalledOnce()
  })

  it('waits for a script later in the page until it is parsed (DOMContentLoaded)', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const state = vi.spyOn(document, 'readyState', 'get').mockReturnValue('loading')
    const element = island(`<mariner-island name="a" props-from="later"></mariner-island>`)
    shared('later', '{"title":"below"}')
    state.mockReturnValue('interactive')
    document.dispatchEvent(new Event('DOMContentLoaded'))
    await settle()
    expect(navigator.mount).toHaveBeenCalledWith(element, { title: 'below' })
  })

  it('in a shadow root, the id is looked up there', async () => {
    const { navigator } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    shared('p', '{"title":"document"}')
    const host = document.createElement('div')
    document.body.append(host)
    const root = host.attachShadow({ mode: 'open' })
    root.innerHTML = `<script type="application/json" id="p">{"title":"shadow"}</script><mariner-island name="a" props-from="p"></mariner-island>`
    await settle()
    expect(navigator.mount.mock.calls[0][1]).toEqual({ title: 'shadow' })
  })

  describe('fails in phase props, nothing loaded until it is right', () => {
    const failures = () => {
      const failed: IslandErrorDetail[] = []
      document.addEventListener('mariner-island:error', (event) => failed.push(event.detail))
      return failed
    }

    it('no element with the id, one that is not a JSON script, or a selector given for an id', async () => {
      imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
      const failed = failures()
      document.body.insertAdjacentHTML('beforeend', '<div id="div-props">{"title":"x"}</div>')
      island(`<mariner-island name="a" props-from="nowhere"></mariner-island>`)
      island(`<mariner-island name="b" props-from="div-props"></mariner-island>`)
      island(`<mariner-island name="c" props-from="#hash"></mariner-island>`)
      await settle()
      expect(failed.map(({ phase, error }) => [phase, (error as Error).message])).toEqual([
        ['props', 'props-from: no <script type="application/json"> with id "nowhere"'],
        ['props', 'props-from: no <script type="application/json"> with id "div-props"'],
        ['props', 'props-from: no <script type="application/json"> with id "#hash" (an id, without #)'],
      ])
      expect(imports).not.toHaveBeenCalled()
    })

    it('a script added later is found when props-from is set again', async () => {
      const { navigator } = fakeNavigator()
      imports.mockResolvedValue({ navigator })
      const failed = failures()
      const element = island(`<mariner-island name="a" props-from="late">fallback</mariner-island>`)
      await settle()
      expect(failed).toHaveLength(1)
      shared('late', '{"title":"here"}')
      element.setAttribute('props-from', 'late')
      await settle()
      expect(navigator.mount).toHaveBeenCalledWith(element, { title: 'here' })
    })

    it('invalid JSON: a mounted app stays as it is, and valid text updates it', async () => {
      const { navigator, mounts } = fakeNavigator()
      imports.mockResolvedValue({ navigator })
      const failed = failures()
      const script = shared('p', '{"title":"ok"}')
      const element = island(`<mariner-island name="a" props-from="p"></mariner-island>`)
      await settle()
      script.textContent = '{broken'
      await settle()
      expect(failed.map(({ phase }) => phase)).toEqual(['props'])
      expect(mounts[0].update).not.toHaveBeenCalled()
      expect(element.textContent).toBe('app: ok')
      script.textContent = '{"title":"fixed"}'
      await settle()
      expect(mounts[0].update).toHaveBeenCalledWith({ title: 'fixed' })
    })

    it('invalid JSON before the mount: nothing loads until the script is right', async () => {
      const { navigator } = fakeNavigator()
      imports.mockResolvedValue({ navigator })
      const script = shared('p', '[1]')
      const element = island(`<mariner-island name="a" props-from="p">fallback</mariner-island>`)
      await settle()
      expect(imports).not.toHaveBeenCalled()
      script.textContent = '{"title":"now"}'
      await settle()
      expect(navigator.mount).toHaveBeenCalledWith(element, { title: 'now' })
    })
  })

  it('stops watching once unmounted', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    const script = shared('p', '{"title":"a"}')
    const element = island(`<mariner-island name="a" props-from="p"></mariner-island>`)
    await settle()
    element.remove()
    await settle()
    expect(mounts[0].unmount).toHaveBeenCalledOnce()
    script.textContent = '{"title":"b"}'
    await settle()
    expect(mounts[0].update).not.toHaveBeenCalled()
    expect(navigator.mount).toHaveBeenCalledOnce()
  })
})

describe('runtime cargo preload', () => {
  afterEach(() => {
    delete (globalThis as { __MARINER__?: unknown }).__MARINER__
    document.head.replaceChildren()
    performance.clearMeasures()
  })

  const preloads = () =>
    [...document.head.querySelectorAll<HTMLLinkElement>('link[rel="modulepreload"]')].map((link) => ({
      href: link.href,
      crossOrigin: link.crossOrigin,
      nonce: link.nonce,
    }))

  it("starts loading a runtime app's cargo-data.js with its navigator, once; not for other modes", async () => {
    Object.assign(globalThis, { __MARINER__: { cargo: { app1: 'runtime', app2: 'inline', app3: 'build' } } })
    imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
    island(`<mariner-island name="app1"></mariner-island>`)
    island(`<mariner-island name="app1"></mariner-island>`)
    island(`<mariner-island name="app2"></mariner-island>`)
    island(`<mariner-island name="app3"></mariner-island>`)
    await settle()
    expect(preloads()).toEqual([{ href: 'https://mfe.test/app1/cargo-data.js', crossOrigin: null, nonce: '' }])
  })

  it("with the credentials mode and nonce of the island's own script, which the navigator's import inherits", async () => {
    Object.assign(globalThis, { __MARINER__: { cargo: { app1: 'runtime' } } })
    // This module's own URL (not new URL(…, import.meta.url): Vite takes that for an asset)
    resetIslands()
    const src = `${islandBase()}element.ts`
    setIslandBase('https://mfe.test/')
    const own = document.createElement('script')
    own.type = 'module'
    own.src = src
    own.crossOrigin = 'use-credentials'
    own.nonce = 'n0nce'
    document.head.append(own)
    imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
    island(`<mariner-island name="app1"></mariner-island>`)
    await settle()
    expect(preloads()).toEqual([
      { href: 'https://mfe.test/app1/cargo-data.js', crossOrigin: 'use-credentials', nonce: 'n0nce' },
    ])
  })

  it('without a meta tag or its own script: the nonce the page set (window.__MARINER__.nonce), else the first script with one', async () => {
    Object.assign(globalThis, { __MARINER__: { cargo: { app1: 'runtime', app2: 'runtime' }, nonce: 'page-n0nce' } })
    const other = document.createElement('script')
    other.nonce = 'script-n0nce'
    document.head.append(other)
    imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
    island(`<mariner-island name="app1"></mariner-island>`)
    await settle()
    delete (globalThis as { __MARINER__?: { nonce?: string } }).__MARINER__!.nonce
    island(`<mariner-island name="app2"></mariner-island>`)
    await settle()
    expect(preloads().map(({ nonce }) => nonce)).toEqual(['page-n0nce', 'script-n0nce'])
  })

  it("preloads no cargo-data.js for an app whose cargo the page embeds (a server-rendered page's)", async () => {
    Object.assign(globalThis, { __MARINER__: { cargo: { app1: 'runtime', app2: 'runtime', app3: 'runtime' } } })
    const embedded = document.createElement('script')
    embedded.type = 'application/json'
    embedded.dataset.mariner = 'cargo'
    embedded.dataset.app = 'app1'
    embedded.textContent = '{"from":"the page"}'
    // Next's under Trusted Types, made by React in the browser: a template with the JSON in data-json
    const template = document.createElement('template')
    template.dataset.mariner = 'cargo'
    template.dataset.app = 'app3'
    template.dataset.json = '{"from":"a client navigation"}'
    document.head.append(embedded, template)
    imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
    island(`<mariner-island name="app1"></mariner-island>`)
    island(`<mariner-island name="app2"></mariner-island>`)
    island(`<mariner-island name="app3"></mariner-island>`)
    await settle()
    expect(preloads().map(({ href }) => href)).toEqual(['https://mfe.test/app2/cargo-data.js'])
  })

  it('preloads nothing without the import map (no cargo modes noted), nor before a lazy island loads', async () => {
    imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
    island(`<mariner-island name="app1"></mariner-island>`)
    await settle()
    expect(preloads()).toEqual([])
    Object.assign(globalThis, { __MARINER__: { cargo: { app2: 'runtime' } } })
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      },
    )
    island(`<mariner-island name="app2" loading="visible"></mariner-island>`)
    await settle()
    expect(preloads()).toEqual([])
  })
})

describe('the release the page runs', () => {
  afterEach(() => {
    delete (globalThis as { __MARINER__?: unknown }).__MARINER__
    performance.clearMeasures()
  })

  it("names the import map's release in its events and its import measure", async () => {
    Object.assign(globalThis, { __MARINER__: { releases: { app1: '20261206-101500-3fa94c1e' } } })
    imports.mockImplementation(async (url) =>
      url.includes('app1') ? { navigator: fakeNavigator().navigator } : Promise.reject(new Error('gone')),
    )
    const details: IslandEventDetail[] = []
    document.addEventListener('mariner-island:mount', (event) => details.push(event.detail))
    document.addEventListener('mariner-island:error', (event) => details.push(event.detail))

    island(`<mariner-island name="app1"></mariner-island>`)
    island(`<mariner-island name="app2"></mariner-island>`)
    await settle()

    expect(details).toContainEqual({
      name: 'app1',
      src: 'https://mfe.test/app1/navigator.js',
      release: '20261206-101500-3fa94c1e',
    })
    // No release known for app2: none in its detail
    expect(details.find((detail) => detail.name === 'app2')).not.toHaveProperty('release')
    const [entry] = performance.getEntriesByName('mariner:app1:import', 'measure') as PerformanceMeasure[]
    expect(entry.detail).toEqual({
      app: 'app1',
      src: 'https://mfe.test/app1/navigator.js',
      release: '20261206-101500-3fa94c1e',
    })
  })
})

describe('mountIsland', () => {
  it('mounts an island into the target, its content the fallback; update and unmount; ready says mounted', async () => {
    const { navigator, mounts } = fakeNavigator()
    imports.mockResolvedValue({ navigator })
    document.body.insertAdjacentHTML('beforeend', '<div id="cart"><p>Loading the cart</p></div>')
    const kept = document.querySelector('#cart p')

    const mounted = mountIsland('#cart', { name: 'cart', props: { title: 'Cart' }, loading: 'eager' })
    expect(mounted.element?.parentElement?.id).toBe('cart')
    expect(mounted.element?.firstChild).toBe(kept)
    await expect(mounted.ready).resolves.toEqual({ mounted: true })
    expect(mounted.element?.textContent).toBe('app: Cart')

    mounted.update({ title: 'Updated' })
    expect(mounts[0].update).toHaveBeenCalledWith({ title: 'Updated' })
    mounted.unmount()
    mounted.unmount()
    await settle()
    expect(mounts[0].unmount).toHaveBeenCalledOnce()
    expect(document.querySelector('#cart')!.firstChild).toBe(kept)
  })

  it('never throws: a target that matches nothing, a failed import, a timeout settle ready with where', async () => {
    imports.mockRejectedValue(new TypeError('Failed to fetch'))
    document.body.insertAdjacentHTML('beforeend', '<div id="slot"></div>')

    const missing = mountIsland('#nowhere', { name: 'app1' })
    expect(missing.element).toBeNull()
    expect(() => {
      missing.update({})
      missing.unmount()
    }).not.toThrow()
    await expect(missing.ready).resolves.toMatchObject({ mounted: false, phase: 'target' })
    await expect(mountIsland('#[bad', { name: 'app1' }).ready).resolves.toMatchObject({ phase: 'target' })

    const failed = mountIsland('#slot', { name: 'app1', fallback: 'Unavailable' })
    await expect(failed.ready).resolves.toMatchObject({ mounted: false, phase: 'import' })
    expect(document.querySelector('#slot')!.textContent).toBe('Unavailable')

    imports.mockReturnValue(new Promise(() => {}))
    const fallback = document.createElement('em')
    const slow = mountIsland(document.querySelector('#slot')!, { src: '/slow/navigator.js', timeout: 20, fallback })
    expect(slow.element?.getAttribute('timeout')).toBe('20')
    await expect(slow.ready).resolves.toMatchObject({ mounted: false, phase: 'import' })
    expect(slow.element?.firstChild).toBe(fallback)
  })

  it('types the props by the MarinerIslands map', () => {
    expectTypeOf(mountIsland<'typed-app'>)
      .parameter(1)
      .toHaveProperty('props')
      .toEqualTypeOf<{ title?: string } | undefined>()
  })
})

describe('server rendering: an ssr island hydrates the HTML it holds (experimental)', () => {
  /**
   * A navigator that also hydrates, as the adapters do: `hydrate` keeps the nodes the element holds (recording
   * them) and renders nothing; its handle's `unmount` empties the element
   */
  const hydratingNavigator = () => {
    const { navigator, mounts } = fakeNavigator()
    const hydrations: { element: Element; props: Record<string, unknown>; nodes: Node[]; unmount: Mock }[] = []
    const hydrate = vi.fn((element: Element, props: Record<string, unknown> = {}) => {
      const hydration = {
        element,
        props,
        nodes: [...element.childNodes],
        unmount: vi.fn(() => element.replaceChildren()),
      }
      hydrations.push(hydration)
      return { update: vi.fn(), unmount: hydration.unmount }
    })
    return { navigator: { ...navigator, hydrate }, mounts, hydrations }
  }

  const SERVER_HTML = '<article><h2>Compass</h2><button>Add</button></article>'

  const events = () => {
    const seen: string[] = []
    const details: (IslandEventDetail | IslandErrorDetail)[] = []
    const record = (type: string) => (event: Event) => {
      const { detail } = event as CustomEvent<IslandEventDetail | IslandErrorDetail>
      details.push(detail)
      seen.push('phase' in detail ? `${type}:${detail.phase}${detail.info ? `:${detail.info}` : ''}` : type)
    }
    const mount = record('mount')
    const error = record('error')
    document.addEventListener('mariner-island:mount', mount)
    document.addEventListener('mariner-island:error', error)
    onTestFinished(() => {
      document.removeEventListener('mariner-island:mount', mount)
      document.removeEventListener('mariner-island:error', error)
    })
    return { seen, details }
  }

  it("hydrates the server's nodes with the props, its JSON scripts out first, and says hydrated on mariner-island:mount", async () => {
    const { navigator, hydrations } = hydratingNavigator()
    imports.mockResolvedValue({ navigator })
    const { seen, details } = events()
    const element = island(
      `<mariner-island name="app1" ssr><script type="application/json">{"title":"Compass"}</script>${SERVER_HTML}` +
        `<script type="application/json" data-mariner="cargo">{"ports":3}</script></mariner-island>`,
    )
    const article = element.querySelector('article')
    await settle()

    expect(navigator.hydrate).toHaveBeenCalledWith(element, { title: 'Compass' })
    expect(navigator.mount).not.toHaveBeenCalled()
    // The very nodes the server sent, and nothing else: no script for the app to trip over
    expect(hydrations[0].nodes).toEqual([article])
    expect(element.innerHTML).toBe(SERVER_HTML)
    expect(seen).toEqual(['mount'])
    expect(details[0]).toEqual({ name: 'app1', src: 'https://mfe.test/app1/navigator.js', hydrated: true })
  })

  it('mounts as before without ssr, with a navigator that has no hydrate, or with nothing to hydrate', async () => {
    const hydrating = hydratingNavigator()
    const plain = fakeNavigator()
    imports.mockImplementation(async (url) => ({
      navigator: url.includes('/plain/') ? plain.navigator : hydrating.navigator,
    }))
    const { details } = events()

    const unmarked = island(`<mariner-island name="app1">${SERVER_HTML}</mariner-island>`)
    const noHydrate = island(`<mariner-island name="plain" ssr>${SERVER_HTML}</mariner-island>`)
    const empty = island(
      `<mariner-island name="app2" ssr>\n  <script type="application/json">{"title":"Lantern"}</script>\n</mariner-island>`,
    )
    await settle()

    expect(hydrating.navigator.hydrate).not.toHaveBeenCalled()
    expect(hydrating.navigator.mount).toHaveBeenCalledWith(unmarked, {})
    expect(plain.navigator.mount).toHaveBeenCalledWith(noHydrate, {})
    expect(hydrating.navigator.mount).toHaveBeenCalledWith(empty, { title: 'Lantern' })
    expect(details.map((detail) => 'hydrated' in detail)).toEqual([false, false, false])
  })

  it("every later start mounts over the server's HTML: put back in a later task, another name", async () => {
    const { navigator, mounts, hydrations } = hydratingNavigator()
    imports.mockResolvedValue({ navigator })
    const element = island(`<mariner-island name="app1" ssr>${SERVER_HTML}</mariner-island>`)
    const article = element.querySelector('article')
    await settle()
    expect(navigator.hydrate).toHaveBeenCalledOnce()

    element.remove()
    await settle()
    expect(hydrations[0].unmount).toHaveBeenCalledOnce()
    // The fallback meanwhile: the server's HTML as it came, a copy (hydrating adopted the nodes themselves)
    document.body.append(element)
    expect(element.innerHTML).toBe(SERVER_HTML)
    expect(element.querySelector('article')).not.toBe(article)
    await settle()
    expect(navigator.hydrate).toHaveBeenCalledOnce()
    expect(mounts).toHaveLength(1)

    element.setAttribute('name', 'app2')
    await settle()
    expect(navigator.hydrate).toHaveBeenCalledOnce()
    expect(mounts).toHaveLength(2)
  })

  it('no app started on it yet (removed while its module loaded): the HTML is still the server’s, so it hydrates', async () => {
    const { navigator } = hydratingNavigator()
    let resolve!: (module: { navigator: unknown }) => void
    imports.mockReturnValue(new Promise((done) => (resolve = done)))
    const element = island(`<mariner-island name="app1" ssr>${SERVER_HTML}</mariner-island>`)
    const article = element.querySelector('article')
    await settle()
    element.remove()
    await settle()

    document.body.append(element)
    resolve({ navigator })
    await settle()
    expect(navigator.mount).not.toHaveBeenCalled()
    expect(navigator.hydrate).toHaveBeenCalledOnce()
    expect(element.querySelector('article')).toBe(article)
  })

  it("a failed hydration puts the server's HTML back as it was, phase hydrate: hydrate throws, or ready rejects", async () => {
    const unmount = vi.fn()
    imports.mockImplementation(async (url) => ({
      navigator: {
        mount: vi.fn(),
        hydrate: url.includes('/thrown/')
          ? (element: Element) => {
              element.replaceChildren('half hydrated')
              throw new Error('capsized')
            }
          : (element: Element) => {
              element.querySelector('h2')!.textContent = 'changed'
              return { ready: Promise.reject(new Error('no data')), update() {}, unmount }
            },
      },
    }))
    const { seen } = events()
    const html = `<script type="application/json">{"title":"Compass"}</script>${SERVER_HTML}`
    const thrown = island(`<mariner-island name="thrown" ssr>${html}</mariner-island>`)
    const rejected = island(`<mariner-island name="rejected" ssr>${html}</mariner-island>`)
    await settle()

    expect(seen).toEqual(['error:hydrate', 'error:hydrate'])
    expect(thrown.innerHTML).toBe(html)
    expect(rejected.innerHTML).toBe(html)
    expect(unmount).toHaveBeenCalledOnce()
    expect(errors).toHaveBeenCalledWith('[mariner-island] thrown: hydrate failed', new Error('capsized'))
    expect(errors).toHaveBeenCalledWith('[mariner-island] rejected: hydrate failed', new Error('no data'))
  })

  it("an adapter's mariner:error: a failed hydration is the island's failure, a mismatch (info relayed) is not", async () => {
    const update = vi.fn()
    imports.mockImplementation(async (url) => ({
      navigator: {
        mount: vi.fn(),
        hydrate: (element: Element) => {
          const mismatch = url.includes('/mismatch/')
          element.dispatchEvent(
            new CustomEvent('mariner:error', {
              bubbles: true,
              detail: {
                app: mismatch ? 'mismatch' : 'broken',
                instance: 1,
                phase: 'hydrate',
                error: new Error(mismatch ? 'Hydration text content mismatch' : 'capsized'),
                ...(mismatch && { info: 'mismatch' }),
              },
            }),
          )
          return { update, unmount() {} }
        },
      },
    }))
    const { seen } = events()
    const mismatch = island(`<mariner-island name="mismatch" ssr>${SERVER_HTML}</mariner-island>`)
    await settle()
    island(`<mariner-island name="broken" ssr>${SERVER_HTML}</mariner-island>`)
    await settle()

    expect(seen).toEqual(['error:hydrate:mismatch', 'mount', 'error:hydrate'])
    // The adapters logged them
    expect(errors).not.toHaveBeenCalled()
    // The app with a mismatch runs on: the island keeps its handle
    mismatch.setAttribute('props', '{"title":"still running"}')
    expect(update).toHaveBeenCalledExactlyOnceWith({ title: 'still running' })
  })

  it("mountIsland's ssr: the target's HTML is hydrated in the island; unmount puts a copy of it back", async () => {
    const { navigator, hydrations } = hydratingNavigator()
    imports.mockResolvedValue({ navigator })
    document.body.insertAdjacentHTML('beforeend', `<div id="product">${SERVER_HTML}</div>`)
    const article = document.querySelector('#product article')

    const mounted = mountIsland('#product', { name: 'app1', props: { title: 'Compass' }, ssr: true })
    expect(mounted.element?.hasAttribute('ssr')).toBe(true)
    await expect(mounted.ready).resolves.toEqual({ mounted: true })
    expect(navigator.hydrate).toHaveBeenCalledWith(mounted.element, { title: 'Compass' })
    expect(hydrations[0].nodes).toEqual([article])

    mounted.unmount()
    await settle()
    expect(hydrations[0].unmount).toHaveBeenCalledOnce()
    expect(document.querySelector('#product')!.innerHTML).toBe(SERVER_HTML)
    expect(document.querySelector('#product article')).not.toBe(article)
  })
})

describe('the release choice, on a page without an import map', () => {
  afterEach(() => {
    delete (globalThis as { __MARINER__?: unknown }).__MARINER__
    sessionStorage.clear()
  })

  const answer = (body: unknown, status = 200) =>
    vi.mocked(loader.fetch).mockResolvedValue(new Response(JSON.stringify(body), { status }))

  it("asks the server once per page, with credentials, and imports the release it chose; the others' navigator.js", async () => {
    sessionStorage.clear()
    vi.mocked(loader.fetch).mockRestore()
    const fetchSpy = vi.fn(async () =>
      Response.json({
        version: 1,
        entries: { app1: 'app1/navigator-AbCd1234.js', app2: 'app2/navigator.js?mariner_seed=s33d' },
        releases: { app1: 'v3', app2: 'v1', app3: 'v7' },
        cargo: { app1: 'runtime' },
      }),
    )
    vi.stubGlobal('fetch', fetchSpy)
    imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
    const mounted: IslandEventDetail[] = []
    document.addEventListener('mariner-island:mount', (event) => mounted.push(event.detail))
    island(`<mariner-island name="app1"></mariner-island>`)
    island(`<mariner-island name="app2"></mariner-island>`)
    island(`<mariner-island name="app3"></mariner-island>`)
    island(`<mariner-island src="https://other.test/x/navigator.js"></mariner-island>`)
    await settle()
    expect(fetchSpy).toHaveBeenCalledOnce()
    expect(fetchSpy).toHaveBeenCalledWith('https://mfe.test/_mariner/choice', { credentials: 'include' })
    expect(imports.mock.calls.map(([url]) => url).sort()).toEqual([
      'https://mfe.test/app1/navigator-AbCd1234.js',
      'https://mfe.test/app2/navigator.js?mariner_seed=s33d',
      'https://mfe.test/app3/navigator.js',
      'https://other.test/x/navigator.js',
    ])
    // The page notes what the server said (the adapters' measures and errors, the cargo preload)
    expect((globalThis as { __MARINER__?: unknown }).__MARINER__).toEqual({
      releases: { app1: 'v3', app2: 'v1', app3: 'v7' },
      cargo: { app1: 'runtime' },
    })
    // The events keep the island's navigator URL, with the release
    expect(mounted.find((detail) => detail.name === 'app1')).toEqual({
      name: 'app1',
      src: 'https://mfe.test/app1/navigator.js',
      release: 'v3',
    })
  })

  it('asks nothing on a page whose import map chose (or in dev, where the map notes the runtime)', async () => {
    sessionStorage.clear()
    imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
    Object.assign(globalThis, { __MARINER__: { releases: { app1: 'v2' } } })
    island(`<mariner-island name="app1"></mariner-island>`)
    resetIslands()
    setIslandBase('https://mfe.test/')
    Object.assign(globalThis, {
      __MARINER__: { island: { url: 'https://mfe.test/mariner-island.js', version: '3.0.0' } },
    })
    island(`<mariner-island name="app1"></mariner-island>`)
    await settle()
    expect(loader.fetch).not.toHaveBeenCalled()
    expect(imports).toHaveBeenCalledTimes(2)
    expect(imports).toHaveBeenLastCalledWith('https://mfe.test/app1/navigator.js')
  })

  it('remembers for the tab a server without one (a static host), and imports navigator.js', async () => {
    sessionStorage.clear()
    answer({}, 404)
    imports.mockResolvedValue({ navigator: fakeNavigator().navigator })
    island(`<mariner-island name="app1"></mariner-island>`)
    await settle()
    expect(imports).toHaveBeenLastCalledWith('https://mfe.test/app1/navigator.js')
    expect(sessionStorage.getItem('mariner-choice:https://mfe.test/')).toBe('1')
    // The next page of the tab asks nothing
    resetIslands()
    setIslandBase('https://mfe.test/')
    island(`<mariner-island name="app1"></mariner-island>`)
    expect(loader.fetch).toHaveBeenCalledOnce()
    // An answer that is not JSON (a host's fallback page) counts as none too
    sessionStorage.clear()
    resetIslands()
    setIslandBase('https://mfe.test/')
    vi.mocked(loader.fetch).mockResolvedValue(new Response('<!doctype html>', { status: 200 }))
    island(`<mariner-island name="app1"></mariner-island>`)
    await settle()
    expect(imports).toHaveBeenLastCalledWith('https://mfe.test/app1/navigator.js')
    expect(sessionStorage.getItem('mariner-choice:https://mfe.test/')).toBe('1')
  })
})
