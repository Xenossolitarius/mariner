import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/manifest'
import type { CheckReport } from '../server/check/compare'
import type { PageBeacons } from '../server/lighthouse/page-beacons'
import type { ReleaseRecord } from '../server/releases/types'
import type { SharedPackageManifest } from '../server/shared/types'

// Lighthouse through the built CLI (`pnpm build` first), in a workspace of its own in a temp dir (the package and
// the repo's TypeScript linked in): cart-app and shop-app both define the beacon "cart" as its owners (one list, the
// actions add and clear), cart-app emits "cart:add"; badge-app reads "cart" and "user" and listens to "cart:add" with
// the Vue binding; a shared fleet whose apps use the core (fleet-a defines "count", "started", whose initial is no
// literal, and "tide", whose one change is a task, `read`; fleet-b calls cart's add and tide's read); plain-app
// (JavaScript) uses none. A linked build with --types, an --import-map
// build, then badge-app calling an action no definer has, then shop-app defining "cart" with other owners and
// another type. Removed after

const pkgDir = path.resolve(__dirname, '../..')
const repoRoot = path.resolve(pkgDir, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'
const LINE = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')).version.split('.')[0] as string
const CORE = `mariner-fe@${LINE}`

let workspace: string
/** The shared fleet's build */
let fleet: BuildReport
// As a user runs it: NODE_ENV unset (Vitest's `test` would be the builds' NODE_ENV), so Vite builds for production
const ENV = { ...process.env, NO_COLOR: '1', FORCE_COLOR: undefined, CI: '1', NODE_ENV: undefined }

const write = (file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(workspace, file)), { recursive: true })
  fs.writeFileSync(path.join(workspace, file), content)
}
const sail = (args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { cwd: workspace, encoding: 'utf-8', timeout: 180_000, env: ENV })
const build = (args: string[]) => {
  const result = sail(['build', ...args, '--json'])
  expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
  return JSON.parse(result.stdout) as BuildReport
}
const check = (args: string[] = []) => {
  const result = sail(['check', '--rootBase', ROOT_BASE, '--json', ...args])
  return { status: result.status, report: JSON.parse(result.stdout) as CheckReport, stderr: result.stderr }
}
const dist = (rootBase = ROOT_BASE) => path.join(workspace, 'dist', rootBase)
const read = (file: string, rootBase = ROOT_BASE) => fs.readFileSync(path.join(dist(rootBase), file), 'utf-8')
const manifestOf = (app: string, rootBase = ROOT_BASE) =>
  JSON.parse(read(`${app}/mariner-manifest.json`, rootBase)) as AppManifest
/** An app's code: its entry and every file its manifest lists */
const codeOf = (app: string, rootBase = ROOT_BASE) => {
  const manifest = manifestOf(app, rootBase)
  return [manifest.entry, ...manifest.files]
    .filter((file) => file.endsWith('.js'))
    .map((file) => read(path.posix.join(app, file), rootBase))
    .join('\n')
}

/** The apps a module's facade binds the core to: `forApp("cart-app")`, as minified (`e(\`cart-app\`)`) */
const boundTo = (code: string) => {
  const aliases = [
    ...code.matchAll(/import\s*\{[^}]*\bforApp(?:\s+as\s+(\w+))?[^}]*\}\s*from\s*"[^"]*\/lighthouse[^"]*"/g),
  ]
  const apps = aliases.flatMap(([, alias = 'forApp']) =>
    [...code.matchAll(new RegExp(`\\b${alias}\\(["\`]([^"\`]+)["\`]\\)`, 'g'))].map(([, app]) => app),
  )
  return [...new Set(apps)]
}

const TSCONFIG = JSON.stringify({
  compilerOptions: {
    target: 'ES2022',
    module: 'ESNext',
    moduleResolution: 'Bundler',
    strict: true,
    skipLibCheck: true,
    lib: ['ES2022', 'DOM'],
  },
  include: ['navigator.ts', 'src'],
})

/**
 * The cart module of an app defining "cart": its owners, the type of an item, and `MarinerState`'s `cart: typeof
 * cart` (cart-app declares the event too)
 */
const cartModule = (
  owners: string[],
  item: string,
  events: boolean,
) => `import { defineBeacon } from 'mariner-fe/lighthouse'

export const cart = defineBeacon('cart', {
  initial: { items: [] as ${item}[] },
  owner: ${JSON.stringify(owners)},
  actions: {
    add: (cart, item: ${item}) => ({ items: [...cart.items, item] }),
    clear: () => ({ items: [] as ${item}[] }),
  },
})

declare global {
  interface MarinerState {
    cart: typeof cart
  }${events ? "\n  interface MarinerEvents {\n    'cart:add': string\n  }" : ''}
}
`

/** shop-app: defines "cart" (its owners, the type of an item) and empties it on a click */
const shopApp = (owners: string[], item: string) => {
  write('shop-app/src/cart.ts', cartModule(owners, item, false))
  write(
    'shop-app/navigator.ts',
    `import { cart } from './src/cart'

export const navigator = {
  mount(target: Element) {
    target.addEventListener('click', () => cart.clear())
    return { update() {}, unmount() {} }
  },
}
`,
  )
}

/** badge-app: reads "cart" (a selection) and "user" and hears "cart:add" with the Vue binding; `empty`: calls an action no app defines */
const badgeApp = (empty: boolean) => {
  write(
    'badge-app/navigator.ts',
    `import { useLighthouse, useLighthouseEvent } from 'mariner-fe/lighthouse/vue'
${empty ? "import { lighthouse } from 'mariner-fe/lighthouse'\n" : ''}
type Cart = { items: string[] }

export const setup = () => {
  const count = useLighthouse<Cart, number>('cart', (cart) => cart.items.length)
  const user = useLighthouse<string>('user')
  useLighthouseEvent('cart:add', () => {})
  return { count, user }
}
${empty ? "\nexport const empty = () => lighthouse<Cart, { empty: (cart: Cart) => Cart }>('cart').empty()\n" : ''}
export const navigator = {
  mount(target: Element) {
    target.textContent = 'badge'
    return { update() {}, unmount() {} }
  },
}
`,
  )
}

/** What a map script notes for the page's Lighthouse (`var beacons = …`), null when nothing */
const beaconsOf = (script: string) => {
  const line = /^\s*var beacons = (.*)$/m.exec(script)
  return line ? (JSON.parse(line[1]) as PageBeacons) : null
}

beforeAll(() => {
  workspace = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-it-lighthouse-')))
  write('package.json', '{ "name": "it-lighthouse", "private": true, "type": "module" }\n')
  fs.mkdirSync(path.join(workspace, 'node_modules'))
  fs.symlinkSync(pkgDir, path.join(workspace, 'node_modules/mariner-fe'), 'junction')
  fs.symlinkSync(
    path.join(repoRoot, 'node_modules/typescript'),
    path.join(workspace, 'node_modules/typescript'),
    'junction',
  )
  write('fleet.config.json', JSON.stringify({ pair: { apps: ['fleet-a', 'fleet-b'], mode: 'shared' } }))
  for (const app of ['cart-app', 'shop-app', 'badge-app', 'fleet-a', 'fleet-b', 'plain-app']) {
    write(`${app}/mariner.config.js`, `export default { mariner: '${app}' }\n`)
    if (app !== 'plain-app') write(`${app}/tsconfig.json`, TSCONFIG)
  }
  write(
    'cart-app/src/cart.ts',
    `${cartModule(['cart-app', 'shop-app'], 'string', true)}
import { emit } from 'mariner-fe/lighthouse'

export const startCart = (target: Element) => {
  target.addEventListener('click', () => {
    cart.add('item')
    emit('cart:add', 'item')
  })
  return cart.subscribe((value) => {
    target.textContent = String(value.items.length)
  })
}
`,
  )
  write(
    'cart-app/navigator.ts',
    `import { startCart } from './src/cart'

export const navigator = {
  mount(target: Element) {
    const stop = startCart(target)
    return { update() {}, unmount: stop }
  },
}
`,
  )
  shopApp(['cart-app', 'shop-app'], 'string')
  badgeApp(false)
  write(
    'fleet-a/navigator.ts',
    `import { defineBeacon } from 'mariner-fe/lighthouse'

const count = defineBeacon('count', { initial: 0 })
// Not a literal: the maps cannot carry it (a build note)
defineBeacon('started', { initial: Date.now() })
const tide = defineBeacon('tide', {
  initial: 0,
  tasks: {
    read: async ({ signal }, port: string) => {
      const answer = await fetch('/tide/' + port, { signal })
      const level = (await answer.json()) as number
      return () => level
    },
  },
})

declare global {
  interface MarinerState {
    tide: typeof tide
  }
}

export const navigator = {
  mount(target: Element) {
    const stop = count.subscribe((value) => {
      target.textContent = String(value)
    })
    return { update() {}, unmount: stop }
  },
}
`,
  )
  write(
    'fleet-b/navigator.ts',
    `import * as lh from 'mariner-fe/lighthouse'

type Cart = { items: string[] }

export const navigator = {
  mount(target: Element) {
    const stop = lh.on('cart:add', (item) => {
      target.textContent = String(item)
    })
    target.addEventListener('click', () =>
      lh.lighthouse<Cart, { add: (cart: Cart, item: string) => Cart }>('cart').add('fleet'),
    )
    target.addEventListener('keydown', async () => {
      const read: boolean = await lh.lighthouse('tide').read('north')
      target.textContent = read ? 'read' : 'not read'
    })
    return { update() {}, unmount: stop }
  },
}
`,
  )
  write(
    'plain-app/navigator.js',
    "export const navigator = { mount(target) { target.textContent = 'plain'; return { update() {}, unmount() {} } } }\n",
  )
  build(['--all', '--types', '--rootBase', ROOT_BASE])
  // The shared fleet: one Vite build for both apps
  fleet = build(['-f', 'pair', '--types', '--rootBase', ROOT_BASE])
  expect(fleet.apps.map((app) => [app.name, app.fleet]).sort(([a], [b]) => a!.localeCompare(b!))).toEqual([
    ['fleet-a', 'pair'],
    ['fleet-b', 'pair'],
  ])
}, 240_000)

afterAll(() => {
  if (workspace) fs.rmSync(workspace, { recursive: true, force: true })
})

describe('Lighthouse in a build', () => {
  it(`builds the core into _shared/${CORE}/ (a production build, NODE_ENV replaced), every import of it pinned`, () => {
    const pkg = JSON.parse(read(`_shared/${CORE}/mariner-package.json`)) as SharedPackageManifest
    const [file] = Object.values(pkg.entries)
    expect(Object.keys(pkg.entries)).toEqual(['mariner-fe/lighthouse'])
    expect(file).toMatch(new RegExp(`^${CORE}/lighthouse-[\\w-]{8}\\.js$`))
    const core = read(`_shared/${file}`)
    expect(core).not.toContain('process.env')
    // Development's checks (deep freezing, a refused write thrown, the warnings) left out
    expect(core).not.toContain('__MARINER_DEV__')
    expect(core).not.toContain('did nothing')
    expect(core).not.toContain('Object.freeze')
    expect(core).toContain('Symbol.for(`mariner.lighthouse`)')
    // Pinned: no pointer, and each app's code imports the hashed module
    expect(fs.existsSync(path.join(dist(), `_shared/${CORE}/lighthouse.js`))).toBe(false)
    const hashed = `/${ROOT_BASE}/_shared/${file}`
    for (const app of ['cart-app', 'shop-app', 'badge-app', 'fleet-a', 'fleet-b']) {
      expect(codeOf(app), app).toContain(hashed)
      expect(manifestOf(app).pins).toMatchObject({ [`/${ROOT_BASE}/_shared/${CORE}/lighthouse.js`]: hashed })
    }
    // Only the core: the binding and the rest of mariner-fe are in badge-app's code
    expect(fs.readdirSync(path.join(dist(), '_shared')).filter((dir) => !dir.endsWith('.json'))).toEqual([CORE])
  })

  it("importmap.js (names only) maps mariner-fe/lighthouse to the pinned core and notes the beacons' literal initial values, actions and tasks; sail link keeps both", () => {
    const [file] = Object.values(
      (JSON.parse(read(`_shared/${CORE}/mariner-package.json`)) as SharedPackageManifest).entries,
    )
    const entry = `imports["mariner-fe/lighthouse"] = new URL(${JSON.stringify(`_shared/${file}`)}, dir).href`
    const beacons = {
      initial: { cart: { items: [] }, count: 0, tide: 0 },
      actions: { cart: ['add', 'clear'] },
      // Another app's handle has the task before fleet-a loaded: a call gives a promise, never undefined
      tasks: { tide: ['read'] },
    }
    expect(read('importmap.js')).toContain(entry)
    expect(beaconsOf(read('importmap.js'))).toEqual(beacons)
    const linked = sail(['link', '--rootBase', ROOT_BASE])
    expect(linked.status, `${linked.stdout}\n${linked.stderr}`).toBe(0)
    expect(read('importmap.js')).toContain(entry)
    expect(beaconsOf(read('importmap.js'))).toEqual(beacons)
  })

  it("puts each app's facade in its own code, bound to its name (a shared fleet's apps too); a binding has none", () => {
    expect(boundTo(codeOf('cart-app'))).toEqual(['cart-app'])
    expect(boundTo(codeOf('shop-app'))).toEqual(['shop-app'])
    expect(boundTo(codeOf('fleet-a'))).toEqual(['fleet-a'])
    expect(boundTo(codeOf('fleet-b'))).toEqual(['fleet-b'])
    // badge-app imports only the Vue binding, which takes the app from the adapter
    expect(boundTo(codeOf('badge-app'))).toEqual([])
    expect(codeOf('badge-app')).toMatch(/Symbol\.for\(["`]mariner\.app["`]\)/)
    expect(codeOf('plain-app')).not.toContain('_shared')
  })

  it('records what each app does with Lighthouse in its manifest and release; an app that does nothing, nothing', () => {
    const none = { defines: [], reads: [], calls: [], emits: [], listens: [] }
    const cart = {
      key: 'cart',
      owners: ['cart-app', 'shop-app'],
      actions: ['add', 'clear'],
      literal: true,
      initial: { items: [] },
    }
    expect(manifestOf('cart-app').lighthouse).toEqual({
      ...none,
      defines: [cart],
      calls: [{ key: 'cart', action: 'add' }],
      emits: ['cart:add'],
    })
    // Its own beacon, imported: the action called on it joined to the module that defines it
    expect(manifestOf('shop-app').lighthouse).toEqual({
      ...none,
      defines: [cart],
      calls: [{ key: 'cart', action: 'clear' }],
    })
    expect(manifestOf('badge-app').lighthouse).toEqual({ ...none, reads: ['cart', 'user'], listens: ['cart:add'] })
    expect(manifestOf('fleet-a').lighthouse).toEqual({
      ...none,
      defines: [
        { key: 'count', owners: null, actions: [], literal: true, initial: 0 },
        { key: 'started', owners: null, actions: [], literal: false },
        { key: 'tide', owners: null, actions: [], tasks: ['read'], literal: true, initial: 0 },
      ],
    })
    expect(manifestOf('fleet-b').lighthouse).toEqual({
      ...none,
      calls: [
        { key: 'cart', action: 'add' },
        { key: 'tide', action: 'read' },
      ],
      listens: ['cart:add'],
    })
    expect(manifestOf('plain-app')).not.toHaveProperty('lighthouse')
    expect(manifestOf('plain-app').shared).toEqual({})
    expect(Object.keys(manifestOf('cart-app').shared)).toEqual([CORE])

    const id = manifestOf('cart-app').release!.id
    const record = JSON.parse(read(`_releases/cart-app/${id}/release.json`)) as ReleaseRecord
    expect(record.manifest.lighthouse).toEqual(manifestOf('cart-app').lighthouse)
  })

  it('sail build notes a beacon whose initial is no literal (lighthouse-initial), on the app defining it', () => {
    expect(fleet.apps.find((app) => app.name === 'fleet-a')!.warnings).toContainEqual({
      code: 'lighthouse-initial',
      message:
        'defines the Lighthouse beacon "started" with an initial value that is no JSON literal: the import maps cannot carry it, so until the app has loaded, the page reads undefined',
    })
  })

  it('sail check: two owners defining a beacon with one list pass; a beacon no app defines is a warning that the host page may', () => {
    const { status, report, stderr } = check()
    expect(status, stderr).toBe(0)
    expect(report.lighthouse).toMatchObject({ beacons: 5, events: 1, problems: [], dynamic: [] })
    expect(report.lighthouse!.warnings).toEqual([
      { kind: 'not-defined', key: 'user', actions: [], app: 'badge-app', version: 'live', origin: 'dist' },
    ])
    expect(stderr).toContain(
      'badge-app reads the Lighthouse beacon "user", which no app defines (fine if the host page defines it)',
    )
    const run = sail(['check', '--rootBase', ROOT_BASE])
    expect(`${run.stdout}${run.stderr}`).toContain(
      'Lighthouse: 5 beacons and 1 event of 5 apps, their definitions and action calls in agreement',
    )
  })

  it("sail check --types: the owners' declarations of the beacon (typeof the definition) compared, alike", () => {
    expect(read('cart-app/' + manifestOf('cart-app').types!.file)).toMatch(/declare global \{/)
    const { status, report, stderr } = check(['--types'])
    expect(status, stderr).toBe(0)
    expect(report.types).toMatchObject({ problems: [], lighthouse: { checked: 1, keys: 1 } })
  })
})

describe('Lighthouse in an --import-map build', () => {
  it("the core's pointer, its map entry, the apps importing the stable URL, the beacons noted", () => {
    build(['-n', 'cart-app', '--import-map', '--rootBase', 'it-map'])
    const pkg = JSON.parse(read(`_shared/${CORE}/mariner-package.json`, 'it-map')) as SharedPackageManifest
    const file = pkg.entries['mariner-fe/lighthouse']
    expect(read(`_shared/${CORE}/lighthouse.js`, 'it-map')).toContain(`export * from "./${path.posix.basename(file)}"`)
    const map = JSON.parse(read('importmap.json', 'it-map')) as {
      imports: Record<string, string>
      integrity: Record<string, string>
    }
    const stable = `/it-map/_shared/${CORE}/lighthouse.js`
    expect(map.imports[stable]).toBe(`/it-map/_shared/${file}`)
    expect(map.integrity[map.imports[stable]]).toMatch(/^sha384-/)
    expect(codeOf('cart-app', 'it-map')).toContain(`"${stable}"`)
    expect(boundTo(codeOf('cart-app', 'it-map'))).toEqual(['cart-app'])
    // Host pages import it by name: the hashed module, with its integrity
    expect(map.imports['mariner-fe/lighthouse']).toBe(`/it-map/_shared/${file}`)
    expect(beaconsOf(read('importmap.js', 'it-map'))).toEqual({
      initial: { cart: { items: [] } },
      actions: { cart: ['add', 'clear'] },
    })
  })

  it('sail map keeps mariner-fe/lighthouse and the beacons in the map it rewrites', () => {
    const mapped = sail(['map', '--rootBase', 'it-map'])
    expect(mapped.status, `${mapped.stdout}\n${mapped.stderr}`).toBe(0)
    const map = JSON.parse(read('importmap.json', 'it-map')) as {
      imports: Record<string, string>
      integrity: Record<string, string>
    }
    const pkg = JSON.parse(read(`_shared/${CORE}/mariner-package.json`, 'it-map')) as SharedPackageManifest
    expect(map.imports['mariner-fe/lighthouse']).toBe(`/it-map/_shared/${pkg.entries['mariner-fe/lighthouse']}`)
    expect(map.integrity[map.imports['mariner-fe/lighthouse']!]).toMatch(/^sha384-/)
    expect(read('importmap.js', 'it-map')).toContain('"mariner-fe/lighthouse"')
    expect(beaconsOf(read('importmap.js', 'it-map'))?.actions).toEqual({ cart: ['add', 'clear'] })
  })
})

describe('an action no definer has', () => {
  beforeAll(() => {
    badgeApp(true)
  })

  it('sail build warns lighthouse-action on the app it built that calls it, once per definer', () => {
    const report = build(['-n', 'badge-app', '--rootBase', ROOT_BASE])
    const warnings = report.apps.find((app) => app.name === 'badge-app')!.warnings
    expect(warnings.filter((warning) => warning.code === 'lighthouse-action')).toEqual(
      ['cart-app', 'shop-app'].map((definer) => ({
        code: 'lighthouse-action',
        message: `calls empty() of the Lighthouse beacon "cart", which ${definer} defines without it: on a page with both the call does nothing (sail check)`,
      })),
    )
  })

  it('sail check fails (exit 1) naming the caller, the action and each definer', () => {
    const { status, report, stderr } = check()
    expect(status).toBe(1)
    expect(report.ok).toBe(false)
    expect(report.lighthouse!.problems).toEqual(
      ['cart-app', 'shop-app'].map((definer) => ({
        kind: 'unknown-action',
        key: 'cart',
        action: 'empty',
        caller: { app: 'badge-app', version: 'live', origin: 'dist' },
        definer: {
          app: definer,
          version: 'live',
          origin: 'dist',
          owners: ['cart-app', 'shop-app'],
          actions: ['add', 'clear'],
        },
      })),
    )
    expect(stderr).toContain(
      'badge-app calls empty() of the Lighthouse beacon "cart", which cart-app defines without it (its actions: add(), clear()): on a page with both the call does nothing',
    )
  })
})

describe('two owners of a beacon listing other owners, typed differently', () => {
  beforeAll(() => {
    badgeApp(false)
    build(['-n', 'badge-app', '--rootBase', ROOT_BASE])
    shopApp(['shop-app'], 'number')
  })

  it('sail build warns about both (lighthouse-owner, breaking-type) on the app it built', () => {
    const report = build(['-n', 'shop-app', '--types', '--rootBase', ROOT_BASE])
    const warnings = report.apps.find((app) => app.name === 'shop-app')!.warnings
    expect(warnings).toContainEqual({
      code: 'lighthouse-owner',
      message:
        'defines the Lighthouse beacon "cart" with other owners than cart-app: on a page with both, the second definition is refused (sail check)',
    })
    expect(warnings).toContainEqual(
      expect.objectContaining({
        code: 'breaking-type',
        message: expect.stringContaining(`declares MarinerState's "cart" with another type than cart-app does`),
      }),
    )
  })

  it('sail check fails (exit 1) naming the beacon and both lists', () => {
    const { status, report, stderr } = check()
    expect(status).toBe(1)
    expect(report.ok).toBe(false)
    expect(report.lighthouse!.problems).toEqual([
      {
        kind: 'owners-differ',
        key: 'cart',
        definers: [
          {
            app: 'cart-app',
            version: 'live',
            origin: 'dist',
            owners: ['cart-app', 'shop-app'],
            actions: ['add', 'clear'],
          },
          { app: 'shop-app', version: 'live', origin: 'dist', owners: ['shop-app'], actions: ['add', 'clear'] },
        ],
      },
    ])
    expect(stderr).toContain(
      'cart-app defines the Lighthouse beacon "cart" with the owners (cart-app, shop-app), shop-app with the owners (shop-app)',
    )
  })

  it('sail check --types names the key and both apps', () => {
    const { status, report } = check(['--types'])
    expect(status).toBe(1)
    expect(report.types!.problems).toEqual([
      expect.objectContaining({
        consumer: 'cart-app',
        provider: 'shop-app',
        name: 'cart',
        lighthouse: 'MarinerState',
        message: expect.stringContaining('is not assignable to type'),
      }),
    ])
    const run = sail(['check', '--rootBase', ROOT_BASE, '--types'])
    expect(`${run.stdout}${run.stderr}`).toContain(
      'cart-app and shop-app declare the Lighthouse beacon "cart" (MarinerState) with types not assignable to each other:',
    )
  })
})
