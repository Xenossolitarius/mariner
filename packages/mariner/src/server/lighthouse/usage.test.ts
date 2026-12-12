import path from 'node:path'
import { compile } from 'svelte/compiler'
import { beforeAll, describe, expect, it } from 'vitest'
import type { MarinerProject } from '../../setup/setup'
import { callTransform, filteredOut } from '../plugins/__integration__/hooks'
import { loadParser, type Parser } from '../link/specifiers'
import { moduleUsage } from './module-usage'
import { lighthouseUsage, type LighthouseUsagePlugin, recordedUsage } from './usage'

let parser: Parser
beforeAll(async () => {
  parser = await loadParser()
})

/** The manifest's usage of one module */
const usageOf = (code: string, id = '/apps/app1/src/module.ts') => {
  const usage = moduleUsage(parser, id, code)
  return usage && recordedUsage([usage])
}

const none = { defines: [], reads: [], calls: [], emits: [], listens: [] }

describe('moduleUsage: what a module does with Lighthouse, from its source', () => {
  it('defineBeacon: the key, the owners (one or a list, sorted), the actions, a JSON initial; reads, events', () => {
    expect(
      usageOf(`
        import { defineBeacon, lighthouse, emit, on } from 'mariner-fe/lighthouse'
        type CartItem = { id: number }
        export const cart = defineBeacon('cart', {
          initial: [] as CartItem[],
          owner: ['app2', 'app1'],
          persist: 'session',
          sync: true,
          actions: {
            add: (items, item: CartItem) => [...items, item],
            clear() { return [] },
            'remove-all': () => [],
          },
        })
        defineBeacon("theme", { initial: { mode: 'light', sizes: [1, -2, 3.5], on: true, none: null }, owner: 'app1' })
        defineBeacon(\`locale\`, { initial: undefined, persist: false })
        const user = lighthouse('user')
        emit('cart:add', { id: 1 })
        on('user:login', () => {})
      `),
    ).toEqual({
      defines: [
        {
          key: 'cart',
          owners: ['app1', 'app2'],
          actions: ['add', 'clear', 'remove-all'],
          literal: true,
          initial: [],
          persist: true,
        },
        { key: 'locale', owners: null, actions: [], literal: true },
        {
          key: 'theme',
          owners: ['app1'],
          actions: [],
          literal: true,
          initial: { mode: 'light', sizes: [1, -2, 3.5], on: true, none: null },
        },
      ],
      reads: ['user'],
      calls: [],
      emits: ['cart:add'],
      listens: ['user:login'],
    })
  })

  it('tasks: their names apart from the actions, in each of their forms; their calls; pending is a read', () => {
    expect(
      usageOf(`
        import { defineBeacon, lighthouse } from 'mariner-fe/lighthouse'
        import { useLighthousePending } from 'mariner-fe/lighthouse/react'
        const cart = defineBeacon('cart', {
          initial: [],
          actions: { clear: () => [] },
          tasks: {
            async refresh({ signal }) { const items = await load(signal); return () => items },
            addById: async ({ signal }, id) => (items) => [...items, id],
            search: { latest: true, run: async ({ signal }, text) => () => [] },
          },
        })
        cart.addById('42')
        lighthouse('orders').place()
        lighthouse('stock').pending.get()
        const { pending, reserve } = lighthouse('seats')
        useLighthousePending('prices')
        defineBeacon('a', { initial: 0, tasks: makeTasks() })
      `),
    ).toEqual({
      ...none,
      defines: [
        { key: 'a', owners: null, actions: [], literal: true, initial: 0, dynamic: true },
        {
          key: 'cart',
          owners: null,
          actions: ['clear'],
          tasks: ['addById', 'refresh', 'search'],
          literal: true,
          initial: [],
        },
      ],
      reads: ['prices', 'seats', 'stock'],
      calls: [
        { key: 'cart', action: 'addById' },
        { key: 'orders', action: 'place' },
        { key: 'seats', action: 'reserve' },
      ],
    })
    expect(
      usageOf(`
        import { useLighthousePending } from 'mariner-fe/lighthouse/lit'
        class Badge { busy = useLighthousePending(this, 'cart') }
      `)?.reads,
    ).toEqual(['cart'])
  })

  it('an initial that is no JSON literal is recorded as such (the maps cannot carry it); module constants are followed', () => {
    const usage = usageOf(`
      import { defineBeacon } from 'mariner-fe/lighthouse'
      const EMPTY = [] as number[]
      const OWNERS = ['app1'] as const
      const KEY = 'counts'
      const ACTIONS = { reset: () => EMPTY }
      const options = { initial: EMPTY, owner: OWNERS, actions: ACTIONS }
      defineBeacon(KEY, options)
      defineBeacon('now', { initial: Date.now() })
      defineBeacon('map', { initial: new Map() })
      defineBeacon('nested', { initial: { at: undefined } })
      defineBeacon('template', { initial: \`a\${KEY}\` })
      defineBeacon('regex', { initial: /x/ })
      defineBeacon('big', { initial: 10n })
    `)
    expect(usage?.defines).toEqual([
      { key: 'big', owners: null, actions: [], literal: false },
      { key: 'counts', owners: ['app1'], actions: ['reset'], literal: true, initial: [] },
      { key: 'map', owners: null, actions: [], literal: false },
      { key: 'nested', owners: null, actions: [], literal: false },
      { key: 'now', owners: null, actions: [], literal: false },
      { key: 'regex', owners: null, actions: [], literal: false },
      { key: 'template', owners: null, actions: [], literal: false },
    ])
  })

  it('options, owners or actions the build cannot read make the definition dynamic', () => {
    expect(
      usageOf(`
        import { defineBeacon } from 'mariner-fe/lighthouse'
        defineBeacon('a', options)
        defineBeacon('b', { initial: 0, owner: someApp })
        defineBeacon('c', { initial: 0, actions: { ...shared } })
        defineBeacon('d', { initial: 0, actions: makeActions() })
        defineBeacon('e')
      `)?.defines,
    ).toEqual([
      { key: 'a', owners: null, actions: [], literal: false, dynamic: true },
      { key: 'b', owners: null, actions: [], literal: true, initial: 0, dynamic: true },
      { key: 'c', owners: null, actions: [], literal: true, initial: 0, dynamic: true },
      { key: 'd', owners: null, actions: [], literal: true, initial: 0, dynamic: true },
      { key: 'e', owners: null, actions: [], literal: false, dynamic: true },
    ])
  })

  it('calls: an action on lighthouse(key) (no read), on a const holding a beacon, destructured; members are no actions', () => {
    expect(
      usageOf(`
        import { defineBeacon, lighthouse, forApp } from 'mariner-fe/lighthouse'
        const cart = defineBeacon('cart', { initial: [], actions: { add: (items, item) => [...items, item] } })
        export const onAdd = (item) => cart.add(item)
        lighthouse('cart').clear()
        lighthouse('orders').get()
        const prices = lighthouse('prices')
        prices.refresh(1)
        prices.set([])
        prices.subscribe(() => {})
        const { reset, get } = lighthouse('totals')
        forApp('app1').lighthouse('user').logout()
      `),
    ).toEqual({
      ...none,
      defines: [{ key: 'cart', owners: null, actions: ['add'], literal: true, initial: [] }],
      reads: ['orders', 'prices', 'totals'],
      calls: [
        { key: 'cart', action: 'add' },
        { key: 'cart', action: 'clear' },
        { key: 'prices', action: 'refresh' },
        { key: 'totals', action: 'reset' },
        { key: 'user', action: 'logout' },
      ],
    })
  })

  it('records the beacons a module exports and the methods called on names it imports, for the plugin to join', () => {
    const exporter = moduleUsage(
      parser,
      '/apps/app1/src/cart.ts',
      `
        import { defineBeacon, lighthouse } from 'mariner-fe/lighthouse'
        export const cart = defineBeacon('cart', { initial: [] })
        const prices = lighthouse('prices')
        export { prices as priceList }
        export default lighthouse('orders')
      `,
    )!
    expect(Object.fromEntries(exporter.exported)).toEqual({ cart: 'cart', priceList: 'prices', default: 'orders' })

    // As a compiled .vue file has it: `_unref(cart)` in an inline template, `$setup.cart` otherwise
    const importer = moduleUsage(
      parser,
      '/apps/app1/src/Shop.vue',
      `
        import { unref as _unref } from 'vue'
        import { cart } from './cart'
        import orders, { priceList as prices } from './cart'
        import type { Item } from './cart'
        export default (_ctx, $setup) => [_unref(cart).add(1), $setup.cart.remove(2), prices.refresh(), orders.cancel(), cart.get()]
      `,
    )!
    expect(importer.imported).toEqual([
      { source: './cart', name: 'cart', action: 'add' },
      { source: './cart', name: 'cart', action: 'remove' },
      { source: './cart', name: 'priceList', action: 'refresh' },
      { source: './cart', name: 'default', action: 'cancel' },
    ])
    expect(recordedUsage([importer])).toBeUndefined()
  })

  it('follows renamed imports, namespace imports (dot and string members) and module-level string constants', () => {
    expect(
      usageOf(`
        import { lighthouse as beacon, emit as send } from 'mariner-fe/lighthouse'
        import * as lh from 'mariner-fe/lighthouse'
        export const CART = 'cart'
        const ADDED = \`cart:add\`
        beacon(CART)
        send(ADDED)
        lh.on('cart:clear', () => {})
        lh['lighthouse']('prices')
        lh.defineBeacon('theme', { initial: 'light' })
        lh.computed(() => 1)
      `),
    ).toEqual({
      ...none,
      defines: [{ key: 'theme', owners: null, actions: [], literal: true, initial: 'light' }],
      reads: ['cart', 'prices'],
      emits: ['cart:add'],
      listens: ['cart:clear'],
    })
  })

  it('reads the bindings: useLighthouse(key, select?) and useLighthouseEvent', () => {
    expect(
      usageOf(`
        import { useLighthouse, useLighthouseEvent as listen } from 'mariner-fe/lighthouse/vue'
        import * as react from 'mariner-fe/lighthouse/react'
        const cart = useLighthouse('cart')
        const count = react.useLighthouse('count', (n) => n)
        listen('cart:add', () => {})
        react.useLighthouseEvent('user:login', () => {})
      `),
    ).toEqual({ ...none, reads: ['cart', 'count'], listens: ['cart:add', 'user:login'] })
  })

  it("Preact's and Svelte's bindings; a Svelte component as its plugin compiled it (the build reads it after)", () => {
    expect(
      usageOf(`
        import { useLighthouse, useLighthouseEvent } from 'mariner-fe/lighthouse/preact'
        const glow = useLighthouse('glow')
        useLighthouseEvent('glow:on', () => {})
      `),
    ).toEqual({ ...none, reads: ['glow'], listens: ['glow:on'] })
    const component = compile(
      `<script lang="ts">
  import { useLighthouse, useLighthouseEvent } from 'mariner-fe/lighthouse/svelte'
  import { lighthouse } from 'mariner-fe/lighthouse'
  const cart = useLighthouse<string[]>('cart', (items) => items.length)
  useLighthouseEvent('cart:add', () => {})
</script>

<button onclick={() => lighthouse('cart').clear()}>{cart.current}</button>
`,
      { filename: 'Badge.svelte', generate: 'client' },
    )
    expect(usageOf(component.js.code, '/apps/app1/src/Badge.svelte')).toEqual({
      ...none,
      reads: ['cart'],
      calls: [{ key: 'cart', action: 'clear' }],
      listens: ['cart:add'],
    })
  })

  it("Lit's bindings: the host first (useLighthouse(this, key), useLighthouseEvent(this, name)) in a class", () => {
    expect(
      usageOf(`
        import { LitElement } from 'lit'
        import { useLighthouse, useLighthouseEvent as listen } from 'mariner-fe/lighthouse/lit'
        import * as bindings from 'mariner-fe/lighthouse/lit'
        export class Badge extends LitElement {
          #cart = useLighthouse(this, 'cart', (items) => items.length)
          #user = bindings.useLighthouse(this, 'user')
          constructor() {
            super()
            listen(this, 'cart:add', () => {})
            bindings.useLighthouseEvent(this, \`user:login\`, () => {})
          }
        }
      `),
    ).toEqual({ ...none, reads: ['cart', 'user'], listens: ['cart:add', 'user:login'] })
  })

  it('TypeScript and JSX: casts, satisfies, generics and components', () => {
    expect(
      usageOf(
        `
        import { useLighthouse } from 'mariner-fe/lighthouse/react'
        import type { Beacon } from 'mariner-fe/lighthouse'
        import { defineBeacon, lighthouse } from 'mariner-fe/lighthouse'
        type Cart = { items: string[] }
        const key = 'cart' as const
        const cart: Beacon<Cart> = defineBeacon<Cart, {}>(key satisfies string, { initial: { items: [] } satisfies Cart })
        export const Badge = () => {
          const count = useLighthouse<number>(('count'))
          return <button onClick={() => lighthouse<Cart>('cart').clear!()}>{count}</button>
        }
      `,
        '/apps/app1/src/Badge.tsx',
      ),
    ).toEqual({
      ...none,
      defines: [{ key: 'cart', owners: null, actions: [], literal: true, initial: { items: [] } }],
      reads: ['count'],
      calls: [{ key: 'cart', action: 'clear' }],
    })
  })

  it('a key the build cannot read makes the usage dynamic', () => {
    expect(
      usageOf(`
        import { lighthouse, emit, defineBeacon } from 'mariner-fe/lighthouse'
        let name = 'x'
        lighthouse(name)
        emit(\`cart:\${name}\`)
        defineBeacon(name, { initial: 0 })
        lighthouse('known', ...rest)
      `),
    ).toEqual({ ...none, reads: ['known'], dynamic: true })
  })

  it('ignores type-only imports, other packages, other functions and calls of other names', () => {
    expect(
      moduleUsage(
        parser,
        '/apps/app1/a.ts',
        `
        import type { lighthouse } from 'mariner-fe/lighthouse'
        import { type emit } from 'mariner-fe/lighthouse'
        import { lighthouse as other } from 'some-store'
        other('x')
      `,
      ),
    ).toBeNull()
    expect(
      usageOf(`
        import { batch, effect } from 'mariner-fe/lighthouse'
        batch(() => effect(() => {}))
      `),
    ).toBeNull()
    // Lighthouse's functions called with no key: nothing to record
    expect(recordedUsage([moduleUsage(parser, '/a.ts', "import { on } from 'mariner-fe/lighthouse'\n")!])).toBe(
      undefined,
    )
  })

  it('reads a framework file (a compiled .vue) as TypeScript, then TSX; code that does not parse is nothing', () => {
    const code = "import { useLighthouse } from 'mariner-fe/lighthouse/vue'\nconst n = useLighthouse<number>('n')\n"
    expect(usageOf(code, '/apps/app1/src/App.vue')).toEqual({ ...none, reads: ['n'] })
    expect(usageOf(code, '/apps/app1/src/App.vue?vue&type=script&setup=true&lang.ts')).toEqual({
      ...none,
      reads: ['n'],
    })
    expect(moduleUsage(parser, '/apps/app1/broken.ts', "import { lighthouse } from 'mariner-fe/lighthouse'\n(")).toBe(
      null,
    )
  })
})

describe('recordedUsage', () => {
  it("merges an app's modules, sorted: one definition per key (the first's, every action), calls once", () => {
    const one = moduleUsage(
      parser,
      '/a.ts',
      "import { defineBeacon } from 'mariner-fe/lighthouse'\ndefineBeacon('z', { initial: 1, owner: 'app1', actions: { b: (n) => n } })\n",
    )!
    const two = moduleUsage(
      parser,
      '/b.ts',
      "import { defineBeacon, lighthouse, on } from 'mariner-fe/lighthouse'\ndefineBeacon('z', { initial: 2, owner: 'app1', actions: { a: (n) => n } })\nlighthouse('a').go()\nlighthouse('a').go()\non('e', f)\n",
    )!
    expect(recordedUsage([one, two])).toEqual({
      ...none,
      defines: [{ key: 'z', owners: ['app1'], actions: ['a', 'b'], literal: true, initial: 1 }],
      calls: [{ key: 'a', action: 'go' }],
      listens: ['e'],
    })
    const other = moduleUsage(
      parser,
      '/c.ts',
      "import { defineBeacon } from 'mariner-fe/lighthouse'\ndefineBeacon('z', { initial: 1, owner: 'app2' })\n",
    )!
    expect(recordedUsage([one, other])?.defines).toEqual([
      { key: 'z', owners: ['app1'], actions: ['b'], literal: true, initial: 1, dynamic: true },
    ])
  })
})

describe('lighthouseUsage (the build plugin)', () => {
  const project = (mariner: string, root: string) => ({ mariner, root }) as MarinerProject
  const root = path.join('/ws', 'apps', 'app1')
  const apps = [project('app1', root), project('nested', path.join(root, 'nested'))]
  const source = "import { defineBeacon } from 'mariner-fe/lighthouse'\ndefineBeacon('cart', { initial: [] })\n"
  const definition = (key: string) => ({ key, owners: null, actions: [], literal: true, initial: [] })

  /** `buildEnd` with a stand-in context: the module graph (`importers`, `code`) and `resolve` */
  const buildEnd = (plugin: LighthouseUsagePlugin, graph: Record<string, { importers?: string[]; code?: string }>) =>
    (plugin.buildEnd as (this: unknown, error?: Error) => Promise<void>).call({
      getModuleInfo: (id: string) => (graph[id] ? { importers: [], code: null, ...graph[id] } : null),
      resolve: async (source: string, importer: string) => ({ id: path.join(path.dirname(importer), `${source}.ts`) }),
    })

  it("reads the apps' own modules (by root, the longest first), never dependencies or virtual modules", async () => {
    const plugin = lighthouseUsage(apps)
    expect(plugin.apply).toBe('build')
    expect(plugin.enforce).toBe('post')
    await callTransform(plugin, source, path.join(root, 'src', 'cart.ts'))
    await callTransform(plugin, source.replace('cart', 'nested'), path.join(root, 'nested', 'navigator.ts'))

    expect(callTransform(plugin, source, path.join('/ws', 'node_modules', 'lib', 'index.js'))).toBe(filteredOut)
    expect(callTransform(plugin, source, '\0mariner-lighthouse:app1')).toBe(filteredOut)
    expect(callTransform(plugin, 'export const x = 1', path.join(root, 'x.ts'))).toBe(filteredOut)

    expect(plugin.usage('app1')).toEqual({ ...none, defines: [definition('cart')] })
    expect(plugin.usage('nested')).toEqual({ ...none, defines: [definition('nested')] })
    expect(plugin.usage('other')).toBeUndefined()
  })

  it('joins the actions called on an imported beacon, the importer read at buildEnd when its code never names Lighthouse', async () => {
    const plugin = lighthouseUsage(apps)
    const cart = path.join(root, 'src', 'cart.ts')
    const shop = path.join(root, 'src', 'Shop.vue')
    const button = path.join(root, 'src', 'Button.tsx')
    const library = path.join('/ws', 'node_modules', 'lib', 'index.js')
    ;(plugin.buildStart as () => void)()
    await callTransform(plugin, source.replace('defineBeacon(', 'export const cart = defineBeacon('), cart)
    // Names Lighthouse: read by the transform
    await callTransform(
      plugin,
      "import { useLighthouse } from 'mariner-fe/lighthouse/vue'\nimport { cart } from './cart'\nuseLighthouse('cart')\ncart.add(1)\n",
      shop,
    )
    await buildEnd(plugin, {
      [cart]: { importers: [shop, button, library] },
      // Its code does not name Lighthouse: read now, from the graph
      [button]: { code: "import { cart } from './cart'\nexport const clear = () => cart.clear()\n" },
      [library]: { code: "import { cart } from '/ws/apps/app1/src/cart'\ncart.drop()\n" },
    })
    expect(plugin.usage('app1')).toEqual({
      ...none,
      defines: [definition('cart')],
      reads: ['cart'],
      calls: [
        { key: 'cart', action: 'add' },
        { key: 'cart', action: 'clear' },
      ],
    })
  })
})
