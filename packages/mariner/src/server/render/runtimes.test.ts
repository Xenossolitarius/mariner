import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest'
import { createRuntime } from '../../lighthouse/runtime'
import type { TaskContext, TaskUpdate } from '../../lighthouse/types'
import { createScopedRuntime, noteBeacons, pageState, type ScopedRuntime } from './runtimes'
import { renderIsland, runRender, type RenderScope } from './scope'
import { sha256Hex } from '../utils/sha256'

const KEY = Symbol.for('mariner.lighthouse')
const holder = globalThis as unknown as Record<symbol, unknown>
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

type Cart = string[]
type CartTasks = { addById: (context: TaskContext, id: string) => Promise<TaskUpdate<Cart>> }
type CartActions = { add: (items: Cart, item: string) => Cart; clear: (items: Cart) => Cart }
const cartActions: CartActions = { add: (items, item) => [...items, item], clear: () => [] }

let runtime: ScopedRuntime
let warn: MockInstance<typeof console.warn>

const install = () => {
  runtime = createScopedRuntime()
  holder[KEY] = runtime
}

beforeEach(() => {
  install()
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  delete holder[KEY]
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

const warnings = () => warn.mock.calls.map((call) => String(call[0]))

/** The shop app's module: what its server module runs at module scope */
const shopModule = (source?: string) => {
  const shop = runtime.forApp('shop', source === undefined ? undefined : { source })
  const cart = shop.defineBeacon('cart', { initial: [] as Cart, owner: 'shop', actions: cartActions })
  const count = shop.computed(() => cart.get().length)
  return { shop, cart, count }
}

/** The badge app's island: it reads shop's cart (another app's beacon) */
const badgeIsland = () => {
  const cart = runtime.forApp('badge').lighthouse<Cart | undefined, CartActions>('cart')
  return `<p>${JSON.stringify(cart.get() ?? null)}</p>`
}

/** One page view: each island `[app, render]` in its own scope, then the page's state */
const page = async (islands: [string, () => unknown][], state?: RenderScope['state']) => {
  const scope: RenderScope = { ...(state && { state }) }
  const html = await runRender(scope, () =>
    Promise.all(islands.map(([app, render], index) => renderIsland(scope, { index, app }, async () => render()))),
  )
  return { html, state: pageState(scope) }
}

describe('Lighthouse on the server (server rendering, experimental)', () => {
  it('gives every page view a graph of its own: module-scope beacons, computeds and actions', async () => {
    const { cart, count } = shopModule()
    const view = (item: string, ms: number) =>
      page([
        [
          'shop',
          async () => {
            expect(cart.add(item)).toBe(true)
            await wait(ms)
            return [cart.get(), count.get()]
          },
        ],
      ])
    const [a, b] = await Promise.all([view('compass', 10), view('lantern', 1)])
    expect(a.html).toEqual([[['compass'], 1]])
    expect(b.html).toEqual([[['lantern'], 1]])
    expect(a.state).toEqual({ shop: { state: { cart: ['compass'] }, changed: { cart: ['compass'] }, seen: [] } })
    // Outside a render: the process's graph, which no page view wrote
    expect(cart.get()).toEqual([])
    expect(count.get()).toBe(0)
  })

  it('hands out stable objects: one API per app and module, one handle per app and key', () => {
    const { shop, cart } = shopModule()
    expect(runtime.forApp('shop')).toBe(shop)
    expect(shop.lighthouse('cart')).toBe(cart)
    expect(runtime.forApp('shop', { source: 'file:///v2.mjs' })).not.toBe(shop)
    const badge = runtime.forApp('badge').lighthouse<Cart, CartActions>('cart')
    expect(badge).not.toBe(cart)
    expect(runtime.forApp('badge').lighthouse('cart')).toBe(badge)
    expect(badge.add).toBeTypeOf('function')
  })

  it('starts an app from what its earlier calls carried, and carries the state of an app it does not render', async () => {
    const { cart } = shopModule()
    const { html, state } = await page(
      [
        [
          'shop',
          () => {
            const before = cart.get()
            cart.add('lantern')
            return before
          },
        ],
      ],
      { shop: { cart: ['compass'] }, help: { topic: 'returns' } },
    )
    expect(html).toEqual([['compass']])
    expect(state).toEqual({
      help: { state: { topic: 'returns' }, changed: {}, seen: [] },
      shop: { state: { cart: ['compass', 'lantern'] }, changed: { cart: ['compass', 'lantern'] }, seen: [] },
    })
  })

  describe('each microfrontend renders as if it were alone on the page', () => {
    it("reads another app's beacon as the noted initial, whatever that app prepared or wrote and whether its module is loaded", async () => {
      noteBeacons({ initial: { cart: ['noted'] }, actions: { cart: ['add', 'clear'] } })
      const notLoaded = await page([['badge', badgeIsland]])
      expect(notLoaded.html).toEqual(['<p>["noted"]</p>'])
      const { cart } = shopModule()
      const loaded = await page(
        [
          [
            'shop',
            () => {
              cart.add('from-shop')
              return cart.get()
            },
          ],
          ['badge', badgeIsland],
        ],
        { shop: { cart: ['carried'] } },
      )
      expect(loaded.html).toEqual([['carried', 'from-shop'], '<p>["noted"]</p>'])
      // No literal initial noted: undefined
      noteBeacons(undefined)
      expect((await page([['badge', badgeIsland]])).html).toEqual(['<p>null</p>'])
    })

    it('renders the same HTML in one call for the page as in one call per app', async () => {
      noteBeacons({ initial: { cart: [] }, actions: {} })
      const { cart } = shopModule()
      const shopIsland = async () => {
        cart.add('compass')
        await wait(5)
        return `<ul>${cart
          .get()
          .map((item) => `<li>${item}</li>`)
          .join('')}</ul>`
      }
      const together = await page([
        ['shop', shopIsland],
        ['badge', badgeIsland],
      ])
      const apart = await Promise.all([page([['shop', shopIsland]]), page([['badge', badgeIsland]])])
      expect(together.html).toEqual(apart.flatMap((one) => one.html))
      expect(together.html).toEqual(['<ul><li>compass</li></ul>', '<p>[]</p>'])
      expect(together.state).toEqual({ ...apart[0]!.state, ...apart[1]!.state })
    })

    it("drops a write or an action call on another app's beacon, with a warning once per page view and key", async () => {
      shopModule()
      const badge = runtime.forApp('badge').lighthouse<Cart, CartActions>('cart')
      const once = () =>
        page([
          [
            'badge',
            () => {
              badge.set(['forced'])
              return [badge.add('x'), badge.get()]
            },
          ],
        ])
      const { html, state } = await once()
      expect(html).toEqual([[false, undefined]])
      expect(state).toEqual({ badge: { state: {}, changed: {}, seen: [['cart']] } })
      await once()
      expect(warnings()).toEqual([
        expect.stringContaining('"cart" is not badge\'s own beacon'),
        expect.stringContaining('"cart" is not badge\'s own beacon'),
      ])
      expect(warnings()[0]).toContain("Change another app's state in the browser")
      vi.stubEnv('NODE_ENV', 'production')
      await once()
      expect(warnings()).toHaveLength(2)
    })

    it("takes an app's own beacons from its own definitions only: shared owners, none, or another app's", async () => {
      const catalog = runtime.forApp('catalog')
      const orders = runtime.forApp('orders')
      const shared = catalog.defineBeacon('basket', { initial: ['catalog'], owner: ['catalog', 'orders'] })
      const open = orders.defineBeacon('open', { initial: true })
      const { html } = await page([
        ['catalog', () => [shared.get(), open.get()]],
        ['orders', () => [shared.get(), open.get()]],
      ])
      // orders lists itself as an owner of basket but does not define it: not its own here
      expect(html).toEqual([
        [['catalog'], undefined],
        [undefined, true],
      ])
    })
  })

  describe('islands render against a snapshot of their app, never against each other’s writes', () => {
    const islandsOf = async (aMs: number, bMs: number) => {
      const { cart, count } = shopModule()
      return page(
        [
          [
            'shop',
            async () => {
              await wait(aMs)
              cart.add('from-a')
              return [cart.get(), count.get()]
            },
          ],
          [
            'shop',
            async () => {
              await wait(bMs)
              return [cart.get(), count.get()]
            },
          ],
        ],
        { shop: { cart: ['prepared'] } },
      )
    }

    it('renders an island with the prepared value whether another island writes before or after its read', async () => {
      for (const [aMs, bMs] of [
        [1, 15],
        [15, 1],
      ]) {
        install()
        const { html, state } = await islandsOf(aMs!, bMs!)
        expect(html).toEqual([
          [['prepared', 'from-a'], 2],
          [['prepared'], 1],
        ])
        expect(state.shop?.state).toEqual({ cart: ['prepared', 'from-a'] })
      }
    })

    it("lists the app's own beacons its islands read and nothing wrote as seen, at their initial: the page may change them before the islands hydrate", async () => {
      const { cart, shop } = shopModule()
      const theme = shop.defineBeacon('theme', { initial: 'light', owner: 'shop' })
      const empty = shop.defineBeacon('empty', { initial: undefined as string | undefined, owner: 'shop' })
      const when = shop.defineBeacon('when', { initial: new Date(0), owner: 'shop' })
      const { state } = await page([
        ['shop', () => [cart.get(), theme.get(), empty.get(), when.get()]],
        ['shop', () => cart.add('rope')],
      ])
      // The cart was written (its state, not seen); a Date JSON cannot keep is left out: the page's value hydrates
      expect(state).toEqual({
        shop: { state: { cart: ['rope'] }, changed: { cart: ['rope'] }, seen: [['empty'], ['theme', 'light']] },
      })
      // A carried value is the app's state, not seen
      const carried = await page([['shop', () => theme.get()]], { shop: { theme: 'dark' } })
      expect(carried.state).toEqual({ shop: { state: { theme: 'dark' }, changed: {}, seen: [] } })
    })

    it('warns in development, once per page view, of an island reading what another wrote', async () => {
      await islandsOf(1, 5)
      expect(warnings()).toEqual([
        expect.stringContaining('"cart": island 1 (shop) wrote it while rendering and island 2 (shop) read it'),
      ])
      expect(warnings()[0]).toContain("write state shop's other islands read in its cargo or a loader")
    })

    it('merges the islands’ writes in their order (a later island wins), and warns of other values in development', async () => {
      const { cart } = shopModule()
      const render = async (first: number, second: number) => {
        const scope: RenderScope = {}
        await runRender(scope, () =>
          Promise.all([
            renderIsland(scope, { index: first, app: 'shop', id: 'slow' }, async () => {
              await wait(10)
              cart.add('slow')
            }),
            renderIsland(scope, { index: second, app: 'shop', id: 'quick' }, async () => {
              await wait(1)
              cart.add('quick')
            }),
          ]),
        )
        const state = pageState(scope)
        // Asked again: the same state, no second warning
        expect(pageState(scope)).toEqual(state)
        return state.shop?.state.cart
      }
      expect(await render(0, 1)).toEqual(['quick'])
      expect(await render(1, 0)).toEqual(['slow'])
      expect(warnings()).toEqual([
        expect.stringContaining(
          '"cart": island 1 (shop #slow) and island 2 (shop #quick) wrote other values while rendering; the page\'s state takes island 2 (shop #quick)\'s',
        ),
        expect.stringContaining(
          '"cart": island 1 (shop #quick) and island 2 (shop #slow) wrote other values while rendering; the page\'s state takes island 2 (shop #slow)\'s',
        ),
      ])
    })

    it('says nothing of equal values, nor anything in production', async () => {
      const { cart } = shopModule()
      const same = () =>
        page(
          [0, 5].map((ms): [string, () => unknown] => [
            'shop',
            async () => {
              await wait(ms)
              cart.add('same')
            },
          ]),
        )
      expect((await same()).state.shop?.state).toEqual({ cart: ['same'] })
      expect(warnings()).toEqual([])
      vi.stubEnv('NODE_ENV', 'production')
      install()
      expect((await islandsOf(1, 5)).state.shop?.state.cart).toEqual(['prepared', 'from-a'])
      expect(warnings()).toEqual([])
    })

    it('gives each island its own computeds and effects', async () => {
      const { cart, count, shop } = shopModule()
      const runs: number[] = []
      const { html } = await page(
        [0, 1].map((index): [string, () => unknown] => [
          'shop',
          async () => {
            shop.effect(() => {
              runs.push(cart.get().length)
            })
            for (let i = 0; i <= index; i++) cart.add(`item-${index}-${i}`)
            await wait(1)
            return count.get()
          },
        ]),
      )
      expect(html).toEqual([1, 2])
      expect(runs.toSorted((a, b) => a - b)).toEqual([0, 0, 1, 1, 2])
    })
  })

  describe('persisted beacons: the visitor’s state, which a server never has', () => {
    it('are undefined in every scope, drop their writes, never reach the state, and are seen as undefined', async () => {
      const storage = { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() }
      vi.stubGlobal('sessionStorage', storage)
      const shop = runtime.forApp('shop')
      const theme = shop.defineBeacon('theme', {
        initial: 'light',
        owner: 'shop',
        persist: 'session',
        sync: true,
        actions: { toggle: (current: string) => (current === 'light' ? 'dark' : 'light') },
      })
      expect(theme.get()).toBeUndefined()
      const heard: unknown[] = []
      const scope: RenderScope = { state: { shop: { theme: 'dark' } } }
      const seen = await runRender(scope, async () => {
        const before = [theme.get(), theme.peek()]
        theme.subscribe((value) => heard.push(value))
        theme.set('dark')
        theme.update(() => 'dark')
        const toggled = theme.toggle()
        const island = await renderIsland(scope, { index: 0, app: 'shop' }, () => theme.get())
        return { before, toggled, island }
      })
      expect(seen).toEqual({ before: [undefined, undefined], toggled: false, island: undefined })
      expect(heard).toEqual([undefined])
      expect(pageState(scope)).toEqual({ shop: { state: {}, changed: {}, seen: [['theme']] } })
      expect(storage.getItem).not.toHaveBeenCalled()
      expect(storage.setItem).not.toHaveBeenCalled()
      expect(warnings()).toEqual([
        expect.stringContaining('"theme" is persisted (the visitor\'s state, which a server does not have)'),
      ])
    })

    it("are undefined for another app whether their definer's module loaded or not: the builds note them", async () => {
      noteBeacons({ initial: { theme: 'light' }, actions: {}, persisted: ['theme'] })
      const read = () => page([['badge', () => runtime.forApp('badge').lighthouse('theme').get()]])
      const before = await read()
      runtime.forApp('shop').defineBeacon('theme', { initial: 'light', owner: 'shop', persist: 'local' })
      const after = await read()
      expect(before).toEqual(after)
      expect(after).toEqual({ html: [undefined], state: { badge: { state: {}, changed: {}, seen: [['theme']] } } })
      // Without the note, before the module loads: the noted initial (what the build said)
      install()
      noteBeacons({ initial: { theme: 'light' }, actions: {} })
      expect((await read()).html).toEqual(['light'])
    })

    it('warns of nothing in production', async () => {
      vi.stubEnv('NODE_ENV', 'production')
      const theme = runtime.forApp('shop').defineBeacon('theme', { initial: 'light', persist: 'local' })
      await page([['shop', () => theme.set('dark')]])
      expect(warnings()).toEqual([])
    })
  })

  it('ignores a write outside a render, with a development warning once per key', () => {
    const { cart } = shopModule()
    cart.set(['outside'])
    cart.add('outside')
    expect(cart.get()).toEqual([])
    expect(warnings()).toEqual([expect.stringContaining('"cart" was written outside a server render (runRender)')])
  })

  it('renders each release of an app with its own definitions, side by side', async () => {
    const v1 = runtime.forApp('shop', { source: 'file:///dist/shop/server-v1.mjs' })
    const v2 = runtime.forApp('shop', { source: 'file:///dist/shop/server-v2.mjs' })
    const count = v1.defineBeacon('count', { initial: 1, owner: 'shop', actions: { bump: (n: number) => n + 1 } })
    v2.defineBeacon('count', { initial: 10, owner: 'shop', actions: { bump: (n: number) => n + 100 } })
    const view = (sources: Record<string, string>, ms: number) => {
      const scope: RenderScope = { sources }
      return runRender(scope, () =>
        renderIsland(scope, { index: 0, app: 'shop' }, async () => {
          const before = count.get()
          count.bump()
          await wait(ms)
          return [before, count.get()]
        }),
      )
    }
    const [one, two, unnamed] = await Promise.all([
      view({ shop: 'file:///dist/shop/server-v1.mjs' }, 10),
      view({ shop: 'file:///dist/shop/server-v2.mjs' }, 1),
      view({}, 5),
    ])
    expect(one).toEqual([1, 2])
    expect(two).toEqual([10, 110])
    // A page view naming no module for shop: the one the process loaded last
    expect(unnamed).toEqual([10, 110])
  })

  it('takes a beacon’s initial value and action names from the notes before its definition loads', async () => {
    noteBeacons({ initial: { cart: ['noted'] }, actions: { cart: ['add', 'clear'] } })
    const before = runtime.forApp('shop').lighthouse<Cart, CartActions>('cart')
    expect(before.add).toBeTypeOf('function')
    expect((await page([['shop', () => [before.get(), before.add('x')]]])).html).toEqual([[['noted'], false]])
    shopModule()
    expect((await page([['shop', () => [before.get(), before.add('y'), before.get()]]])).html).toEqual([
      [[], true, ['y']],
    ])
  })

  it('runs no task: its call gives a promise of false, writes nothing and warns once; pending is false', async () => {
    const run = vi.fn(async () => (items: Cart) => [...items, 'lamp'])
    const defineCart = () =>
      runtime.forApp('shop').defineBeacon('cart', {
        initial: [] as Cart,
        owner: 'shop',
        actions: { clear: () => [] as Cart },
        tasks: { addById: run, search: { latest: true, run } },
      })
    const cart = defineCart()
    const seen: boolean[] = []
    const { html, state } = await page([
      [
        'shop',
        async () => {
          cart.pending.subscribe((pending) => void seen.push(pending))
          const first = cart.addById()
          const during = [cart.pending.get(), cart.pending.peek()]
          return [await first, await cart.search(), during, cart.get(), cart.clear()]
        },
      ],
    ])
    expect(html).toEqual([[false, false, [false, false], [], true]])
    // The action's write alone
    expect(state.shop.changed).toEqual({ cart: [] })
    expect(run).not.toHaveBeenCalled()
    expect(seen).toEqual([false])
    // Outside a render too; each name once for the process
    expect(await cart.addById()).toBe(false)
    expect(warnings()).toEqual([
      expect.stringContaining('"cart".addById() did nothing: no task runs on the server'),
      expect.stringContaining('"cart".search() did nothing: no task runs on the server'),
    ])
  })

  it("gives another app's noted task a promise before its definition loads", async () => {
    noteBeacons({ initial: { cart: [] }, actions: { cart: ['clear'] }, tasks: { cart: ['addById'] } })
    const cart = runtime.forApp('badge').lighthouse<Cart, CartActions, CartTasks>('cart')
    expect(cart.addById('42')).toBeInstanceOf(Promise)
    expect(await cart.addById('42')).toBe(false)
    expect(cart.clear()).toBe(false)
  })

  it('reports a definition problem once for the process, not once per page view', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { cart } = shopModule()
    const rogue = runtime.forApp('rogue').defineBeacon('cart', { initial: ['rogue'], owner: 'rogue' })
    expect(error).toHaveBeenCalledTimes(1)
    const views = await Promise.all(
      [0, 1].map(() =>
        page([
          ['shop', () => cart.get()],
          ['rogue', () => rogue.get()],
        ]),
      ),
    )
    // Each app renders with its own definition
    expect(views.map((one) => one.html)).toEqual([
      [[], ['rogue']],
      [[], ['rogue']],
    ])
    expect(error).toHaveBeenCalledTimes(1)
  })

  it('leaves out of the state what JSON would change, with a warning in every mode, and Helm’s route', async () => {
    vi.stubEnv('NODE_ENV', 'production')
    const shop = runtime.forApp('shop')
    const when = shop.defineBeacon('when', { initial: undefined as Date | undefined })
    const ok = shop.defineBeacon('ok', { initial: 0 })
    shop.defineBeacon('read-only', { initial: 'kept' })
    const { state } = await page([
      [
        'shop',
        () => {
          when.set(new Date(0))
          ok.set(1)
          shop.lighthouse('read-only').get()
          shop.lighthouse('mariner:helm').get()
        },
      ],
    ])
    // `read-only`: read, never written, so seen at its initial (the islands hydrate with what they read)
    expect(state).toEqual({ shop: { state: { ok: 1 }, changed: { ok: 1 }, seen: [['read-only', 'kept']] } })
    expect(warnings()).toEqual([expect.stringContaining('"when" is left out of the page\'s state')])
  })

  it('is what every copy of the core delegates to once installed', async () => {
    vi.resetModules()
    const core = await import('../../lighthouse/index')
    expect(core.forApp('shop')).toBe(runtime.forApp('shop'))
    expect(core.forApp('shop', { source: 'file:///v1.mjs' })).toBe(runtime.forApp('shop', { source: 'file:///v1.mjs' }))
    expect(core.serverValue('shop', 'cart')).toBeUndefined()
  })

  it('installs once, and leaves a runtime a server module installed first, with one warning', async () => {
    vi.resetModules()
    const fresh = await import('./runtimes')
    delete holder[KEY]
    fresh.installServerRuntimes()
    const installed = holder[KEY] as ScopedRuntime
    expect(installed.scoped).toBe(true)
    fresh.installServerRuntimes()
    expect(holder[KEY]).toBe(installed)
    const plain = createRuntime()
    holder[KEY] = plain
    fresh.installServerRuntimes()
    fresh.installServerRuntimes()
    expect(holder[KEY]).toBe(plain)
    expect(warnings()).toEqual([expect.stringContaining('a Lighthouse runtime was installed before it')])
    // Without a scoped runtime, a page view's state is what it carried
    expect(fresh.pageState({ state: { shop: { a: 1 }, none: {} } })).toEqual({
      shop: { state: { a: 1 }, changed: {}, seen: [] },
    })
  })

  it("installs Helm's scoped runtime too, which every copy of Helm's core delegates to; one left alone is warned", async () => {
    const HELM = Symbol.for('mariner.helm')
    vi.resetModules()
    const fresh = await import('./runtimes')
    delete holder[HELM]
    fresh.installServerRuntimes()
    const installed = holder[HELM] as { scoped: boolean; forApp: (app: string) => unknown }
    expect(installed.scoped).toBe(true)
    const core = await import('../../helm/index')
    expect(core.forApp('help')).toBe(installed.forApp('help'))
    fresh.installServerRuntimes()
    expect(holder[HELM]).toBe(installed)
    const plain = { protocol: 1 }
    holder[HELM] = plain
    fresh.installServerRuntimes()
    fresh.installServerRuntimes()
    expect(holder[HELM]).toBe(plain)
    expect(warnings()).toEqual([expect.stringContaining('a Helm runtime was installed before it')])
    delete holder[HELM]
  })
})

describe('recorded islands (the render cache, server rendering, experimental)', () => {
  it("records what an island left in its graph and replays it: the page's state as the render gave it", async () => {
    const { cart } = shopModule()
    const theme = runtime.forApp('shop').defineBeacon('theme', { initial: 'light', owner: 'shop', persist: 'local' })
    noteBeacons({ initial: { cart: ['noted'] }, actions: { cart: ['add', 'clear'] } })
    const scope: RenderScope = { state: { shop: { cart: ['kept'] } } }
    const left = await runRender(scope, () =>
      Promise.all([
        renderIsland(scope, { index: 0, app: 'shop' }, async () => {
          cart.add('a')
          theme.get()
          return runtime.islandState()
        }),
        renderIsland(scope, { index: 1, app: 'badge' }, async () => {
          badgeIsland()
          return runtime.islandState()
        }),
        renderIsland(scope, { index: 2, app: 'shop' }, async () => runtime.islandState()),
      ]),
    )
    expect(left).toEqual([
      { writes: [['cart', ['kept', 'a']]], reads: [], unset: ['theme'] },
      { writes: [], reads: [['cart', ['noted'], false]], unset: [] },
      { writes: [], reads: [], unset: [] },
    ])
    // Outside an island: nothing to record
    expect(runtime.islandState()).toBeUndefined()

    const again: RenderScope = { state: { shop: { cart: ['kept'] } } }
    await runRender(again, async () => {
      runtime.replayIsland(again, { index: 1, app: 'badge' }, left[1]!)
      runtime.replayIsland(again, { index: 0, app: 'shop' }, left[0]!)
      runtime.replayIsland(again, { index: 2, app: 'shop' }, left[2]!)
    })
    expect(pageState(again)).toEqual(pageState(scope))
    expect(pageState(scope)).toEqual({
      shop: { state: { cart: ['kept', 'a'] }, changed: { cart: ['kept', 'a'] }, seen: [['theme']] },
      badge: { state: {}, changed: {}, seen: [['cart', ['noted']]] },
    })
  })

  it("gives an app's islands' inputs: its snapshot, and the notes' digest, which changes with what is noted", async () => {
    shopModule()
    noteBeacons({ initial: { cart: [] }, actions: {} })
    const scope: RenderScope = { state: { shop: { cart: ['x'] } } }
    const inputs = await runRender(scope, async () => runtime.islandInputs(scope, 'shop'))
    expect(inputs.snapshot).toEqual({ cart: ['x'] })
    // The SHA-256 of the notes' JSON: the same in every process that noted the same (a store shared between them)
    expect(inputs.notes).toBe(sha256Hex(JSON.stringify({ initial: { cart: [] }, actions: {} })))
    noteBeacons({ initial: { cart: [] }, actions: {} })
    expect(runtime.islandInputs({}, 'shop')).toEqual({ snapshot: {}, notes: inputs.notes })
    noteBeacons({ initial: { cart: ['other'] }, actions: {} })
    const other = runtime.islandInputs({}, 'shop').notes
    expect(other).not.toBe(inputs.notes)
    noteBeacons({ initial: { cart: [] }, actions: {} })
    expect(runtime.islandInputs({}, 'shop').notes).toBe(inputs.notes)
  })
})
