import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BuildReport } from '../server/build/events'
import type { AppManifest } from '../server/build/manifest'
import type { CheckReport } from '../server/check/compare'
import type { ReleaseRecord } from '../server/releases/types'
import type { SharedPackageManifest } from '../server/shared/types'

// Lighthouse through the built CLI (`pnpm build` first), in a workspace of its own in a temp dir (the package and
// the repo's TypeScript linked in): cart-app creates and owns the slice "cart" and emits "cart:add" with the core;
// badge-app reads "cart" and "user" and listens to "cart:add" with the Vue binding; a shared fleet whose apps both
// use the core; plain-app (JavaScript) uses none. A linked build with --types, an --import-map build, then
// badge-app owning "cart" too, with another type. Removed after

const pkgDir = path.resolve(__dirname, '../..')
const repoRoot = path.resolve(pkgDir, '../..')
const cli = path.join(pkgDir, 'bin/index.mjs')
const ROOT_BASE = 'cdn'
const LINE = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf-8')).version.split('.')[0] as string
const CORE = `mariner-fe@${LINE}`

let workspace: string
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

/** badge-app's state: what it declares of "cart", and whether it claims it */
const badgeApp = (items: string, owner: boolean) => {
  write(
    'badge-app/src/state.ts',
    `declare global {\n  interface MarinerState {\n    cart: { items: ${items}[] }\n  }\n}\n\nexport {}\n`,
  )
  write(
    'badge-app/navigator.ts',
    `import { useLighthouse, useLighthouseEvent } from 'mariner-fe/lighthouse/vue'
import './src/state'

export const setup = () => {
  const cart = useLighthouse('cart'${owner ? ', { owner: true }' : ''})
  const user = useLighthouse<string>('user')
  useLighthouseEvent('cart:add', () => {})
  return { cart, user }
}

export const navigator = {
  mount(target: Element) {
    target.textContent = 'badge'
    return { update() {}, unmount() {} }
  },
}
`,
  )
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
  for (const app of ['cart-app', 'badge-app', 'fleet-a', 'fleet-b', 'plain-app']) {
    write(`${app}/mariner.config.js`, `export default { mariner: '${app}' }\n`)
    if (app !== 'plain-app') write(`${app}/tsconfig.json`, TSCONFIG)
  }
  write(
    'cart-app/src/cart.ts',
    `import { emit, lighthouse } from 'mariner-fe/lighthouse'

declare global {
  interface MarinerState {
    cart: { items: string[] }
  }
  interface MarinerEvents {
    'cart:add': string
  }
}

export const startCart = (target: Element) => {
  const cart = lighthouse('cart', () => ({ items: [] as string[] }), { owner: true })
  target.addEventListener('click', () => {
    cart.update((value) => ({ items: [...value.items, 'item'] }))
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
  badgeApp('string', false)
  write(
    'fleet-a/navigator.ts',
    `import { lighthouse } from 'mariner-fe/lighthouse'

export const navigator = {
  mount(target: Element) {
    const stop = lighthouse<number>('count', () => 0).subscribe((count) => {
      target.textContent = String(count)
    })
    return { update() {}, unmount: stop }
  },
}
`,
  )
  write(
    'fleet-b/navigator.ts',
    `import * as lh from 'mariner-fe/lighthouse'

export const navigator = {
  mount(target: Element) {
    const stop = lh.on('cart:add', (item) => {
      target.textContent = String(item)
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
  const fleet = build(['-f', 'pair', '--types', '--rootBase', ROOT_BASE])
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
    // Development's checks (deep freezing, a refused write thrown) left out: dev() is false
    expect(core).toMatch(/\{try\{return!1\}catch/)
    expect(core).toContain('Symbol.for(`mariner.lighthouse`)')
    // Pinned: no pointer, and each app's code imports the hashed module
    expect(fs.existsSync(path.join(dist(), `_shared/${CORE}/lighthouse.js`))).toBe(false)
    const hashed = `/${ROOT_BASE}/_shared/${file}`
    for (const app of ['cart-app', 'badge-app', 'fleet-a', 'fleet-b']) {
      expect(codeOf(app), app).toContain(hashed)
      expect(manifestOf(app).pins).toMatchObject({ [`/${ROOT_BASE}/_shared/${CORE}/lighthouse.js`]: hashed })
    }
    // Only the core: the binding and the rest of mariner-fe are in badge-app's code
    expect(fs.readdirSync(path.join(dist(), '_shared')).filter((dir) => !dir.endsWith('.json'))).toEqual([CORE])
  })

  it('importmap.js (names only) maps mariner-fe/lighthouse to the pinned core, for host pages; sail link keeps it', () => {
    const [file] = Object.values(
      (JSON.parse(read(`_shared/${CORE}/mariner-package.json`)) as SharedPackageManifest).entries,
    )
    const entry = `imports["mariner-fe/lighthouse"] = new URL(${JSON.stringify(`_shared/${file}`)}, dir).href`
    expect(read('importmap.js')).toContain(entry)
    const linked = sail(['link', '--rootBase', ROOT_BASE])
    expect(linked.status, `${linked.stdout}\n${linked.stderr}`).toBe(0)
    expect(read('importmap.js')).toContain(entry)
  })

  it("puts each app's facade in its own code, bound to its name (a shared fleet's apps too); a binding has none", () => {
    expect(boundTo(codeOf('cart-app'))).toEqual(['cart-app'])
    expect(boundTo(codeOf('fleet-a'))).toEqual(['fleet-a'])
    expect(boundTo(codeOf('fleet-b'))).toEqual(['fleet-b'])
    // badge-app imports only the Vue binding, which takes the app from the adapter
    expect(boundTo(codeOf('badge-app'))).toEqual([])
    expect(codeOf('badge-app')).toMatch(/Symbol\.for\(["`]mariner\.app["`]\)/)
    expect(codeOf('plain-app')).not.toContain('_shared')
  })

  it('records what each app does with Lighthouse in its manifest and release; an app that does nothing, nothing', () => {
    const none = { creates: [], reads: [], owns: [], emits: [], listens: [] }
    expect(manifestOf('cart-app').lighthouse).toEqual({
      ...none,
      creates: ['cart'],
      owns: ['cart'],
      emits: ['cart:add'],
    })
    expect(manifestOf('badge-app').lighthouse).toEqual({ ...none, reads: ['cart', 'user'], listens: ['cart:add'] })
    expect(manifestOf('fleet-a').lighthouse).toEqual({ ...none, creates: ['count'] })
    expect(manifestOf('fleet-b').lighthouse).toEqual({ ...none, listens: ['cart:add'] })
    expect(manifestOf('plain-app')).not.toHaveProperty('lighthouse')
    expect(manifestOf('plain-app').shared).toEqual({})
    expect(Object.keys(manifestOf('cart-app').shared)).toEqual([CORE])

    const id = manifestOf('cart-app').release!.id
    const record = JSON.parse(read(`_releases/cart-app/${id}/release.json`)) as ReleaseRecord
    expect(record.manifest.lighthouse).toEqual(manifestOf('cart-app').lighthouse)
  })

  it('sail check: one owner passes; a slice no app creates is a warning that the host page may', () => {
    const { status, report, stderr } = check()
    expect(status, stderr).toBe(0)
    expect(report.lighthouse).toMatchObject({ slices: 3, events: 1, problems: [], dynamic: [] })
    expect(report.lighthouse!.warnings).toEqual([
      { kind: 'not-created', key: 'user', app: 'badge-app', version: 'live', origin: 'dist' },
    ])
    expect(stderr).toContain(
      'badge-app reads the Lighthouse slice "user", which no app creates (fine if the host page creates it)',
    )
  })

  it("sail check --types: the apps' declarations of the slice compared, alike", () => {
    expect(read('cart-app/' + manifestOf('cart-app').types!.file)).toMatch(/declare global \{/)
    const { status, report, stderr } = check(['--types'])
    expect(status, stderr).toBe(0)
    expect(report.types).toMatchObject({ problems: [], lighthouse: { checked: 1, keys: 1 } })
  })
})

describe('Lighthouse in an --import-map build', () => {
  it("the core's pointer, its map entry, the apps importing the stable URL", () => {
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
  })

  it('sail map keeps mariner-fe/lighthouse in the map it rewrites', () => {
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
  })
})

describe('two owners of a slice, typed differently', () => {
  beforeAll(() => {
    badgeApp('number', true)
  })

  it('sail build warns about both (lighthouse-owner, breaking-type) on the app it built', () => {
    const report = build(['-n', 'badge-app', '--types', '--rootBase', ROOT_BASE])
    const warnings = report.apps.find((app) => app.name === 'badge-app')!.warnings
    expect(warnings).toContainEqual({
      code: 'lighthouse-owner',
      message:
        'owns the Lighthouse slice "cart", which cart-app owns too: on a page with both, the second claim is refused (sail check)',
    })
    expect(warnings).toContainEqual(
      expect.objectContaining({
        code: 'breaking-type',
        message: expect.stringContaining(`declares MarinerState's "cart" with another type than cart-app does`),
      }),
    )
  })

  it('sail check fails (exit 1) naming the slice and both owners', () => {
    const { status, report, stderr } = check()
    expect(status).toBe(1)
    expect(report.ok).toBe(false)
    expect(report.lighthouse!.problems).toEqual([
      {
        key: 'cart',
        owners: [
          { app: 'badge-app', version: 'live', origin: 'dist' },
          { app: 'cart-app', version: 'live', origin: 'dist' },
        ],
      },
    ])
    expect(stderr).toContain('badge-app and cart-app both own the Lighthouse slice "cart"')
  })

  it('sail check --types names the key and both apps', () => {
    const { status, report } = check(['--types'])
    expect(status).toBe(1)
    expect(report.types!.problems).toEqual([
      expect.objectContaining({
        consumer: 'badge-app',
        provider: 'cart-app',
        name: 'cart',
        lighthouse: 'MarinerState',
        message: expect.stringContaining("Type 'number' is not assignable to type 'string'"),
      }),
    ])
    const run = sail(['check', '--rootBase', ROOT_BASE, '--types'])
    expect(`${run.stdout}${run.stderr}`).toContain(
      'badge-app and cart-app declare the Lighthouse slice "cart" (MarinerState) with types not assignable to each other:',
    )
  })
})
