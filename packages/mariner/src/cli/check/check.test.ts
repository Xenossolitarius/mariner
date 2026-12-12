import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../ui/terminal', () => ({ isInteractive: vi.fn(() => false) }))

import { CliError } from '../errors'
import { CHECK_FAILED } from '../messages/check'
import { check } from './check'

let dist: string
let logs: string[]

const manifest = (name: string, exports: string[], imports?: Record<string, string[]>, extra: object = {}) => ({
  version: 1,
  name,
  entry: 'navigator.js',
  exports,
  files: [],
  integrity: {},
  navigators: [],
  shared: {},
  cargo: null,
  ...(imports && { imports }),
  ...extra,
})

const app = (name: string, exports: string[], imports?: Record<string, string[]>, extra: object = {}) => {
  fs.mkdirSync(path.join(dist, name), { recursive: true })
  fs.writeFileSync(
    path.join(dist, name, 'mariner-manifest.json'),
    JSON.stringify(manifest(name, exports, imports, extra)),
  )
}

/** An app built with --types: its declarations and, as it saw them, the apps it imports */
const typed = (
  name: string,
  exports: string[],
  declarations: string,
  against: Record<string, string> = {},
  imports?: Record<string, string[]>,
) => {
  fs.mkdirSync(path.join(dist, name), { recursive: true })
  fs.writeFileSync(path.join(dist, name, `navigator-${name}.d.ts`), declarations)
  const blocks = Object.entries(against).map(([app, body]) => `declare module 'navigator:${app}' {\n\n  ${body}\n}`)
  if (blocks.length > 0) fs.writeFileSync(path.join(dist, name, `imports-${name}.d.ts`), `${blocks.join('\n')}\n`)
  const types = {
    file: `navigator-${name}.d.ts`,
    ...(blocks.length > 0 && { against: { file: `imports-${name}.d.ts`, apps: Object.keys(against) } }),
  }
  app(name, exports, imports, { types })
}

beforeEach(() => {
  dist = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-sail-check-'))
  logs = []
  const record = (...args: unknown[]) => {
    logs.push(args.join(' '))
  }
  vi.spyOn(console, 'log').mockImplementation(record)
  vi.spyOn(console, 'warn').mockImplementation(record)
  vi.spyOn(console, 'error').mockImplementation(record)
  process.exitCode = 0
})

afterEach(() => {
  fs.rmSync(dist, { recursive: true, force: true })
  vi.restoreAllMocks()
  process.exitCode = 0
})

describe('sail check', () => {
  it('passes when every import is exported (exit code 0)', async () => {
    app('shared', ['pinia', 'useCounter'], {})
    app('app1', ['navigator'], { shared: ['pinia'] })

    const report = await check({ dist, rootBase: '' })

    expect(report.ok).toBe(true)
    expect(process.exitCode).toBe(0)
    expect(logs.join('\n')).toContain('Every import is exported: 1 pair of 2 apps checked')
  })

  it('names each import that is not exported, and exits with 1', async () => {
    app('shared', ['pinia'], {})
    app('app1', ['navigator'], { shared: ['pinia', 'useCounter'] })

    const report = await check({ dist, rootBase: '' })

    expect(report.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(logs.join('\n')).toContain('app1 imports useCounter from navigator:shared, which shared does not export')
  })

  it('--json: the report on stdout, the lines on stderr', async () => {
    app('app1', ['navigator'], { missing: ['x'] })
    const stdout: string[] = []
    const stderr: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => stdout.push(String(text)) > 0)
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => stderr.push(String(text)) > 0)

    await check({ dist, rootBase: '', json: true })

    expect(JSON.parse(stdout.join(''))).toMatchObject({
      ok: true,
      unknown: [{ consumer: 'app1', provider: 'missing' }],
    })
    expect(stderr.join('')).toContain('app1 imports navigator:missing, which is not here')
  })

  it('--against: a deployed dist dir, both ways', async () => {
    const deployed = fs.mkdtempSync(path.join(os.tmpdir(), 'mariner-sail-check-deployed-'))
    try {
      fs.mkdirSync(path.join(deployed, 'app2'))
      fs.writeFileSync(
        path.join(deployed, 'app2', 'mariner-manifest.json'),
        JSON.stringify({ version: 1, name: 'app2', exports: ['navigator'], imports: { shared: ['useCounter'] } }),
      )
      app('shared', ['pinia'], {})

      const report = await check({ dist, rootBase: '', against: deployed })

      expect(report.problems).toEqual([expect.objectContaining({ consumer: 'app2', consumerOrigin: 'deployed' })])
      expect(logs.join('\n')).toContain('app2 (deployed) imports useCounter from navigator:shared')
    } finally {
      fs.rmSync(deployed, { recursive: true, force: true })
    }
  })

  it('--types: a name kept with another type than the importer was built against fails (exit code 1)', async () => {
    typed(
      'shared',
      ['greet', 'pinia'],
      'export declare const greet: (name: string) => string;\nexport declare const pinia: number;\n',
    )
    typed(
      'app1',
      ['navigator'],
      'export {};\n',
      { shared: 'export const greet: (name: number) => string;' },
      { shared: ['greet'] },
    )
    // Built without --types: skipped, said so
    app('app2', ['navigator'], { shared: ['pinia'] })

    const report = await check({ dist, rootBase: '', types: true })

    expect(report.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(report.problems).toEqual([])
    expect(report.types).toMatchObject({
      checked: 1,
      names: 1,
      problems: [{ consumer: 'app1', provider: 'shared', name: 'greet' }],
    })
    const text = logs.join('\n')
    expect(text).toContain(
      'app1 imports greet from navigator:shared, whose type in shared is not the one it was built against',
    )
    expect(text).toContain("Type '(name: string) => string' is not assignable to type '(name: number) => string'.")
    expect(text).toContain(
      'app2: no declarations in its manifest (a JavaScript app, or built without sail build --types)',
    )
    expect(text).toContain('1 type changed (2 pairs checked)')
  })

  it('Lighthouse: an action called that the definer lacks fails (exit code 1), a beacon no app defines is a warning', async () => {
    const usage = (extra: object) => ({ defines: [], reads: [], calls: [], emits: [], listens: [], ...extra })
    const cart = (actions: string[]) => ({ key: 'cart', owners: ['cart'], actions, literal: true, initial: [] })
    app('cart', ['navigator'], {}, { lighthouse: usage({ defines: [cart(['add'])], emits: ['cart:add'] }) })
    app(
      'app1',
      ['navigator'],
      {},
      {
        lighthouse: usage({ calls: [{ key: 'cart', action: 'clear' }], reads: ['user'], listens: ['cart:add'] }),
      },
    )
    const stdout: string[] = []
    const stderr: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => stdout.push(String(text)) > 0)
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => stderr.push(String(text)) > 0)

    const report = await check({ dist, rootBase: '', json: true })

    expect(report.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(JSON.parse(stdout.join('')).lighthouse).toEqual({
      apps: [
        { app: 'app1', version: 'live', origin: 'dist' },
        { app: 'cart', version: 'live', origin: 'dist' },
      ],
      beacons: 2,
      events: 1,
      problems: [
        {
          kind: 'unknown-action',
          key: 'cart',
          action: 'clear',
          caller: { app: 'app1', version: 'live', origin: 'dist' },
          definer: { app: 'cart', version: 'live', origin: 'dist', owners: ['cart'], actions: ['add'] },
        },
      ],
      warnings: [{ kind: 'not-defined', key: 'user', actions: [], app: 'app1', version: 'live', origin: 'dist' }],
      dynamic: [],
    })
    expect(stderr.join('')).toContain(
      'app1 calls clear() of the Lighthouse beacon "cart", which cart defines without it (its actions: add()): on a page with both the call does nothing',
    )
    expect(stderr.join('')).toContain(
      'app1 reads the Lighthouse beacon "user", which no app defines (fine if the host page defines it)',
    )

    // Without --json: the summary of the failure
    await check({ dist, rootBase: '' })
    expect(logs.join('\n')).toContain('1 Lighthouse action call not defined (0 pairs checked)')

    // The action defined: it passes, the warning stays, the summary counts what the apps name
    app('cart', ['navigator'], {}, { lighthouse: usage({ defines: [cart(['add', 'clear'])], emits: ['cart:add'] }) })
    expect((await check({ dist, rootBase: '' })).ok).toBe(true)
    expect(process.exitCode).toBe(0)
    expect(logs.join('\n')).toContain(
      'Lighthouse: 2 beacons and 1 event of 2 apps, their definitions and action calls in agreement',
    )
  })

  it('Helm: two apps on one URL and a broken link fail (exit code 1), an overlap is a warning; --json', async () => {
    const routes = (table: Record<string, string>, base?: string) => ({
      tables: [{ kind: 'defineRoutes', file: 'navigator.ts', routes: table, ...(base && { base }) }],
    })
    app('shop', ['navigator'], {}, { helm: routes({ product: '/:id', create: '/new' }, '/shop') })
    app('deals', ['navigator'], {}, { helm: routes({ item: '/shop/:pid', all: '/deals' }) })
    app(
      'home',
      ['navigator'],
      {},
      {
        helm: {
          ...routes({ start: '/' }),
          links: {
            targets: [
              { to: 'shop:product', params: [] },
              { to: 'shop:gone', params: [] },
            ],
          },
        },
      },
    )
    const stdout: string[] = []
    const stderr: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((text) => stdout.push(String(text)) > 0)
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => stderr.push(String(text)) > 0)

    const report = await check({ dist, rootBase: '', json: true })

    expect(report.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    const json = JSON.parse(stdout.join('')) as typeof report
    expect(json.helm).toMatchObject({ routes: 5, links: 2, dynamic: [] })
    expect(json.helm!.problems.map((problem) => problem.kind)).toEqual(['conflict', 'missing-params', 'no-route'])
    expect(json.helm!.warnings).toEqual([expect.objectContaining({ kind: 'overlap', more: 0 })])
    expect(stderr.join('')).toContain(
      "deals's route item (/shop/:pid) and shop's product (/shop/:id) match the same URLs: on a page with both, both apps render there",
    )
    expect(stderr.join('')).toContain("home links to shop:product without id, which shop's /shop/:id requires")
    expect(stderr.join('')).toContain('home links to shop:gone, which shop does not have')
    expect(stderr.join('')).toContain(
      "deals's route item (/shop/:pid) and shop's create (/shop/new) both match some URLs",
    )

    // Fixed: it passes, the summary counts the routes and links
    app('deals', ['navigator'], {}, { helm: routes({ item: '/:pid', all: '/' }, '/deals') })
    app(
      'home',
      ['navigator'],
      {},
      { helm: { ...routes({ start: '/' }), links: { targets: [{ to: 'shop:product', params: ['id'] }] } } },
    )
    expect((await check({ dist, rootBase: '' })).ok).toBe(true)
    expect(process.exitCode).toBe(0)
    expect(logs.join('\n')).toContain(
      'Helm: 5 routes of 3 apps, no URL two apps claim, 1 link by name to routes there with their params',
    )
  })

  it('Helm: a query key two apps own and a param of another type fail, counted apart; the keys in the summary', async () => {
    const shop = (type?: 'number') => ({
      tables: [
        {
          kind: 'defineRoutes',
          file: 'navigator.ts',
          routes: { product: '/shop/:id' },
          ...(type && { params: { product: { id: type } } }),
        },
      ],
      query: { page: 'number', color: ['red'] },
    })
    const promo = (query: object) => ({
      tables: [],
      query,
      links: { targets: [{ to: 'shop:product', params: ['id'], types: { id: 'string' } }] },
    })
    app('shop', ['navigator'], {}, { helm: shop('number') })
    app('promo', ['navigator'], {}, { helm: promo({ page: 'string' }) })
    const stderr: string[] = []
    vi.spyOn(process.stderr, 'write').mockImplementation((text) => stderr.push(String(text)) > 0)
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    const report = await check({ dist, rootBase: '', json: true })
    expect(report.helm!.problems.map(({ kind }) => kind)).toEqual(['param-type', 'query-keys'])
    expect(process.exitCode).toBe(1)
    const said = stderr.join('')
    expect(said).toContain('promo and shop both own the query key page: on a page with both')
    expect(said).toContain("promo was built when shop:product's id was any text: it is a number in shop's /shop/:id")
    expect(CHECK_FAILED(report)).toContain('1 query key conflict (two apps on one key)')

    app('shop', ['navigator'], {}, { helm: shop() })
    app('promo', ['navigator'], {}, { helm: promo({ from: 'string' }) })
    expect((await check({ dist, rootBase: '' })).ok).toBe(true)
    expect(logs.join('\n')).toContain('Helm: 1 route of 2 apps and 3 query keys, no URL two apps claim, 1 link by name')
  })

  it('--types: a Lighthouse beacon two apps type differently fails, naming the key and both apps', async () => {
    const state = (type: string) =>
      `export declare const navigator: {};\ndeclare global {\n  interface MarinerState {\n    cart: ${type}\n  }\n}\nexport {};\n`
    // Both define it, as its owners
    const cart = { key: 'cart', owners: ['app1', 'app2'], actions: [], literal: true, initial: [] }
    const lighthouse = { defines: [cart], reads: [], calls: [], emits: [], listens: [] }
    for (const [name, type] of [
      ['app1', 'string[]'],
      ['app2', 'number[]'],
    ]) {
      fs.mkdirSync(path.join(dist, name), { recursive: true })
      fs.writeFileSync(path.join(dist, name, `navigator-${name}.d.ts`), state(type))
      app(name, ['navigator'], {}, { types: { file: `navigator-${name}.d.ts` }, lighthouse })
    }

    const report = await check({ dist, rootBase: '', types: true })

    expect(report.ok).toBe(false)
    expect(process.exitCode).toBe(1)
    expect(report.types).toMatchObject({
      lighthouse: { checked: 1, keys: 1 },
      problems: [{ consumer: 'app1', provider: 'app2', name: 'cart', lighthouse: 'MarinerState' }],
    })
    const text = logs.join('\n')
    expect(text).toContain(
      'app1 and app2 declare the Lighthouse beacon "cart" (MarinerState) with types not assignable to each other:',
    )
    expect(text).toContain("Type 'string[]' is not assignable to type 'number[]'.")
    expect(text).toContain('1 Lighthouse key typed differently (0 pairs checked)')
  })

  it('--types: passes a compatible change (a parameter fewer, a name more)', async () => {
    typed('shared', ['greet', 'more'], 'export declare const greet: () => string;\nexport declare const more: 1;\n')
    typed(
      'app1',
      ['navigator'],
      'export {};\n',
      { shared: 'export const greet: (name: string) => string;' },
      { shared: ['greet'] },
    )

    const report = await check({ dist, rootBase: '', types: true })

    expect(report.ok).toBe(true)
    expect(process.exitCode).toBe(0)
    expect(logs.join('\n')).toContain(
      'Every import is exported, with the type it was built against: 1 pair of 2 apps checked (types: 1 name of 1 pair',
    )
  })

  it('--all-releases: the releases only an override runs are checked too', async () => {
    app('shared', ['pinia'], {}, { release: { id: 'v2', at: '2026-12-02T00:00:00.000Z' } })
    app('app1', ['navigator'], { shared: ['pinia'] })
    const record = (id: string, exports: string[]) => {
      fs.mkdirSync(path.join(dist, '_releases/shared', id), { recursive: true })
      fs.writeFileSync(
        path.join(dist, '_releases/shared', id, 'release.json'),
        JSON.stringify({ app: 'shared', id, at: '2026-12-01T00:00:00.000Z', manifest: manifest('shared', exports) }),
      )
    }
    record('v1', [])
    record('v2', ['pinia'])

    expect((await check({ dist, rootBase: '' })).ok).toBe(true)
    const report = await check({ dist, rootBase: '', allReleases: true })
    expect(report.ok).toBe(false)
    expect(logs.join('\n')).toContain(
      'app1 imports pinia from navigator:shared, which shared (release v1) does not export',
    )
  })

  it('fails without a build, and on an --against that is neither a dir nor a URL', async () => {
    await expect(check({ dist: path.join(dist, 'none'), rootBase: '' })).rejects.toThrow(CliError)
    await expect(check({ dist, rootBase: '' })).rejects.toThrow('nothing to check')
    app('app1', ['navigator'], {})
    await expect(check({ dist, rootBase: '', against: path.join(dist, 'nowhere') })).rejects.toThrow(
      'is neither a dist dir nor an http(s) URL',
    )
  })
})
